# 02 — Stack and Architecture

## 1. Stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) everywhere | One set of entity/event types on both sides |
| Monorepo | pnpm workspaces (`apps/*`, `packages/*`) | Shared Zod contracts without publishing |
| Server | Node 24 LTS + Fastify 5 | Boring, fast, good plugin ecosystem |
| Realtime | Socket.IO 4 | Rooms, acks, reconnect, presence — no wheel reinvention |
| DB | SQLite (better-sqlite3, WAL) + Drizzle ORM | Zero-ops, synchronous, real migrations |
| Files | Local disk, content-addressed + `sharp` derivatives | Large scanned maps need thumbnails/tiles |
| Frontend | React 19 + Vite | Ecosystem; canvas work lives in Pixi anyway |
| Canvas | PixiJS 8 (WebGL) | Sprites, render textures, masks, custom shaders |
| State | Zustand + TanStack Query | Minimal boilerplate, fine-grained updates |
| Dice | `@3d-dice/dice-box` (three.js + cannon-es) | MIT, self-hostable, good look |
| Screen share | WebRTC P2P (GM → each player) + coturn | No SFU required at this scale |
| TLS / edge | Caddy (native) | Automatic HTTPS, WebSocket passthrough, tiny config |
| Tests | Vitest + Playwright | Geometry unit tests + multi-browser sync tests |

### Rejected alternatives

- **Colyseus / Photon / Nakama** — authoritative game-server frameworks for thousands of entities.
  Our state is a few hundred rows; the framework costs more than it saves.
- **Prisma** — heavier than Drizzle for SQLite, slower cold start, no benefit here.
- **Next.js** — no SSR/SEO value for an authenticated canvas app.
- **`ws` instead of Socket.IO** — would need hand-written rooms, acks, reconnect with backoff,
  and presence. A week of work to save ~15 KB.
- **`pixi-lights`** — does normal-mapped lighting, not occlusion/shadow casting. Not what FR-9 needs.
- **LiveKit / mediasoup SFU** — correct at 20+ players or with voice; overkill for 1-to-8 map sharing.
- **Cloudflare Tunnel** — cannot carry WebRTC UDP, so screen share breaks. Kept as a
  documented fallback for HTTP-only play.

## 2. Topology

```
                      Internet
                         │
        ┌────────────────┼─────────────────┐
        │ 443/tcp        │ 3478, 5349       │ 49160-49200/udp
        ▼                ▼                  ▼
   ┌─────────┐     ┌───────────┐     ┌──────────────┐
   │  Caddy  │     │  coturn   │     │  coturn      │
   │  :443   │     │  STUN/TURN│     │  relay range │
   └────┬────┘     └───────────┘     └──────────────┘
        │ reverse_proxy 127.0.0.1:3000
        ▼
┌──────────────────────────────────────────────┐
│  Node app (Fastify + Socket.IO)  :3000       │
│   • REST /api/*                              │
│   • WS  /socket.io/*                         │
│   • static web build + /uploads/*            │
│                                              │
│   In-memory authoritative SceneState         │
│        │ immediate write, one tx per batch   │
│        ▼                                     │
│   SQLite (data/vtt.db, WAL)                  │
│   Files  (data/uploads/<sha256>)             │
└──────────────────────────────────────────────┘
        ▲                          ▲
        │ HTTPS/WSS                │ WebRTC media (GM → players)
   ┌────┴────┐                ┌────┴────┐
   │ Players │◀───────────────│   GM    │
   └─────────┘                └─────────┘
```

Key properties:

- **Only Caddy listens publicly.** The app binds `127.0.0.1:3000`. Nothing else is exposed.
- **State lives on the host machine.** If the laptop sleeps, the table pauses; clients show
  "GM offline" and resync on wake.
- **Media never touches the server.** Screen share is peer-to-peer; coturn only relays when NAT
  prevents a direct path.
- **No build step for the server.** `tsx` runs TypeScript directly; the web app is the only
  bundled artifact. This is a deliberate simplification for a single-host app.

## 3. State synchronisation

### Model

The server owns a `SceneState` per active session: tokens, walls, lights, scene settings,
members. Every mutation increments `rev`.

```
client                        server                       other clients
  │  intent (token:move)         │                              │
  ├─────────────────────────────▶│ validate role/ownership      │
  │                              │ mutate state, rev++          │
  │◀────── patch {rev, ops} ─────┼────── patch {rev, ops} ─────▶│
  │ apply, optimistically        │ persist now (one transaction)│ apply
```

Rules:

1. Clients send **intents**, never state.
2. Server validates: role, token ownership, scene bounds, payload schema (shared Zod).
3. Changes are broadcast as **patch ops**: `{op:'put'|'del', coll, id, data}`.
4. If `incoming.rev !== local.rev + 1`, the client requests a **snapshot** and replaces state.
   This single rule removes the whole class of subtle desync bugs.
5. **Ephemeral** traffic (`drag:preview`, `cursor`, `measure`, dice mid-roll) is throttled and
   carries no `rev`. It is dropped when it arrives late, never replayed.
6. Persistence is **immediate**: the accepted batch, `sessions.rev` and `scenes.updated_at` are
   written in one synchronous transaction before the broadcast. Drag previews are ephemeral, so
   this is one write per commit, not per pointer move.
7. Own-token drags are optimistic locally and reconciled by the server echo.

### Snapshot payload

```
{ rev, scene, tokens[], walls[], lights[], members[], isGm, selfMemberId }
```

At v1 scale (≤ 500 tokens, ≤ 2000 segments) a snapshot is a few hundred KB worst case, so
resync is cheap and a full replay log is unnecessary. `selfMemberId` identifies the recipient's
member row; `isGm` selects the GM-only view.

## 4. Rendering: state vs pixels

Every visual system splits into a **synced input** and a **local computation**:

| System | Synced | Computed locally |
|---|---|---|
| Map | asset id, grid calibration | texture decode, tiles, LOD |
| Tokens | position, size, art id, z | sprite, easing, selection ring |
| Lighting | wall segments, light params, ambient | visibility polygons, blur, compositing |
| Dice | formula, per-die results, theme | three.js tumble, settle animation |
| Screen share | SDP/ICE signalling only | video decode |

This is why shadows can be "synced" without streaming images: all clients run the same
deterministic geometry against the same inputs.

### The table stage (Phase 3)

`apps/web/src/table/stage.ts` is the only place that talks to Pixi; React owns the chrome around
it. The stage keeps a camera in screen space and a `world` container scaled by it, with map,
grid and token layers inside and an unscaled HUD layer on top.

- **Render on demand.** The ticker is stopped. State changes schedule one `requestAnimationFrame`;
  a frame renders the HUD, then the stage. No change means no frame, which is what makes a static
  map cheap on a tablet.
- **The grid is cached world geometry.** It is rebuilt only when the calibration, scene size,
  visibility or zoom bucket changes, not on every pan. Hex cells are pointy-top with a
  half-cell row offset; the same math in `@vtt/shared` drives snapping and distance.
- **Input is one state machine.** A pointer press records a candidate; movement past 4 px turns
  it into a pan (empty space, Space held, middle button, second finger) or a token drag
  (GM, or owner of an unlocked token). A 480 ms still press opens the context menu on touch.
  Hit testing sorts by `z` and uses a minimum hit radius of 24 screen pixels.
- **Previews are ephemeral.** Local and remote drag previews set a view's position directly and
  expire after 1.4 s; the committed patch, not the preview, is the source of truth. Preview
  events never enter the zustand store.
- **Limits.** DPR is capped at 2, maps over 4096 px load their 2048 px preview, and token art is
  cached in a 96-entry LRU. A lost WebGL context tears down textures and rebuilds the scene on
  restore.

## 5. Lighting and shadows (FR-9)

1. **Occluders** are polylines of segments: `wall | door | window | oneWay`, with
   `blocksLight` / `blocksMove`. Open doors are excluded from the occluder set.
2. **Spatial index**: uniform grid bucket per scene cell; queries return segments near a light.
3. **Visibility polygon** per light:
   - collect unique endpoints of nearby segments;
   - cast 3 rays per endpoint (`θ−ε`, `θ`, `θ+ε`);
   - keep the nearest intersection per ray;
   - sort hits by angle → triangle fan from the light centre.
4. **Per-light render**: draw the fan into a render texture with a radial falloff shader
   (colour × intensity, soft edge).
5. **Composite**: a darkness layer (ambient colour) has lights added into it. Players get
   `rgba(0,0,0,1)` ambient; the GM gets `rgba(0,0,0,0.55)`, so the map stays legible.
   A small blur pass produces penumbra.
6. **Recompute policy**: only lights whose radius intersects changed geometry are rebuilt.
   Static lights cache their polygon until a door in range toggles.
7. **Doors**: `door:toggle` is a normal patch op; every client recomputes affected lights.

Cost estimate: 10 lights × 600 endpoints × 500 segments ≈ 3 M ray-segment tests per full
rebuild. That is a few milliseconds in JS and happens on change, not per frame.

