import { z } from 'zod'
import {
  Asset,
  Campaign,
  GridType,
  HexOrientation,
  MapKind,
  Member,
  Scene,
  Session,
} from './entities'

/**
 * HTTP request/response contracts. These mirror `docs/03-data-model.md` and are
 * used by both the server (validation) and the web client (types).
 */

export const PublicUser = z.object({ id: z.string(), name: z.string() })
export type PublicUser = z.infer<typeof PublicUser>

export const AuthStatus = z.object({
  setupRequired: z.boolean(),
  user: PublicUser.nullable(),
})
export type AuthStatus = z.infer<typeof AuthStatus>

export const SetupInput = z.object({
  name: z.string().min(1).max(40),
  password: z.string().min(10).max(200),
})
export type SetupInput = z.infer<typeof SetupInput>

export const LoginInput = z.object({
  password: z.string().min(1).max(200),
  /** Six-digit authenticator code, when two-factor sign-in is on. */
  code: z.string().max(10).optional(),
  /** Or one of the single-use recovery codes. */
  recoveryCode: z.string().max(20).optional(),
})
export type LoginInput = z.infer<typeof LoginInput>

export const CampaignInput = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(''),
})
export type CampaignInput = z.infer<typeof CampaignInput>

export const CampaignPatch = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
})
export type CampaignPatch = z.infer<typeof CampaignPatch>

export const CampaignSummary = Campaign.extend({
  sceneCount: z.number().int().nonnegative(),
})
export type CampaignSummary = z.infer<typeof CampaignSummary>

export const SceneInput = z.object({
  name: z.string().min(1).max(120),
  mapKind: MapKind.default('image'),
  /** Drawn scenes only (always a square grid): pixels per cell, and the canvas in cells. */
  gridSize: z.number().int().min(20).max(300).default(100),
  cols: z.number().int().min(1).max(200).default(40),
  rows: z.number().int().min(1).max(200).default(30),
})
/** Every field but the name has a default. */
export type SceneInput = z.input<typeof SceneInput>

export const SceneUpdateInput = z.object({
  name: z.string().min(1).max(120).optional(),
  sort: z.number().int().optional(),
  gridType: GridType.optional(),
  hexOrientation: HexOrientation.optional(),
  gridSize: z.number().positive().max(2000).optional(),
  offsetX: z.number().min(-100_000).max(100_000).optional(),
  offsetY: z.number().min(-100_000).max(100_000).optional(),
  width: z.number().positive().max(100_000).optional(),
  height: z.number().positive().max(100_000).optional(),
  ambientLight: z.number().min(0).max(1).optional(),
  mapAssetId: z.string().nullable().optional(),
  /** Turns a scene that has no map image into a drawn one; there is no way back. */
  mapKind: z.literal('drawn').optional(),
})
export type SceneUpdateInput = z.infer<typeof SceneUpdateInput>

export const InviteInfo = z.object({
  id: z.string(),
  code: z.string(),
  url: z.string(),
  expiresAt: z.number().int(),
  uses: z.number().int(),
  maxUses: z.number().int(),
  revokedAt: z.number().int().nullable(),
})
export type InviteInfo = z.infer<typeof InviteInfo>

export const LiveSession = z.object({
  session: Session,
  invites: z.array(InviteInfo),
})
export type LiveSession = z.infer<typeof LiveSession>

export const CampaignDetail = z.object({
  campaign: CampaignSummary,
  scenes: z.array(Scene),
  assets: z.array(Asset),
  liveSession: LiveSession.nullable(),
})
export type CampaignDetail = z.infer<typeof CampaignDetail>

export const CreateSessionInput = z.object({
  sceneId: z.string().min(1),
  ttlHours: z.number().int().min(1).max(168).default(24),
  maxUses: z.number().int().min(1).max(50).default(10),
})
export type CreateSessionInput = z.infer<typeof CreateSessionInput>

/** Moves a live table to another scene of its campaign. */
export const SwitchSceneInput = z.object({ sceneId: z.string().min(1) })
export type SwitchSceneInput = z.infer<typeof SwitchSceneInput>

export const CreateInviteInput = z.object({
  ttlHours: z.number().int().min(1).max(168).default(24),
  maxUses: z.number().int().min(1).max(50).default(10),
})
export type CreateInviteInput = z.infer<typeof CreateInviteInput>

export const SessionCreated = z.object({
  session: Session,
  invite: InviteInfo,
})
export type SessionCreated = z.infer<typeof SessionCreated>

/** Public preview shown on the join screen before entering a name. */
export const InvitePreview = z.object({
  campaignName: z.string(),
  sceneName: z.string(),
  expiresAt: z.number().int(),
  remainingUses: z.number().int(),
  full: z.boolean(),
})
export type InvitePreview = z.infer<typeof InvitePreview>

export const JoinInput = z.object({
  code: z.string().min(8).max(128),
  displayName: z.string().min(1).max(40).optional(),
  guestKey: z.string().min(8).max(128).optional(),
})
export type JoinInput = z.infer<typeof JoinInput>

export const JoinResult = z.object({
  session: Session,
  campaign: z.object({ id: z.string(), name: z.string() }),
  scene: Scene,
  member: Member,
  /** Client should persist this; it maps a browser to a stable seat. */
  guestKey: z.string(),
  /** Bearer token for the session socket (Phase 2); expires with the session. */
  memberToken: z.string(),
  isGm: z.boolean(),
})
export type JoinResult = z.infer<typeof JoinResult>

export const SessionDetail = z.object({
  session: Session,
  campaign: z.object({ id: z.string(), name: z.string() }),
  scene: Scene,
  invites: z.array(InviteInfo),
})
export type SessionDetail = z.infer<typeof SessionDetail>

export const IceServer = z.object({
  urls: z.union([z.string(), z.array(z.string())]),
  username: z.string().optional(),
  credential: z.string().optional(),
})
export type IceServer = z.infer<typeof IceServer>

export const TurnResponse = z.object({
  enabled: z.boolean(),
  ttl: z.number().int(),
  iceServers: z.array(IceServer),
})
export type TurnResponse = z.infer<typeof TurnResponse>

/** Uniform error envelope. */
export const ApiErrorBody = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
})
export type ApiErrorBody = z.infer<typeof ApiErrorBody>
