import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Asset, InviteInfo, LiveSession, Scene } from '@vtt/shared'
import { useState, type FormEvent } from 'react'
import {
  assetThumbUrl,
  createInvite,
  createScene,
  createSession,
  deleteAsset,
  campaignExportUrl,
  deleteCampaign,
  deleteScene,
  sceneThumbUrl,
  endSession,
  switchScene,
  getCampaign,
  revokeInvite,
  updateScene,
  uploadAsset,
} from '../app/api'
import { Link, navigate } from '../app/router'
import { CopyButton, ErrorNote, Field, formatDateTime, Loading, timeLeft } from '../ui/common'
import { useT } from '../i18n'
import { RulesPanel, useRulesIndex } from '../rules/RulesPanel'

export function Campaign({ id }: { id: string }) {
  const t = useT()
  const queryClient = useQueryClient()
  const campaign = useQuery({ queryKey: ['campaign', id], queryFn: () => getCampaign(id) })
  const [selectedSceneId, setSelectedSceneId] = useState('')
  const [rulesOpen, setRulesOpen] = useState(false)
  const rulesIndex = useRulesIndex({ campaignId: id }, campaign.isSuccess)

  const removeCampaign = useMutation({
    mutationFn: () => deleteCampaign(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] })
      navigate('/')
    },
  })

  if (campaign.isPending) return <Loading label={t('cmp.opening')} />
  if (campaign.isError) {
    return (
      <div className="page narrow">
        <h1>{t('cmp.notFound')}</h1>
        <ErrorNote error={campaign.error} />
        <Link href="/" className="btn">
          {t('cmp.backLobby')}
        </Link>
      </div>
    )
  }

  const detail = campaign.data
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['campaign', id] })
  const sceneId = selectedSceneId || detail.scenes[0]?.id || ''
  const selectedScene = detail.scenes.find((scene) => scene.id === sceneId)

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <Link href="/" className="back-link">
            {t('cmp.lobby')}
          </Link>
          <h1>{detail.campaign.name}</h1>
          {detail.campaign.description && <p className="lede">{detail.campaign.description}</p>}
        </div>
        <div className="row">
          {rulesIndex.data?.available && (
            <button
              className={`btn btn-ghost${rulesOpen ? ' active' : ''}`}
              type="button"
              onClick={() => setRulesOpen((open) => !open)}
              aria-pressed={rulesOpen}
              title={t('rules.toggleTitle')}
              data-testid="toggle-rules"
            >
              {t('rules.toggle')}
            </button>
          )}
          <a
            className="btn btn-ghost"
            href={campaignExportUrl(id)}
            download
            data-testid="campaign-export"
            title={t('cmp.exportTitle')}
          >
            {t('cmp.export')}
          </a>
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => {
              if (window.confirm(t('dash.confirmDelete', { name: detail.campaign.name }))) {
                removeCampaign.mutate()
              }
            }}
          >
            {t('cmp.delete')}
          </button>
        </div>
      </header>

      {rulesOpen && (
        <RulesPanel campaignId={id} variant="page" onClose={() => setRulesOpen(false)} />
      )}

      <div className="split">
        <div className="stack">
          <ScenesPanel
            campaignId={id}
            scenes={detail.scenes}
            assets={detail.assets}
            selectedSceneId={sceneId}
            onSelect={setSelectedSceneId}
            onChanged={refresh}
          />
          <AssetsPanel campaignId={id} assets={detail.assets} onChanged={refresh} />
        </div>

        <aside className="stack">
          <LiveTablePanel
            campaignId={id}
            scenes={detail.scenes}
            selectedScene={selectedScene}
            live={detail.liveSession}
            onSelect={setSelectedSceneId}
            onChanged={refresh}
          />
        </aside>
      </div>
    </div>
  )
}