**Not in v1:** directional vision cones, one-way visibility (data model allows it; rendering
does not), explored-area memory.

## 6. Dice (FR-7)

- Server rolls with `crypto.randomInt` per die, stores the roll, broadcasts `roll:result`
  with formula, per-die faces, total, and the roller's dice theme.
- Every client (including the roller) plays a cosmetic tumble and **settles each die to the
  authoritative face**. No physics result is trusted.
- Theme travels with the roll, so spectators see your dice in your colours.
- Lazy-load the three.js/dice module on the first roll (≈ 600 KB gzip, keeps first paint fast).
- Self-host dice-box assets (it defaults to a CDN).

Upgrade path if frame-identical tumbles are ever required: deterministic fixed-timestep
physics + shared seed. Not planned.

## 7. Screen share (FR-3/FR-5 support)

- GM calls `getDisplayMedia` (desktop only), creates one `RTCPeerConnection` per player.
- Signalling rides the existing Socket.IO session; ICE servers come from `/api/turn` with
  short-lived HMAC credentials.
- Constraints: 1280–1920 px wide, **5–10 fps**, `contentHint: 'detail'`. Maps and handouts are
  static, so low frame rate looks fine and keeps GM upload at a few Mbps.
- GM upload cost = bitrate × players. At 3 Mbps and 5 players that is 15 Mbps up — acceptable
  on most home fibre, documented as a limit.
- If ICE fails (symmetric NAT, no TURN reachable), the UI explains it and suggests sharing the
  map as an image instead (which every client renders natively).

## 8. Shadowdark system module (FR-8/D-3)

`SystemDefinition` is **data only** — no executable hooks — so the client can render sheets and
roll dialogs generically:

```ts
type SystemDefinition = {
  id: string
  name: string
  stats: { key: string; label: string; abbr?: string; type: 'number' | 'text' | 'resource' }[]
  conditions: { key: string; label: string; icon?: string }[]
  roll: { die: number; modifierFrom?: string; advantage: 'none' | 'd20' }
  initiative: 'side' | 'individual' | 'none'
}
```

Shadowdark: side initiative, d20 + stat modifier, advantage/disadvantage toggles, AC/HP/XP/
level/luck, gear slots, conditions (frightened, blinded, …). If a system ever needs logic, add
a versioned `hooks` field then — not before.

## 9. Security model (public endpoint)

| Surface | Control |
|---|---|
| GM auth | scrypt password (OWASP parameters, no native dependency), server-side session, httpOnly `SameSite=Lax` cookie, 30-day expiry |
| Player auth | 128-bit invite code, stored hashed, TTL (default 24 h), usage cap, revocable |
| Identity | `guestKey` in localStorage; server maps it to a member seat |
| Join abuse | 10 joins/min/IP, per-session capacity, GM kick/ban |
| Socket abuse | per-socket message rate limit, Zod validation, ownership checks |
| Uploads | GM only, max 50 MB, `sharp` decode + re-encode (never trust mime), content-addressed |
| TURN abuse | HMAC ephemeral credentials, 1 h expiry, relay port range restricted |
| Exposure | app bound to loopback; only Caddy on 443; HSTS, nosniff, no-referrer |
| Secrets | `.env` on disk, 0600; no secrets in client bundle |

## 10. Performance budgets

| Budget | Target |
|---|---|
| First paint (join screen) | < 1.5 s on 4G |
| Map ready (2000×2000 webp) | < 2 s broadband |
| Token move → remote paint | p95 < 400 ms |
| Render | 60 fps desktop, ≥ 40 fps iPad, with 12 lights |
| Table render (100 tokens) | 0.4–1.1 ms/frame measured on M1 Pro GPU; 59–60 fps moving-camera sample |
| Texture memory | < 128 MB (iOS Safari tab kill threshold) |
| Server RSS | < 300 MB with 8 players |
| Bundle (initial) | < 350 KB gzip; dice/three lazy-loaded |

## 11. Failure modes and behaviour

| Failure | Behaviour |
|---|---|
| Laptop sleeps | Clients show "GM offline"; socket reconnects with backoff; snapshot on resume |
| App crash | Last committed batch survives; on boot, migrate + serve; clients resync |
| Client refresh | Same seat via `guestKey`; snapshot; no duplicate roster |
| Wi-Fi drop mid-drag | Drag aborted locally; last committed position wins on resync |
| TURN unreachable | Screen share fails with actionable message; game continues |
| Cert expiry | `pnpm preflight` warns before the session |
| Big map on iPad | Tiled derivatives + capped DPR prevent tab death |
