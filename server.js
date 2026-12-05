import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const configPath = path.resolve(process.cwd(), process.argv[2] || 'config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const SERVER_ID = String(config.serverId || `node-${crypto.randomBytes(4).toString('hex')}`);
const SELF_URL = config.selfUrl ? String(config.selfUrl).replace(/\/+$/, '') : '';
const PORT = Number(config.port || 3000);
// Leave syncToken empty ("") for open public peering; set a shared secret for a private mesh
const SYNC_TOKEN = config.syncToken ? String(config.syncToken) : '';
const MAX_TTL_HOURS = Math.max(1, Number(config.maxTtlHours || 168));
// Set trustProxy: true when running behind Caddy/Nginx so per-IP limits use X-Forwarded-For
const TRUST_PROXY = Boolean(config.trustProxy);
const PEER_URLS = Array.isArray(config.peers)
  ? config.peers.map((u) => String(u).replace(/\/+$/, '')).filter((u) => u && u !== SELF_URL)
  : [];

const userLimits = config.limits && typeof config.limits === 'object' ? config.limits : {};
const LIMITS = {
  // Client limits
  maxClientsTotal: Math.max(10, Number(userLimits.maxClientsTotal ?? 2000)),
  maxClientsPerIp: Math.max(1, Number(userLimits.maxClientsPerIp ?? 20)),
  clientMsgBurst: Math.max(1, Number(userLimits.clientMsgBurst ?? 5)),
  clientMsgPerSec: Math.max(0.1, Number(userLimits.clientMsgPerSec ?? 1)),
  clientCmdBurst: Math.max(2, Number(userLimits.clientCmdBurst ?? 15)),
  clientCmdPerSec: Math.max(0.5, Number(userLimits.clientCmdPerSec ?? 3)),
  clientMaxStrikes: Math.max(3, Number(userLimits.clientMaxStrikes ?? 10)),

  // Peer limits
  maxInboundPeers: Math.max(1, Number(userLimits.maxInboundPeers ?? config.maxInboundPeers ?? 50)),
  maxInboundPeersPerIp: Math.max(1, Number(userLimits.maxInboundPeersPerIp ?? 2)),
  peerFrameBurst: Math.max(5, Number(userLimits.peerFrameBurst ?? 30)),
  peerFramePerSec: Math.max(2, Number(userLimits.peerFramePerSec ?? 10)),
  peerIngestMsgBurst: Math.max(20, Number(userLimits.peerIngestMsgBurst ?? 300)),
  peerIngestMsgPerSec: Math.max(5, Number(userLimits.peerIngestMsgPerSec ?? 50)),
  peerMaxStrikes: Math.max(3, Number(userLimits.peerMaxStrikes ?? 10)),

  // Block, sync & memory caps
  maxMessagesPerBlock: Math.max(10, Number(userLimits.maxMessagesPerBlock ?? 200)),
  maxBlocksPerFrame: Math.max(1, Number(userLimits.maxBlocksPerFrame ?? 30)),
  maxAdvBlocks: Math.max(10, Number(userLimits.maxAdvBlocks ?? 60)),
  maxReconcileIds: Math.max(100, Number(userLimits.maxReconcileIds ?? 2000)),
  maxReqMsgs: Math.max(50, Number(userLimits.maxReqMsgs ?? 500)),
  maxRecentBlocks: Math.max(30, Number(userLimits.maxRecentBlocks ?? 200)),
  maxTrackedServers: Math.max(10, Number(userLimits.maxTrackedServers ?? 200)),
  maxRoomsPerOccupancy: Math.max(50, Number(userLimits.maxRoomsPerOccupancy ?? 500)),
  maxOccupancyCountPerRoom: Math.max(10, Number(userLimits.maxOccupancyCountPerRoom ?? 5000)),
  maxTotalRooms: Math.max(50, Number(userLimits.maxTotalRooms ?? 2000)),
  maxFutureSkewMs: Math.max(5_000, Number(userLimits.maxFutureSkewMs ?? 60_000)),
};

const MAX_ROOM_MESSAGES = 50;
const MAX_PAYLOAD_BYTES = 4096;
const BLOCK_RETENTION_MS = 30_000;
const OCCUPANCY_STALE_MS = 30_000;
const ROOM_HASH_RE = /^[a-f0-9]{64}$/;
const MSG_ID_RE = /^[a-f0-9-]{8,64}$/;

const WEB_CLIENT_PATH = path.join(__dirname, 'public', 'index.html');
const CLI_CLIENT_PATH = path.join(__dirname, 'public', 'cli.mjs');

// ---------------------------------------------------------------------------
// In-Memory State
// ---------------------------------------------------------------------------
/** @type {Map<string, Array<{id:string, roomHash:string, ts:number, ttlMs:number, payload:string}>>} */
const roomMessages = new Map();

/** @type {Map<string, {id:string, roomHash:string, ts:number, ttlMs:number, payload:string}>} */
const messagesById = new Map();

/** @type {Map<string, Set<WebSocket>>} */
const roomSubscribers = new Map();

/** @type {Array<{id:string, roomHash:string, ts:number, ttlMs:number, payload:string}>} */
let pendingBlockMessages = [];

/** @type {Map<string, {hash:string, ts:number, messages:Array<any>}>} */
const recentBlocks = new Map();

/** @type {Map<string, {originTs:number, receivedAt:number, url:string, rooms:Record<string, number>}>} */
const remoteOccupancy = new Map();

/** @type {Map<string, {users:number, servers:number}>} */
const lastBroadcastStats = new Map();

/** Per-IP active connection counters */
const clientIpCounts = new Map();
const inboundPeerIpCounts = new Map();

/** Outgoing configured peer state keyed by peerUrl */
const outgoingPeers = new Map();
/** All active sync sockets (incoming + outgoing) */
const activeSyncSockets = new Set();
/** Track directly connected remote serverIds */
const connectedPeerIds = new Map(); // serverId -> { url, direction, sockets: Set<WebSocket> }

// ---------------------------------------------------------------------------
// Rate Limiting & Helpers
// ---------------------------------------------------------------------------
function createBucket(capacity, refillPerSec) {
  return { tokens: capacity, capacity, refillPerSec, last: Date.now() };
}

function takeTokens(bucket, cost = 1, now = Date.now()) {
  const elapsed = Math.max(0, (now - bucket.last) / 1000);
  bucket.tokens = Math.min(bucket.capacity, bucket.tokens + elapsed * bucket.refillPerSec);
  bucket.last = now;
  if (bucket.tokens >= cost) {
    bucket.tokens -= cost;
    return true;
  }
  return false;
}

function getClientIp(req) {
  let ip = req.socket?.remoteAddress || 'unknown';
  if (TRUST_PROXY) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      ip = xff.split(',')[0].trim();
    }
  }
  return ip.replace(/^::ffff:/, '');
}

