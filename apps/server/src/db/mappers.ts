import type { Asset, Campaign, Light, Member, Scene, Session, Token, Wall } from '@vtt/shared'
import type { InferSelectModel } from 'drizzle-orm'
import type { assets, campaigns, lights, members, scenes, sessions, tokens, walls } from './schema'

type CampaignRow = InferSelectModel<typeof campaigns>
type SceneRow = InferSelectModel<typeof scenes>
type AssetRow = InferSelectModel<typeof assets>
type SessionRow = InferSelectModel<typeof sessions>
type MemberRow = InferSelectModel<typeof members>
type TokenRow = InferSelectModel<typeof tokens>
type WallRow = InferSelectModel<typeof walls>
type LightRow = InferSelectModel<typeof lights>

export function toCampaign(row: CampaignRow): Campaign {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    systemId: row.systemId,
    createdAt: row.createdAt,
  }
}

export function toScene(row: SceneRow): Scene {
  return {
    id: row.id,
    campaignId: row.campaignId,
    name: row.name,
    sort: row.sort,
    mapAssetId: row.mapAssetId,
    gridType: row.gridType as Scene['gridType'],
    gridSize: row.gridSize,
    offsetX: row.offsetX,
    offsetY: row.offsetY,
    width: row.width,
    height: row.height,
    ambientLight: row.ambientLight,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function toAsset(row: AssetRow): Asset {
  return {
    id: row.id,
    campaignId: row.campaignId,
    kind: row.kind as Asset['kind'],
    originalName: row.originalName,
    mime: row.mime,
    bytes: row.bytes,
    sha256: row.sha256,
    width: row.width,
    height: row.height,
    hasThumb: row.thumbPath !== null,
    createdAt: row.createdAt,
  }
}

export function toSession(row: SessionRow): Session {
  return {
    id: row.id,
    campaignId: row.campaignId,
    sceneId: row.sceneId,
    status: row.status as Session['status'],
    createdAt: row.createdAt,
    endedAt: row.endedAt,
  }
}

export function toMember(row: MemberRow): Member {
  return {
    id: row.id,
    sessionId: row.sessionId,
    role: row.role as Member['role'],
    displayName: row.displayName,
    color: row.color,
    diceTheme: row.diceTheme,
    lastSeen: row.lastSeen,
  }
}

export function toToken(row: TokenRow): Token {
  return {
    id: row.id,
    sceneId: row.sceneId,
    name: row.name,
    kind: row.kind as Token['kind'],
    assetId: row.assetId,
    x: row.x,
    y: row.y,
    w: row.w,
    h: row.h,
    rotation: row.rotation,
    z: row.z,
    locked: row.locked,
    ownerMemberId: row.ownerMemberId,
    stats: row.stats,
    conditions: row.conditions,
    light: row.light,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function toWall(row: WallRow): Wall {
  return {
    id: row.id,
    sceneId: row.sceneId,
    points: row.points,
    kind: row.kind as Wall['kind'],
    open: row.open,
    blocksLight: row.blocksLight,
    blocksMove: row.blocksMove,
    createdAt: row.createdAt,
  }
}

export function toLight(row: LightRow): Light {
  return {
    id: row.id,
    sceneId: row.sceneId,
    x: row.x,
    y: row.y,
    radius: row.radius,
    color: row.color,
    intensity: row.intensity,
    enabled: row.enabled,
    createdAt: row.createdAt,
  }
}
