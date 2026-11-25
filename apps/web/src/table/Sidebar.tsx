import { useMutation, useQuery } from '@tanstack/react-query'
import {
  feetToPixels,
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
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { getCampaign, assetThumbUrl, updateScene } from '../app/api'
import { sendIntent } from '../app/socket'
import { useTableStore } from '../store/table'
import { ConfirmButton, ErrorNote } from '../ui/common'
import { KIND_CSS, KIND_LABEL, SIZE_PRESETS, tokenSizeForCells } from './token-visuals'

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
}: SidebarProps) {
  const selected =
    selectedIds.length === 1 ? tokens.find((token) => token.id === selectedIds[0]) : undefined

  return (
    <aside className="table-sidebar" aria-label="Table controls">
      <div className="sidebar-head">
        <p className="eyebrow">Table</p>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={onClose}
          aria-label="Close panel"
        >
          ×
        </button>
      </div>

      {toolPanel}
      {!isGm && chatPanel}
      {lightingPanel}
      {isGm && <AddTokenForm scene={scene} tokens={tokens} members={members} center={center} />}
      {isGm && <GridPanel scene={scene} />}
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
        <p className="muted small">Tap one of your tokens to rename it or mark a condition.</p>
      )}
      {isGm && selectedIds.length === 0 && (
        <p className="muted small">
          Click a token to edit it. Shift-drag on empty map to select several. Right-click or
          long-press for the token menu.
        </p>
      )}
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
      <p className="sidebar-label">HP{known ? ` · ${hp} / ${max}` : ' · not tracked'}</p>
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
          <span>Max</span>
          <input
            inputMode="numeric"
            value={maxDraft}
            disabled={disabled}
            onChange={(event) => setMaxDraft(event.target.value)}
            aria-label="Max HP"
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
  const grid = { type: scene.gridType, size: scene.gridSize }
  const light = token.light
  const presets = LIGHT_PRESETS.filter((preset) => isGm || preset.feet <= PLAYER_LIGHT_MAX_FEET)
  const activeKey =
    light?.enabled &&
    presets.find(
      (preset) =>
        preset.color.toLowerCase() === light.color.toLowerCase() &&
        Math.abs(feetToPixels(preset.feet, grid) - light.radius) < 1,
    )?.key

  return (
    <div data-testid="token-light">
      <p className="sidebar-label">
        Light{light?.enabled ? ` · ${pixelsToFeet(light.radius, grid)} ft` : ' · none'}
      </p>
      <div className="row wrap">
        <button
          type="button"
          className={`chip${!light?.enabled ? ' active' : ''}`}
          disabled={disabled}
          onClick={() => patch({ light: light ? { ...light, enabled: false } : null })}
          data-testid="token-light-off"
        >
          Off
        </button>
        {presets.map((preset) => (
          <button
            key={preset.key}
            type="button"
            className={`chip${activeKey === preset.key ? ' active' : ''}`}
            disabled={disabled}
            title={`${preset.feet} ft`}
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
            {preset.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/* ------------------------------- lighting -------------------------------- */

const AMBIENT_LEVELS: { label: string; value: number; hint: string }[] = [
  { label: 'Dark', value: 0, hint: 'Only lights reveal the map' },
  { label: 'Dim', value: 0.2, hint: 'Shapes in the gloom' },
  { label: 'Twilight', value: 0.5, hint: 'Half light everywhere' },
  { label: 'Day', value: 1, hint: 'Lighting off' },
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
  const nearest = AMBIENT_LEVELS.reduce((best, level) =>
    Math.abs(level.value - scene.ambientLight) < Math.abs(best.value - scene.ambientLight)
      ? level
      : best,
  )
  return (
    <section className="sidebar-section" data-testid="lighting-panel">
      <p className="sidebar-title">Lighting</p>
      <div className="chip-row" role="radiogroup" aria-label="Ambient light">
        {AMBIENT_LEVELS.map((level) => (
          <button
            key={level.label}
            type="button"
            role="radio"
            aria-checked={nearest === level}
            className={`chip${nearest === level ? ' active' : ''}`}
            title={level.hint}
            onClick={() => sendIntent('scene:update', { patch: { ambientLight: level.value } })}
            data-testid={`ambient-${level.label.toLowerCase()}`}
          >
            {level.label}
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
        See what players see (L)
      </label>
      <p className="muted small">
        You see the map dimmed; players see black outside the light. Give a token a torch in its
        panel, or place fixed lights with the light tool (I).
      </p>
    </section>
  )
}

/* -------------------------------- roster --------------------------------- */

function RosterPanel({ members, online }: { members: Member[]; online: string[] }) {
  const players = members.filter((member) => member.role !== 'gm')
  return (
    <section className="sidebar-section" data-testid="roster">
      <p className="sidebar-title">Players</p>
      {players.length === 0 && <p className="muted small">Nobody has joined yet.</p>}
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
              confirmLabel="Tap again"
              data-testid={`kick-${member.id}`}
            >
              Kick
            </ConfirmButton>
          </li>
        ))}
      </ul>
      <p className="muted small">
        A kicked player cannot rejoin from the same device. Revoke the invite to keep them out
        entirely.
      </p>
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
      <p className="sidebar-title">Add token</p>
      <form className="stack-sm" onSubmit={submit}>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Ogre"
          maxLength={80}
          aria-label="New token name"
        />
        <div className="row">
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as TokenKind)}
            aria-label="Token kind"
          >
            {KINDS.map((entry) => (
              <option key={entry} value={entry}>
                {KIND_LABEL[entry]}
              </option>
            ))}
          </select>
          <select
            value={cells}
            onChange={(event) => setCells(Number(event.target.value))}
            aria-label="Token size"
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
            aria-label="Token owner"
          >
            <option value="">GM only</option>
            {players.map((player) => (
              <option key={player.id} value={player.id}>
                {player.displayName}
              </option>
            ))}
          </select>
        )}
        <button className="btn btn-primary btn-sm" type="submit" disabled={!name.trim()}>
          Add at map centre
        </button>
      </form>
    </section>
  )
}

/* -------------------------------- grid ------------------------------------ */

function GridPanel({ scene }: { scene: Scene }) {
  const [gridType, setGridType] = useState(scene.gridType)
  const [gridSize, setGridSize] = useState(String(Math.round(scene.gridSize)))
  const [offsetX, setOffsetX] = useState(String(Math.round(scene.offsetX)))
  const [offsetY, setOffsetY] = useState(String(Math.round(scene.offsetY)))
  const [width, setWidth] = useState(String(Math.round(scene.width)))
  const [height, setHeight] = useState(String(Math.round(scene.height)))

  useEffect(() => {
    setGridType(scene.gridType)
    setGridSize(String(Math.round(scene.gridSize)))
    setOffsetX(String(Math.round(scene.offsetX)))
    setOffsetY(String(Math.round(scene.offsetY)))
    setWidth(String(Math.round(scene.width)))
    setHeight(String(Math.round(scene.height)))
  }, [
    scene.id,
    scene.gridType,
    scene.gridSize,
    scene.offsetX,
    scene.offsetY,
    scene.width,
    scene.height,
  ])

  const save = useMutation({
    mutationFn: () =>
      updateScene(scene.id, {
        gridType,
        gridSize: Number(gridSize),
        offsetX: Number(offsetX),
        offsetY: Number(offsetY),
        width: Number(width),
        height: Number(height),
      }),
  })

  const cell = Math.max(1, Number(gridSize) || 100)
  // The preview swatch is capped so a 600 px cell still shows a readable pattern;
  // the label keeps the real calibration value.
  const swatch = Math.min(80, cell)

  return (
    <section className="sidebar-section">
      <p className="sidebar-title">Grid calibration</p>
      <div className="row">
        <select
          value={gridType}
          onChange={(event) => setGridType(event.target.value as Scene['gridType'])}
          aria-label="Grid type"
          data-testid="grid-type"
        >
          <option value="square">Square</option>
          <option value="hex">Hex</option>
          <option value="none">No grid</option>
        </select>
        <label className="inline-field">
          <span>Cell</span>
          <input
            type="number"
            min={1}
            max={2000}
            value={gridSize}
            onChange={(event) => setGridSize(event.target.value)}
            aria-label="Cell size in pixels"
            data-testid="grid-size"
          />
        </label>
      </div>
      <div className="row">
        <label className="inline-field">
          <span>Offset X</span>
          <input
            type="number"
            value={offsetX}
            onChange={(event) => setOffsetX(event.target.value)}
            aria-label="Grid offset X"
          />
        </label>
        <label className="inline-field">
          <span>Offset Y</span>
          <input
            type="number"
            value={offsetY}
            onChange={(event) => setOffsetY(event.target.value)}
            aria-label="Grid offset Y"
          />
        </label>
      </div>
      <div className="row">
        <label className="inline-field">
          <span>World W</span>
          <input
            type="number"
            min={1}
            value={width}
            onChange={(event) => setWidth(event.target.value)}
            aria-label="Scene width"
          />
        </label>
        <label className="inline-field">
          <span>World H</span>
          <input
            type="number"
            min={1}
            value={height}
            onChange={(event) => setHeight(event.target.value)}
            aria-label="Scene height"
          />
        </label>
      </div>
      <div className="grid-preview" aria-hidden="true">
        <div
          className={gridType === 'hex' ? 'grid-preview-hex' : ''}
          style={{
            backgroundSize: `${swatch}px ${swatch}px`,
            backgroundPosition: `${Number(offsetX) % swatch}px ${Number(offsetY) % swatch}px`,
          }}
        />
        <span className="muted small">
          {gridType === 'none' ? 'grid hidden' : `${cell} px cells`}
        </span>
      </div>
      <div className="row">
        <button
          className="btn btn-sm"
          type="button"
          onClick={() => save.mutate()}
          disabled={save.isPending}
          data-testid="apply-grid"
        >
          {save.isPending ? 'Saving…' : 'Apply grid'}
        </button>
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={() => {
            setOffsetX('0')
            setOffsetY('0')
          }}
        >
          Zero offset
        </button>
      </div>
      <ErrorNote error={save.error} />
    </section>
  )
}

/* ---------------------------- multi selection ----------------------------- */

function MultiSelection({ tokens, selectedIds }: { tokens: Token[]; selectedIds: string[] }) {
  const selected = tokens.filter((token) => selectedIds.includes(token.id))
  const maxZ = tokens.reduce((highest, token) => Math.max(highest, token.z), 0)
  const minZ = tokens.reduce((lowest, token) => Math.min(lowest, token.z), 0)

  return (
    <section className="sidebar-section">
      <p className="sidebar-title">{selected.length} tokens selected</p>
      <div className="row wrap">
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={() => {
            for (const token of selected)
              sendIntent('token:update', { id: token.id, patch: { locked: true } })
          }}
        >
          Lock all
        </button>
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={() => {
            for (const token of selected)
              sendIntent('token:update', { id: token.id, patch: { locked: false } })
          }}
        >
          Unlock all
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
          Bring front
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
          Send back
        </button>
      </div>
      <ConfirmButton
        onConfirm={() => {
          for (const token of selected) sendIntent('token:remove', { id: token.id })
          useTableStore.getState().clearSelection()
        }}
      >
        Remove {selected.length}
      </ConfirmButton>
      <p className="muted small">Drag any selected token to move the group.</p>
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
        <p className="sidebar-title grow">Token</p>
        <span className="muted small">
          {Math.round(token.x)}, {Math.round(token.y)}
        </span>
      </div>

      <label className="inline-field full">
        <span>Name</span>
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
              <span>Kind</span>
              <select
                value={token.kind}
                onChange={(event) => patch({ kind: event.target.value as TokenKind })}
                aria-label="Token kind"
              >
                {KINDS.map((entry) => (
                  <option key={entry} value={entry}>
                    {KIND_LABEL[entry]}
                  </option>
                ))}
              </select>
            </label>
            <label className="inline-field">
              <span>Rotate</span>
              <input
                type="number"
                step={15}
                value={rotation}
                onChange={(event) => setRotation(event.target.value)}
                onBlur={commitRotation}
                aria-label="Token rotation"
              />
            </label>
          </div>

          <div className="row wrap">
            <span className="muted small">Size</span>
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
              <span>Owner</span>
              <select
                value={token.ownerMemberId ?? ''}
                onChange={(event) => patch({ ownerMemberId: event.target.value || null })}
                aria-label="Token owner"
              >
                <option value="">GM only</option>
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
          {token.locked ? 'Locked' : 'Unlocked'}
        </button>
        {isGm && (
          <>
            <button type="button" className="chip" onClick={() => patch({ z: maxZ + 1 })}>
              Front
            </button>
            <button type="button" className="chip" onClick={() => patch({ z: minZ - 1 })}>
              Back
            </button>
          </>
        )}
      </div>

      <div>
        <p className="sidebar-label">Conditions</p>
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
                title={condition.label}
                data-testid={`condition-${condition.key}`}
              >
                <span aria-hidden="true">{condition.icon}</span> {condition.label}
              </button>
            )
          })}
        </div>
      </div>

      <TokenHp token={token} disabled={!canCosmetic} patch={patch} />
      <TokenLight scene={scene} token={token} isGm={isGm} disabled={!canCosmetic} patch={patch} />

      {isGm && (
        <div>
          <p className="sidebar-label">Artwork</p>
          <div className="art-picker">
            <button
              type="button"
              className={`art-tile${token.assetId === null ? ' active' : ''}`}
              onClick={() => patch({ assetId: null })}
              data-testid="art-none"
            >
              initials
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
            <p className="muted small">Upload token art on the campaign page to use it here.</p>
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
          Remove token
        </ConfirmButton>
      )}
    </section>
  )
}