function incrementIpCount(map, ip) {
  const next = (map.get(ip) || 0) + 1;
  map.set(ip, next);
  return next;
}

function decrementIpCount(map, ip) {
  if (!ip) return;
  const cur = map.get(ip) || 0;
  if (cur <= 1) map.delete(ip);
  else map.set(ip, cur - 1);
}

function addClientStrike(ws, reason) {
  ws.strikes = (ws.strikes || 0) + 1;
  if (ws.strikes >= LIMITS.clientMaxStrikes) {
    sendJson(ws, { type: 'error', message: 'Disconnected: repeated rate limit violations.' });
    ws.close(1008, 'Rate limit exceeded');
    return true;
  }
  sendJson(ws, { type: 'error', message: reason });
  return false;
}

function addPeerStrike(ws, reason) {
  ws.strikes = (ws.strikes || 0) + 1;
  const label = ws.remoteServerId || ws.remoteIp || 'unknown';
  if (ws.strikes >= LIMITS.peerMaxStrikes) {
    console.warn(`[sync] Closing abusive peer ${label} (${reason})`);
    ws.close(1008, 'Sync abuse limit exceeded');
    return true;
  }
  if (ws.strikes === 1 || ws.strikes % 3 === 0) {
    console.warn(`[sync] Peer ${label} strike ${ws.strikes}/${LIMITS.peerMaxStrikes}: ${reason}`);
  }
  return false;
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sanitizePublicUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.length > 256) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return trimmed;
  } catch {
    return '';
  }
}

