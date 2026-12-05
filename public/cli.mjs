#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { webcrypto } from 'node:crypto';

const subtle = webcrypto.subtle;

// ---------------------------------------------------------------------------
// Constants & Defaults
// ---------------------------------------------------------------------------
const MAX_HANDLE_LEN = 24;
const MAX_KEYNAME_LEN = 24;
const MAX_MSG_CHARS = 2000;
const MAX_PAYLOAD_BYTES = 4096;
const PBKDF2_ITERATIONS = 100000;
const CONFIG_FILE = path.join(os.homedir(), '.cipherchat.json');

const DEFAULT_PALETTE = [
  '#ff6b6b', '#ff9f43', '#feca57', '#d4ff59',
  '#48dbfb', '#1dd1a1', '#54a0ff', '#9b72ff',
  '#ff9ff3', '#ff6b9d', '#00d2d3', '#7bed9f',
  '#70a1ff', '#eccc68', '#ffa502', '#c56cf0',
];

const DEFAULT_THEME = {
  'bg': '#000000',
  'text': '#ffffff',
  'borders': '#ffffff',
  'main-bg': '#000000',
  'main-text': '#ffffff',
  'status-bg': '#000000',
  'status-text': '#ffffff',
  'input-bg': '#000000',
  'input-text': '#ffffff',
  'muted-text': '#888888',
  'system-text': '#aaaaaa',
  'error-text': '#ff5555',
  'palette': [...DEFAULT_PALETTE],
};

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const THEME_KEYS = new Set([
  'bg', 'text', 'borders',
  'main-bg', 'main-text',
  'status-bg', 'status-text',
  'input-bg', 'input-text',
  'muted-text', 'system-text', 'error-text',
  'palette',
]);

// ---------------------------------------------------------------------------
// Persistence (~/.cipherchat.json — Theme & Time only)
// ---------------------------------------------------------------------------
function loadPrefs() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const themeRes = parsed.theme ? mergeTheme(DEFAULT_THEME, parsed.theme) : null;
    const theme = themeRes && themeRes.theme ? themeRes.theme : { ...DEFAULT_THEME, palette: [...DEFAULT_PALETTE] };
    const ts = parsed.timeSettings &&
      (parsed.timeSettings.mode === 'utc' || parsed.timeSettings.mode === 'local' || parsed.timeSettings.mode === 'offset') &&
      (parsed.timeSettings.fmt === '12h' || parsed.timeSettings.fmt === '24h')
      ? parsed.timeSettings
      : { mode: 'utc', offset: 0, fmt: '24h' };
    return { theme, timeSettings: ts };
  } catch {
    return {
      theme: { ...DEFAULT_THEME, palette: [...DEFAULT_PALETTE] },
      timeSettings: { mode: 'utc', offset: 0, fmt: '24h' },
    };
  }
}

function savePrefs() {
  try {
    fs.writeFileSync(
      CONFIG_FILE,
      JSON.stringify({ theme: state.theme, timeSettings: state.timeSettings }, null, 2),
      'utf8'
    );
  } catch {}
}

// ---------------------------------------------------------------------------
// Theme & ANSI Truecolor Helpers
// ---------------------------------------------------------------------------
function mergeTheme(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { error: 'Colour scheme must be a JSON object.' };
  }
  const keys = Object.keys(patch);
  if (keys.length === 0) return { error: 'Colour scheme JSON object cannot be empty.' };

  const next = { ...base, palette: [...base.palette] };
  let applied = 0;

  for (const k of keys) {
    if (!THEME_KEYS.has(k)) {
      return { error: `Unknown colour key "${k}". Use /colour full-template to see valid keys.` };
    }
    if (k === 'palette') {
      if (!Array.isArray(patch.palette) || patch.palette.length === 0) {
        return { error: '"palette" must be a non-empty array of hex colours.' };
      }
      for (const c of patch.palette) {
        if (typeof c !== 'string' || !HEX_RE.test(c)) {
          return { error: `Invalid hex colour "${c}" in palette.` };
        }
      }
      next.palette = [...patch.palette];
      applied++;
    } else {
      if (typeof patch[k] !== 'string' || !HEX_RE.test(patch[k])) {
        return { error: `Invalid hex colour for "${k}": "${patch[k]}".` };
      }
      next[k] = patch[k];
      applied++;
    }
  }
  if (applied === 0) return { error: 'No valid colour keys provided.' };

  if ('bg' in patch) {
    if (!('main-bg' in patch)) next['main-bg'] = patch.bg;
    if (!('status-bg' in patch)) next['status-bg'] = patch.bg;
    if (!('input-bg' in patch)) next['input-bg'] = patch.bg;
  }
  if ('text' in patch) {
    if (!('main-text' in patch)) next['main-text'] = patch.text;
    if (!('status-text' in patch)) next['status-text'] = patch.text;
    if (!('input-text' in patch)) next['input-text'] = patch.text;
  }
  return { theme: next };
}

