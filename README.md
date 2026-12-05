# SilentMode Chat

**SilentMode Chat** is a zero-account, end-to-end encrypted, federated chat system with identical terminal (CLI) and web (desktop + iOS PWA) interfaces.

All encryption, decryption, room hashing, and key management happen strictly on the client using built-in Web Crypto APIs. Servers never see plaintext messages, user handles, encryption keys, key names, or room names—they only route opaque ciphertexts between hashed room identifiers and synchronize active rooms across a federated peer mesh.

Both clients are distributed as **single, static, zero-dependency files** (`index.html` and `chat.mjs`) so users can verify client integrity with a single SHA-256 checksum before trusting them with keys or messages.

---

## Key Features

- **Zero accounts, command-driven UX:** No sign-ups, emails, or stored user profiles. Everything is controlled via slash commands in a 3-box rounded UI (status bar, scrolling chat log, shell input).
- **Client-side AES-256-GCM + ECDH P-256:** Chat in shared-key rooms using any passphrase (salted per room with PBKDF2-SHA256), or generate ephemeral ECDH key pairs to send private messages inside a room that only the intended recipient can decrypt.
- **Hidden metadata:** Room names are SHA-256 hashed client-side; handles and key names live inside the encrypted payload; asymmetric messages omit recipient IDs and rely on client-side trial decryption.
- **Ephemeral by design:** Messages expire automatically after a configurable TTL (default 1 hour, capped by the server) and rooms auto-cull to the 50 most recent messages.
- **Open or private federation:** Servers synchronize messages every second via hashed gossip blocks (30-second retention) plus reconnect state reconciliation. Anyone can spin up a node and join the network with a single outbound peer entry.
- **Single-file verifiability:** Both the browser app (`/`) and Node.js 22+ CLI (`/cli`) contain zero third-party runtime dependencies and return byte-identical files across nodes.

---

## Quick Start

1. **Open the web client** at `https://chat.silentmode.online` (or launch the CLI with `chat.mjs https://chat.silentmode.online`).
2. **Join a room and set a shared key:**
   ```text
   /room my-secret-room
   /key correct-horse-battery-staple
   /handle alice
   ```
3. **Type a message and press Enter.** Only users subscribed to the same room with the same `/key` will see your handle and message; everyone else in that room sees `decryption failed`.

> **Multiple keys in one room:** Users can share the same `/room` while using different `/key` values—each group only decrypts messages encrypted with its own key.

---

## Message Formatting, Encryption & Routing

```mermaid
flowchart TD
    subgraph Sender["Sender Client (Web or CLI — Trusted Boundary)"]
        RName["Room Name"] -->|SHA-256| RHash["roomHash (64-char hex)"]
        Plain["Plaintext JSON<br/>{ t: 'msg'|'key', h: handle, m/p: body }"]

        SymKey["/key passphrase"] --> PBKDF2["PBKDF2-SHA256<br/>100,000 iters + salt(roomHash)"]
        PBKDF2 --> AES1["AES-256-GCM + 96-bit IV"]
        Plain -->|"Symmetric mode"| AES1
        AES1 --> EnvS["Payload (m: 's')<br/>{ v:1, m:'s', iv, c }"]

        PeerPub["Recipient P-256 PubKey"] --> ECDH["Ephemeral ECDH P-256<br/>+ HKDF-SHA256(salt=roomHash)"]
        ECDH --> AES2["AES-256-GCM + 96-bit IV"]
        Plain -->|"Asymmetric (/use-keys)"| AES2
        AES2 --> EnvA["Payload (m: 'a')<br/>{ v:1, m:'a', e: ephPub, iv, c }"]
    end

    EnvS --> Wire
    EnvA --> Wire
    RHash --> Wire

    Wire["Client-to-Server WebSocket Frame (/ws)<br/>{ roomHash, ttlHours, payload (<= 4096 B) }"]

    subgraph ServerA["Server Node A (Untrusted Relay)"]
        Val["Validate size, rate limit,<br/>assign UUID, UTC ts, clamped ttlMs"]
        StoreA["In-Memory Room Store<br/>Max 50 msgs/room + TTL prune"]
        Block["1s Sync Heartbeat<br/>Pack new msgs into SHA-256 block<br/>(Retained 30s)"]
        Val --> StoreA
        Val --> Block
    end

    Wire --> Val

    subgraph ServerB["Federated Peer Node B (/sync)"]
        Sync["Gossip Advertise + Fetch Missing Blocks<br/>+ Room Occupancy Forwarding<br/>+ Reconnect ID Reconciliation"]
        StoreB["In-Memory Room Store<br/>(Independent culling & TTL)"]
        Sync --> StoreB
    end

    Block <-->|"Full-Duplex WSS (/sync)"| Sync

    subgraph Receiver["Receiver Client (Web or CLI — Trusted Boundary)"]
        Check{"Payload mode?"}
        DecS["AES-256-GCM Decrypt<br/>with room PBKDF2 key"]
        DecA["Trial-Decrypt with all<br/>local ECDH private keys"]
        Render["Display coloured handle + text<br/>(or register shared pubkey)"]
        Fail["Display: decryption failed"]

        Check -->|"m === 's'"| DecS
        Check -->|"m === 'a'"| DecA
        DecS -->|OK| Render
        DecS -->|Error| Fail
        DecA -->|Match| Render
        DecA -->|No match| Fail
    end

    StoreA -->|"Broadcast to roomHash subscribers"| Check
    StoreB -->|"Broadcast to roomHash subscribers"| Check
```

