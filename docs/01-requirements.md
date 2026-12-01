# 01 — Requirements

Status: agreed baseline (Phase 0).
Owner: GM/host (single operator), players join via public link.

## 1. Vision

A self-hosted, browser-based virtual tabletop for playing Shadowdark (and, later, other
systems) with a remote group. The host runs the app on their own laptop, the players open a
link, and the table behaves like a physical one: one shared map, visible dice, visible tokens,
and darkness that only the GM can see through.

Design principles, in priority order:

1. **Local-first ownership.** The host owns the data. No SaaS, no account system, no cloud.
2. **One shared truth.** Every client sees the same scene state, the same rolls, the same shadows.
3. **The GM is the authority.** The GM can do anything; players can only touch what they own.
4. **Pixels are cheap, state is sacred.** Sync small JSON, render locally.
5. **It must survive a laptop.** Sleep, Wi-Fi drops, and a closed lid are normal events.

## 2. Functional requirements

### FR-1 — Runs in the browser
No install for players. Desktop Chrome/Safari/Firefox and tablet Safari/Chrome.
The host runs a single local process (plus TLS reverse proxy).

_Acceptance:_ a player with only a link and a browser can join and play.

### FR-2 — GM creates a session
The GM authenticates locally (single password), creates campaigns and scenes, and starts a
session from a scene. Starting a session produces a join link.

_Acceptance:_ creating a session yields a URL that works from outside the LAN.

### FR-3 — Players join by invitation link
Invite links are unguessable, expiring, revocable, and usage-capped. Joining asks only for a
display name. Refreshing keeps the same seat (no duplicate roster entry).

_Acceptance:_ invite works on a phone over mobile data; expired invite is rejected with a clear
message; GM can revoke and kick.

### FR-4 — Campaigns with persistent assets
Campaigns hold scenes; scenes hold a map image (or a drawn map, FR-10) plus overlays. Assets (maps, token art, handouts)
live on disk and in SQLite metadata. Uploads are validated, re-encoded, and thumbnailed.

_Acceptance:_ restarting the app preserves everything; a 8000px map renders on an iPad without
crashing the tab.

### FR-5 — Shared map, tokens, and movement rights
The GM shares a map/scene. Every participant appears as a token. Players move their own tokens;
the GM moves any token and adds monster/object tokens.

_Acceptance:_ player cannot move another player's token or a monster; GM can move everything;
rejected moves never appear on other screens.

### FR-6 — Position changes sync to everyone
Token moves, additions, deletions, door states and light changes propagate to all participants
in the session, in order, without divergence.

_Acceptance:_ < 150 ms on LAN, < 400 ms over the internet; after a reconnect the client
converges to the server state automatically.

### FR-7 — 3D dice visible to all, same result for all
Any roll shows a 3D dice animation to every participant. The **numbers are identical
everywhere** and are decided by the server, not by physics. Each user picks their own dice
colour/theme, and everyone sees that user's dice in that theme.

_Non-requirement:_ the tumble itself need not be frame-identical (agreed).

### FR-8 — GM drawing tool for occluders
The GM draws walls, doors, columns and windows directly on top of the map image. These shapes
block light (and optionally movement). Doors can be opened/closed at runtime with a visible
state change.

_Acceptance:_ drawing is precise (snap to grid/vertex), editable, and persists with the scene.
Opening a door immediately changes what everyone can see.

### FR-9 — Dynamic lighting and shadows
The map starts dark. Light sources (fixed or attached to a token) are circles that are blocked
by drawn occluders, producing shadows. Players see black shadows; the GM sees a dimmed map at
low opacity so they can still see everything.

_Acceptance:_ shadows are identical for all players; toggling a door updates visibility; player
view never reveals unexplored geometry through a wall.

The GM can also erase the darkness for good with a brush or a rectangle, on any scene, and paint it
back. Erased areas are always lit for everyone, are stored with the scene, and reveal what stands in
them. Painting back restores the darkness only where it was erased; lights still shine there.