function hashBlockMessages(messages) {
  const canonical = messages
    .map((m) => `${m.id}|${m.roomHash}|${m.ts}|${m.ttlMs}|${m.payload}`)
    .sort()
    .join('\n');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function sendJson(ws, obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function isExpired(msg, now = Date.now()) {
  return msg.ts + msg.ttlMs <= now;
}

function clampTtlMs(ttlHours) {
  const num = Number(ttlHours);
  const hours = Number.isFinite(num) && num > 0 ? Math.min(num, MAX_TTL_HOURS) : 1;
  return Math.max(60_000, Math.round(hours * 3600 * 1000));
}

function toPeerWsUrl(httpUrl) {
  const u = new URL(httpUrl);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/sync';
  u.search = '';
  return u.toString();
}

// ---------------------------------------------------------------------------
// Room Storage, Expiration, Culling & LRU Memory Bounds
// ---------------------------------------------------------------------------
function evictOldestRoomIfNeeded() {
  while (roomMessages.size >= LIMITS.maxTotalRooms) {
    // Prefer evicting an unsubscribed idle room first; fall back to oldest room
    let victimKey = null;
    for (const rh of roomMessages.keys()) {
      if (!roomSubscribers.has(rh)) {
        victimKey = rh;
        break;
      }
    }
    if (!victimKey) {
      victimKey = roomMessages.keys().next().value;
    }
    if (!victimKey) break;
    const evicted = roomMessages.get(victimKey) || [];
    for (const m of evicted) {
      messagesById.delete(m.id);
    }
    roomMessages.delete(victimKey);
  }
}

function storeRecentBlock(hash, ts, messages) {
  if (recentBlocks.has(hash)) return;
  while (recentBlocks.size >= LIMITS.maxRecentBlocks) {
    const oldestHash = recentBlocks.keys().next().value;
    if (!oldestHash) break;
    recentBlocks.delete(oldestHash);
  }
  recentBlocks.set(hash, { hash, ts, messages });
}

function pruneRoom(roomHash, now = Date.now()) {
  const list = roomMessages.get(roomHash);
  if (!list) return;
  let changed = false;
  const kept = [];
  for (const msg of list) {
    if (isExpired(msg, now)) {
      messagesById.delete(msg.id);
      changed = true;
    } else {
      kept.push(msg);
    }
  }
  while (kept.length > MAX_ROOM_MESSAGES) {
    const removed = kept.shift();
    messagesById.delete(removed.id);
    changed = true;
  }
  if (kept.length === 0) {
    roomMessages.delete(roomHash);
  } else if (changed) {
    roomMessages.set(roomHash, kept);
  }
}

function pruneAllRooms() {
  const now = Date.now();
  for (const roomHash of Array.from(roomMessages.keys())) {
    pruneRoom(roomHash, now);
  }
}

function validateMessageRecord(msg, now = Date.now()) {
  if (!msg || typeof msg !== 'object') return false;
  if (typeof msg.id !== 'string' || !MSG_ID_RE.test(msg.id)) return false;
  if (typeof msg.roomHash !== 'string' || !ROOM_HASH_RE.test(msg.roomHash)) return false;
  if (typeof msg.ts !== 'number' || !Number.isFinite(msg.ts)) return false;
  // Prevent rogue peers from stamping far-future timestamps to pin messages at top of 50-msg window
  if (msg.ts > now + LIMITS.maxFutureSkewMs) return false;
  if (typeof msg.ttlMs !== 'number' || !Number.isFinite(msg.ttlMs) || msg.ttlMs <= 0) return false;
  if (msg.ttlMs > MAX_TTL_HOURS * 3600 * 1000) return false;
  if (typeof msg.payload !== 'string' || msg.payload.length === 0) return false;
  if (Buffer.byteLength(msg.payload, 'utf8') > MAX_PAYLOAD_BYTES) return false;
  if (isExpired(msg, now)) return false;
  return true;
}

function storeMessage(msg) {
  if (!validateMessageRecord(msg)) return false;
  if (messagesById.has(msg.id)) return false;

  const isNewRoom = !roomMessages.has(msg.roomHash);
  if (isNewRoom) {
    evictOldestRoomIfNeeded();
  }

  const list = roomMessages.get(msg.roomHash) || [];
  list.push(msg);
  list.sort((a, b) => (a.ts - b.ts) || a.id.localeCompare(b.id));

  let droppedSelf = false;
  while (list.length > MAX_ROOM_MESSAGES) {
    const oldest = list.shift();
    if (oldest.id === msg.id) {
      droppedSelf = true;
    } else {
      messagesById.delete(oldest.id);
    }
  }

  // Refresh LRU order in roomMessages
  roomMessages.delete(msg.roomHash);
  roomMessages.set(msg.roomHash, list);

  if (droppedSelf) return false;

  messagesById.set(msg.id, msg);
  return true;
}

function broadcastToRoom(roomHash, packet) {
  const subs = roomSubscribers.get(roomHash);
  if (!subs || subs.size === 0) return;
  const raw = JSON.stringify(packet);
  for (const client of subs) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(raw);
    }
  }
}

// ---------------------------------------------------------------------------
// Occupancy & Room Stats
// ---------------------------------------------------------------------------
function getLocalRoomCounts() {
  const rooms = {};
  let added = 0;
  for (const [roomHash, subs] of roomSubscribers.entries()) {
    if (subs.size > 0) {
      rooms[roomHash] = subs.size;
      if (++added >= LIMITS.maxRoomsPerOccupancy) break;
    }
  }
  return rooms;
}

function computeRoomStats(roomHash, now = Date.now()) {
  const localCount = roomSubscribers.get(roomHash)?.size || 0;
  let users = localCount;
  let servers = localCount > 0 ? 1 : 0;

  for (const [sid, rec] of remoteOccupancy.entries()) {
    if (sid === SERVER_ID) continue;
    if (now - rec.receivedAt > OCCUPANCY_STALE_MS) continue;
    const c = Number(rec.rooms?.[roomHash] || 0);
    if (c > 0) {
      users += c;
      servers += 1;
    }
  }
  return { users, servers };
}

function broadcastRoomStats(roomHash, force = false) {
  const subs = roomSubscribers.get(roomHash);
  if (!subs || subs.size === 0) {
    lastBroadcastStats.delete(roomHash);
    return;
  }
  const stats = computeRoomStats(roomHash);
  const prev = lastBroadcastStats.get(roomHash);
  if (!force && prev && prev.users === stats.users && prev.servers === stats.servers) {
    return;
  }
  lastBroadcastStats.set(roomHash, stats);
  broadcastToRoom(roomHash, {
    type: 'room_stats',
    roomHash,
    users: stats.users,
    servers: stats.servers,
  });
}

function refreshAllSubscribedRoomStats() {
  for (const roomHash of roomSubscribers.keys()) {
    broadcastRoomStats(roomHash, false);
  }
}

