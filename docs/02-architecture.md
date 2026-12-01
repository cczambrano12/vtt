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
| Screen share | WebRTC P2P (GM → each player) + public STUN, optional TURN | No SFU required at this scale |
| TLS / edge | Cloudflare quick tunnel (`cloudflared`) | HTTPS with no account, domain or router setup; works behind CGNAT |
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
- **Caddy + coturn with router port forwarding** — the original edge (until 2026-11). Works
  everywhere including TURN relaying, but needs router access, a dynamic-DNS name and a public
  IPv4 (no CGNAT). Replaced by a Cloudflare quick tunnel for a one-command setup.
- **Cloudflare named tunnel** — a fixed address, but needs a domain on Cloudflare. The quick
  tunnel's changing address is handled by rewriting `APP_URL` and restarting the app.
- **Tailscale Funnel** — a fixed `*.ts.net` address, but needs a Tailscale account and admin
  console toggles; considered and dropped for the account-free quick tunnel.
- **GitHub Pages / static hosting** — no server process, WebSockets, database or uploads.

## 2. Topology

```
                      Internet
                         │
                         │ 443/tcp  https://<words>.trycloudflare.com
                         ▼
              ┌────────────────────┐
              │  Cloudflare edge   │  (TLS; outbound tunnel from cloudflared on the laptop)
              └─────────┬──────────┘
                        │ cloudflared → http://127.0.0.1:3000
        ┌───────────────┘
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

- **Only the tunnel is public.** The app binds `127.0.0.1:3000`; no router ports are open.
  `scripts/tunnel.sh` rewrites `APP_URL` and restarts the app whenever the tunnel's random
  address changes.
- **State lives on the host machine.** If the laptop sleeps, the table pauses; clients show
  "GM offline" and resync on wake.
- **Media never touches the server.** Screen share is peer-to-peer; a public STUN server helps
  peers find each other, and an optional external TURN server relays when NAT prevents a direct
  path.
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
8. **Patches are per recipient** (Phase 9). The GM gets every op; each player gets the same
   `rev` with token ops filtered to what they can see (`realtime/visibility.ts`): tokens entering
   their light arrive as puts, tokens leaving it as deletes, and a change they cannot see at all
   arrives as an empty patch, so every client still advances `rev` in lockstep. Snapshots and
   drag previews are filtered the same way; unseen foes in the combat tracker are unnamed.
   Visibility uses the client's rules and the same shared geometry (ambient ≥ 0.08, or inside
   90 % of a light's radius and its polygon; a player always sees their own tokens).

### Snapshot payload

```
{ rev, scene, tokens[], walls[], lights[], members[], isGm, selfMemberId,
  recentRolls[], recentChat[], state: { combat, handout }, drawing: Drawing | null, fog: Fog | null }
