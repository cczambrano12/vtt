import {
  SessionState,
  type ChatMessage,
  type Drawing,
  type Fog,
  type Light,
  type Member,
  type PatchOp,
  type RollResult,
  type Scene,
  type Snapshot,
  type Token,
  type Wall,
} from '@vtt/shared'
import { newId } from '@vtt/shared'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { db } from '../db/client'
import type { Floor } from '../mapping/floor'
import { loadDrawing } from './drawing'
import { emptyFogHistory, loadFog, makeFog, type FogHistory } from './fog'
import { lightTimerOps } from './light-timers'
import { VisibilityTracker } from './visibility'
import { toChat, toLight, toMember, toRoll, toScene, toToken, toWall } from '../db/mappers'
import {
  campaigns as campaignsTable,
  chatMessages as chatTable,
  drawings as drawingsTable,
  fogs as fogsTable,
  lights as lightsTable,
  rolls as rollsTable,
  members as membersTable,
  scenes as scenesTable,
  sessions as sessionsTable,
  tokens as tokensTable,
  walls as wallsTable,
} from '../db/schema'

export type DrawHistory = { undo: Floor[]; redo: Floor[] }

type SocketSeat = {
  memberId: string
  role: Member['role']
}

/**
 * The authoritative in-memory state for one live session. Persistence is
 * immediate (SQLite is local and synchronous); the only multi-write path is a
 * batch of patch ops, which is committed row-by-row before the patch is
 * broadcast, so a crash cannot acknowledge state that was never stored.
 */
export class SessionRoom {
  readonly name: string
  readonly campaignId: string
  /** The campaign's ruleset, for dice themes and anything else system-driven. */
  readonly systemId: string
  rev: number
  scene: Scene
  readonly tokens = new Map<string, Token>()
  readonly walls = new Map<string, Wall>()
  readonly lights = new Map<string, Light>()
  readonly members = new Map<string, Member>()
  private readonly seats = new Map<string, SocketSeat>()
  /** Socket id of the GM currently sharing their screen, if any. Not persisted. */
  sharer: string | null = null
  /** Combat tracker and shown handout, persisted on `sessions.state`. */
  state: SessionState = { combat: null, handout: null }
  /** The floor of a drawn scene; null when the scene shows an image. */
  drawing: Drawing | null = null
  /** Earlier and undone floors of this drawing. Not persisted. */
  drawHistory: DrawHistory = { undo: [], redo: [] }
  /** Where the GM erased the darkness. */
  fog: Fog
  /** Earlier and undone states of the erased darkness. Not persisted. */
  fogHistory: FogHistory = emptyFogHistory()
  /** Bumped by every wall change; visibility caches key on it. */
  wallsVersion = 0
  /** What each player is allowed to see, and what they were last sent. */
  readonly visibility = new VisibilityTracker()

  private constructor(
    readonly sessionId: string,
    campaignId: string,
    systemId: string,
    rev: number,
    scene: Scene,
    members: Member[],
  ) {
    this.name = `session:${sessionId}`
    this.campaignId = campaignId
    this.systemId = systemId
    this.rev = rev
    this.scene = scene
    this.fog = makeFog(scene.id, [])
    for (const member of members) this.members.set(member.id, member)
  }

  /** Everything that belongs to the current scene, from the database. */
  private loadContent(): void {
    const { id, mapKind } = this.scene
    this.tokens.clear()
    this.walls.clear()
    this.lights.clear()
    for (const row of db.select().from(tokensTable).where(eq(tokensTable.sceneId, id)).all()) {
      this.tokens.set(row.id, toToken(row))
    }
    for (const row of db.select().from(wallsTable).where(eq(wallsTable.sceneId, id)).all()) {
      this.walls.set(row.id, toWall(row))
    }
    for (const row of db.select().from(lightsTable).where(eq(lightsTable.sceneId, id)).all()) {
      this.lights.set(row.id, toLight(row))
    }
    this.drawing = mapKind === 'drawn' ? loadDrawing(id) : null
    this.drawHistory = { undo: [], redo: [] }
    this.fog = loadFog(id)
    this.fogHistory = emptyFogHistory()
    this.wallsVersion += 1
  }

