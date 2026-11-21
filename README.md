# VTT — a self-hosted virtual tabletop

Browser-based virtual tabletop for playing **Shadowdark** (and other systems) remotely.
The GM runs it on their own laptop; players join with a link. Shared maps, tokens, 3D dice,
dynamic shadows, and no cloud dependency.

> **Status: Phase 0 — scaffold, running.** The repo installs, type-checks, tests, builds and
> renders a pannable/zoomable grid with draggable demo tokens (verified headless in Chromium).
> Sessions, campaigns and lighting arrive in Phases 1–5.

![Phase 0 canvas](docs/assets/phase0-canvas.png)

## Quickstart

```bash
pnpm install
cp .env.example .env        # then set SESSION_SECRET (openssl rand -base64 48)
pnpm dev
```

- Web app: <http://localhost:5173>
- API: <http://localhost:3000/api/health>

Run the pre-flight check before a real session:

```bash
pnpm preflight
```

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | Server (`:3000`) + Vite web (`:5173`) in watch mode |
| `pnpm build` | Build the web app into `apps/web/dist` |
| `pnpm start` | Start the server (serves `apps/web/dist` if present) |
| `pnpm serve` | Build if needed, then run the server under `caffeinate` (macOS) |
| `pnpm test` | Vitest across packages |
| `pnpm typecheck` | `tsc --noEmit` across packages |
| `pnpm db:generate` | Generate SQL migrations from the Drizzle schema |
| `pnpm db:migrate` | Apply pending migrations |
| `pnpm preflight` | Check node, disk, local API, public URL, TLS expiry |
| `pnpm backup` | SQLite online backup + uploads into `backups/<timestamp>` |

## Documentation

| Doc | Contents |
|---|---|
| [01 — Requirements](docs/01-requirements.md) | Functional/non-functional requirements, decisions log, glossary |
| [02 — Stack & architecture](docs/02-architecture.md) | Stack choices, rejected alternatives, sync protocol, lighting design |
| [03 — Data model](docs/03-data-model.md) | Tables, invariants, wire contracts, asset pipeline |
| [04 — Implementation plan](docs/04-implementation-plan.md) | Phases, file lists, acceptance criteria, risks |
| [05 — Hosting runbook](docs/05-hosting-runbook.md) | Ports, Caddy, coturn, backups, troubleshooting |
| [06 — Devices & touch](docs/06-devices-and-touch.md) | Gestures, hit targets, iOS quirks, accessibility |

## Layout

```
vtt/
├─ apps/server        Fastify + Socket.IO + SQLite
├─ apps/web           React + PixiJS canvas
├─ packages/shared    Zod entities/events, grid math, system definitions
├─ docs/              Requirements through runbooks
└─ scripts/           preflight, serve, backup
```

## Core principles

1. **Local-first.** The host owns the database and the files. No accounts, no telemetry.
2. **One shared truth.** State syncs as small JSON patches with a monotonic `rev`.
3. **Server decides, clients render.** Dice results and permissions are authoritative;
   shadows and animations are computed locally from the same inputs.
4. **Survives a laptop.** Every mutation persists within 500 ms; reconnect resyncs from a snapshot.
5. **Touch is a first-class input.** Pointer events only, pinch/pan from day one.
