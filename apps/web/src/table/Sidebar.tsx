import { useMutation, useQuery } from '@tanstack/react-query'
import {
  HEX_WIDTH,
  feetToPixels,
  LIGHT_DEFAULT_DURATION_MS,
  LIGHT_FADE_MS,
  LIGHT_MAX_DURATION_MS,
  LIGHT_PRESETS,
  PLAYER_LIGHT_MAX_FEET,
  pixelsToFeet,
  shadowdark,
  type Asset,
  type Member,
  type Scene,
  type Token,
  type TokenPatch,
} from '@vtt/shared'
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { getCampaign, assetThumbUrl, updateScene } from '../app/api'
import { sendIntent } from '../app/socket'
import { serverNow } from '../app/clock'
import { useTableStore } from '../store/table'
import { ConfirmButton, ErrorNote } from '../ui/common'
import { KIND_CSS, kindLabel, SIZE_PRESETS, tokenSizeForCells } from './token-visuals'
import { tKey, useT } from '../i18n'
import { conditionLabel } from '../i18n/localize'
import type { GridPreview } from './layers/grid'
import { COLORS, INTENSITIES, RADII_FEET } from './LightPanel'

/** At or above this ambient level the lighting layer is off (Day). */
const DAYLIGHT = 0.999

type TokenKind = Token['kind']

const KINDS: TokenKind[] = ['pc', 'npc', 'monster', 'object']

export type SidebarProps = {
  scene: Scene
  tokens: Token[]
  selectedIds: string[]
  members: Member[]
  isGm: boolean
  selfMemberId: string | null
  center: () => { x: number; y: number }
  onClose: () => void
  /** Ids of members with a live socket. */
  online: string[]
  /** The active tool's controls (the wall panel), shown above everything else. */
  toolPanel?: ReactNode
  /** GM lighting controls. */
  lightingPanel?: ReactNode
  /** The session log (chat and rolls), for everyone. */
  chatPanel?: ReactNode
  /** GM handouts. */
  handoutsPanel?: ReactNode
  /** GM grid calibration: open, and the draft to draw over the map. */
  calibrating?: boolean
  onCalibrating?: (open: boolean) => void
  onGridPreview?: (preview: GridPreview | null) => void
}

export function Sidebar({
  scene,
  tokens,
  selectedIds,
  members,
  isGm,
  selfMemberId,
  center,
  onClose,
  online,
  toolPanel,
  lightingPanel,
  chatPanel,
  handoutsPanel,
  calibrating,
  onCalibrating,
  onGridPreview,
}: SidebarProps) {
  const t = useT()
  const selected =
    selectedIds.length === 1 ? tokens.find((token) => token.id === selectedIds[0]) : undefined

  return (
    <aside className="table-sidebar" aria-label={t('sb.controls')}>
      <div className="sidebar-head">
        <p className="eyebrow">{t('sb.table')}</p>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onClose}
          aria-label={t('sb.close')}
        >
          ×
        </button>
      </div>

      {toolPanel}
      {!isGm && chatPanel}
      {lightingPanel}
      {isGm && <AddTokenForm scene={scene} tokens={tokens} members={members} center={center} />}
      {isGm && onCalibrating && onGridPreview && (
        <GridPanel
          key={scene.id}
          scene={scene}
          open={calibrating ?? false}
          onOpen={onCalibrating}
          onPreview={onGridPreview}
        />
      )}
      {isGm && selectedIds.length > 1 && (
        <MultiSelection tokens={tokens} selectedIds={selectedIds} />
      )}
      {selected && (
        <TokenPanel
          scene={scene}
          token={selected}
          tokens={tokens}
          members={members}
          isGm={isGm}
          selfMemberId={selfMemberId}
        />
      )}
      {!selected && selectedIds.length === 0 && !isGm && (
        <p className="muted small">{t('sb.playerHint')}</p>
      )}
      {isGm && selectedIds.length === 0 && <p className="muted small">{t('sb.gmHint')}</p>}
      {isGm && handoutsPanel}
      {isGm && chatPanel}
      {isGm && <RosterPanel members={members} online={online} />}
    </aside>
  )
}

/* -------------------------------- token HP -------------------------------- */