// ---------------------------------------------------------------------------
// Client Subscriptions
// ---------------------------------------------------------------------------
function unsubscribeClient(ws) {
  const oldRoom = ws.roomHash;
  if (!oldRoom) return;
  const subs = roomSubscribers.get(oldRoom);
  if (subs) {
    subs.delete(ws);
    if (subs.size === 0) {
      roomSubscribers.delete(oldRoom);
      lastBroadcastStats.delete(oldRoom);
    } else {
      broadcastRoomStats(oldRoom, false);
    }
  }
  ws.roomHash = null;
}

function cleanupClient(ws) {
  unsubscribeClient(ws);
  if (ws._ipCounted) {
    ws._ipCounted = false;
    decrementIpCount(clientIpCounts, ws.clientIp);
  }
}

function subscribeClient(ws, roomHash) {
  if (!ROOM_HASH_RE.test(roomHash)) {
    sendJson(ws, { type: 'error', message: 'Invalid room hash.' });
    return;
  }
  if (ws.roomHash === roomHash) {
    broadcastRoomStats(roomHash, true);
    return;
  }
  unsubscribeClient(ws);

  ws.roomHash = roomHash;
  let subs = roomSubscribers.get(roomHash);
  if (!subs) {
    subs = new Set();
    roomSubscribers.set(roomHash, subs);
  }
  subs.add(ws);

  pruneRoom(roomHash);
  const history = roomMessages.get(roomHash) || [];
  const stats = computeRoomStats(roomHash);

  sendJson(ws, {
    type: 'room_joined',
    roomHash,
    users: stats.users,
    servers: stats.servers,
    messages: history,
  });

  broadcastRoomStats(roomHash, false);
}

function getServerListPayload() {
  const now = Date.now();
  const peers = [];
  const seenServerIds = new Set([SERVER_ID]);
  const seenUrls = new Set(SELF_URL ? [SELF_URL] : []);

  for (const url of PEER_URLS) {
    const out = outgoingPeers.get(url);
    let online = !!(out && out.ws && out.ws.readyState === WebSocket.OPEN);
    let peerServerId = out?.remoteServerId || null;
    let status = online ? 'online (outbound)' : 'offline';

    if (!online) {
      for (const [sid, info] of connectedPeerIds.entries()) {
        if (info.sockets.size > 0 && (info.url === url || (peerServerId && sid === peerServerId))) {
          online = true;
          peerServerId = sid;
          status = 'online (inbound)';
          break;
        }
      }
    }

    if (peerServerId) seenServerIds.add(peerServerId);
    seenUrls.add(url);
    peers.push({ url, serverId: peerServerId, status });
  }

  for (const [sid, info] of connectedPeerIds.entries()) {
    if (seenServerIds.has(sid) || info.sockets.size === 0) continue;
    seenServerIds.add(sid);
    if (info.url) seenUrls.add(info.url);
    peers.push({
      url: info.url || '(private/NAT node)',
      serverId: sid,
      status: 'online (inbound)',
    });
  }

  for (const [sid, rec] of remoteOccupancy.entries()) {
    if (seenServerIds.has(sid)) continue;
    if (now - rec.receivedAt > OCCUPANCY_STALE_MS) continue;
    if (rec.url && seenUrls.has(rec.url)) continue;
    seenServerIds.add(sid);
    if (rec.url) seenUrls.add(rec.url);
    peers.push({
      url: rec.url || '(private/NAT node)',
      serverId: sid,
      status: 'online (mesh)',
    });
  }

  return {
    type: 'servers',
    self: {
      serverId: SERVER_ID,
      url: SELF_URL || `http://localhost:${PORT}`,
      status: 'online',
      maxTtlHours: MAX_TTL_HOURS,
    },
    peers,
  };
}

// ---------------------------------------------------------------------------
// Server-to-Server Sync Protocol (Rate-Limited & Bounded)
// ---------------------------------------------------------------------------
function initPeerRateLimiters(ws) {
  ws.frameBucket = createBucket(LIMITS.peerFrameBurst, LIMITS.peerFramePerSec);
  ws.ingestBucket = createBucket(LIMITS.peerIngestMsgBurst, LIMITS.peerIngestMsgPerSec);
  ws.strikes = 0;
}

function registerPeerSocket(ws, remoteServerId, remoteUrl, direction) {
  ws.remoteServerId = remoteServerId || null;
  ws.remoteUrl = sanitizePublicUrl(remoteUrl) || ws.peerTargetUrl || '';
  ws.syncDirection = direction || ws.syncDirection || 'inbound';
  ws.isAlive = true;
  if (!ws.frameBucket) initPeerRateLimiters(ws);
  activeSyncSockets.add(ws);

  if (remoteServerId) {
    let entry = connectedPeerIds.get(remoteServerId);
    if (!entry) {
      entry = { url: ws.remoteUrl, direction: ws.syncDirection, sockets: new Set() };
      connectedPeerIds.set(remoteServerId, entry);
    }
    if (ws.remoteUrl) entry.url = ws.remoteUrl;
    entry.sockets.add(ws);
  }
}

function unregisterPeerSocket(ws) {
  activeSyncSockets.delete(ws);
  if (ws.remoteServerId) {
    const entry = connectedPeerIds.get(ws.remoteServerId);
    if (entry) {
      entry.sockets.delete(ws);
      if (entry.sockets.size === 0) {
        connectedPeerIds.delete(ws.remoteServerId);
      }
    }
  }
  if (ws._peerIpCounted) {
    ws._peerIpCounted = false;
    decrementIpCount(inboundPeerIpCounts, ws.remoteIp);
  }
}