### What the Server Sees vs. What Stays Private

| Field | Visible to Server? | Notes |
|---|---|---|
| Message text & user handle | **No** | Encrypted inside AES-256-GCM ciphertext (`c`) |
| Shared public key & key name | **No** | Encrypted with the room's symmetric `/key` |
| Asymmetric recipient identity | **No** | Omitted from wire format; receivers trial-decrypt |
| Room name | **No** | Client sends only `SHA-256(roomName)` |
| `roomHash`, UTC timestamp, TTL, payload size | **Yes** | Required for routing, culling, TTL expiry, and sync |
| Client IP address & active socket timing | **Yes** | Network-layer metadata (see Threat Model below) |

---

## Cryptographic Specification & Threat Model

### Primitives (Web Crypto API / Node `crypto.webcrypto`)
- **Room hashing:** `SHA-256(roomName)` (lowercase hex).
- **Symmetric key derivation:** `PBKDF2-HMAC-SHA256` (`100,000` iterations, salt `"cipherchat-v1:" + roomHash`) producing a 256-bit `AES-GCM` key.
- **Symmetric encryption:** `AES-256-GCM` with a fresh 96-bit cryptographically random IV per message.
- **Asymmetric encryption:** Ephemeral `ECDH` on `P-256` (`secp256r1`) paired with `HKDF-SHA256` (salt `"cipherchat-ecdh-v1:" + roomHash`, info `"msg"`) deriving a one-time 256-bit `AES-GCM` key per message.
- **Asymmetric sender transparency:** Ephemeral private keys are discarded immediately after encryption. When the server echoes your asymmetric message back, your own client displays `decryption failed`—showing you exactly what any observer without the recipient's private key sees.
- **Public key fingerprints:** First 8 hex characters of `SHA-256(rawUncompressedP256PublicKey)`.

### Explicit Non-Goals
SilentMode Chat protects **message content, handles, and room names**, not network anonymity. It does **not** hide your IP address from the server you connect to, nor does it defeat global traffic-timing correlation. If you require network-layer anonymity, connect through **Tor** or a trusted **VPN**.

---

## Security & Vulnerability Matrix