  /**
   * Applies light timers that came due while nobody had the scene open. Only
   * for a room nobody is being sent patches for yet (load, or just before
   * everyone gets a fresh snapshot); the open room is swept by the registry.
   */
  settleLightTimers(now = Date.now()): void {
    const ops = lightTimerOps(this.tokens.values(), now)
    if (ops.length > 0) this.commit(ops)
  }

  /** Takes over the scene and revision the session row now has (see `switchScene`). */
  reload(): void {
    const session = db
      .select()
      .from(sessionsTable)
      .where(eq(sessionsTable.id, this.sessionId))
      .get()
    if (!session) throw new Error(`Session ${this.sessionId} not found`)
    this.scene = loadScene(session.sceneId)
    this.rev = session.rev
    this.state = parseSessionState(session.state)
    this.loadContent()
    this.settleLightTimers()
  }

  static load(sessionId: string): SessionRoom {
    const session = db.select().from(sessionsTable).where(eq(sessionsTable.id, sessionId)).get()
    if (!session) throw new Error(`Session ${sessionId} not found`)
    if (session.status !== 'live') throw new Error(`Session ${sessionId} has ended`)

    const memberRows = db
      .select()
      .from(membersTable)
      .where(and(eq(membersTable.sessionId, sessionId), isNull(membersTable.bannedAt)))
      .all()
    const campaign = db
      .select({ systemId: campaignsTable.systemId })
      .from(campaignsTable)
      .where(eq(campaignsTable.id, session.campaignId))
      .get()

    const room = new SessionRoom(
      sessionId,
      session.campaignId,
      campaign?.systemId ?? 'shadowdark',
      session.rev,
      loadScene(session.sceneId),
      memberRows.map(toMember),
    )
    room.loadContent()
    room.state = parseSessionState(session.state)
    room.settleLightTimers()
    return room
  }

  /* ------------------------------ members ------------------------------- */

  upsertMember(member: Member): void {
    this.members.set(member.id, member)
  }

  attach(socketId: string, memberId: string): void {
    const member = this.members.get(memberId)
    if (!member) throw new Error(`Member ${memberId} is not in this room`)
    this.seats.set(socketId, { memberId, role: member.role })
  }

  detach(socketId: string): void {
    this.seats.delete(socketId)
  }

  /** Socket ids currently seated as `memberId`. */
  socketsOf(memberId: string): string[] {
    return [...this.seats].filter(([, seat]) => seat.memberId === memberId).map(([id]) => id)
  }

  /** Every seated socket with its seat. */
  seatEntries(): [string, SocketSeat][] {
    return [...this.seats]
  }

  hasSocket(socketId: string): boolean {
    return this.seats.has(socketId)
  }

  /** Socket ids whose seat matches, e.g. the GM's sockets for a secret roll. */
  socketsWhere(match: (seat: { memberId: string; role: Member['role'] }) => boolean): string[] {
    return [...this.seats].filter(([, seat]) => match(seat)).map(([id]) => id)
  }

  get size(): number {
    return this.seats.size
  }

  onlineMemberIds(): Set<string> {
    return new Set([...this.seats.values()].map((seat) => seat.memberId))
  }

  /** Seated members with a live socket, in join order. */
  presence(): Member[] {
    const online = this.onlineMemberIds()
    return [...this.members.values()].filter((member) => online.has(member.id))
  }

  hasGm(): boolean {
    return [...this.seats.values()].some((seat) => seat.role === 'gm')
  }

  /* ------------------------------ read side ----------------------------- */

  snapshot(selfMemberId: string, isGm: boolean): Snapshot {
    return {
      rev: this.rev,
      scene: this.scene,
      tokens: [...this.tokens.values()],
      walls: [...this.walls.values()],
      lights: [...this.lights.values()],
      members: [...this.members.values()],
      isGm,
      selfMemberId,
      recentRolls: this.recentRolls(selfMemberId, isGm),
      recentChat: this.recentChat(selfMemberId, isGm),
      state: this.state,
      drawing: this.drawing,
      fog: this.fog,
      serverNow: Date.now(),
    }
  }

  /** The last chat messages this member may see: whispers only for the GM and the sender. */
  recentChat(selfMemberId: string, isGm: boolean, limit = 100): ChatMessage[] {
    const rows = db
      .select()
      .from(chatTable)
      .where(eq(chatTable.sessionId, this.sessionId))
      .orderBy(desc(chatTable.createdAt), desc(chatTable.id))
      .limit(limit * 2)
      .all()
    return rows
      .map(toChat)
      .filter((message) => !message.whisper || isGm || message.memberId === selfMemberId)
      .slice(0, limit)
      .reverse()
  }