function sendReconcileIds(ws) {
  pruneAllRooms();
  const ids = Array.from(messagesById.keys()).slice(-LIMITS.maxReconcileIds);
  sendJson(ws, {
    type: 'sync_reconcile_ids',
    from: SERVER_ID,
    ids,
  });
}

function getDeduplicatedSyncSockets() {
  const chosen = [];
  const seenIds = new Set();
  for (const ws of activeSyncSockets) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (ws.remoteServerId) {
      if (seenIds.has(ws.remoteServerId)) continue;
      seenIds.add(ws.remoteServerId);
    }
    chosen.push(ws);
  }
  return chosen;
}

function handleSyncMessage(ws, raw) {
  const now = Date.now();
  ws.isAlive = true;

  if (!takeTokens(ws.frameBucket, 1, now)) {
    addPeerStrike(ws, 'sync frame rate limit exceeded');
    return;
  }

  let msg;
  try {
    msg = JSON.parse(raw.toString('utf8'));
  } catch {
    addPeerStrike(ws, 'malformed sync JSON');
    return;
  }
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'sync_hello') {
    if (typeof msg.serverId === 'string' && msg.serverId.length > 0 && msg.serverId.length <= 64 && msg.serverId !== SERVER_ID) {
      const advertisedUrl = sanitizePublicUrl(msg.selfUrl) || ws.peerTargetUrl || ws.remoteUrl || '';
      const wasCounted = ws._peerIpCounted;
      ws._peerIpCounted = false; // preserve IP count across re-registration
      unregisterPeerSocket(ws);
      ws._peerIpCounted = wasCounted;
      registerPeerSocket(ws, msg.serverId, advertisedUrl, ws.syncDirection);
      sendReconcileIds(ws);
    }
    return;
  }

  if (msg.type === 'sync_adv') {
    if (msg.occupancy && typeof msg.occupancy === 'object' && !Array.isArray(msg.occupancy)) {
      const entries = Object.entries(msg.occupancy);
      if (entries.length > LIMITS.maxTrackedServers) {
        addPeerStrike(ws, `occupancy map exceeded ${LIMITS.maxTrackedServers} servers`);
      }

      let occupancyChanged = false;
      for (const [sid, rec] of entries.slice(0, LIMITS.maxTrackedServers)) {
        if (!sid || sid.length > 64 || sid === SERVER_ID || !rec || typeof rec.ts !== 'number' || !Number.isFinite(rec.ts)) continue;

        const existing = remoteOccupancy.get(sid);
        if (!existing && remoteOccupancy.size >= LIMITS.maxTrackedServers && !connectedPeerIds.has(sid)) {
          continue; // Refuse new unknown transitive servers when table is full
        }
        if (existing && rec.ts <= existing.originTs) continue;

        const cleanRooms = {};
        if (rec.rooms && typeof rec.rooms === 'object' && !Array.isArray(rec.rooms)) {
          let roomCount = 0;
          for (const [rh, count] of Object.entries(rec.rooms)) {
            if (roomCount >= LIMITS.maxRoomsPerOccupancy) break;
            const n = Number(count);
            if (ROOM_HASH_RE.test(rh) && Number.isInteger(n) && n > 0) {
              cleanRooms[rh] = Math.min(n, LIMITS.maxOccupancyCountPerRoom);
              roomCount++;
            }
          }
        }
        const cleanUrl = sanitizePublicUrl(rec.url) || existing?.url || '';
        remoteOccupancy.set(sid, {
          originTs: rec.ts,
          receivedAt: now,
          url: cleanUrl,
          rooms: cleanRooms,
        });
        occupancyChanged = true;
      }
      if (occupancyChanged) {
        refreshAllSubscribedRoomStats();
      }
    }

    if (Array.isArray(msg.blocks) && msg.blocks.length > 0) {
      if (msg.blocks.length > LIMITS.maxAdvBlocks) {
        addPeerStrike(ws, `advertised ${msg.blocks.length} blocks (max ${LIMITS.maxAdvBlocks})`);
      }
      const missing = [];
      for (const hash of msg.blocks.slice(0, LIMITS.maxAdvBlocks)) {
        if (typeof hash === 'string' && ROOM_HASH_RE.test(hash) && !recentBlocks.has(hash)) {
          missing.push(hash);
          if (missing.length >= LIMITS.maxBlocksPerFrame) break;
        }
      }
      if (missing.length > 0) {
        sendJson(ws, { type: 'sync_req_blocks', hashes: missing });
      }
    }
    return;
  }

  if (msg.type === 'sync_req_blocks' && Array.isArray(msg.hashes)) {
    if (msg.hashes.length > LIMITS.maxBlocksPerFrame) {
      addPeerStrike(ws, `requested ${msg.hashes.length} blocks (max ${LIMITS.maxBlocksPerFrame})`);
    }
    const found = [];
    for (const hash of msg.hashes.slice(0, LIMITS.maxBlocksPerFrame)) {
      const block = recentBlocks.get(hash);
      if (block && now - block.ts <= BLOCK_RETENTION_MS) {
        found.push(block);
      }
    }
    if (found.length > 0) {
      sendJson(ws, { type: 'sync_blocks', blocks: found });
    }
    return;
  }

  if (msg.type === 'sync_blocks' && Array.isArray(msg.blocks)) {
    if (msg.blocks.length > LIMITS.maxBlocksPerFrame) {
      addPeerStrike(ws, `sent ${msg.blocks.length} blocks in one frame (max ${LIMITS.maxBlocksPerFrame})`);
      return;
    }

    for (const block of msg.blocks) {
      if (!block || typeof block.hash !== 'string' || !Array.isArray(block.messages)) continue;
      if (block.messages.length === 0 || block.messages.length > LIMITS.maxMessagesPerBlock) {
        addPeerStrike(ws, `invalid block size ${block.messages.length} (max ${LIMITS.maxMessagesPerBlock})`);
        continue;
      }
      if (recentBlocks.has(block.hash)) continue;

      if (!takeTokens(ws.ingestBucket, block.messages.length, now)) {
        addPeerStrike(ws, 'peer message ingest rate limit exceeded');
        return;
      }

      const computedHash = hashBlockMessages(block.messages);
      if (computedHash !== block.hash) {
        addPeerStrike(ws, 'block hash mismatch');
        continue;
      }

      // Only relay blocks whose messages are all structurally valid
      const validMsgs = block.messages.filter((m) => validateMessageRecord(m, now));
      if (validMsgs.length === 0) continue;

      storeRecentBlock(block.hash, now, block.messages);

      for (const m of validMsgs) {
        if (storeMessage(m)) {
          broadcastToRoom(m.roomHash, { type: 'message', message: m });
        }
      }
    }
    return;
  }

  // Reconnect state reconciliation (>30s outage recovery using active 50-msg room stores)
  if (msg.type === 'sync_reconcile_ids' && Array.isArray(msg.ids)) {
    if (msg.ids.length > LIMITS.maxReconcileIds) {
      addPeerStrike(ws, `reconcile IDs exceeded ${LIMITS.maxReconcileIds}`);
    }
    const missing = [];
    for (const id of msg.ids.slice(0, LIMITS.maxReconcileIds)) {
      if (typeof id === 'string' && MSG_ID_RE.test(id) && !messagesById.has(id)) {
        missing.push(id);
        if (missing.length >= LIMITS.maxReqMsgs) break;
      }
    }
    if (missing.length > 0) {
      sendJson(ws, { type: 'sync_req_msgs', ids: missing });
    }
    return;
  }

  if (msg.type === 'sync_req_msgs' && Array.isArray(msg.ids)) {
    if (msg.ids.length > LIMITS.maxReqMsgs) {
      addPeerStrike(ws, `requested ${msg.ids.length} reconcile msgs (max ${LIMITS.maxReqMsgs})`);
    }
    const found = [];
    for (const id of msg.ids.slice(0, LIMITS.maxReqMsgs)) {
      const m = messagesById.get(id);
      if (m && !isExpired(m, now)) {
        found.push(m);
      }
    }
    if (found.length > 0) {
      sendJson(ws, { type: 'sync_msgs', messages: found });
    }
    return;
  }

  if (msg.type === 'sync_msgs' && Array.isArray(msg.messages)) {
    if (msg.messages.length > LIMITS.maxReqMsgs) {
      addPeerStrike(ws, `sent ${msg.messages.length} reconcile msgs (max ${LIMITS.maxReqMsgs})`);
      return;
    }
    if (!takeTokens(ws.ingestBucket, msg.messages.length, now)) {
      addPeerStrike(ws, 'peer reconcile ingest rate limit exceeded');
      return;
    }

    let addedAny = false;
    for (const m of msg.messages) {
      if (storeMessage(m)) {
        addedAny = true;
        broadcastToRoom(m.roomHash, { type: 'message', message: m });
      }
    }
    if (addedAny) {
      for (const peerWs of getDeduplicatedSyncSockets()) {
        if (peerWs !== ws) {
          sendReconcileIds(peerWs);
        }
      }
    }
  }
}