function hexToRgb(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function fgHex(hex) {
  const [r, g, b] = hexToRgb(hex);
  return `\x1b[38;2;${r};${g};${b}m`;
}

function bgHex(hex) {
  const [r, g, b] = hexToRgb(hex);
  return `\x1b[48;2;${r};${g};${b}m`;
}

const RESET = '\x1b[0m';

// ---------------------------------------------------------------------------
// Application State
// ---------------------------------------------------------------------------
const prefs = loadPrefs();
const initialUrl = process.argv[2] || '';

const state = {
  serverUrl: initialUrl ? initialUrl.replace(/\/+$/, '') : null,
  ws: null,
  connected: false,
  reconnectTimer: null,
  serverMaxTtlHours: 168,

  roomName: null,
  roomHash: null,
  roomUsers: 0,
  roomServers: 0,

  handle: 'anon',
  ttlHours: 1,

  symKeyRaw: null,
  symAesKey: null,

  myKeys: new Map(),
  knownKeys: new Map(),
  activePeerKey: null,

  logEntries: [],
  seenMsgIds: new Set(),
  scrollOffset: 0, // 0 = pinned to bottom (most recent)

  inputBuf: '',
  cursorPos: 0,
  cmdHistory: [],
  cmdHistoryIdx: -1,

  colorSeed: Math.floor(Math.random() * 0xffffffff),
  theme: prefs.theme,
  timeSettings: prefs.timeSettings,
};

function handleColor(handle) {
  let hash = 2166136261 ^ state.colorSeed;
  for (let i = 0; i < handle.length; i++) {
    hash ^= handle.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const idx = (hash >>> 0) % state.theme.palette.length;
  return state.theme.palette[idx];
}

// ---------------------------------------------------------------------------
// Time Formatting
// ---------------------------------------------------------------------------
function formatTimestamp(ms) {
  const s = state.timeSettings;
  let h, m, sec;
  if (s.mode === 'local') {
    const d = new Date(ms);
    h = d.getHours();
    m = d.getMinutes();
    sec = d.getSeconds();
  } else {
    const shifted = new Date(ms + (s.mode === 'offset' ? s.offset * 3600000 : 0));
    h = shifted.getUTCHours();
    m = shifted.getUTCMinutes();
    sec = shifted.getUTCSeconds();
  }
  const pad = (n) => String(n).padStart(2, '0');
  if (s.fmt === '12h') {
    const suffix = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${pad(h12)}:${pad(m)}:${pad(sec)} ${suffix}`;
  }
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

// ---------------------------------------------------------------------------
// Cryptography (Identical to Web Client)
// ---------------------------------------------------------------------------
function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function bytesToB64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function b64ToBytes(b64) {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

async function sha256Hex(str) {
  const buf = await subtle.digest('SHA-256', new TextEncoder().encode(str));
  return bytesToHex(new Uint8Array(buf));
}

async function deriveSymmetricKey(keyString, roomHash) {
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey('raw', enc.encode(keyString), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: enc.encode('cipherchat-v1:' + roomHash),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptSymmetric(aesKey, obj) {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const pt = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, pt);
  return JSON.stringify({
    v: 1,
    m: 's',
    iv: bytesToB64(iv),
    c: bytesToB64(new Uint8Array(ct)),
  });
}

async function decryptSymmetric(aesKey, env) {
  const iv = b64ToBytes(env.iv);
  const ct = b64ToBytes(env.c);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct);
  return JSON.parse(new TextDecoder().decode(pt));
}

async function generateEcdhKeyPair() {
  const kp = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const rawPub = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
  const fpBuf = await subtle.digest('SHA-256', rawPub);
  return {
    publicKey: kp.publicKey,
    privateKey: kp.privateKey,
    pubB64: bytesToB64(rawPub),
    fp: bytesToHex(new Uint8Array(fpBuf)).slice(0, 8),
  };
}

async function importPeerPublicKey(pubB64) {
  const raw = b64ToBytes(pubB64);
  const publicKey = await subtle.importKey('raw', raw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const fpBuf = await subtle.digest('SHA-256', raw);
  return { publicKey, fp: bytesToHex(new Uint8Array(fpBuf)).slice(0, 8) };
}

async function deriveEcdhAesKey(privateKey, peerPubKey, roomHash) {
  const bits = await subtle.deriveBits({ name: 'ECDH', public: peerPubKey }, privateKey, 256);
  const hkdfKey = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const enc = new TextEncoder();
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode('cipherchat-ecdh-v1:' + roomHash),
      info: enc.encode('msg'),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptAsymmetric(recipientPubKey, roomHash, obj) {
  const eph = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const aesKey = await deriveEcdhAesKey(eph.privateKey, recipientPubKey, roomHash);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const pt = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, pt);
  const ephRaw = new Uint8Array(await subtle.exportKey('raw', eph.publicKey));
  return JSON.stringify({
    v: 1,
    m: 'a',
    e: bytesToB64(ephRaw),
    iv: bytesToB64(iv),
    c: bytesToB64(new Uint8Array(ct)),
  });
}

async function tryDecryptAsymmetric(roomHash, env) {
  if (state.myKeys.size === 0) return null;
  const ephPub = await subtle.importKey('raw', b64ToBytes(env.e), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const iv = b64ToBytes(env.iv);
  const ct = b64ToBytes(env.c);
  for (const [keyName, entry] of state.myKeys.entries()) {
    try {
      const aesKey = await deriveEcdhAesKey(entry.privateKey, ephPub, roomHash);
      const pt = await subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct);
      return { keyName, data: JSON.parse(new TextDecoder().decode(pt)) };
    } catch {}
  }
  return null;
}

// ---------------------------------------------------------------------------
// Message Decoding & Key Registration
// ---------------------------------------------------------------------------
async function registerReceivedKey(handle, keyName, pubB64) {
  const { publicKey, fp } = await importPeerPublicKey(pubB64);
  const primaryId = `${handle} ${keyName}`;
  const existing = state.knownKeys.get(primaryId);

  if (!existing) {
    state.knownKeys.set(primaryId, { handle, keyName, pubB64, publicKey, fp });
    return { handle, keyName, fp, status: 'added', useCmd: `/use-keys ${handle} ${keyName}` };
  }
  if (existing.pubB64 === pubB64) {
    return { handle, keyName, fp, status: 'same', useCmd: `/use-keys ${handle} ${keyName}` };
  }
  const aliasKeyName = `${keyName}#${fp}`;
  const aliasId = `${handle} ${aliasKeyName}`;
  if (!state.knownKeys.has(aliasId)) {
    state.knownKeys.set(aliasId, { handle, keyName: aliasKeyName, pubB64, publicKey, fp });
  }
  return {
    handle,
    keyName,
    fp,
    existingFp: existing.fp,
    status: 'collision',
    useCmd: `/use-keys ${handle} ${aliasKeyName}`,
  };
}

async function decodeWireMessage(rawMsg) {
  let env;
  try {
    env = JSON.parse(rawMsg.payload);
  } catch {
    return { ok: false };
  }
  if (!env || env.v !== 1) return { ok: false };

  if (env.m === 's') {
    if (!state.symAesKey) return { ok: false };
    try {
      const data = await decryptSymmetric(state.symAesKey, env);
      if (data && data.t === 'msg' && typeof data.h === 'string' && typeof data.m === 'string') {
        return { ok: true, type: 'msg', handle: data.h.slice(0, MAX_HANDLE_LEN), text: data.m, mode: 's' };
      }
      if (data && data.t === 'key' && typeof data.h === 'string' && typeof data.k === 'string' && typeof data.p === 'string') {
        const reg = await registerReceivedKey(data.h.slice(0, MAX_HANDLE_LEN), data.k.slice(0, MAX_KEYNAME_LEN), data.p);
        return { ok: true, type: 'key', ...reg };
      }
    } catch {}
    return { ok: false };
  }

  if (env.m === 'a') {
    try {
      const res = await tryDecryptAsymmetric(rawMsg.roomHash, env);
      if (res && res.data && res.data.t === 'msg' && typeof res.data.h === 'string' && typeof res.data.m === 'string') {
        return {
          ok: true,
          type: 'msg',
          handle: res.data.h.slice(0, MAX_HANDLE_LEN),
          text: res.data.m,
          mode: 'a',
          keyName: res.keyName,
        };
      }
    } catch {}
    return { ok: false };
  }
  return { ok: false };
}

async function redecodeAllMessages() {
  for (const entry of state.logEntries) {
    if (entry.kind === 'msg' && entry.rawMsg) {
      entry.decoded = await decodeWireMessage(entry.rawMsg);
    }
  }
  render();
}

// ---------------------------------------------------------------------------
// Terminal UI Rendering (3 Rounded Boxes)
// ---------------------------------------------------------------------------
function wrapStyledSegments(segments, width) {
  // segments: Array<{ text: string, color: string }>
  const lines = [];
  let curLine = [];
  let curLen = 0;

  const pushNewLine = () => {
    lines.push(curLine);
    curLine = [];
    curLen = 0;
  };

  for (const seg of segments) {
    const parts = seg.text.split('\n');
    for (let p = 0; p < parts.length; p++) {
      if (p > 0) pushNewLine();
      let str = parts[p];
      while (str.length > 0) {
        const avail = Math.max(1, width - curLen);
        if (str.length <= avail) {
          curLine.push({ text: str, color: seg.color });
          curLen += str.length;
          str = '';
        } else {
          let splitAt = str.lastIndexOf(' ', avail);
          if (splitAt <= 0) splitAt = avail;
          curLine.push({ text: str.slice(0, splitAt), color: seg.color });
          str = str.slice(splitAt).replace(/^ /, '');
          pushNewLine();
        }
      }
    }
  }
  lines.push(curLine);
  return lines;
}

function buildEntrySegments(entry) {
  const t = state.theme;
  const segs = [{ text: `[${formatTimestamp(entry.ts)}] `, color: t['muted-text'] }];

  if (entry.kind === 'sys') {
    segs.push({ text: entry.text, color: t['system-text'] });
    return segs;
  }
  if (entry.kind === 'err') {
    segs.push({ text: entry.text, color: t['error-text'] });
    return segs;
  }

  const d = entry.decoded;
  if (!d || !d.ok) {
    segs.push({ text: 'decryption failed', color: t['muted-text'] });
    return segs;
  }

  if (d.type === 'key') {
    segs.push({ text: d.handle, color: handleColor(d.handle) });
    if (d.status === 'collision') {
      segs.push({
        text: ` shared key "${d.keyName}" (fp:${d.fp}) — COLLISION with existing fp:${d.existingFp}! Existing key kept. If intended, run: ${d.useCmd}`,
        color: t['error-text'],
      });
    } else {
      segs.push({
        text: ` shared public key "${d.keyName}" (fp:${d.fp}). Encrypt to them with: ${d.useCmd}`,
        color: t['system-text'],
      });
    }
    return segs;
  }

  segs.push({ text: `<${d.handle}>`, color: handleColor(d.handle) });
  if (d.mode === 'a') {
    segs.push({ text: ` [E2E:${d.keyName}]`, color: t['muted-text'] });
  }
  segs.push({ text: ' ' + d.text, color: t['main-text'] });
  return segs;
}

function getLayoutMetrics() {
  const cols = Math.max(40, process.stdout.columns || 80);
  const rows = Math.max(12, process.stdout.rows || 24);
  // 3 rows status + 3 rows input = 6 rows; remaining rows for chat box (min 4)
  const chatBoxHeight = Math.max(4, rows - 6);
  const chatInnerHeight = chatBoxHeight - 2;
  const innerWidth = cols - 4; // │ + space + content + space + │
  return { cols, rows, chatBoxHeight, chatInnerHeight, innerWidth };
}

function render() {
  const { cols, chatInnerHeight, innerWidth } = getLayoutMetrics();
  const t = state.theme;
  const bgMain = bgHex(t['main-bg']);
  const bgStatus = bgHex(t['status-bg']);
  const bgInput = bgHex(t['input-bg']);
  const bgRoot = bgHex(t.bg);
  const fgBorder = fgHex(t.borders);

  const hBar = '─'.repeat(cols - 2);
  const out = [];
  out.push('\x1b[?25l\x1b[?7l\x1b[H'); // hide cursor, disable autowrap, move top-left

  // 1. Top Status Box (3 rows)
  const conn = state.connected ? 'CONNECTED' : 'DISCONNECTED';
  const room = state.roomName ? state.roomName : '(none)';
  const uWord = state.roomUsers === 1 ? 'user' : 'users';
  const sWord = state.roomServers === 1 ? 'server' : 'servers';
  const keyInfo = state.activePeerKey
    ? `E2E:${state.activePeerKey.handle}/${state.activePeerKey.keyName}`
    : (state.symKeyRaw ? 'AES' : 'NO KEY');
  let statusText = `${conn} // Room: ${room} // ${state.roomUsers} ${uWord} (across ${state.roomServers} ${sWord}) // ${state.handle} // ${keyInfo}`;
  if (statusText.length > innerWidth) statusText = statusText.slice(0, innerWidth - 1) + '…';
  const statusPad = ' '.repeat(Math.max(0, innerWidth - statusText.length));

  out.push(`${bgRoot}${fgBorder}╭${hBar}╮${RESET}\r\n`);
  out.push(`${bgStatus}${fgBorder}│ ${fgHex(t['status-text'])}${statusText}${statusPad}${fgBorder} │${RESET}\r\n`);
  out.push(`${bgRoot}${fgBorder}╰${hBar}╯${RESET}\r\n`);

  // 2. Middle Chat Log Box
  const wrappedLines = [];
  for (const entry of state.logEntries) {
    const segs = buildEntrySegments(entry);
    const lines = wrapStyledSegments(segs, innerWidth);
    for (const ln of lines) wrappedLines.push(ln);
  }

  const maxOffset = Math.max(0, wrappedLines.length - chatInnerHeight);
  if (state.scrollOffset > maxOffset) state.scrollOffset = maxOffset;
  if (state.scrollOffset < 0) state.scrollOffset = 0;

  const endIdx = wrappedLines.length - state.scrollOffset;
  const startIdx = Math.max(0, endIdx - chatInnerHeight);
  const visible = wrappedLines.slice(startIdx, endIdx);

  out.push(`${bgRoot}${fgBorder}╭${hBar}╮${RESET}\r\n`);
  for (let i = 0; i < chatInnerHeight; i++) {
    const ln = visible[i];
    if (!ln) {
      out.push(`${bgMain}${fgBorder}│ ${' '.repeat(innerWidth)} │${RESET}\r\n`);
    } else {
      let lineStr = '';
      let visLen = 0;
      for (const seg of ln) {
        lineStr += fgHex(seg.color) + seg.text;
        visLen += seg.text.length;
      }
      const pad = ' '.repeat(Math.max(0, innerWidth - visLen));
      out.push(`${bgMain}${fgBorder}│ ${lineStr}${pad}${fgBorder} │${RESET}\r\n`);
    }
  }

  let bottomChatBorder = hBar;
  if (state.scrollOffset > 0) {
    const badge = ` ▲ Scrolled (${state.scrollOffset}) PgDn for latest `;
    if (badge.length < cols - 6) {
      bottomChatBorder = '─'.repeat(cols - 2 - badge.length - 1) + badge + '─';
    }
  }
  out.push(`${bgRoot}${fgBorder}╰${bottomChatBorder}╯${RESET}\r\n`);

  // 3. Bottom Input Box (3 rows)
  const promptPrefix = '> ';
  const inputAvail = Math.max(1, innerWidth - promptPrefix.length);
  let viewStart = 0;
  if (state.cursorPos > inputAvail - 1) {
    viewStart = state.cursorPos - (inputAvail - 1);
  }
  const viewText = state.inputBuf.slice(viewStart, viewStart + inputAvail);
  const inputPad = ' '.repeat(Math.max(0, inputAvail - viewText.length));

  out.push(`${bgRoot}${fgBorder}╭${hBar}╮${RESET}\r\n`);
  out.push(`${bgInput}${fgBorder}│ ${fgHex(t['input-text'])}${promptPrefix}${viewText}${inputPad}${fgBorder} │${RESET}\r\n`);
  out.push(`${bgRoot}${fgBorder}╰${hBar}╯${RESET}`);

  // Position cursor accurately inside input box (1-based ANSI coords)
  const inputRow = 3 + (chatInnerHeight + 2) + 2;
  const cursorCol = 1 + 2 + promptPrefix.length + (state.cursorPos - viewStart);
  out.push(`\x1b[${inputRow};${cursorCol}H\x1b[?7h\x1b[?25h`); // restore autowrap & cursor

  process.stdout.write(out.join(''));
}

function addEntry(entry) {
  state.logEntries.push(entry);
  if (state.logEntries.length > 500) state.logEntries.shift();
  render();
}

function addSystem(text, isErr = false) {
  addEntry({ kind: isErr ? 'err' : 'sys', ts: Date.now(), text });
}

// ---------------------------------------------------------------------------
// WebSocket Connection
// ---------------------------------------------------------------------------
function buildWsUrl(httpUrl) {
  let target = httpUrl.trim();
  if (!/^https?:\/\/|^wss?:\/\//i.test(target)) {
    target = 'wss://' + target;
  }
  const u = new URL(target);
  if (u.protocol === 'http:') u.protocol = 'ws:';
  if (u.protocol === 'https:') u.protocol = 'wss:';
  if (u.pathname === '/' || u.pathname === '') u.pathname = '/ws';
  return u.toString();
}

function connectServer(url) {
  clearTimeout(state.reconnectTimer);
  if (state.ws) {
    state.ws.onclose = null;
    try { state.ws.close(); } catch {}
  }

  state.serverUrl = url.replace(/\/+$/, '');
  let wsUrl;
  try {
    wsUrl = buildWsUrl(state.serverUrl);
  } catch {
    addSystem(`Invalid server URL: ${url}`, true);
    return;
  }

  state.connected = false;
  render();

  const ws = new WebSocket(wsUrl);
  state.ws = ws;

  ws.onopen = () => {
    state.connected = true;
    addSystem(`Connected to ${state.serverUrl}`);
    if (state.roomHash) {
      ws.send(JSON.stringify({ type: 'subscribe', roomHash: state.roomHash }));
    }
  };

  ws.onmessage = async (ev) => {
    let msg;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }

    if (msg.type === 'welcome') {
      if (msg.maxTtlHours) state.serverMaxTtlHours = msg.maxTtlHours;
      return;
    }

    if (msg.type === 'room_joined') {
      if (msg.roomHash !== state.roomHash) return;
      state.roomUsers = msg.users || 0;
      state.roomServers = msg.servers || 0;
      for (const m of (msg.messages || [])) {
        if (state.seenMsgIds.has(m.id)) continue;
        state.seenMsgIds.add(m.id);
        const decoded = await decodeWireMessage(m);
        state.logEntries.push({ kind: 'msg', ts: m.ts, rawMsg: m, decoded });
      }
      render();
      return;
    }

    if (msg.type === 'room_stats') {
      if (msg.roomHash === state.roomHash) {
        state.roomUsers = msg.users || 0;
        state.roomServers = msg.servers || 0;
        render();
      }
      return;
    }

    if (msg.type === 'message' && msg.message) {
      const m = msg.message;
      if (m.roomHash !== state.roomHash) return;
      if (state.seenMsgIds.has(m.id)) return;
      state.seenMsgIds.add(m.id);
      const decoded = await decodeWireMessage(m);
      addEntry({ kind: 'msg', ts: m.ts, rawMsg: m, decoded });
      return;
    }

    if (msg.type === 'servers') {
      const lines = ['Server cluster status:'];
      lines.push(`  [current] ${msg.self.url} (${msg.self.serverId}) - ${msg.self.status}`);
      if (!msg.peers || msg.peers.length === 0) {
        lines.push('  (no peers configured)');
      } else {
        for (const p of msg.peers) {
          const idPart = p.serverId ? ` (${p.serverId})` : '';
          lines.push(`  [peer]    ${p.url}${idPart} - ${p.status}`);
        }
      }
      addSystem(lines.join('\n'));
      return;
    }

    if (msg.type === 'error') {
      addSystem(`Server error: ${msg.message}`, true);
    }
  };

  ws.onclose = () => {
    state.connected = false;
    state.roomUsers = 0;
    state.roomServers = 0;
    addSystem('Disconnected from server. Reconnecting in 3s...', true);
    state.reconnectTimer = setTimeout(() => connectServer(state.serverUrl), 3000);
  };

  ws.onerror = () => {};
}

// ---------------------------------------------------------------------------
// Commands & Sending
// ---------------------------------------------------------------------------
async function sendChatText(text) {
  if (!state.connected || !state.ws || state.ws.readyState !== WebSocket.OPEN) {
    addSystem('Not connected to a server. Connect with /connect <url>', true);
    return;
  }
  if (!state.roomHash) {
    addSystem('Join a room first with /room <room name>', true);
    return;
  }
  if (!state.activePeerKey && !state.symAesKey) {
    addSystem('Cannot send without a key. Set one with /key <key string> (or /use-keys <handle> <key-name>).', true);
    return;
  }
  if (text.length > MAX_MSG_CHARS) {
    addSystem(`Message too long (${text.length}/${MAX_MSG_CHARS} chars).`, true);
    return;
  }

  const body = { t: 'msg', h: state.handle, m: text };
  let payload;
  try {
    if (state.activePeerKey) {
      payload = await encryptAsymmetric(state.activePeerKey.publicKey, state.roomHash, body);
    } else {
      payload = await encryptSymmetric(state.symAesKey, body);
    }
  } catch (err) {
    addSystem(`Encryption error: ${err.message}`, true);
    return;
  }

  const byteLen = Buffer.byteLength(payload, 'utf8');
  if (byteLen > MAX_PAYLOAD_BYTES) {
    addSystem(`Encrypted payload exceeds ${MAX_PAYLOAD_BYTES}-byte limit (${byteLen} bytes). Shorten your message.`, true);
    return;
  }

  state.ws.send(JSON.stringify({ type: 'send', payload, ttlHours: state.ttlHours }));
}

function showHelp() {
  const srv = state.serverUrl || 'https://your-server.example.com';
  const lines = [
    'Chat Commands:',
    '  /room <room name>               Join a room (only SHA-256 hash is sent to server)',
    '  /key <key string>               Set AES-256 symmetric key (PBKDF2 salted with room hash)',
    '  /handle <handle>                Set handle (max 24 chars, no spaces; encrypted inside messages)',
    '  /make-keys <key-name>           Generate an ECDH P-256 key pair (max 24 chars)',
    '  /share-keys <key-name>          Share your public key in the room (encrypted with room key)',
    '  /use-keys <handle> <key-name>   Send messages only that user can decrypt',
    '  /use-keys off                   Return to symmetric room key mode',
    '  /keys                           List your private keys and received public keys',
    '  /ttl <hours>                    Set message TTL in hours (default: 1)',
    '  /time <utc|local|+H|-H> <12h|24h>  Set timestamp display (e.g. /time +7.5 24h)',
    '  /colour <json>                  Apply a strict JSON colour scheme',
    '  /colour basic-template          Print minimal colour scheme JSON template',
    '  /colour full-template           Print full colour scheme JSON template',
    '  /colour reset                   Restore default dark colour scheme',
    '  /servers                        Show current server and peer sync status',
    '  /connect <url>                  Connect or switch to another server',
    '  /quit                           Exit Chat (or press Ctrl+C)',
    '  /help                           Show this help menu',
    '',
    'Navigation: PgUp / PgDn to scroll chat, Up / Down for command history.',
    '',
    'CLI Install (Node.js 22+, single verifiable file):',
    `  curl -fsSL ${srv}/cli -o chat.mjs`,
    '  chmod +x chat.mjs && sha256sum chat.mjs',
    '  sudo mv chat.mjs /usr/local/bin/chat',
    `  chat ${srv}`,
  ];
  addSystem(lines.join('\n'));
}

async function handleCommand(rawLine) {
  const spaceIdx = rawLine.indexOf(' ');
  const cmd = (spaceIdx === -1 ? rawLine : rawLine.slice(0, spaceIdx)).toLowerCase();
  const arg = spaceIdx === -1 ? '' : rawLine.slice(spaceIdx + 1);

  if (cmd === '/quit' || cmd === '/exit') {
    cleanupAndExit(0);
    return;
  }

  if (cmd === '/help') {
    showHelp();
    return;
  }

  if (cmd === '/room') {
    const roomName = arg.trim();
    if (!roomName) {
      addSystem('Usage: /room <room name>', true);
      return;
    }
    const roomHash = await sha256Hex(roomName);
    state.roomName = roomName;
    state.roomHash = roomHash;
    state.roomUsers = 0;
    state.roomServers = 0;
    state.seenMsgIds.clear();
    state.logEntries = [];
    state.scrollOffset = 0;

    if (state.symKeyRaw) {
      state.symAesKey = await deriveSymmetricKey(state.symKeyRaw, roomHash);
    }
    addSystem(`Joined room "${roomName}" (hash: ${roomHash.slice(0, 12)}...)`);
    if (state.connected && state.ws) {
      state.ws.send(JSON.stringify({ type: 'subscribe', roomHash }));
    }
    return;
  }

  if (cmd === '/key') {
    if (!arg.length) {
      addSystem('Usage: /key <key string>', true);
      return;
    }
    state.symKeyRaw = arg;
    if (state.roomHash) {
      state.symAesKey = await deriveSymmetricKey(state.symKeyRaw, state.roomHash);
      addSystem('Symmetric AES-256 key updated (PBKDF2). Re-decrypting room history...');
      await redecodeAllMessages();
    } else {
      addSystem('Symmetric key stored. Join a room with /room <room name> to derive room key.');
    }
    render();
    return;
  }

  if (cmd === '/handle') {
    const h = arg.trim();
    if (!h || /\s/.test(h) || h.length > MAX_HANDLE_LEN) {
      addSystem(`Handle must be 1-${MAX_HANDLE_LEN} chars with no spaces.`, true);
      return;
    }
    state.handle = h;
    addSystem(`Handle set to "${h}".`);
    return;
  }

  if (cmd === '/make-keys') {
    const name = arg.trim();
    if (!name || /\s|#/.test(name) || name.length > MAX_KEYNAME_LEN) {
      addSystem(`Key name must be 1-${MAX_KEYNAME_LEN} chars with no spaces or "#".`, true);
      return;
    }
    const kp = await generateEcdhKeyPair();
    state.myKeys.set(name, kp);
    addSystem(`Generated ECDH P-256 key pair "${name}" (fp:${kp.fp}). Share it with /share-keys ${name}`);
    return;
  }

  if (cmd === '/share-keys') {
    const name = arg.trim();
    const entry = state.myKeys.get(name);
    if (!entry) {
      addSystem(`No local key pair named "${name}". Create one with /make-keys ${name || '<key-name>'}`, true);
      return;
    }
    if (!state.roomHash || !state.symAesKey) {
      addSystem('Join a room (/room) and set a room symmetric key (/key) before sharing a public key.', true);
      return;
    }
    if (!state.connected || !state.ws) {
      addSystem('Not connected to a server.', true);
      return;
    }
    const body = { t: 'key', h: state.handle, k: name, p: entry.pubB64 };
    const payload = await encryptSymmetric(state.symAesKey, body);
    if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD_BYTES) {
      addSystem('Key share payload exceeded size limit.', true);
      return;
    }
    state.ws.send(JSON.stringify({ type: 'send', payload, ttlHours: state.ttlHours }));
    addSystem(`Shared public key "${name}" (fp:${entry.fp}) as "${state.handle}".`);
    return;
  }

  if (cmd === '/use-keys') {
    const trimmed = arg.trim();
    if (!trimmed) {
      addSystem('Usage: /use-keys <handle> <key-name>  OR  /use-keys off', true);
      return;
    }
    if (trimmed.toLowerCase() === 'off') {
      state.activePeerKey = null;
      addSystem('Returned to symmetric room key mode.');
      return;
    }
    const parts = trimmed.split(/\s+/);
    if (parts.length !== 2) {
      addSystem('Usage: /use-keys <handle> <key-name>  OR  /use-keys off', true);
      return;
    }
    const id = `${parts[0]} ${parts[1]}`;
    const found = state.knownKeys.get(id);
    if (!found) {
      addSystem(`Unknown public key "${id}". Wait for them to /share-keys or run /keys.`, true);
      return;
    }
    state.activePeerKey = { id, ...found };
    addSystem(`Now encrypting to ${found.handle} "${found.keyName}" (fp:${found.fp}). Use /use-keys off to return to symmetric mode.`);
	addSystem('You will not be able to decrypt your own messges - they will appear as decryption failed.');
    return;
  }

  if (cmd === '/keys') {
    const lines = ['Your private keys (in-memory only):'];
    if (state.myKeys.size === 0) {
      lines.push('  (none)');
    } else {
      for (const [name, k] of state.myKeys.entries()) {
        lines.push(`  ${name} (fp:${k.fp})`);
      }
    }
    lines.push('Received public keys:');
    if (state.knownKeys.size === 0) {
      lines.push('  (none)');
    } else {
      for (const [id, k] of state.knownKeys.entries()) {
        const active = state.activePeerKey && state.activePeerKey.id === id ? ' [ACTIVE]' : '';
        lines.push(`  ${k.handle} ${k.keyName} (fp:${k.fp})${active}`);
      }
    }
    addSystem(lines.join('\n'));
    return;
  }

  if (cmd === '/ttl') {
    const hours = Number(arg.trim());
    if (!Number.isFinite(hours) || hours <= 0) {
      addSystem(`Usage: /ttl <hours> (server max ${state.serverMaxTtlHours}h)`, true);
      return;
    }
    const clamped = Math.min(hours, state.serverMaxTtlHours);
    state.ttlHours = clamped;
    addSystem(clamped !== hours
      ? `TTL clamped to server maximum: ${clamped} hours.`
      : `Message TTL set to ${clamped} hours.`);
    return;
  }

  if (cmd === '/time') {
    const parts = arg.trim().toLowerCase().split(/\s+/);
    if (parts.length !== 2 || (parts[1] !== '12h' && parts[1] !== '24h')) {
      addSystem('Usage: /time <utc|local|+7.5|-5> <12h|24h>', true);
      return;
    }
    const [zone, fmt] = parts;
    let next;
    if (zone === 'utc') {
      next = { mode: 'utc', offset: 0, fmt };
    } else if (zone === 'local') {
      next = { mode: 'local', offset: 0, fmt };
    } else if (/^[+-]\d+(?:\.\d+)?$/.test(zone)) {
      const off = Number(zone);
      if (off < -12 || off > 14) {
        addSystem('UTC offset must be between -12 and +14 hours.', true);
        return;
      }
      next = { mode: 'offset', offset: off, fmt };
    } else {
      addSystem('Invalid timezone. Use utc, local, or an offset like +7.5 or -5.', true);
      return;
    }
    state.timeSettings = next;
    savePrefs();
    addSystem(`Timestamp format set to ${zone} ${fmt}.`);
    return;
  }

  if (cmd === '/colour' || cmd === '/color') {
    const sub = arg.trim();
    if (!sub) {
      addSystem('Usage: /colour <json> | /colour basic-template | /colour full-template | /colour reset', true);
      return;
    }
    if (sub === 'basic-template') {
      addSystem(JSON.stringify({ bg: '#000000', text: '#ffffff', borders: '#ffffff' }));
      return;
    }
    if (sub === 'full-template') {
      addSystem(JSON.stringify(DEFAULT_THEME));
      return;
    }
    if (sub === 'reset') {
      state.theme = { ...DEFAULT_THEME, palette: [...DEFAULT_PALETTE] };
      savePrefs();
      addSystem('Colour scheme reset to default.');
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(sub);
    } catch (err) {
      addSystem(`Invalid JSON (strict double-quoted JSON required): ${err.message}`, true);
      return;
    }
    const res = mergeTheme(state.theme, parsed);
    if (res.error) {
      addSystem(res.error, true);
      return;
    }
    state.theme = res.theme;
    savePrefs();
    addSystem('Colour scheme applied.');
    return;
  }

  if (cmd === '/servers') {
    if (!state.connected || !state.ws) {
      addSystem('Not connected to a server.', true);
      return;
    }
    state.ws.send(JSON.stringify({ type: 'get_servers' }));
    return;
  }

  if (cmd === '/connect') {
    const target = arg.trim();
    if (!target) {
      addSystem('Usage: /connect <server-url>', true);
      return;
    }
    connectServer(target);
    return;
  }

  addSystem(`Unknown command "${cmd}". Type /help for usage.`, true);
}

// ---------------------------------------------------------------------------
// Raw TTY Input Loop
// ---------------------------------------------------------------------------
function cleanupAndExit(code = 0) {
  clearTimeout(state.reconnectTimer);
  if (state.ws) {
    state.ws.onclose = null;
    try { state.ws.close(); } catch {}
  }
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.stdout.write('\x1b[?25h\x1b[?1049l'); // restore cursor & primary screen buffer
  process.exit(code);
}

async function submitInput() {
  const line = state.inputBuf;
  state.inputBuf = '';
  state.cursorPos = 0;
  state.cmdHistoryIdx = -1;
  state.scrollOffset = 0;
  render();

  if (!line.trim()) return;
  if (line.startsWith('/')) {
    state.cmdHistory.push(line);
    if (state.cmdHistory.length > 100) state.cmdHistory.shift();
    await handleCommand(line);
  } else {
    await sendChatText(line);
  }
}

function handleKeyChunk(chunk) {
  const str = chunk.toString('utf8');
  let i = 0;

  while (i < str.length) {
    const code = str.charCodeAt(i);

    // Ctrl+C
    if (code === 3) {
      cleanupAndExit(0);
      return;
    }

    // Enter (\r or \n)
    if (code === 13 || code === 10) {
      i++;
      submitInput();
      continue;
    }

    // Backspace (127 or 8)
    if (code === 127 || code === 8) {
      if (state.cursorPos > 0) {
        state.inputBuf = state.inputBuf.slice(0, state.cursorPos - 1) + state.inputBuf.slice(state.cursorPos);
        state.cursorPos--;
      }
      i++;
      continue;
    }

    // Ctrl+U (clear line)
    if (code === 21) {
      state.inputBuf = '';
      state.cursorPos = 0;
      i++;
      continue;
    }

    // Escape sequences
    if (code === 27) {
      const rest = str.slice(i);
      const { chatInnerHeight } = getLayoutMetrics();
      const pageStep = Math.max(1, chatInnerHeight - 2);

      if (rest.startsWith('\x1b[5~')) { // PageUp
        state.scrollOffset += pageStep;
        i += 4;
        continue;
      }
      if (rest.startsWith('\x1b[6~')) { // PageDown
        state.scrollOffset = Math.max(0, state.scrollOffset - pageStep);
        i += 4;
        continue;
      }
      if (rest.startsWith('\x1b[3~')) { // Delete
        if (state.cursorPos < state.inputBuf.length) {
          state.inputBuf = state.inputBuf.slice(0, state.cursorPos) + state.inputBuf.slice(state.cursorPos + 1);
        }
        i += 4;
        continue;
      }
      if (rest.startsWith('\x1b[D')) { // Left
        state.cursorPos = Math.max(0, state.cursorPos - 1);
        i += 3;
        continue;
      }
      if (rest.startsWith('\x1b[C')) { // Right
        state.cursorPos = Math.min(state.inputBuf.length, state.cursorPos + 1);
        i += 3;
        continue;
      }
      if (rest.startsWith('\x1b[A')) { // Up (command history)
        if (state.cmdHistory.length > 0 && state.cmdHistoryIdx < state.cmdHistory.length - 1) {
          state.cmdHistoryIdx++;
          state.inputBuf = state.cmdHistory[state.cmdHistory.length - 1 - state.cmdHistoryIdx];
          state.cursorPos = state.inputBuf.length;
        }
        i += 3;
        continue;
      }
      if (rest.startsWith('\x1b[B')) { // Down (command history)
        if (state.cmdHistoryIdx >= 0) {
          state.cmdHistoryIdx--;
          state.inputBuf = state.cmdHistoryIdx < 0
            ? ''
            : state.cmdHistory[state.cmdHistory.length - 1 - state.cmdHistoryIdx];
          state.cursorPos = state.inputBuf.length;
        }
        i += 3;
        continue;
      }
      if (rest.startsWith('\x1b[H') || rest.startsWith('\x1bOH')) { // Home
        state.cursorPos = 0;
        i += 3;
        continue;
      }
      if (rest.startsWith('\x1b[F') || rest.startsWith('\x1bOF')) { // End
        state.cursorPos = state.inputBuf.length;
        i += 3;
        continue;
      }
      // Consume unknown CSI sequence safely
      const csiMatch = rest.match(/^\x1b\[[0-9;?]*[A-Za-z~]/);
      i += csiMatch ? csiMatch[0].length : 1;
      continue;
    }

    // Printable character
    if (code >= 32) {
      const ch = str[i];
      state.inputBuf = state.inputBuf.slice(0, state.cursorPos) + ch + state.inputBuf.slice(state.cursorPos);
      state.cursorPos++;
    }
    i++;
  }

  render();
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
if (typeof globalThis.WebSocket !== 'function') {
  console.error('Chat CLI requires Node.js 22+ (native WebSocket support).');
  process.exit(1);
}

process.stdout.write('\x1b[?1049h'); // enter alternate screen buffer
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
}
process.stdin.resume();
process.stdin.on('data', handleKeyChunk);
process.stdout.on('resize', () => {
  process.stdout.write('\x1b[2J');
  render();
});
process.on('SIGINT', () => cleanupAndExit(0));
process.on('SIGTERM', () => cleanupAndExit(0));

addSystem('Welcome to Chat CLI. Type /help for commands.');
if (state.serverUrl) {
  connectServer(state.serverUrl);
} else {
  addSystem('No server URL passed on launch. Connect with /connect <url> (e.g. /connect http://localhost:3000)');
}