  /** The last rolls this member may see: secret ones only for the GM and the roller. */
  recentRolls(selfMemberId: string, isGm: boolean, limit = 30): RollResult[] {
    const rows = db
      .select()
      .from(rollsTable)
      .where(eq(rollsTable.sessionId, this.sessionId))
      .orderBy(desc(rollsTable.createdAt), desc(rollsTable.id))
      .limit(limit * 2)
      .all()
    return rows
      .map(toRoll)
      .filter((roll) => !roll.secret || isGm || roll.memberId === selfMemberId)
      .slice(0, limit)
      .reverse()
  }

  /* ----------------------------- write side ----------------------------- */

  /**
   * Commits `ops` to SQLite, then returns the patch revision. The rows, the new
   * `sessions.rev` and `scenes.updated_at` are written in one transaction, so a
   * crash can never persist a batch without its revision (or vice versa).
   */
  commit(ops: PatchOp[]): number {
    const rev = this.rev + 1
    const now = Date.now()
    let sceneWritten = false
    db.transaction((tx) => {
      for (const op of ops) {
        if (op.op === 'put') {
          if (op.coll === 'tokens') this.writeToken(tx, op.data as Token)
          else if (op.coll === 'walls') this.writeWall(tx, op.data as Wall)
          else if (op.coll === 'lights') this.writeLight(tx, op.data as Light)
          else if (op.coll === 'scene') {
            this.writeScene(tx, op.data as Scene)
            sceneWritten = true
          } else if (op.coll === 'drawing') this.writeDrawing(tx, op.data as Drawing)
          else if (op.coll === 'fog') this.writeFog(tx, op.data as Fog)
          else if (op.coll === 'session') {
            tx.update(sessionsTable)
              .set({ state: op.data })
              .where(eq(sessionsTable.id, this.sessionId))
              .run()
          }
        } else if (op.coll === 'tokens') {
          tx.delete(tokensTable).where(eq(tokensTable.id, op.id)).run()
        } else if (op.coll === 'walls') {
          tx.delete(wallsTable).where(eq(wallsTable.id, op.id)).run()
        } else if (op.coll === 'lights') {
          tx.delete(lightsTable).where(eq(lightsTable.id, op.id)).run()
        }
      }
      tx.update(sessionsTable).set({ rev }).where(eq(sessionsTable.id, this.sessionId)).run()
      if (!sceneWritten) {
        tx.update(scenesTable)
          .set({ updatedAt: now })
          .where(eq(scenesTable.id, this.scene.id))
          .run()
      }
    })

    for (const op of ops) {
      if (op.coll === 'walls') this.wallsVersion += 1
      if (op.op === 'put') {
        if (op.coll === 'tokens') this.tokens.set(op.id, op.data as Token)
        else if (op.coll === 'walls') this.walls.set(op.id, op.data as Wall)
        else if (op.coll === 'lights') this.lights.set(op.id, op.data as Light)
        else if (op.coll === 'scene') this.scene = op.data as Scene
        else if (op.coll === 'session') this.state = op.data as SessionState
        else if (op.coll === 'drawing') this.drawing = op.data as Drawing
        else if (op.coll === 'fog') this.fog = op.data as Fog
      } else if (op.coll === 'tokens') {
        this.tokens.delete(op.id)
      } else if (op.coll === 'walls') {
        this.walls.delete(op.id)
      } else if (op.coll === 'lights') {
        this.lights.delete(op.id)
      }
    }

    if (!sceneWritten) this.scene = { ...this.scene, updatedAt: now }
    this.rev = rev
    return rev
  }

  private writeToken(tx: DbTx, token: Token): void {
    const shared = {
      name: token.name,
      kind: token.kind,
      assetId: token.assetId,
      x: token.x,
      y: token.y,
      w: token.w,
      h: token.h,
      rotation: token.rotation,
      z: token.z,
      locked: token.locked,
      ownerMemberId: token.ownerMemberId,
      stats: token.stats,
      conditions: token.conditions,
      light: token.light,
      updatedAt: token.updatedAt,
    }
    tx.insert(tokensTable)
      .values({ id: token.id, sceneId: token.sceneId, createdAt: token.createdAt, ...shared })
      .onConflictDoUpdate({ target: tokensTable.id, set: shared })
      .run()
  }