function TokenHp({
  token,
  disabled,
  patch,
}: {
  token: Token
  disabled: boolean
  patch: (value: TokenPatch) => void
}) {
  const t = useT()
  const hp = Number(token.stats.hp)
  const max = Number(token.stats.maxHp)
  const known = Number.isFinite(hp) && Number.isFinite(max) && max > 0
  const [maxDraft, setMaxDraft] = useState(known ? String(max) : '')
  useEffect(() => setMaxDraft(known ? String(max) : ''), [token.id, known, max])

  const set = (next: Partial<{ hp: number; maxHp: number }>) =>
    patch({ stats: { ...token.stats, ...next } })
  const change = (delta: number) => {
    if (!known) return
    set({ hp: Math.max(0, Math.min(max, hp + delta)) })
  }

  return (
    <div data-testid="token-hp">
      <p className="sidebar-label">
        {t('hp.label', known ? { hp, max } : { hp: null, max: null })}
      </p>
      <div className="row wrap">
        {known &&
          [-5, -1, 1, 5].map((delta) => (
            <button
              key={delta}
              type="button"
              className="chip"
              disabled={disabled}
              onClick={() => change(delta)}
              data-testid={`token-hp-${delta > 0 ? 'plus' : 'minus'}${Math.abs(delta)}`}
            >
              {delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`}
            </button>
          ))}
        <form
          className="inline-field"
          onSubmit={(event) => {
            event.preventDefault()
            const value = Number.parseInt(maxDraft, 10)
            if (Number.isFinite(value) && value > 0) {
              set({ maxHp: value, hp: known ? Math.min(hp, value) : value })
            }
          }}
        >
          <span>{t('hp.max')}</span>
          <input
            inputMode="numeric"
            value={maxDraft}
            disabled={disabled}
            onChange={(event) => setMaxDraft(event.target.value)}
            aria-label={t('hp.maxLabel')}
            data-testid="token-hp-max"
          />
        </form>
      </div>
    </div>
  )
}

/* ------------------------------ token light ------------------------------ */

function TokenLight({
  scene,
  token,
  isGm,
  disabled,
  patch,
}: {
  scene: Scene
  token: Token
  isGm: boolean
  disabled: boolean
  patch: (value: TokenPatch) => void
}) {
  const t = useT()
  const grid = { type: scene.gridType, size: scene.gridSize }
  const light = token.light
  const presets = LIGHT_PRESETS.filter((preset) => isGm || preset.feet <= PLAYER_LIGHT_MAX_FEET)
  const feet = light ? pixelsToFeet(light.radius, grid) : 0
  const set = (change: Partial<NonNullable<Token['light']>>) => {
    if (light) patch({ light: { ...light, ...change, enabled: true } })
  }
  const activeKey =
    light?.enabled &&
    presets.find(
      (preset) =>
        preset.color.toLowerCase() === light.color.toLowerCase() &&
        Math.abs(feetToPixels(preset.feet, grid) - light.radius) < 1,
    )?.key

  return (
    <div className="token-light" data-testid="token-light">
      <p className="sidebar-label">
        {t('tl.label', { feet: light?.enabled ? pixelsToFeet(light.radius, grid) : null })}
      </p>
      <div className="row wrap">
        <button
          type="button"
          className={`chip${!light?.enabled ? ' active' : ''}`}
          disabled={disabled}
          onClick={() => patch({ light: light ? { ...light, enabled: false } : null })}
          data-testid="token-light-off"
        >
          {t('tl.off')}
        </button>
        {presets.map((preset) => (
          <button
            key={preset.key}
            type="button"
            className={`chip${activeKey === preset.key ? ' active' : ''}`}
            disabled={disabled}
            title={t('common.ft', { n: preset.feet })}
            onClick={() =>
              patch({
                light: {
                  enabled: true,
                  radius: feetToPixels(preset.feet, grid),
                  color: preset.color,
                  intensity: preset.intensity,
                },
              })
            }
            data-testid={`token-light-${preset.key}`}
          >
            <span className="token-swatch" style={{ background: preset.color }} />
            {tKey(`light.${preset.key}`, preset.label)}
          </button>
        ))}
      </div>

      {light?.enabled && (
        <>
          <div className="chip-row" role="group" aria-label={t('lights.radius')}>
            {RADII_FEET.filter((value) => isGm || value <= PLAYER_LIGHT_MAX_FEET).map((value) => (
              <button
                key={value}
                type="button"
                className={`chip${feet === value ? ' active' : ''}`}
                disabled={disabled}
                onClick={() => set({ radius: feetToPixels(value, grid) })}
                data-testid={`token-light-radius-${value}`}
              >
                {t('common.ft', { n: value })}
              </button>
            ))}
          </div>
          <div className="chip-row" role="group" aria-label={t('lights.colour')}>
            {COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`chip${light.color.toLowerCase() === color ? ' active' : ''}`}
                disabled={disabled}
                onClick={() => set({ color })}
                aria-label={t('lights.colourOf', { color })}
              >
                <span className="token-swatch" style={{ background: color }} />
              </button>
            ))}
            {INTENSITIES.map((value) => (
              <button
                key={value}
                type="button"
                className={`chip${Math.abs(light.intensity - value) < 0.01 ? ' active' : ''}`}
                disabled={disabled}
                onClick={() => set({ intensity: value })}
                title={t('lights.brightness')}
              >
                {Math.round(value * 100)}%
              </button>
            ))}
          </div>
          <p className="muted small">{t('tl.follows')}</p>
          {isGm && <LightTimer token={token} light={light} />}
        </>
      )}

      {light?.enabled && scene.ambientLight >= DAYLIGHT && (
        <div className="note small" role="status" data-testid="token-light-daylight">
          {isGm ? t('tl.dayGm') : t('tl.dayPlayer')}
          {isGm && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => sendIntent('scene:update', { patch: { ambientLight: 0.2 } })}
              data-testid="token-light-dim"
            >
              {t('tl.makeDim')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** `h:mm:ss`, or `m:ss` under an hour. */
function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

const MAX_MINUTES = LIGHT_MAX_DURATION_MS / 60_000

/** GM only: how long the token's light has left, a new burn time, and the reset to one hour. */
function LightTimer({ token, light }: { token: Token; light: NonNullable<Token['light']> }) {
  const t = useT()
  const [now, setNow] = useState(serverNow)
  const [minutes, setMinutes] = useState('')
  useEffect(() => {
    const timer = setInterval(() => setNow(serverNow()), 1000)
    return () => clearInterval(timer)
  }, [])

  const relight = (durationMs: number | null) =>
    sendIntent('token:lightTimer', { id: token.id, durationMs })
  const typed = Number(minutes)
  const valid = Number.isInteger(typed) && typed >= 1 && typed <= MAX_MINUTES
  const left = light.expiresAt == null ? null : light.expiresAt - now

  return (
    <div className="light-timer" data-testid="token-light-timer">
      <p className="sidebar-label">
        {left === null ? (
          t('tl.timerNone')
        ) : (
          <>
            {t('tl.timerLeft')}{' '}
            <strong
              className={left < LIGHT_FADE_MS ? 'light-timer-low' : undefined}
              data-testid="token-light-remaining"
            >
              {formatRemaining(left)}
            </strong>
            {left < LIGHT_FADE_MS && <> · {t('tl.timerDimming')}</>}
          </>
        )}
      </p>
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid) return
          relight(typed * 60_000)
          setMinutes('')
        }}
      >
        <label className="inline-field">
          <span>{t('tl.timerSet')}</span>
          <input
            type="number"
            min={1}
            max={MAX_MINUTES}
            inputMode="numeric"
            placeholder={String(
              Math.round((light.durationMs ?? LIGHT_DEFAULT_DURATION_MS) / 60_000),
            )}
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
            aria-label={t('tl.timerMinutes')}
            data-testid="token-light-minutes"
          />
          <span>{t('tl.timerMin')}</span>
        </label>
        <button type="submit" className="btn btn-sm" disabled={!valid}>
          {t('tl.timerApply')}
        </button>
      </form>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => relight(LIGHT_DEFAULT_DURATION_MS)}
        data-testid="token-light-reset"
      >
        {t('tl.timerReset')}
      </button>
      <button
        type="button"
        className={`btn btn-sm${light.durationMs === null ? ' active' : ''}`}
        disabled={light.durationMs === null}
        onClick={() => relight(null)}
        data-testid="token-light-forever"
      >
        {t('tl.timerForever')}
      </button>
    </div>
  )
}

/* ------------------------------- lighting -------------------------------- */

const AMBIENT_LEVELS: { key: 'dark' | 'dim' | 'twilight' | 'day'; value: number }[] = [
  { key: 'dark', value: 0 },
  { key: 'dim', value: 0.2 },
  { key: 'twilight', value: 0.5 },
  { key: 'day', value: 1 },
]

export function LightingPanel({
  scene,
  preview,
  onPreview,
}: {
  scene: Scene
  preview: boolean
  onPreview: (on: boolean) => void
}) {
  const t = useT()
  const nearest = AMBIENT_LEVELS.reduce((best, level) =>
    Math.abs(level.value - scene.ambientLight) < Math.abs(best.value - scene.ambientLight)
      ? level
      : best,
  )
  return (
    <section className="sidebar-section" data-testid="lighting-panel">
      <p className="sidebar-title">{t('amb.title')}</p>
      <div className="chip-row" role="radiogroup" aria-label={t('amb.ambient')}>
        {AMBIENT_LEVELS.map((level) => (
          <button
            key={level.key}
            type="button"
            role="radio"
            aria-checked={nearest === level}
            className={`chip${nearest === level ? ' active' : ''}`}
            title={t(`amb.hint.${level.key}`)}
            onClick={() => sendIntent('scene:update', { patch: { ambientLight: level.value } })}
            data-testid={`ambient-${level.key}`}
          >
            {t(`amb.${level.key}`)}
          </button>
        ))}
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={preview}
          onChange={(event) => onPreview(event.target.checked)}
          data-testid="player-preview"
        />
        {t('amb.preview')}
      </label>
      <p className="muted small">{t('amb.help')}</p>
    </section>
  )
}

/* -------------------------------- roster --------------------------------- */

function RosterPanel({ members, online }: { members: Member[]; online: string[] }) {
  const t = useT()
  const players = members.filter((member) => member.role !== 'gm')
  return (
    <section className="sidebar-section" data-testid="roster">
      <p className="sidebar-title">{t('roster.title')}</p>
      {players.length === 0 && <p className="muted small">{t('roster.empty')}</p>}
      <ul className="roster">
        {players.map((member) => (
          <li key={member.id} className="roster-row">
            <span
              className={`presence-dot${online.includes(member.id) ? ' online' : ''}`}
              style={{ background: member.color }}
              aria-hidden="true"
            />
            <span className="roster-name">{member.displayName}</span>
            <ConfirmButton
              onConfirm={() => sendIntent('member:kick', { memberId: member.id })}
              confirmLabel={t('roster.confirm')}
              data-testid={`kick-${member.id}`}
            >
              {t('roster.kick')}
            </ConfirmButton>
          </li>
        ))}
      </ul>
      <p className="muted small">{t('roster.help')}</p>
    </section>
  )
}

/* ------------------------------- add token -------------------------------- */

function AddTokenForm({
  scene,
  tokens,
  members,
  center,
}: {
  scene: Scene
  tokens: Token[]
  members: Member[]
  center: () => { x: number; y: number }
}) {
  const t = useT()
  const [name, setName] = useState('')
  const [kind, setKind] = useState<TokenKind>('npc')
  const [cells, setCells] = useState(1)
  const [owner, setOwner] = useState('')

  const players = members.filter((member) => member.role === 'player')
  const maxZ = tokens.reduce((highest, token) => Math.max(highest, token.z), 0)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    const size = tokenSizeForCells(cells, scene.gridSize)
    const point = center()
    sendIntent('token:add', {
      token: {
        name: trimmed,
        kind,
        assetId: null,
        x: Math.min(scene.width, Math.max(0, point.x)),
        y: Math.min(scene.height, Math.max(0, point.y)),
        w: size.w,
        h: size.h,
        rotation: 0,
        z: maxZ + 1,
        locked: false,
        ownerMemberId: owner || null,
        stats: {},
        conditions: [],
        light: null,
      },
    })
    setName('')
  }

  return (
    <section className="sidebar-section">
      <p className="sidebar-title">{t('add.title')}</p>
      <form className="stack-sm" onSubmit={submit}>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('add.placeholder')}
          maxLength={80}
          aria-label={t('add.name')}
        />
        <div className="row">
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as TokenKind)}
            aria-label={t('add.kind')}
          >
            {KINDS.map((entry) => (
              <option key={entry} value={entry}>
                {kindLabel(entry)}
              </option>
            ))}
          </select>
          <select
            value={cells}
            onChange={(event) => setCells(Number(event.target.value))}
            aria-label={t('add.size')}
          >
            {SIZE_PRESETS.map((entry) => (
              <option key={entry} value={entry}>
                {entry}×{entry}
              </option>
            ))}
          </select>
        </div>
        {players.length > 0 && (
          <select
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
            aria-label={t('add.owner')}
          >
            <option value="">{t('add.gmOnly')}</option>
            {players.map((player) => (
              <option key={player.id} value={player.id}>
                {player.displayName}
              </option>
            ))}
          </select>
        )}
        <button className="btn btn-primary btn-sm" type="submit" disabled={!name.trim()}>
          {t('add.submit')}
        </button>
      </form>
    </section>
  )
}

/* -------------------------------- grid ------------------------------------ */

function GridPanel({
  scene,
  open,
  onOpen,
  onPreview,
}: {
  scene: Scene
  /** Calibrating: the draft is drawn over the map as it changes. */
  open: boolean
  onOpen: (open: boolean) => void
  onPreview: (preview: GridPreview | null) => void
}) {
  const t = useT()
  const [gridType, setGridType] = useState(scene.gridType)
  const [orientation, setOrientation] = useState(scene.hexOrientation)
  const [gridSize, setGridSize] = useState(String(Math.round(scene.gridSize)))
  const [offsetX, setOffsetX] = useState(String(Math.round(scene.offsetX)))
  const [offsetY, setOffsetY] = useState(String(Math.round(scene.offsetY)))
  const [width, setWidth] = useState(String(Math.round(scene.width)))
  const [height, setHeight] = useState(String(Math.round(scene.height)))

  useEffect(() => {
    setGridType(scene.gridType)
    setOrientation(scene.hexOrientation)
    setGridSize(String(Math.round(scene.gridSize)))
    setOffsetX(String(Math.round(scene.offsetX)))
    setOffsetY(String(Math.round(scene.offsetY)))
    setWidth(String(Math.round(scene.width)))
    setHeight(String(Math.round(scene.height)))
  }, [
    scene.id,
    scene.gridType,
    scene.hexOrientation,
    scene.gridSize,
    scene.offsetX,
    scene.offsetY,
    scene.width,
    scene.height,
  ])

  const drawn = scene.mapKind === 'drawn'
  const locked = useTableStore((state) => drawn && (state.drawing?.rings.length ?? 0) > 0)

  const save = useMutation({
    mutationFn: () =>
      updateScene(scene.id, {
        ...(drawn ? {} : { gridType, hexOrientation: orientation }),
        ...(locked
          ? {}
          : {
              gridSize: Number(gridSize),
              offsetX: Number(offsetX),
              offsetY: Number(offsetY),
            }),
        width: Number(width),
        height: Number(height),
      }),
  })

  const cell = Math.max(1, Number(gridSize) || 100)

  // While calibrating, every edit shows on the map before it is applied.
  useEffect(() => {
    if (!open) {
      onPreview(null)
      return
    }
    const number = (value: string, fallback: number) => {
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : fallback
    }
    onPreview({
      type: gridType,
      orientation,
      size: Math.max(1, number(gridSize, scene.gridSize)),
      offsetX: number(offsetX, 0),
      offsetY: number(offsetY, 0),
      width: Math.max(1, number(width, scene.width)),
      height: Math.max(1, number(height, scene.height)),
    })
  }, [
    open,
    gridType,
    orientation,
    gridSize,
    offsetX,
    offsetY,
    width,
    height,
    scene.gridSize,
    scene.width,
    scene.height,
    onPreview,
  ])
  useEffect(() => () => onPreview(null), [onPreview])
  const section = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (open) section.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [open])

  const nudge = (value: string, setValue: (next: string) => void, delta: number, min?: number) => {
    const next = round2((Number(value) || 0) + delta)
    setValue(String(min === undefined ? next : Math.max(min, next)))
  }

  // Map scale: the image's pixel size is fixed, the world size stretches it.
  // Resizing it by a fraction of a percent lines a printed grid up with whole
  // pixels; the aspect ratio is kept.
  const campaign = useQuery({
    queryKey: ['campaign', scene.campaignId],
    queryFn: () => getCampaign(scene.campaignId),
    staleTime: 30_000,
  })
  const mapAsset = campaign.data?.assets.find((asset) => asset.id === scene.mapAssetId)
  // A map attached after the campaign was cached (another tab, the API): fetch again.
  const refetchCampaign = campaign.refetch
  const missingMap = open && Boolean(scene.mapAssetId) && campaign.isSuccess && !mapAsset
  useEffect(() => {
    if (missingMap) void refetchCampaign()
  }, [missingMap, refetchCampaign])
  const natural = mapAsset && mapAsset.width > 0 ? { w: mapAsset.width, h: mapAsset.height } : null
  const percentOf = (worldWidth: string) =>
    natural ? round2(((Number(worldWidth) || natural.w) / natural.w) * 100) : 100
  const [scaleText, setScaleText] = useState(() => String(percentOf(width)))
  const [cellsAcross, setCellsAcross] = useState('')
  useEffect(() => {
    // Follow World W when it changes elsewhere (typed, reset, fitted).
    if (natural && Math.abs(Number(scaleText) - percentOf(width)) > 0.005) {
      setScaleText(String(percentOf(width)))
    }
  }, [width, natural?.w])
  const applyScale = (text: string) => {
    setScaleText(text)
    const percent = Number(text)
    if (!natural || !(percent > 0)) return
    setWidth(String(round2((natural.w * percent) / 100)))
    setHeight(String(round2((natural.h * percent) / 100)))
  }
  // Horizontal distance between neighbouring columns: pointy-top hexes sit
  // side by side, flat-top columns interlock at three quarters of a hex.
  const pitch = gridType !== 'hex' ? cell : orientation === 'flat' ? cell * 1.5 : cell * HEX_WIDTH
  const fitCells = () => {
    const count = Number(cellsAcross)
    if (!natural || !(count > 0)) return
    // The map becomes exactly `count` cells wide (no rounding through the
    // percentage, so the grid is pixel-exact); height keeps the aspect.
    const fitted = count * pitch
    setWidth(String(round2(fitted)))
    setHeight(String(round2((natural.h * fitted) / natural.w)))
    setOffsetX('0')
    setOffsetY('0')
  }

  if (!open) {
    return (
      <section className="sidebar-section">
        <div className="row">
          <p className="sidebar-title grow">{t('grid.title')}</p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onOpen(true)}
            data-testid="grid-calibrate"
          >
            {t('grid.calibrate')}
          </button>
        </div>
        <p className="muted small">
          {gridType === 'none'
            ? t('grid.hidden')
            : `${t(`grid.opt.${scene.gridType}`)}${scene.gridType === 'hex' ? ` (${t(`grid.orient.${scene.hexOrientation}`).toLowerCase()})` : ''} · ${t('grid.cells', { n: Math.round(scene.gridSize) })}`}
        </p>
      </section>
    )
  }

  return (
    <section ref={section} className="sidebar-section grid-calibration" data-testid="grid-panel">
      <div className="row">
        <p className="sidebar-title grow">{t('grid.title')}</p>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => onOpen(false)}
          data-testid="grid-calibrate-done"
        >
          {t('grid.done')}
        </button>
      </div>
      <p className="muted small">
        {t(locked ? 'grid.drawnLocked' : drawn ? 'grid.drawnHelp' : 'grid.help')}
      </p>
      {!drawn && (
        <div className="row">
          <select
            value={gridType}
            onChange={(event) => setGridType(event.target.value as Scene['gridType'])}
            aria-label={t('grid.type')}
            data-testid="grid-type"
          >
            <option value="square">{t('grid.opt.square')}</option>
            <option value="hex">{t('grid.opt.hex')}</option>
            <option value="none">{t('grid.opt.none')}</option>
          </select>
          {gridType === 'hex' && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setOrientation(orientation === 'flat' ? 'pointy' : 'flat')}
              title={t('grid.rotateHint')}
              data-testid="grid-rotate"
            >
              {t('grid.rotate')} · {t(`grid.orient.${orientation}`)}
            </button>
          )}
        </div>
      )}
      {!locked && (
        <>
          <NudgeField
            label={t('grid.cell')}
            aria={t('grid.cellLabel')}
            value={gridSize}
            onChange={setGridSize}
            onNudge={(delta) => nudge(gridSize, setGridSize, delta, 1)}
            testId="grid-size"
          />
          <NudgeField
            label={t('grid.offsetX')}
            aria={t('grid.offsetXLabel')}
            value={offsetX}
            onChange={setOffsetX}
            onNudge={(delta) => nudge(offsetX, setOffsetX, delta)}
            testId="grid-offset-x"
          />
          <NudgeField
            label={t('grid.offsetY')}
            aria={t('grid.offsetYLabel')}
            value={offsetY}
            onChange={setOffsetY}
            onNudge={(delta) => nudge(offsetY, setOffsetY, delta)}
            testId="grid-offset-y"
          />
        </>
      )}
      {natural && (
        <>
          <NudgeField
            label={t('grid.mapScale')}
            aria={t('grid.mapScaleLabel')}
            value={scaleText}
            onChange={applyScale}
            onNudge={(delta) => {
              const next = round2((Number(scaleText) || 100) + delta)
              if (next > 0) applyScale(String(next))
            }}
            steps={[0.1, 1]}
            suffix="%"
            testId="grid-map-scale"
          />
          <div className="row">
            <label className="inline-field grow">
              <span>{t('grid.cellsAcross')}</span>
              <input
                type="number"
                min={1}
                inputMode="numeric"
                value={cellsAcross}
                onChange={(event) => setCellsAcross(event.target.value)}
                aria-label={t('grid.cellsAcrossLabel')}
                data-testid="grid-cells-across"
              />
            </label>
            <button
              type="button"
              className="btn btn-sm"
              onClick={fitCells}
              disabled={!(Number(cellsAcross) > 0)}
              title={t('grid.fitHint')}
              data-testid="grid-fit"
            >
              {t('grid.fit')}
            </button>
          </div>
          <p className="muted small">{t('grid.imageSize', { w: natural.w, h: natural.h })}</p>
        </>
      )}
      <div className="row">
        <label className="inline-field">
          <span>{t('grid.worldW')}</span>
          <input
            type="number"
            min={1}
            value={width}
            onChange={(event) => setWidth(event.target.value)}
            aria-label={t('grid.widthLabel')}
          />
        </label>
        <label className="inline-field">
          <span>{t('grid.worldH')}</span>
          <input
            type="number"
            min={1}
            value={height}
            onChange={(event) => setHeight(event.target.value)}
            aria-label={t('grid.heightLabel')}
          />
        </label>
      </div>
      <p className="muted small">
        {gridType === 'none' ? t('grid.hidden') : t('grid.cells', { n: cell })}
      </p>
      <div className="row">
        <button
          className="btn btn-primary btn-sm"
          type="button"
          onClick={() => save.mutate()}
          disabled={save.isPending}
          data-testid="apply-grid"
        >
          {save.isPending ? t('grid.saving') : t('grid.apply')}
        </button>
        {!locked && (
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            onClick={() => {
              setOffsetX('0')
              setOffsetY('0')
            }}
          >
            {t('grid.zero')}
          </button>
        )}
      </div>
      <ErrorNote error={save.error} />
    </section>
  )
}

/** A number with small and large steps: fine-tuning by tap while watching the map. */
const round2 = (value: number) => Math.round(value * 100) / 100

function NudgeField({
  label,
  aria,
  value,
  onChange,
  onNudge,
  testId,
  steps = [1, 10],
  suffix,
}: {
  label: string
  aria: string
  value: string
  onChange: (value: string) => void
  onNudge: (delta: number) => void
  testId: string
  /** Small and large step. */
  steps?: [number, number]
  suffix?: string
}) {
  const [small, large] = steps
  return (
    <div className="nudge-field">
      <span className="nudge-label">
        {label}
        {suffix ? ` ${suffix}` : ''}
      </span>
      <button
        type="button"
        className="chip"
        onClick={() => onNudge(-large)}
        aria-label={`${label} −${large}`}
      >
        −{large}
      </button>
      <button
        type="button"
        className="chip"
        onClick={() => onNudge(-small)}
        aria-label={`${label} −${small}`}
      >
        −{small}
      </button>
      <input
        type="number"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={aria}
        data-testid={testId}
      />
      <button
        type="button"
        className="chip"
        onClick={() => onNudge(small)}
        aria-label={`${label} +${small}`}
      >
        +{small}
      </button>
      <button
        type="button"
        className="chip"
        onClick={() => onNudge(large)}
        aria-label={`${label} +${large}`}
      >
        +{large}
      </button>
    </div>
  )
}

/* ---------------------------- multi selection ----------------------------- */

function MultiSelection({ tokens, selectedIds }: { tokens: Token[]; selectedIds: string[] }) {
  const t = useT()
  const selected = tokens.filter((token) => selectedIds.includes(token.id))
  const maxZ = tokens.reduce((highest, token) => Math.max(highest, token.z), 0)
  const minZ = tokens.reduce((lowest, token) => Math.min(lowest, token.z), 0)

  return (
    <section className="sidebar-section">
      <p className="sidebar-title">{t('multi.title', { n: selected.length })}</p>
      <div className="row wrap">
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={() => {
            for (const token of selected)
              sendIntent('token:update', { id: token.id, patch: { locked: true } })
          }}
        >
          {t('multi.lock')}
        </button>
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={() => {
            for (const token of selected)
              sendIntent('token:update', { id: token.id, patch: { locked: false } })
          }}
        >
          {t('multi.unlock')}
        </button>
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={() => {
            selected.forEach((token, index) => {
              sendIntent('token:update', { id: token.id, patch: { z: maxZ + 1 + index } })
            })
          }}
        >
          {t('multi.front')}
        </button>
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={() => {
            selected.forEach((token, index) => {
              sendIntent('token:update', {
                id: token.id,
                patch: { z: minZ - selected.length + index },
              })
            })
          }}
        >
          {t('multi.back')}
        </button>
      </div>
      <ConfirmButton
        onConfirm={() => {
          for (const token of selected) sendIntent('token:remove', { id: token.id })
          useTableStore.getState().clearSelection()
        }}
      >
        {t('multi.remove', { n: selected.length })}
      </ConfirmButton>
      <p className="muted small">{t('multi.help')}</p>
    </section>
  )
}

/* ------------------------------ token panel ------------------------------- */

function TokenPanel({
  scene,
  token,
  tokens,
  members,
  isGm,
  selfMemberId,
}: {
  scene: Scene
  token: Token
  tokens: Token[]
  members: Member[]
  isGm: boolean
  selfMemberId: string | null
}) {
  const t = useT()
  const [name, setName] = useState(token.name)
  const [rotation, setRotation] = useState(String(Math.round(token.rotation)))
  const campaign = useQuery({
    queryKey: ['campaign', scene.campaignId],
    queryFn: () => getCampaign(scene.campaignId),
    enabled: isGm,
    staleTime: 30_000,
  })

  useEffect(() => {
    setName(token.name)
    setRotation(String(Math.round(token.rotation)))
  }, [token.id, token.name, token.rotation])

  const owned = token.ownerMemberId !== null && token.ownerMemberId === selfMemberId
  const canCosmetic = (isGm || owned) && (!token.locked || isGm)
  const patch = (value: TokenPatch) => sendIntent('token:update', { id: token.id, patch: value })

  const players = members.filter((member) => member.role === 'player')
  const assets: Asset[] = campaign.data?.assets.filter((asset) => asset.kind === 'token') ?? []
  const maxZ = tokens.reduce((highest, entry) => Math.max(highest, entry.z), 0)
  const minZ = tokens.reduce((lowest, entry) => Math.min(lowest, entry.z), 0)

  const commitName = () => {
    const trimmed = name.trim()
    if (!trimmed || trimmed === token.name) {
      setName(token.name)
      return
    }
    patch({ name: trimmed })
  }

  const commitRotation = () => {
    const value = Number(rotation)
    if (!Number.isFinite(value) || value === token.rotation) {
      setRotation(String(Math.round(token.rotation)))
      return
    }
    patch({ rotation: value })
  }

  const toggleCondition = (key: string) => {
    const conditions = token.conditions.includes(key)
      ? token.conditions.filter((entry) => entry !== key)
      : [...token.conditions, key]
    patch({ conditions })
  }

  return (
    <section className="sidebar-section">
      <div className="row">
        <span className="token-swatch" style={{ background: KIND_CSS[token.kind] }} />
        <p className="sidebar-title grow">{t('tok.title')}</p>
        <span className="muted small">
          {Math.round(token.x)}, {Math.round(token.y)}
        </span>
      </div>

      <label className="inline-field full">
        <span>{t('tok.name')}</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.currentTarget.blur()
            }
          }}
          maxLength={80}
          disabled={!canCosmetic}
          data-testid="token-name"
        />
      </label>

      {isGm && (
        <>
          <div className="row">
            <label className="inline-field">
              <span>{t('tok.kind')}</span>
              <select
                value={token.kind}
                onChange={(event) => patch({ kind: event.target.value as TokenKind })}
                aria-label={t('add.kind')}
              >
                {KINDS.map((entry) => (
                  <option key={entry} value={entry}>
                    {kindLabel(entry)}
                  </option>
                ))}
              </select>
            </label>
            <label className="inline-field">
              <span>{t('tok.rotate')}</span>
              <input
                type="number"
                step={15}
                value={rotation}
                onChange={(event) => setRotation(event.target.value)}
                onBlur={commitRotation}
                aria-label={t('tok.rotation')}
              />
            </label>
          </div>

          <div className="row wrap">
            <span className="muted small">{t('tok.size')}</span>
            {SIZE_PRESETS.map((cells) => {
              const size = tokenSizeForCells(cells, scene.gridSize)
              const active = Math.abs(token.w - size.w) < 1 && Math.abs(token.h - size.h) < 1
              return (
                <button
                  key={cells}
                  type="button"
                  className={`chip${active ? ' active' : ''}`}
                  onClick={() => patch({ w: size.w, h: size.h })}
                  data-testid={`size-${cells}`}
                >
                  {cells}×{cells}
                </button>
              )
            })}
          </div>

          <div className="row">
            <label className="inline-field full">
              <span>{t('tok.owner')}</span>
              <select
                value={token.ownerMemberId ?? ''}
                onChange={(event) => patch({ ownerMemberId: event.target.value || null })}
                aria-label={t('add.owner')}
              >
                <option value="">{t('add.gmOnly')}</option>
                {players.map((player) => (
                  <option key={player.id} value={player.id}>
                    {player.displayName}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      )}

      <div className="row wrap">
        <button
          type="button"
          className={`chip${token.locked ? ' active' : ''}`}
          onClick={() => patch({ locked: !token.locked })}
          disabled={!isGm}
          data-testid="token-lock"
        >
          {token.locked ? t('tok.locked') : t('tok.unlocked')}
        </button>
        {isGm && (
          <>
            <button type="button" className="chip" onClick={() => patch({ z: maxZ + 1 })}>
              {t('tok.front')}
            </button>
            <button type="button" className="chip" onClick={() => patch({ z: minZ - 1 })}>
              {t('tok.back')}
            </button>
          </>
        )}
      </div>

      <TokenLight scene={scene} token={token} isGm={isGm} disabled={!canCosmetic} patch={patch} />

      <div>
        <p className="sidebar-label">{t('tok.conditions')}</p>
        <div className="row wrap">
          {shadowdark.conditions.map((condition) => {
            const active = token.conditions.includes(condition.key)
            return (
              <button
                key={condition.key}
                type="button"
                className={`chip condition${active ? ' active' : ''}`}
                onClick={() => toggleCondition(condition.key)}
                disabled={!canCosmetic}
                aria-pressed={active}
                title={conditionLabel(condition.key, condition.label)}
                data-testid={`condition-${condition.key}`}
              >
                <span aria-hidden="true">{condition.icon}</span>{' '}
                {conditionLabel(condition.key, condition.label)}
              </button>
            )
          })}
        </div>
      </div>

      <TokenHp token={token} disabled={!canCosmetic} patch={patch} />

      {isGm && (
        <div>
          <p className="sidebar-label">{t('tok.artwork')}</p>
          <div className="art-picker">
            <button
              type="button"
              className={`art-tile${token.assetId === null ? ' active' : ''}`}
              onClick={() => patch({ assetId: null })}
              data-testid="art-none"
            >
              {t('tok.initials')}
            </button>
            {assets.map((asset) => (
              <button
                key={asset.id}
                type="button"
                className={`art-tile${token.assetId === asset.id ? ' active' : ''}`}
                onClick={() => patch({ assetId: asset.id })}
                title={asset.originalName}
                data-testid={`art-${asset.id}`}
              >
                <img src={assetThumbUrl(asset.id)} alt="" />
              </button>
            ))}
          </div>
          {campaign.isSuccess && assets.length === 0 && (
            <p className="muted small">{t('tok.noArt')}</p>
          )}
        </div>
      )}

      {isGm && (
        <ConfirmButton
          onConfirm={() => {
            sendIntent('token:remove', { id: token.id })
            useTableStore.getState().clearSelection()
          }}
          data-testid="token-remove"
        >
          {t('ctx.removeToken')}
        </ConfirmButton>
      )}
    </section>
  )
}