function ScenesPanel({
  campaignId,
  scenes,
  assets,
  selectedSceneId,
  onSelect,
  onChanged,
}: {
  campaignId: string
  scenes: Scene[]
  assets: Asset[]
  selectedSceneId: string
  onSelect: (id: string) => void
  onChanged: () => void
}) {
  const t = useT()
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Scene['mapKind']>('image')
  const [cols, setCols] = useState('40')
  const [rows, setRows] = useState('30')
  const [cell, setCell] = useState('100')
  const add = useMutation({
    mutationFn: () =>
      createScene(campaignId, {
        name: name.trim(),
        mapKind: kind,
        ...(kind === 'drawn'
          ? { cols: Number(cols), rows: Number(rows), gridSize: Number(cell) }
          : {}),
      }),
    onSuccess: () => {
      setName('')
      onChanged()
    },
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    add.mutate()
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('cmp.scenes')}</h2>
        <form className="inline-form" onSubmit={submit}>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t('cmp.newScene')}
            maxLength={120}
            required
          />
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as Scene['mapKind'])}
            aria-label={t('cmp.newKind')}
            data-testid="scene-kind"
          >
            <option value="image">{t('cmp.kind.image')}</option>
            <option value="drawn">{t('cmp.kind.drawn')}</option>
          </select>
          {kind === 'drawn' &&
            (
              [
                ['cols', cols, setCols, 1, 200],
                ['rows', rows, setRows, 1, 200],
                ['cellPx', cell, setCell, 20, 300],
              ] as const
            ).map(([key, value, set, min, max]) => (
              <label key={key} className="inline-field">
                <span>{t(`cmp.${key}`)}</span>
                <input
                  type="number"
                  min={min}
                  max={max}
                  step={1}
                  required
                  value={value}
                  onChange={(event) => set(event.target.value)}
                  data-testid={`scene-${key}`}
                />
              </label>
            ))}
          <button className="btn btn-sm" type="submit" disabled={add.isPending}>
            {t('cmp.add')}
          </button>
        </form>
      </div>
      <ErrorNote error={add.error} />

      <div className="scene-list">
        {scenes.map((scene) => (
          <SceneCard
            key={scene.id}
            scene={scene}
            mapAsset={assets.find((asset) => asset.id === scene.mapAssetId)}
            selected={scene.id === selectedSceneId}
            onSelect={() => onSelect(scene.id)}
            onChanged={onChanged}
          />
        ))}
        {scenes.length === 0 && <p className="muted">No scenes yet. Add one above.</p>}
      </div>
    </section>
  )
}

function SceneCard({
  scene,
  mapAsset,
  selected,
  onSelect,
  onChanged,
}: {
  scene: Scene
  mapAsset: Asset | undefined
  selected: boolean
  onSelect: () => void
  onChanged: () => void
}) {
  const t = useT()
  const [error, setError] = useState<unknown>(null)

  const rename = useMutation({
    mutationFn: async () => {
      const next = window.prompt(t('cmp.sceneName'), scene.name)
      if (!next || next.trim() === scene.name) return
      await updateScene(scene.id, { name: next.trim() })
    },
    onSuccess: onChanged,
    onError: setError,
  })

  const remove = useMutation({
    mutationFn: () => deleteScene(scene.id),
    onSuccess: onChanged,
    onError: setError,
  })

  const convert = useMutation({
    mutationFn: async () => {
      if (!window.confirm(t('cmp.confirmDraw', { name: scene.name }))) return
      await updateScene(scene.id, { mapKind: 'drawn' })
    },
    onSuccess: onChanged,
    onError: setError,
  })

  const drawn = scene.mapKind === 'drawn'

  const attach = useMutation({
    mutationFn: async (file: File) => {
      const { asset } = await uploadAsset(scene.campaignId, file, 'map')
      await updateScene(scene.id, {
        mapAssetId: asset.id,
        width: asset.width,
        height: asset.height,
      })
    },
    onSuccess: onChanged,
    onError: setError,
  })

  return (
    <article className={`scene-card${selected ? ' selected' : ''}`}>
      <button
        className="scene-thumb"
        type="button"
        onClick={onSelect}
        aria-label={t('cmp.selectScene')}
      >
        {mapAsset ? (
          <img src={assetThumbUrl(mapAsset.id)} alt="" />
        ) : drawn ? (
          <img className="contain" src={sceneThumbUrl(scene)} alt="" data-testid="scene-drawing" />
        ) : (
          <span className="muted">{t('cmp.noMap')}</span>
        )}
      </button>

      <div className="scene-body">
        <div className="panel-head tight">
          <h3>{scene.name}</h3>
          {selected && <span className="tag">{t('cmp.inviteTarget')}</span>}
        </div>
        <p className="muted small">
          {t('cmp.sceneMeta', {
            grid: t(`grid.${scene.gridType}`),
            w: Math.round(scene.width),
            h: Math.round(scene.height),
            cell: Math.round(scene.gridSize),
          })}
        </p>

        <div className="row wrap">
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => rename.mutate()}>
            {t('cmp.rename')}
          </button>
          {!drawn && (
            <label className="btn btn-ghost btn-sm">
              {mapAsset ? t('cmp.replaceMap') : t('cmp.uploadMap')}
              <input
                type="file"
                accept="image/*"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) attach.mutate(file)
                }}
              />
            </label>
          )}
          {!drawn && !scene.mapAssetId && scene.gridType === 'square' && (
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => convert.mutate()}
              data-testid="scene-draw"
            >
              {t('cmp.drawHere')}
            </button>
          )}
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            onClick={() => {
              if (window.confirm(t('cmp.confirmDeleteScene', { name: scene.name }))) remove.mutate()
            }}
          >
            {t('common.delete')}
          </button>
          {attach.isPending && <span className="muted small">{t('cmp.processing')}</span>}
        </div>
        <ErrorNote error={error} />
      </div>
    </article>
  )
}