function connectToPeer(peerUrl) {
  const state = outgoingPeers.get(peerUrl) || {
    url: peerUrl,
    ws: null,
    retryDelay: 1000,
    remoteServerId: null,
    timer: null,
  };
  outgoingPeers.set(peerUrl, state);

  let wsUrl;
  try {
    wsUrl = toPeerWsUrl(peerUrl);
  } catch (err) {
    console.error(`[sync] Invalid peer URL "${peerUrl}":`, err.message);
    return;
  }

  const headers = {
    'x-server-id': SERVER_ID,
    'x-server-url': SELF_URL,
  };
  if (SYNC_TOKEN) {
    headers['x-sync-token'] = SYNC_TOKEN;
  }

  const ws = new WebSocket(wsUrl, {
    headers,
    maxPayload: 2 * 1024 * 1024,
  });

  ws.peerTargetUrl = peerUrl;
  ws.syncDirection = 'outbound';
  ws.isAlive = true;
  initPeerRateLimiters(ws);
  state.ws = ws;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('open', () => {
    state.retryDelay = 1000;
    console.log(`[sync] Connected outbound to peer ${peerUrl}`);
    registerPeerSocket(ws, state.remoteServerId, peerUrl, 'outbound');
    sendJson(ws, { type: 'sync_hello', serverId: SERVER_ID, selfUrl: SELF_URL });
    sendReconcileIds(ws);
  });

  ws.on('message', (data) => {
    try {
      const peek = JSON.parse(data.toString('utf8'));
      if (peek && peek.type === 'sync_hello' && peek.serverId) {
        state.remoteServerId = peek.serverId;
      }
    } catch {}
    handleSyncMessage(ws, data);
  });

  ws.on('close', (code, reason) => {
    unregisterPeerSocket(ws);
    if (state.ws === ws) state.ws = null;
    const why = reason?.toString() || `code ${code}`;
    console.log(`[sync] Outbound peer ${peerUrl} closed (${why}); retrying in ${Math.round(state.retryDelay / 1000)}s`);
    clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.retryDelay = Math.min(state.retryDelay * 1.5, 5000);
      connectToPeer(peerUrl);
    }, state.retryDelay);
  });

  ws.on('error', (err) => {
    console.error(`[sync] Outbound peer ${peerUrl} error: ${err.message}`);
  });
}

