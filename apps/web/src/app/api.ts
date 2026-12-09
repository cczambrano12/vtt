import type {
  Asset,
  AuthStatus,
  CampaignDetail,
  CampaignSummary,
  CreateInviteInput,
  CreateSessionInput,
  InviteInfo,
  InvitePreview,
  JoinResult,
  RulesDoc,
  RulesIndex,
  RulesSearchResult,
  Scene,
  SceneInput,
  Session,
  SessionCreated,
  SessionDetail,
  TurnResponse,
} from '@vtt/shared'
import { t } from '../i18n'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'application/json')
  if (init.body !== undefined && !(init.body instanceof FormData)) {
    headers.set('content-type', 'application/json')
  }

  let response: Response
  try {
    response = await fetch(path, { credentials: 'include', ...init, headers })
  } catch {
    throw new ApiError(0, 'offline', t('api.offline'))
  }

  if (response.status === 204) return undefined as T

  const text = await response.text()
  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = null
    }
  }

  if (!response.ok) {
    const error = (body ?? {}) as { code?: string; message?: string; details?: unknown }
    throw new ApiError(
      response.status,
      error.code ?? 'error',
      error.message ?? t('api.failed', { status: response.status }),
      error.details,
    )
  }

  return body as T
}

const json = (value: unknown): RequestInit => ({ body: JSON.stringify(value) })

/* ------------------------------- auth ---------------------------------- */

export const getAuth = () => request<AuthStatus>('/api/auth/me')

export const setup = (input: { name: string; password: string }) =>
  request<AuthStatus>('/api/auth/setup', { method: 'POST', ...json(input) })

export const login = (password: string, second?: { code?: string; recoveryCode?: string }) =>
  request<AuthStatus>('/api/auth/login', { method: 'POST', ...json({ password, ...second }) })

export type TotpStatus = { enabled: boolean; recoveryCodesLeft: number }

export const getTotp = () => request<TotpStatus>('/api/auth/totp')
export const setupTotp = (password: string) =>
  request<{ secret: string; otpauthUrl: string }>('/api/auth/totp/setup', {
    method: 'POST',
    ...json({ password }),
  })
export const enableTotp = (code: string) =>
  request<{ enabled: true; recoveryCodes: string[] }>('/api/auth/totp/enable', {
    method: 'POST',
    ...json({ code }),
  })
export const disableTotp = (password: string, code: string) =>
  request<{ enabled: false }>('/api/auth/totp/disable', {
    method: 'POST',
    ...json({ password, code }),
  })

export const logout = () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' })

/* ----------------------------- campaigns -------------------------------- */

export const listCampaigns = () => request<{ campaigns: CampaignSummary[] }>('/api/campaigns')

export const getCampaign = (id: string) => request<CampaignDetail>(`/api/campaigns/${id}`)

export const createCampaign = (input: { name: string; description?: string }) =>
  request<CampaignDetail>('/api/campaigns', { method: 'POST', ...json(input) })

export const updateCampaign = (id: string, input: { name?: string; description?: string }) =>
  request<{ campaign: CampaignSummary }>(`/api/campaigns/${id}`, {
    method: 'PATCH',
    ...json(input),
  })

export const deleteCampaign = (id: string) =>
  request<void>(`/api/campaigns/${id}`, { method: 'DELETE' })

/* ------------------------------- scenes --------------------------------- */

export const createScene = (campaignId: string, input: SceneInput) =>
  request<{ scene: Scene }>(`/api/campaigns/${campaignId}/scenes`, {
    method: 'POST',
    ...json(input),
  })

export const updateScene = (
  id: string,
  patch: Partial<{
    name: string
    sort: number
    gridType: 'square' | 'hex' | 'none'
    hexOrientation: 'pointy' | 'flat'
    gridSize: number
    offsetX: number
    offsetY: number
    width: number
    height: number
    ambientLight: number
    mapAssetId: string | null
    mapKind: 'drawn'
  }>,
) => request<{ scene: Scene }>(`/api/scenes/${id}`, { method: 'PATCH', ...json(patch) })

/** The floor of a drawn scene; `updatedAt` makes a changed map a new picture. */
export const sceneThumbUrl = (scene: Scene) =>
  `/api/scenes/${scene.id}/thumb.svg?v=${scene.updatedAt}`

export const deleteScene = (id: string) => request<void>(`/api/scenes/${id}`, { method: 'DELETE' })

/* ------------------------------- assets --------------------------------- */

export const uploadAsset = (campaignId: string, file: File, kind: Asset['kind']) => {
  const form = new FormData()
  form.append('file', file, file.name)
  return request<{ asset: Asset }>(
    `/api/campaigns/${campaignId}/assets?kind=${encodeURIComponent(kind)}`,
    { method: 'POST', body: form },
  )
}