function AssetsPanel({
  campaignId,
  assets,
  onChanged,
}: {
  campaignId: string
  assets: Asset[]
  onChanged: () => void
}) {
  const t = useT()
  const [kind, setKind] = useState<Asset['kind']>('token')
  const [error, setError] = useState<unknown>(null)

  const upload = useMutation({
    mutationFn: (file: File) => uploadAsset(campaignId, file, kind),
    onSuccess: onChanged,
    onError: setError,
  })

  const remove = useMutation({
    mutationFn: (id: string) => deleteAsset(id),
    onSuccess: onChanged,
    onError: setError,
  })

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('cmp.assets')}</h2>
        <div className="row">
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as Asset['kind'])}
            aria-label={t('cmp.assetKind')}
          >
            <option value="map">{t('asset.map')}</option>
            <option value="token">{t('asset.token')}</option>
            <option value="handout">{t('asset.handout')}</option>
          </select>
          <label className="btn btn-sm">
            {t('cmp.upload')}
            <input
              type="file"
              accept="image/*"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) upload.mutate(file)
              }}
            />
          </label>
        </div>
      </div>

      {upload.isPending && <p className="muted small">{t('cmp.reencoding')}</p>}
      <ErrorNote error={error} />

      <div className="asset-grid">
        {assets.map((asset) => (
          <figure className="asset" key={asset.id}>
            <img src={assetThumbUrl(asset.id)} alt={asset.originalName} />
            <figcaption>
              <span className="asset-name" title={asset.originalName}>
                {asset.originalName}
              </span>
              <span className="muted small">
                {t(`asset.${asset.kind}`)} · {asset.width}×{asset.height}
              </span>
            </figcaption>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => {
                if (window.confirm(t('cmp.confirmRemoveAsset'))) {
                  remove.mutate(asset.id)
                }
              }}
            >
              {t('common.remove')}
            </button>
          </figure>
        ))}
        {assets.length === 0 && <p className="muted">{t('cmp.noAssets')}</p>}
      </div>
    </section>
  )
}