// 1-second sync heartbeat: chunk pending messages into bounded blocks, age off >30s data, advertise
setInterval(() => {
  const now = Date.now();

  if (pendingBlockMessages.length > 0) {
    const batchAll = pendingBlockMessages;
    pendingBlockMessages = [];
    for (let i = 0; i < batchAll.length; i += LIMITS.maxMessagesPerBlock) {
      const chunk = batchAll.slice(i, i + LIMITS.maxMessagesPerBlock);
      const hash = hashBlockMessages(chunk);
      storeRecentBlock(hash, now, chunk);
    }
  }

  for (const [hash, block] of recentBlocks.entries()) {
    if (now - block.ts > BLOCK_RETENTION_MS) {
      recentBlocks.delete(hash);
    }
  }

  let staleRemoved = false;
  for (const [sid, rec] of remoteOccupancy.entries()) {
    if (now - rec.receivedAt > OCCUPANCY_STALE_MS) {
      remoteOccupancy.delete(sid);
      staleRemoved = true;
    }
  }
  if (staleRemoved) {
    refreshAllSubscribedRoomStats();
  }

  const sockets = getDeduplicatedSyncSockets();
  if (sockets.length === 0) return;

  const occupancyPayload = {
    [SERVER_ID]: {
      ts: now,
      url: SELF_URL,
      rooms: getLocalRoomCounts(),
    },
  };
  let addedServers = 1;
  for (const [sid, rec] of remoteOccupancy.entries()) {
    if (addedServers >= LIMITS.maxTrackedServers) break;
    if (now - rec.receivedAt <= OCCUPANCY_STALE_MS) {
      occupancyPayload[sid] = {
        ts: rec.originTs,
        url: rec.url,
        rooms: rec.rooms,
      };
      addedServers++;
    }
  }

  const adv = JSON.stringify({
    type: 'sync_adv',
    from: SERVER_ID,
    blocks: Array.from(recentBlocks.keys()).slice(-LIMITS.maxAdvBlocks),
    occupancy: occupancyPayload,
  });

  for (const peerWs of sockets) {
    peerWs.send(adv);
  }
}, 1000);

// Sync peer keepalive pings
setInterval(() => {
  for (const ws of Array.from(activeSyncSockets)) {
    if (!ws.isAlive) {
      unregisterPeerSocket(ws);
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 15_000);

// Periodic TTL cleanup
setInterval(pruneAllRooms, 10_000);

// ---------------------------------------------------------------------------
// HTTP & WebSocket Server
// ---------------------------------------------------------------------------
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
    fs.readFile(WEB_CLIENT_PATH, (err, data) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Web client not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    });
    return;
  }

  if (req.method === 'GET' && (urlPath === '/cli' || urlPath === '/cli.mjs')) {
    fs.readFile(CLI_CLIENT_PATH, (err, data) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('CLI client not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Disposition': 'inline; filename="cli.mjs"',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
});

const clientWss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
const syncWss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const urlPath = (req.url || '/').split('?')[0];
  const ip = getClientIp(req);

  if (urlPath === '/sync') {
    if (SYNC_TOKEN && !safeEqual(req.headers['x-sync-token'], SYNC_TOKEN)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    if (syncWss.clients.size >= LIMITS.maxInboundPeers) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      socket.destroy();
      return;
    }
    if ((inboundPeerIpCounts.get(ip) || 0) >= LIMITS.maxInboundPeersPerIp) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }
    syncWss.handleUpgrade(req, socket, head, (ws) => {
      ws.remoteIp = ip;
      ws._peerIpCounted = true;
      incrementIpCount(inboundPeerIpCounts, ip);
      syncWss.emit('connection', ws, req);
    });
    return;
  }

  if (urlPath === '/ws' || urlPath === '/') {
    if (clientWss.clients.size >= LIMITS.maxClientsTotal) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      socket.destroy();
      return;
    }
    if ((clientIpCounts.get(ip) || 0) >= LIMITS.maxClientsPerIp) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }
    clientWss.handleUpgrade(req, socket, head, (ws) => {
      ws.clientIp = ip;
      ws._ipCounted = true;
      incrementIpCount(clientIpCounts, ip);
      clientWss.emit('connection', ws, req);
    });
    return;
  }

  socket.destroy();
});