| Vulnerability / Threat | Status | How It Is Addressed (or Mitigated by Users) |
|---|---|---|
| **Server compromise / database leak** | Addressed | Servers hold no plaintext, no keys, no handles, no room names, and write nothing to disk. All room buffers live strictly in RAM and age out via TTL / 50-message culling. |
| **Passive network eavesdropping (MITM on transport)** | Addressed | Transport runs over HTTPS/WSS (via Caddy) and payloads are independently end-to-end encrypted with AES-256-GCM. |
| **Message tampering or forgery in transit** | Addressed | AES-256-GCM authenticated encryption rejects any modified ciphertext or IV (`decryption failed`). Sync blocks are verified against their SHA-256 hash before acceptance. |
| **Weak symmetric passphrase brute-forcing** | Partially Addressed | PBKDF2-SHA256 (100,000 iterations) salted with `roomHash` slows offline cracking and prevents cross-room rainbow tables. **User action:** Choose high-entropy `/key` passphrases; weak keys remain vulnerable to offline dictionary attacks by anyone who captures ciphertext from the room. |
| **Dictionary guessing of common room names** | Partially Addressed | Room names are hashed with SHA-256 so servers never see cleartext names. **Remaining risk:** Common names like `general` or `test` have predictable hashes. **User action:** Use unique, unguessable room names (e.g., 3+ random words). |
| **Asymmetric recipient metadata leakage** | Addressed | Asymmetric envelopes contain no recipient handle or key ID; clients trial-decrypt against their in-memory private keys. |
| **Malicious public-key overwrite / impersonation** | Addressed | First-seen `<handle> <key-name>` keys are pinned in session memory and cannot be silently overwritten. Colliding keys trigger an explicit warning and are isolated under `<handle> <key-name>#<fingerprint>`. **User action:** Verify the 8-char key fingerprint (`fp:xxxxxxxx`) out-of-band before sending sensitive messages. |
| **Modified client flooding / DoS** | Addressed | Server enforces 4,096-byte payload caps, per-IP and global connection caps, token-bucket message/command rate limits, and strike-based disconnection (`1008`). |
| **Rogue peer flooding / memory exhaustion** | Addressed | Server enforces per-peer frame and message-ingest rate limits, max messages/block (`200`), max blocks/frame (`30`), max tracked rooms (`2,000` LRU), occupancy bounds, and `+60s` max future timestamp skew. |
| **XSS / DOM injection in web client** | Addressed | Web client renders all untrusted strings with `textContent` / `createTextNode` (never `innerHTML`) and supports a strict `Content-Security-Policy` header. |
| **Compromised server serving modified client code (Supply-chain / Evil-maid attack)** | **Residual Risk** | Because browsers download `index.html` from the server on each load, a malicious server operator could inject code to exfiltrate `/key` inputs or plaintext. **Mitigation:** Both clients are single, static, zero-dependency files. Verify SHA-256 checksums before use (see [Client Verification](#client-verification)), prefer the locally verified `chat.mjs` CLI for high-sensitivity sessions, or self-host your own node and peer into the network. |
| **No forward secrecy on symmetric room key** | **Residual Risk** | Anyone who later obtains the symmetric `/key` can decrypt previously captured symmetric ciphertexts for that room. **Mitigation:** Rotate `/key` periodically or use ephemeral ECDH (`/make-keys`, `/share-keys`, `/use-keys`) for forward-secret private messages. |
| **IP logging & traffic analysis** | **Residual Risk** | The server you connect to sees your IP, connection duration, room hash subscriptions, and message timestamps/sizes. **Mitigation:** Connect via Tor or a VPN, or run your own local/VPS node and peer into the mesh. |
| **Local device / RAM inspection** | **Residual Risk** | Keys, rooms, and messages are never written to disk, but remain in process memory while the tab/terminal is open. **Mitigation:** Close the tab or run `/quit` when finished; rely on full-disk encryption and OS screen lock. |

---

## Command Reference

| Command | Description |
|---|---|
| `/room <room name>` | Hash room name (SHA-256) and subscribe to that room (1 room at a time). |
| `/key <key string>` | Set AES-256 symmetric key (any string; PBKDF2-derived per room). Required before sending. |
| `/handle <handle>` | Set display handle (default: `anon`, max 24 chars, no spaces; encrypted inside messages). |
| `/make-keys <key-name>` | Generate an in-memory ECDH P-256 key pair (max 24 chars, no spaces or `#`). |
| `/share-keys <key-name>` | Broadcast your public key in the current room (encrypted with the room's `/key`). |
| `/use-keys <handle> <key-name>` | Encrypt outgoing messages so only the owner of that key can decrypt them. |
| `/use-keys off` | Return to symmetric room key mode. |
| `/keys` | List your generated private keys and received peer public keys (with fingerprints). |
| `/ttl <hours>` | Set message Time-To-Live in hours (default: `1`, clamped to server max, default `168`). |
| `/time <zone> <12h\|24h>` | Set timestamp display: `utc`, `local`, or offset like `+7.5` / `-5` (e.g. `/time +7.5 24h`). |
| `/colour <json>` | Apply a strict double-quoted JSON colour scheme (alias: `/color`). See [example schemes](colours.md). |
| `/colour basic-template` | Print minimal colour scheme JSON (`bg`, `text`, `borders`). |
| `/colour full-template` | Print all supported colour keys including the 16-colour `palette`. |
| `/colour reset` | Restore the default dark theme. |
| `/servers` | Display the current server and online/offline sync status of peers and mesh nodes. |
| `/connect <url>` | Switch to another server mid-session (e.g., `/connect https://chat.silentmode.online`). |
| `/help` | Show commands and CLI install snippet. |
| `/quit` | Exit the CLI client (also `Ctrl+C`). |

**Navigation:** `PgUp` / `PgDn` scrolls the chat log (CLI and web); `Up` / `Down` cycles command history; `Ctrl+U` clears the CLI input line.

---

## Installing the CLI Client (`chat.mjs`)

### 1. Environment Preparation (Node.js 22+)
The CLI client has **zero npm dependencies**—it relies on native `WebSocket` and `crypto.webcrypto` built into **Node.js 22 or newer**.

Check your Node.js version:
```bash
node -v
```
If you do not have Node.js 22+, install it first:
- **Ubuntu / Debian:**
  ```bash
  curl -fsSL [https://deb.nodesource.com/setup_22.x](https://deb.nodesource.com/setup_22.x) | sudo -E bash -
  sudo apt-get install -y nodejs
  ```
- **macOS (Homebrew):**
  ```bash
  brew install node@22
  ```
- **Windows (winget):**
  ```powershell
  winget install OpenJS.NodeJS.LTS
  ```

### 2. Download, Verify & Place on `PATH`

**Linux / macOS:**
```bash
# 1. Download the single-file CLI client
curl -fsSL [https://chat.silentmode.online/cli](https://chat.silentmode.online/cli) -o chat.mjs

# 2. Verify its SHA-256 hash against a trusted checksum (see Client Verification)
sha256sum chat.mjs          # Linux
# shasum -a 256 chat.mjs    # macOS

# 3. Make executable and place on PATH
chmod +x chat.mjs
sudo mv chat.mjs /usr/local/bin/chat.mjs
```
*(To install without `sudo`, move `chat.mjs` to `~/.local/bin/chat.mjs` and ensure `~/.local/bin` is in your `$PATH`.)*

**Windows (PowerShell):**
```powershell
# 1. Download
curl.exe -fsSL [https://chat.silentmode.online/cli](https://chat.silentmode.online/cli) -o chat.mjs

# 2. Verify SHA-256 hash
Get-FileHash .\chat.mjs -Algorithm SHA256

# 3. Run directly (or move to a folder in your User PATH)
node .\chat.mjs [https://chat.silentmode.online](https://chat.silentmode.online)
```

### 3. Run the CLI
Pass the target server URL on launch (or omit it and run `/connect <url>` inside the app):
```bash
chat.mjs [https://chat.silentmode.online](https://chat.silentmode.online)
```

---

## Web Client, iOS PWA & Local Persistence

- **Desktop & mobile browsers:** Visit `https://chat.silentmode.online` directly. *(Note: browsers only expose the Web Crypto API on `https://` origins or `http://localhost`.)*
- **iOS Home Screen Web App:** Open `https://chat.silentmode.online` in Safari, tap the **Share** icon, and choose **Add to Home Screen**. The UI adapts automatically to iOS safe areas and virtual keyboard resizing.
- **Persistence:** Only your `/colour` theme and `/time` display settings are saved locally (`localStorage` in browsers, `~/.cipherchat.json` in the CLI). Rooms, messages, symmetric keys, and ECDH key pairs are **never** written to disk.

---

## Client Verification

Because `index.html` and `chat.mjs` are static, single-file assets with no external scripts, you can verify their integrity against published release hashes before using them:

```bash
# Linux
curl -fsSL [https://chat.silentmode.online/](https://chat.silentmode.online/) | sha256sum
curl -fsSL [https://chat.silentmode.online/cli](https://chat.silentmode.online/cli) | sha256sum

# macOS
curl -fsSL [https://chat.silentmode.online/](https://chat.silentmode.online/) | shasum -a 256
curl -fsSL [https://chat.silentmode.online/cli](https://chat.silentmode.online/cli) | shasum -a 256
```

```powershell
# Windows PowerShell
(Invoke-WebRequest -Uri "[https://chat.silentmode.online/](https://chat.silentmode.online/)" -UseBasicParsing).RawContentStream | Get-FileHash -Algorithm SHA256
(Invoke-WebRequest -Uri "[https://chat.silentmode.online/cli](https://chat.silentmode.online/cli)" -UseBasicParsing).RawContentStream | Get-FileHash -Algorithm SHA256
```

> **Note:** Keep HTTP compression (`encode gzip/zstd`) disabled on your reverse proxy for `/` and `/cli` if users verify raw HTTP responses across different tools.

### Verifying on iOS (Apple Shortcuts)

You can verify `index.html` directly on iPhone or iPad using the built-in **Shortcuts** app before opening a session.

> **Security note:** Always compare against an expected hash stored **outside** the chat server (either pasted manually into your Shortcut or fetched from this GitHub repository)—never trust a checksum hosted on the same server you are auditing.

#### Option A: Automatic Check Against `hashes.json` (Recommended)
Create a new Shortcut with these actions in order:

1. **URL**: `https://chat.silentmode.online/`
2. **Get Contents of URL** *(Method: `GET`)*
3. **Generate Hash**: Input `Contents of URL`, Type **`SHA256`** *(pass `Contents of URL` directly—do not run "Get Text from Input" first, as that alters the raw HTML bytes)*
4. **Set Variable**: Name `LiveHash` to `Hash`
5. **URL**: `https://raw.githubusercontent.com/SilentModeOnline/chat/main/hashes.json`
6. **Get Contents of URL**
7. **Get Dictionary Value**: Get Value for **`index.html`** in `Contents of URL`
8. **If** `LiveHash` **is** `Dictionary Value`
   - **Show Alert**: Title `Verified`, Message `index.html matches trusted SHA-256 hash.`
   - **Otherwise**
   - **Show Alert**: Title `WARNING: Hash Mismatch`, Message `Live: [LiveHash] / Expected: [Dictionary Value]`

#### Option B: Fully Offline Check (Highest Assurance)
Skip steps 5–7 above, paste the trusted 64-character lowercase hash from `hashes.json` (or `Official Release Checksums` below) into a **Text** action inside the Shortcut, and compare `Hash` directly against that `Text` action.

### Official Release Checksums
```text
ba1b1f984bf3280b8031c220f2c234b0e5ee34528163747e876529468a201d3e  index.html
6df279b816f7533c3119e9d831530e4856ac35d4a308e4624d0eb1d4eb89f411  chat.mjs
```

---

## Standing Up a Server

### Project Layout
```text
silentmode-chat/
├── package.json
├── config.json
├── server.js
└── public/
    ├── index.html
    └── cli.mjs
```

### Option A: Localhost Development & Testing

1. **Install dependencies (Node.js 22+):**
   ```bash
   npm install
   ```
2. **Create `config.json`:**
   ```json
   {
     "serverId": "local-node-1",
     "selfUrl": "http://localhost:3000",
     "port": 3000,
     "syncToken": "",
     "trustProxy": false,
     "maxTtlHours": 168,
     "peers": []
   }
   ```
3. **Start the server:**
   ```bash
   npm start
   ```
   Open `http://localhost:3000` in your browser or run `node public/cli.mjs http://localhost:3000`.

4. **Test a 2-node local cluster (optional):** Create `config-node2.json` on port `3001` with `"peers": ["http://localhost:3000"]` and start both nodes in separate terminals:
   ```bash
   node server.js config.json
   node server.js config-node2.json
   ```

---

### Option B: Production Deployment on Linux with Caddy (HTTPS)

This guide assumes an Ubuntu 24.04 VPS with a domain DNS `A` record pointing to your server (using `chat.silentmode.online` as an example).

#### 1. Prepare the Server & Firewall
```bash
sudo apt-get update && sudo apt-get upgrade -y
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

Install **Node.js 22+**:
```bash
curl -fsSL [https://deb.nodesource.com/setup_22.x](https://deb.nodesource.com/setup_22.x) | sudo -E bash -
sudo apt-get install -y nodejs
```

Install **Caddy**:
```bash
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf '[https://dl.cloudsmith.io/public/caddy/stable/gpg.key](https://dl.cloudsmith.io/public/caddy/stable/gpg.key)' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf '[https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt](https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt)' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
```

#### 2. Deploy SilentMode Chat
```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin silentmode
sudo mkdir -p /opt/silentmode-chat
# Copy package.json, server.js, config.json, and public/ into /opt/silentmode-chat
cd /opt/silentmode-chat
sudo npm install --omit=dev
sudo chown -R silentmode:silentmode /opt/silentmode-chat
```

In `server.js`, bind Node strictly to loopback so clients cannot bypass Caddy to spoof `X-Forwarded-For` headers:
```javascript
server.listen(PORT, '127.0.0.1', () => { ... });
```

Configure `/opt/silentmode-chat/config.json`:
```json
{
  "serverId": "silentmode-hub-1",
  "selfUrl": "[https://chat.silentmode.online](https://chat.silentmode.online)",
  "port": 3000,
  "syncToken": "",
  "trustProxy": true,
  "maxTtlHours": 168,
  "peers": []
}
```
> **Important:** Always set `"trustProxy": true` when running behind Caddy so per-IP connection limits track real client IPs instead of `127.0.0.1`.

#### 3. Create a `systemd` Service
Create `/etc/systemd/system/silentmode-chat.service`:
```ini
[Unit]
Description=SilentMode Chat Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=silentmode
Group=silentmode
WorkingDirectory=/opt/silentmode-chat
ExecStart=/usr/bin/node /opt/silentmode-chat/server.js /opt/silentmode-chat/config.json
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

Enable and start the service:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now silentmode-chat
sudo journalctl -u silentmode-chat -f
```

#### 4. Configure Caddy for Automatic HTTPS & WebSockets
Edit `/etc/caddy/Caddyfile`:
```caddyfile
chat.silentmode.online {
    header {
        X-Content-Type-Options "nosniff"
        Referrer-Policy "no-referrer"
        X-Frame-Options "DENY"
        Content-Security-Policy "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self' wss: ws:;"
    }

    reverse_proxy 127.0.0.1:3000
}
```

Validate and reload Caddy (Caddy automatically provisions and renews Let's Encrypt TLS certificates and proxies `/ws` and `/sync` WebSockets):
```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

---

## Federation & `config.json` Reference

### Joining the Public Network
Peering works **bidirectionally over a single outbound WebSocket**. To join the SilentMode network, you do not need to be listed on the main hub—simply list `https://chat.silentmode.online` in your `peers` array:

```json
{
  "serverId": "my-community-node",
  "selfUrl": "[https://chat.yourdomain.example](https://chat.yourdomain.example)",
  "port": 3000,
  "syncToken": "",
  "trustProxy": true,
  "maxTtlHours": 168,
  "peers": [
    "[https://chat.silentmode.online](https://chat.silentmode.online)"
  ]
}
```

- **Running behind NAT (no public domain):** Set `"selfUrl": ""`. Your server will still sync messages and room occupancy bidirectionally over its outbound link and appear as `(private/NAT node)` in `/servers`.
- **Private mesh:** Set the same non-empty `"syncToken"` string on all servers in your private cluster; unauthorized `/sync` connections will receive HTTP `401 Unauthorized`.

### Rate-Limit & Memory Cap Overrides (`limits` block)
All caps have sensible defaults and can be selectively overridden inside `config.json`:

```json
"limits": {
  "maxClientsTotal": 2000,
  "maxClientsPerIp": 20,
  "clientMsgBurst": 5,
  "clientMsgPerSec": 1,
  "clientCmdBurst": 15,
  "clientCmdPerSec": 3,
  "clientMaxStrikes": 10,
  "maxInboundPeers": 50,
  "maxInboundPeersPerIp": 2,
  "peerFrameBurst": 30,
  "peerFramePerSec": 10,
  "peerIngestMsgBurst": 300,
  "peerIngestMsgPerSec": 50,
  "peerMaxStrikes": 10,
  "maxMessagesPerBlock": 200,
  "maxBlocksPerFrame": 30,
  "maxAdvBlocks": 60,
  "maxTotalRooms": 2000
}
```

---

## License

MIT License

Copyright (c) 2026 SilentMode Chat Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.