```

At v1 scale (≤ 500 tokens, ≤ 2000 segments) a snapshot is a few hundred KB worst case, so
resync is cheap and a full replay log is unnecessary. `selfMemberId` identifies the recipient's
member row; `isGm` selects the GM-only view.

## 4. Rendering: state vs pixels

Every visual system splits into a **synced input** and a **local computation**:

| System | Synced | Computed locally |
|---|---|---|
| Map | asset id, grid calibration | texture decode, tiles, LOD |
| Drawn map | floor rings (and the walls derived from them) | painting, floor grid, stroke previews |
| Tokens | position, size, art id, z | sprite, easing, selection ring |
| Lighting | wall segments, light params, ambient | visibility polygons, blur, compositing |
| Dice | formula, per-die results, theme | three.js tumble, settle animation |
| Screen share | SDP/ICE signalling only | video decode |

This is why shadows can be "synced" without streaming images: all clients run the same
deterministic geometry against the same inputs.

### The table stage (Phases 3–4)

`apps/web/src/table/` is the only place that talks to Pixi; React owns the chrome around it.

| Module | Owns |
|---|---|
| `stage.ts` | camera, render loop, the single pointer state machine, routing to the pieces below |
| `layers/map.ts` | map texture (or the 2048 px preview), placeholder |
| `layers/grid.ts` | cached square/hex grid geometry |
| `layers/drawing.ts` | a drawn scene: rock, floor rings, the grid on the floor |
| `layers/walls.ts` | wall strokes (cached) and doors (separate, animated) |
| `layers/tokens.ts` | token views, art texture LRU, remote drag previews, hit testing |
| `layers/lighting.ts` | lightmap: per-light meshes, polygon cache, multiply composite, `isLit` |
| `hud.ts` | screen-space overlay: selection, name plate, measure, wall handles, door toggles, light handles |
| `walls/editor.ts` | the GM's wall editor, no Pixi: draft, snapping, vertex edits, undo/redo |

| `draw/editor.ts` | the GM's map drawing tool, no Pixi: strokes, brush, previews waiting for the server |

The `world` container holds map → rock → grid → floor → walls → tokens, scaled by the camera; the HUD sits on top
unscaled; the lighting overlay (§5) sits between them.

- **Render on demand.** The ticker is stopped. State changes schedule one `requestAnimationFrame`;
  a frame renders the HUD, then the stage. No change means no frame, which is what makes a static
  map cheap on a tablet. A door swing is the only animation; it asks for frames until it settles.
- **Cached world geometry.** The grid rebuilds only when the calibration, scene size,
  visibility or zoom bucket changes. Walls rebuild only when the editor's `revision` (bumped on
  every wall change) or the zoom bucket changes. Panning redraws neither.
- **Input is one state machine.** A pointer press records a candidate; movement past 4 px turns
  it into a pan (empty space, Space held, middle button, second finger), a token drag (GM, or
  owner of an unlocked token), or a wall-vertex drag (wall tool, selected stroke). A press that
  never moves is a tap: select, add a wall point, or toggle a door. A 480 ms still press, a
  two-finger tap, or a right-click opens the context menu. Double-tap on empty map fits the
  view (in the wall tool it finishes the stroke). Hit testing sorts by `z` and uses a minimum hit
  radius of 24 screen pixels.
- **Previews are ephemeral.** Local and remote drag previews set a view's position directly and
  expire after 1.4 s; the committed patch, not the preview, is the source of truth. Preview
  events never enter the zustand store.
- **Walls are optimistic.** The editor applies its own batches at once; the server echo replaces
  them. Edits travel as `walls:batch`, so a split or an undo lands as one patch.
- **Strokes are not optimistic.** A drawn stroke is sent as a stroke; the server merges it into the
  floor, derives the walls and answers with one patch, then `map:done`. Until then the client shows
  a preview. The geometry library (`clipper2-ts`) lives on the server only (doc 07).
- **What players see.** Players get doors and windows but not plain walls, so the layout of
  unexplored rooms is not drawn for them; doors in the dark are hidden by the lighting layer.
- **Limits.** DPR is capped at 2, maps over 4096 px load their 2048 px preview, and token art is
  cached in a 96-entry LRU. A lost WebGL context tears down textures and rebuilds the scene on
  restore.

## 5. Lighting and shadows (FR-9)

1. **Occluders** are polylines of segments: `wall | door | window | oneWay`, with
   `blocksLight` / `blocksMove`. Open doors are excluded from the occluder set
   (`wallBlocksLight()` in `@vtt/shared/geometry`). The server uses the same module for
   movement (`firstBlockingWall()`), so the client and the server agree on what blocks.
2. **Spatial index**: uniform 256 px buckets (`buildSegmentIndex` in `@vtt/shared/visibility`);
   a query returns the segments near a light's square.
3. **Visibility polygon** per light (`computeVisibility`):
   - bound the light by its square (half-side = radius) and keep segments reaching into it;
   - collect unique endpoints inside the square, plus where segments cross its edge;
   - cast two rays per target (`θ−ε`, `θ+ε`), keep the nearest hit, ignoring hits at distance 0
     (a light on a wall line shines both ways);
   - sort hits by angle → triangle fan from the light centre.
   One-way segments block only light arriving from behind (the right-hand side of a→b).
4. **Per-light mesh**: the fan becomes a `Mesh` with UVs into one shared radial-falloff
   texture, tinted by colour and faded by intensity.
5. **Composite**: the meshes are drawn additively into a screen-sized render texture (half
   device resolution) cleared to the ambient grey, blurred 4 px for penumbra, and drawn as a
   sprite with `multiply` blending above the tokens and below the HUD. Players' floor is the
   scene's `ambientLight` (0 = black); the GM's floor is at least 0.45, a dimmed but legible map.
   `ambientLight = 1` switches the layer off.
6. **Recompute policy**: a polygon is rebuilt when its light moves or resizes, or when a wall
   overlapping its *lit region* changes (walls are diffed by object identity). Lights walled off
   from a change keep their polygon. A frame only re-renders the lightmap.
7. **Doors**: `door:toggle` is a normal patch op; every client recomputes the affected lights.
8. **Hidden things stay hidden.** Darkness covers the map, tokens and doors with no per-object
   code. The HUD (rings, name plates) and hit testing ask `isLit` first, so a player cannot hover
   or select a token in the dark. A player's own tokens get a faint token-sized glow.

Measured (M1 Pro, Chromium): 12 lights + 2000 segments + 102 tokens render at ~2.6 ms/frame; a
door toggle that touches 4 lights costs ~15 ms of geometry, once.

**Not in v1:** directional vision cones, darkvision or other per-token vision, explored-area
memory, and server-side filtering of hidden tokens (players receive every token; see the risk
register).

## 6. Dice (FR-7)

- The formula grammar lives in `@vtt/shared/dice` (`NdM`, `kh`/`kl`, `d%`, ± constants; at most
  50 dice). The tray checks it locally; the server parses it again and rolls each die with
  `crypto.randomInt`.
- `roll:request` carries a client-chosen `requestId`. A unique `(session_id, request_id)` index
  makes it idempotent: a request resent after a reconnect returns the stored roll to the sender
  and nobody sees a second one. Rolling has its own rate budget (20 per 10 s).
- `roll:result` is an event, not a `rev` patch. Public rolls go to the room; secret rolls only to
  the GM's sockets and the roller's. Snapshots include the last 30 rolls the recipient may see.
- Every client (including the roller) plays a cosmetic tumble whose rotation is constructed to
  end on the authoritative face: `settle · spin(axis, angle · (1 − ease(t)))`. No physics result
  is consulted, because there is no physics.
- Dice shapes are built with three.js (d10 by hand); faces carry canvas-texture labels in the
  roller's theme, taken from the campaign system's `diceThemes`.
- The dice module (three.js included, ~133 KB gzip) is a dynamic import loaded on the first roll.
  It draws on its own canvas, mounted while dice are on screen and disposed (renderer and WebGL
  context) about two seconds after they land. `pnpm build` fails if three.js reaches the
  first-paint bundle or that bundle passes 350 KB gzip.
- The result card appears when the dice land; reduced motion shows it at once.

Upgrade path if frame-identical tumbles are ever required: deterministic fixed-timestep
physics + shared seed. Not planned.

## 7. Screen share (FR-3/FR-5 support)

- The GM calls `getDisplayMedia` (desktop only; the button is disabled elsewhere) and the client
  opens one `RTCPeerConnection` per viewer **socket**.
- Signalling rides the session socket: `share:start` makes the server announce every seated
  socket to the sharer (`share:viewer`), and later joins/rejoins are announced the same way, so
  a reconnecting player simply gets a fresh offer. `rtc:signal` is relayed only between the
  sharing socket and one viewer, on its own rate budget. The share ends when the sharer stops or
  disconnects.
- ICE servers come from `/api/turn`: the `STUN_URLS` servers (default Cloudflare's), plus
  short-lived HMAC credentials for an optional external TURN server (refused to kicked seats).
- Each sender is capped at 1.1 Mbps and 10 fps with `contentHint: 'detail'` and
  `maintain-resolution`: maps and handouts are static, so a low frame rate looks fine. Measured:
  720p at 8 fps to five viewers costs the GM **~0.8 Mbps** of upload.
- Pause swaps the track for `null` (viewers keep the last frame; resume is instant). A viewer
  not connected after 15 s sees the fallback advice ("ask the GM to share the map as an image");
  the GM's bar names viewers whose connection failed.
- The video is a DOM `<video>` panel above the stage, independent of the Pixi and dice loops.

## 7a. Session play state (Phase 9)

Combat (initiative order, round, turn) and the shown handout live in one `SessionState` on
`sessions.state`, changed through intents and broadcast as a `session` patch op like any other
state, so a reload or a late joiner sees the fight and the handout. Initiative rolls are normal
server rolls (they animate and land in the log). Chat is an event stream like rolls; whispers
go to the GM's and the sender's sockets only. The recap (`/api/sessions/:id/recap`) is built from
the rolls and chat tables.

## 7b. Languages (Spanish default, English)

The web app speaks Spanish by default; an ES/EN switch in the header and the table bar changes it
on the spot and is remembered per device (`localStorage`, key `vtt.language`). No library:
`apps/web/src/i18n/` holds one catalog where every message is written in both languages side by
side (`m(en, es)`), so a missing translation is a type error. Components use `useT()` (re-renders
on a switch); the Pixi stage and the socket use `t()`. Messages that take values are functions.

The server, the shared system module and the dice parser stay in English. The client translates
what reaches the user: server errors by exact text (then by code; anything unknown is shown as
sent), Shadowdark conditions, dice themes and light presets by key, dice-formula errors by pattern,
and server roll labels ("Initiative: Ogre"). A unit test fails when the server gains an error
message with no translation. Recaps (Markdown downloads) stay in English.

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
| GM auth | scrypt password (OWASP parameters, no native dependency), server-side session, httpOnly `SameSite=Lax` cookie, 30-day expiry; optional TOTP second factor (codes single-use, hashed recovery codes) |
| Hidden information | tokens a player cannot see are never sent to them (patches, snapshots, previews); monster HP bars are GM-only |
| Imports | campaign archives: strict ZIP reader (CRC, size caps, no traversal), originals verified against their content hash |
| Player auth | 128-bit invite code, stored hashed, TTL (default 24 h), usage cap, revocable |
| Identity | `guestKey` in localStorage; server maps it to a member seat |
| Join abuse | 10 joins/min/IP, per-session capacity, GM kick/ban |
| Socket abuse | 30 handshakes/min/IP (client IP from `X-Forwarded-For` only via loopback); per-socket budgets for mutations, ephemeral events, resyncs, rolls and signalling; Zod validation; ownership checks |
| Browser | same-origin CSP in production (no inline or eval'd script, no third-party origins); exercised by the E2E suite |
| Uploads | GM only, max 50 MB, `sharp` decode + re-encode (never trust mime), content-addressed |
| TURN abuse | HMAC ephemeral credentials, 1 h expiry, refused to kicked seats (TURN is optional and runs off the laptop) |
| Exposure | app bound to loopback; only the tunnel address on 443; the app sends HSTS, nosniff, no-referrer, Permissions-Policy |
| Secrets | `.env` on disk, 0600 (checked by preflight); the app refuses weak secrets in production; no secrets in client bundle |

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
| Bundle (initial) | < 350 KB gzip, enforced by `pnpm build`: first paint 101 KB (with both languages' text), table route 279 KB; dice/three lazy-loaded (133 KB) |

## 11. Failure modes and behaviour

| Failure | Behaviour |
|---|---|
| Laptop sleeps | Clients show "GM offline"; socket reconnects with backoff; snapshot on resume |
| App crash | Last committed batch survives; on boot, migrate + serve; clients resync |
| Client refresh | Same seat via `guestKey`; snapshot; no duplicate roster |
| Wi-Fi drop mid-drag | Drag aborted locally; last committed position wins on resync |
| TURN unreachable | Screen share fails with actionable message; game continues |
| Cert expiry | `pnpm preflight` warns at ≤ 7 days and fails at ≤ 1 |
| Data loss | Nightly and pre-session backups (integrity-checked); `pnpm restore`; `pnpm drill` proves it in CI |
| Big map on iPad | Tiled derivatives + capped DPR prevent tab death |