/** Download URL for a campaign export (.vtt.zip); the GM cookie authorizes it. */
export const campaignExportUrl = (id: string) => `/api/campaigns/${id}/export`

export const importCampaign = (file: File) => {
  const form = new FormData()
  form.append('file', file)
  return request<{ campaign: { id: string; name: string } }>('/api/campaigns/import', {
    method: 'POST',
    body: form,
  })
}

export const deleteAsset = (id: string) => request<void>(`/api/assets/${id}`, { method: 'DELETE' })

export const assetFileUrl = (id: string) => `/api/assets/${id}/file`
export const assetThumbUrl = (id: string) => `/api/assets/${id}/thumb`
export const assetPreviewUrl = (id: string) => `/api/assets/${id}/preview`

/* ------------------------------ sessions -------------------------------- */

export const createSession = (campaignId: string, input: CreateSessionInput) =>
  request<SessionCreated>(`/api/campaigns/${campaignId}/sessions`, {
    method: 'POST',
    ...json(input),
  })

export const getSession = (id: string) => request<SessionDetail>(`/api/sessions/${id}`)

export const createInvite = (sessionId: string, input: CreateInviteInput) =>
  request<{ invite: InviteInfo }>(`/api/sessions/${sessionId}/invites`, {
    method: 'POST',
    ...json(input),
  })

export const revokeInvite = (id: string) =>
  request<{ invite: InviteInfo }>(`/api/invites/${id}/revoke`, { method: 'POST' })

/** Moves the live table to another scene; everyone at it follows at once. */
export const switchScene = (id: string, sceneId: string) =>
  request<{ session: Session }>(`/api/sessions/${id}/scene`, {
    method: 'POST',
    ...json({ sceneId }),
  })

export const endSession = (id: string) =>
  request<{ session: Session }>(`/api/sessions/${id}/end`, { method: 'POST' })

/* -------------------------------- join ---------------------------------- */

export const getJoinPreview = (code: string) =>
  request<InvitePreview>(`/api/join/${encodeURIComponent(code)}`)

export const joinSession = (code: string, input: { displayName?: string; guestKey?: string }) =>
  request<JoinResult>(`/api/join/${encodeURIComponent(code)}`, {
    method: 'POST',
    ...json(input),
  })

/* -------------------------------- turn ---------------------------------- */

export const getTurn = (memberToken?: string) =>
  request<TurnResponse>('/api/turn', {
    headers: memberToken ? { 'x-member-token': memberToken } : undefined,
  })

/* -------------------------------- rules --------------------------------- */

/** GM: the cookie. Player: the seat's member token. */
const asReader = (memberToken?: string): RequestInit =>
  memberToken ? { headers: { 'x-member-token': memberToken } } : {}

export const getRulesIndex = (campaignId: string, memberToken?: string) =>
  request<RulesIndex>(`/api/campaigns/${campaignId}/rules`, asReader(memberToken))

export const getRulesDoc = (campaignId: string, path: string, memberToken?: string) =>
  request<RulesDoc>(
    `/api/campaigns/${campaignId}/rules/doc?path=${encodeURIComponent(path)}`,
    asReader(memberToken),
  )

export const searchRules = (campaignId: string, query: string, memberToken?: string) =>
  request<RulesSearchResult>(
    `/api/campaigns/${campaignId}/rules/search?q=${encodeURIComponent(query)}`,
    asReader(memberToken),
  )

export const rulesImageUrl = (campaignId: string, path: string) =>
  `/api/campaigns/${campaignId}/rules/image?path=${encodeURIComponent(path)}`

/* ------------------------------- storage -------------------------------- */

const GUEST_KEY = 'vtt.guestKey'
const DISPLAY_NAME = 'vtt.displayName'
const memberKey = (sessionId: string) => `vtt.member.${sessionId}`

export function getGuestKey(): string {
  const existing = localStorage.getItem(GUEST_KEY)
  if (existing && existing.length >= 8) return existing
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  const value = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  localStorage.setItem(GUEST_KEY, value)
  return value
}

export const getStoredName = () => localStorage.getItem(DISPLAY_NAME) ?? ''
export const setStoredName = (name: string) => localStorage.setItem(DISPLAY_NAME, name)

export function storeMember(result: JoinResult): void {
  localStorage.setItem(memberKey(result.session.id), JSON.stringify(result))
}

export function loadMember(sessionId: string): JoinResult | null {
  const raw = localStorage.getItem(memberKey(sessionId))
  if (!raw) return null
  try {
    return JSON.parse(raw) as JoinResult
  } catch {
    return null
  }
}

/** The scene a reload starts from until the table answers; the GM may have switched it. */
export function rememberScene(sessionId: string, scene: Scene): void {
  const member = loadMember(sessionId)
  if (!member || member.scene.id === scene.id) return
  localStorage.setItem(memberKey(sessionId), JSON.stringify({ ...member, scene }))
}