### FR-10 — Drawing maps in the app
A scene can be drawn instead of uploaded: the canvas starts as solid black rock with a square grid,
and the GM carves rooms with a grid-snapped square tool and a free circle brush of adjustable
radius, or fills rock back in. Overlapping shapes merge into one contour, and the contour is walls
as soon as it is drawn. Square grids only; hex grids are for overland travel maps.

_Acceptance:_ a drawn map needs no wall drawing to block light and movement, columns cast shadows,
doors open the contour they are set in, and everyone sees a stroke in one step (doc 07).

## 3. Non-functional requirements

| ID | Requirement | Target |
|---|---|---|
| NFR-1 | Hosting | Single laptop, native app process, public HTTPS through a Cloudflare quick tunnel |
| NFR-2 | Latency | Token move round-trip p95 < 400 ms over the internet |
| NFR-3 | Scale | 1 GM + up to 8 players; ≤ 500 tokens; ≤ 2000 wall segments; ≤ 12 lights |
| NFR-4 | Resilience | Survive client refresh, network drop, laptop sleep; zero data loss on crash |
| NFR-5 | Security | Public endpoint with no user accounts; invite-token auth; rate limits; upload validation |
| NFR-6 | Privacy | No third-party analytics, fonts, CDNs, or telemetry (the Cloudflare tunnel and a STUN server are accepted infrastructure, see D-1) |
| NFR-7 | Devices | Desktop + tablet, touch-first input model, no hover-only affordances |
| NFR-8 | Operability | `pnpm serve` + `pnpm preflight`; pre-flight check before each session |
| NFR-9 | Recoverability | Nightly + pre-session backups of DB and uploads; documented restore |
| NFR-10 | Maintainability | Strict TypeScript, shared Zod contracts, geometry unit tests |

## 4. Out of scope for v1

- Voice/video chat (use Discord). Screen share is for handouts/PDFs, not voice.
- Character sheet automation, rules engine, compendium, monster statblocks.
- Pathfinding, fog-of-war "explored memory", dynamic wall destruction.
- Multiple GMs, public campaign discovery, player accounts.
- Mobile-first layout (tablets are supported as viewers/players, not as GM stations).
- Frame-identical dice physics.

## 5. Decisions log

| # | Decision | Choice | Rationale |
|---|---|---|---|
| D-1 | Joining model | Public link via a Cloudflare quick tunnel; screen share via public STUN (optional TURN) | Occasional new players; no accounts or VPN for anyone. Replaced port-forward + Caddy + coturn (2026-11): no router setup, works behind CGNAT. Accepted cost: the address changes whenever the tunnel restarts, so invite links are resent |
| D-2 | Dice fidelity | Identical numbers, cosmetic animation | Removes deterministic-physics work from v1 |
| D-3 | Ruleset | Generic engine + thin Shadowdark module | Keeps core reusable, sheet/rolls data-driven |
| D-4 | Host machine | Host's laptop (not always-on) | Everything must persist eagerly and resume cleanly |
| D-5 | Tablets | Supported from day one | Touch input designed into the canvas layer, not bolted on |
| D-6 | Project location | `~/Documents/projects/Rol Games/vtt` | Sibling of the Shadowdark asset library |
| D-7 | Runtime | Node 24 LTS | Native-module prebuild stability (better-sqlite3) |

## 6. Glossary

- **Campaign** — a persistent container: scenes, assets, notes.
- **Scene** — one map + grid calibration + tokens + walls + lights.
- **Drawn map** — a scene whose map is a floor carved out of rock, with walls derived from it.
- **Session** — a live instance of a scene with connected members and a join code.
- **Member** — a participant in a session (GM, player, spectator), not a user account.
- **Token** — a movable actor/object on the scene.
- **Occluder** — a wall segment that blocks light (and optionally movement).
- **Intent** — a client request to change state (never a state replacement).
- **Patch** — server-authored state delta applied in `rev` order.
- **Ephemeral event** — high-frequency, non-persisted traffic (drag preview, cursor).