function LiveTablePanel({
  campaignId,
  scenes,
  selectedScene,
  live,
  onSelect,
  onChanged,
}: {
  campaignId: string
  scenes: Scene[]
  selectedScene: Scene | undefined
  live: LiveSession | null
  onSelect: (id: string) => void
  onChanged: () => void
}) {
  const t = useT()
  const [ttlHours, setTtlHours] = useState(24)
  const [maxUses, setMaxUses] = useState(10)
  const [error, setError] = useState<unknown>(null)

  const start = useMutation({
    mutationFn: () =>
      createSession(campaignId, {
        sceneId: selectedScene?.id ?? '',
        ttlHours,
        maxUses,
      }),
    onSuccess: onChanged,
    onError: setError,
  })

  const end = useMutation({
    mutationFn: (sessionId: string) => endSession(sessionId),
    onSuccess: onChanged,
    onError: setError,
  })

  const move = useMutation({
    mutationFn: (input: { sessionId: string; sceneId: string }) =>
      switchScene(input.sessionId, input.sceneId),
    onSuccess: onChanged,
    onError: setError,
  })

  const addInvite = useMutation({
    mutationFn: (sessionId: string) => createInvite(sessionId, { ttlHours: 24, maxUses: 10 }),
    onSuccess: onChanged,
    onError: setError,
  })

  const revoke = useMutation({
    mutationFn: (inviteId: string) => revokeInvite(inviteId),
    onSuccess: onChanged,
    onError: setError,
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!selectedScene) return
    start.mutate()
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('cmp.liveTable')}</h2>
        {live && <span className="tag tag-live">{t('cmp.live')}</span>}
      </div>
      <ErrorNote error={error} />

      {live ? (
        <>
          <p className="small">
            {scenes.find((scene) => scene.id === live.session.sceneId)?.name ?? t('cmp.scene')} ·{' '}
            {t('cmp.started', { at: formatDateTime(live.session.createdAt) })}
          </p>

          <Link
            href={`/s/${live.session.id}`}
            className="btn btn-primary btn-lg"
            data-testid="open-table"
          >
            {t('cmp.openTable')} →
          </Link>
          <p className="muted small">{t('cmp.openTableHint')}</p>

          {scenes.length > 1 && (
            <Field label={t('cmp.sceneOnTable')}>
              <select
                value={live.session.sceneId}
                disabled={move.isPending}
                onChange={(event) =>
                  move.mutate({ sessionId: live.session.id, sceneId: event.target.value })
                }
                data-testid="live-scene"
              >
                {scenes.map((scene) => (
                  <option key={scene.id} value={scene.id}>
                    {scene.name}
                  </option>
                ))}
              </select>
            </Field>
          )}

          <ul className="invite-list">
            {live.invites.map((invite) => (
              <InviteRow
                key={invite.id}
                invite={invite}
                onRevoke={() => revoke.mutate(invite.id)}
                busy={revoke.isPending}
              />
            ))}
            {live.invites.length === 0 && <li className="muted">{t('cmp.noInvites')}</li>}
          </ul>

          <div className="row wrap">
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => addInvite.mutate(live.session.id)}
              disabled={addInvite.isPending}
            >
              {t('cmp.newInvite')}
            </button>
            <button
              className="btn btn-danger btn-sm"
              type="button"
              onClick={() => {
                if (window.confirm(t('cmp.confirmEnd'))) {
                  end.mutate(live.session.id)
                }
              }}
              disabled={end.isPending}
            >
              {t('cmp.endSession')}
            </button>
          </div>
        </>
      ) : (
        <form className="stack-sm" onSubmit={submit}>
          <Field label={t('cmp.sceneToShare')}>
            <select
              value={selectedScene?.id ?? ''}
              onChange={(event) => onSelect(event.target.value)}
            >
              {scenes.map((scene) => (
                <option key={scene.id} value={scene.id}>
                  {scene.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="row">
            <Field label={t('cmp.inviteLasts')}>
              <input
                type="number"
                min={1}
                max={168}
                value={ttlHours}
                onChange={(event) => setTtlHours(Number(event.target.value))}
              />
            </Field>
            <Field label={t('cmp.maxUses')}>
              <input
                type="number"
                min={1}
                max={50}
                value={maxUses}
                onChange={(event) => setMaxUses(Number(event.target.value))}
              />
            </Field>
          </div>
          <button
            className="btn btn-primary"
            type="submit"
            disabled={!selectedScene || start.isPending}
          >
            {start.isPending ? t('cmp.starting') : t('cmp.start')}
          </button>
          <p className="muted small">{t('cmp.startNote')}</p>
        </form>
      )}
    </section>
  )
}

function InviteRow({
  invite,
  onRevoke,
  busy,
}: {
  invite: InviteInfo
  onRevoke: () => void
  busy: boolean
}) {
  const t = useT()
  const revoked = invite.revokedAt !== null
  const expired = invite.expiresAt < Date.now()
  const dead = revoked || expired || invite.uses >= invite.maxUses

  return (
    <li className={`invite${dead ? ' dead' : ''}`}>
      <div className="invite-code">{invite.code}</div>
      <div className="muted small">
        {t('cmp.used', { uses: invite.uses, max: invite.maxUses })} ·{' '}
        {revoked
          ? t('cmp.revoked')
          : expired
            ? t('common.expired')
            : t('cmp.expiresIn', { time: timeLeft(invite.expiresAt) })}
      </div>
      <div className="row wrap">
        <CopyButton value={invite.url} label={t('cmp.copyInvite')} />
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={onRevoke}
          disabled={revoked || busy}
        >
          {t('cmp.revoke')}
        </button>
      </div>
    </li>
  )
}