syncWss.on('connection', (ws, req) => {
  const remoteServerId = String(req.headers['x-server-id'] || '').slice(0, 64);
  const remoteUrl = sanitizePublicUrl(req.headers['x-server-url'] || '');
  if (remoteServerId && remoteServerId === SERVER_ID) {
    unregisterPeerSocket(ws);
    ws.close(1008, 'Self connection rejected');
    return;
  }

  ws.syncDirection = 'inbound';
  ws.isAlive = true;
  initPeerRateLimiters(ws);
  console.log(`[sync] Inbound peer connected: ${remoteServerId || 'unknown'} (${remoteUrl || 'private/NAT'}) [${ws.remoteIp}]`);
  registerPeerSocket(ws, remoteServerId || null, remoteUrl, 'inbound');
  sendJson(ws, { type: 'sync_hello', serverId: SERVER_ID, selfUrl: SELF_URL });
  sendReconcileIds(ws);

  ws.on('pong', () => {
    ws.isAlive = true;
  });
  ws.on('message', (data) => handleSyncMessage(ws, data));
  ws.on('close', () => {
    console.log(`[sync] Inbound peer disconnected: ${ws.remoteServerId || 'unknown'}`);
    unregisterPeerSocket(ws);
  });
  ws.on('error', () => unregisterPeerSocket(ws));
});

clientWss.on('connection', (ws) => {
  ws.roomHash = null;
  ws.isAlive = true;
  ws.msgBucket = createBucket(LIMITS.clientMsgBurst, LIMITS.clientMsgPerSec);
  ws.cmdBucket = createBucket(LIMITS.clientCmdBurst, LIMITS.clientCmdPerSec);
  ws.strikes = 0;

  sendJson(ws, {
    type: 'welcome',
    serverId: SERVER_ID,
    selfUrl: SELF_URL || `http://localhost:${PORT}`,
    maxTtlHours: MAX_TTL_HOURS,
    maxPayloadBytes: MAX_PAYLOAD_BYTES,
  });

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    const now = Date.now();
    ws.isAlive = true;

    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      addClientStrike(ws, 'Malformed JSON.');
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'send') {
      if (!takeTokens(ws.msgBucket, 1, now)) {
        addClientStrike(ws, 'Rate limit exceeded. Please wait before sending more messages.');
        return;
      }
      if (!ws.roomHash) {
        sendJson(ws, { type: 'error', message: 'Not subscribed to a room.' });
        return;
      }
      if (typeof msg.payload !== 'string' || !msg.payload.length) {
        sendJson(ws, { type: 'error', message: 'Empty payload.' });
        return;
      }
      if (Buffer.byteLength(msg.payload, 'utf8') > MAX_PAYLOAD_BYTES) {
        addClientStrike(ws, `Message exceeds ${MAX_PAYLOAD_BYTES}-byte server payload limit.`);
        return;
      }

      const record = {
        id: crypto.randomUUID(),
        roomHash: ws.roomHash,
        ts: now,
        ttlMs: clampTtlMs(msg.ttlHours),
        payload: msg.payload,
      };

      if (storeMessage(record)) {
        pendingBlockMessages.push(record);
        broadcastToRoom(ws.roomHash, { type: 'message', message: record });
      }
      return;
    }

    if (!takeTokens(ws.cmdBucket, 1, now)) {
      addClientStrike(ws, 'Command rate limit exceeded. Slow down.');
      return;
    }

    if (msg.type === 'subscribe') {
      subscribeClient(ws, String(msg.roomHash || '').toLowerCase());
      return;
    }

    if (msg.type === 'unsubscribe') {
      unsubscribeClient(ws);
      return;
    }

    if (msg.type === 'get_servers') {
      sendJson(ws, getServerListPayload());
    }
  });

  ws.on('close', () => cleanupClient(ws));
  ws.on('error', () => cleanupClient(ws));
});

// Client keepalive pings
setInterval(() => {
  for (const ws of clientWss.clients) {
    if (!ws.isAlive) {
      cleanupClient(ws);
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000);

function shutdown() {
  const emptyAdv = JSON.stringify({
    type: 'sync_adv',
    from: SERVER_ID,
    blocks: [],
    occupancy: { [SERVER_ID]: { ts: Date.now(), url: SELF_URL, rooms: {} } },
  });
  for (const peerWs of getDeduplicatedSyncSockets()) {
    peerWs.send(emptyAdv);
  }
  setTimeout(() => process.exit(0), 100);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, () => {
  const authMode = SYNC_TOKEN ? 'token-protected' : 'open peering';
  console.log(`[server] ${SERVER_ID} listening on ${SELF_URL || `port ${PORT}`} (${authMode})`);
  for (const peerUrl of PEER_URLS) {
    connectToPeer(peerUrl);
  }
});