  private writeWall(tx: DbTx, wall: Wall): void {
    const shared = {
      points: wall.points,
      kind: wall.kind,
      open: wall.open,
      blocksLight: wall.blocksLight,
      blocksMove: wall.blocksMove,
      secret: wall.secret,
      source: wall.source,
    }
    tx.insert(wallsTable)
      .values({ id: wall.id, sceneId: wall.sceneId, createdAt: wall.createdAt, ...shared })
      .onConflictDoUpdate({ target: wallsTable.id, set: shared })
      .run()
  }

  private writeLight(tx: DbTx, light: Light): void {
    const shared = {
      x: light.x,
      y: light.y,
      radius: light.radius,
      color: light.color,
      intensity: light.intensity,
      enabled: light.enabled,
    }
    tx.insert(lightsTable)
      .values({ id: light.id, sceneId: light.sceneId, createdAt: light.createdAt, ...shared })
      .onConflictDoUpdate({ target: lightsTable.id, set: shared })
      .run()
  }

  private writeDrawing(tx: DbTx, drawing: Drawing): void {
    const shared = { rings: drawing.rings, updatedAt: drawing.updatedAt }
    tx.insert(drawingsTable)
      .values({ sceneId: drawing.sceneId, ...shared })
      .onConflictDoUpdate({ target: drawingsTable.sceneId, set: shared })
      .run()
  }

  private writeFog(tx: DbTx, fog: Fog): void {
    const shared = { rings: fog.rings, updatedAt: fog.updatedAt }
    tx.insert(fogsTable)
      .values({ sceneId: fog.sceneId, ...shared })
      .onConflictDoUpdate({ target: fogsTable.sceneId, set: shared })
      .run()
  }

  private writeScene(tx: DbTx, scene: Scene): void {
    tx.update(scenesTable)
      .set({
        name: scene.name,
        sort: scene.sort,
        mapKind: scene.mapKind,
        mapAssetId: scene.mapAssetId,
        gridType: scene.gridType,
        hexOrientation: scene.hexOrientation,
        gridSize: scene.gridSize,
        offsetX: scene.offsetX,
        offsetY: scene.offsetY,
        width: scene.width,
        height: scene.height,
        ambientLight: scene.ambientLight,
        revealedHexes: scene.revealedHexes,
        updatedAt: scene.updatedAt,
      })
      .where(eq(scenesTable.id, scene.id))
      .run()
  }
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0]

function loadScene(sceneId: string): Scene {
  const row = db.select().from(scenesTable).where(eq(scenesTable.id, sceneId)).get()
  if (!row) throw new Error(`Scene ${sceneId} not found`)
  return toScene(row)
}

export function parseSessionState(stored: unknown): SessionState {
  const parsed = SessionState.safeParse(stored ?? {})
  return parsed.success ? parsed.data : { combat: null, handout: null }
}

/** GM seats are synthetic member rows so presence, chat and rolls share one shape. */
export function ensureGmMember(sessionId: string, user: { id: string; name: string }): Member {
  const now = Date.now()
  const existing = db
    .select()
    .from(membersTable)
    .where(and(eq(membersTable.sessionId, sessionId), eq(membersTable.userId, user.id)))
    .get()

  if (existing) {
    if (existing.displayName !== user.name) {
      db.update(membersTable)
        .set({ displayName: user.name, lastSeen: now })
        .where(eq(membersTable.id, existing.id))
        .run()
      return toMember({ ...existing, displayName: user.name, lastSeen: now })
    }
    return toMember(existing)
  }

  const id = newId('mem')
  db.insert(membersTable)
    .values({
      id,
      sessionId,
      role: 'gm',
      displayName: user.name,
      color: '#c9a227',
      diceTheme: 'obsidian',
      guestKey: `gm_${user.id}`,
      userId: user.id,
      lastSeen: now,
    })
    .run()

  return {
    id,
    sessionId,
    role: 'gm',
    displayName: user.name,
    color: '#c9a227',
    diceTheme: 'obsidian',
    lastSeen: now,
  }
}
