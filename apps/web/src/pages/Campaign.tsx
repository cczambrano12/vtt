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
  endSession,
  getCampaign,
  revokeInvite,
  updateScene,
  uploadAsset,
} from '../app/api'
import { Link, navigate } from '../app/router'
import { CopyButton, ErrorNote, Field, formatDateTime, Loading, timeLeft } from '../ui/common'

export function Campaign({ id }: { id: string }) {
  const queryClient = useQueryClient()
  const campaign = useQuery({ queryKey: ['campaign', id], queryFn: () => getCampaign(id) })
  const [selectedSceneId, setSelectedSceneId] = useState('')

  const removeCampaign = useMutation({
    mutationFn: () => deleteCampaign(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] })
      navigate('/')
    },
  })

  if (campaign.isPending) return <Loading label="Opening the campaign…" />
  if (campaign.isError) {
    return (
      <div className="page narrow">
        <h1>Campaign not found</h1>
        <ErrorNote error={campaign.error} />
        <Link href="/" className="btn">
          Back to lobby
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
            ← Lobby
          </Link>
          <h1>{detail.campaign.name}</h1>
          {detail.campaign.description && <p className="lede">{detail.campaign.description}</p>}
        </div>
        <div className="row">
          <a
            className="btn btn-ghost"
            href={campaignExportUrl(id)}
            download
            data-testid="campaign-export"
            title="Scenes, maps, tokens, walls and lights as one .vtt.zip file"
          >
            Export
          </a>
          <button
            className="btn btn-ghost"
            type="button"
            onClick={() => {
              if (window.confirm(`Delete “${detail.campaign.name}” and everything in it?`)) {
                removeCampaign.mutate()
              }
            }}
          >
            Delete campaign
          </button>
        </div>
      </header>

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
  const [name, setName] = useState('')
  const add = useMutation({
    mutationFn: () => createScene(campaignId, name.trim()),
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
        <h2>Scenes</h2>
        <form className="inline-form" onSubmit={submit}>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="New scene name"
            maxLength={120}
            required
          />
          <button className="btn btn-sm" type="submit" disabled={add.isPending}>
            Add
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
  const [error, setError] = useState<unknown>(null)

  const rename = useMutation({
    mutationFn: async () => {
      const next = window.prompt('Scene name', scene.name)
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
      <button className="scene-thumb" type="button" onClick={onSelect} aria-label="Select scene">
        {mapAsset ? (
          <img src={assetThumbUrl(mapAsset.id)} alt="" />
        ) : (
          <span className="muted">no map</span>
        )}
      </button>

      <div className="scene-body">
        <div className="panel-head tight">
          <h3>{scene.name}</h3>
          {selected && <span className="tag">invite target</span>}
        </div>
        <p className="muted small">
          {scene.gridType} grid · {Math.round(scene.width)}×{Math.round(scene.height)} · cell{' '}
          {Math.round(scene.gridSize)}px
        </p>

        <div className="row wrap">
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => rename.mutate()}>
            Rename
          </button>
          <label className="btn btn-ghost btn-sm">
            {mapAsset ? 'Replace map' : 'Upload map'}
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
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            onClick={() => {
              if (window.confirm(`Delete scene “${scene.name}”?`)) remove.mutate()
            }}
          >
            Delete
          </button>
          {attach.isPending && <span className="muted small">Processing image…</span>}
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
        <h2>Assets</h2>
        <div className="row">
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as Asset['kind'])}
            aria-label="Asset kind"
          >
            <option value="map">Map</option>
            <option value="token">Token art</option>
            <option value="handout">Handout</option>
          </select>
          <label className="btn btn-sm">
            Upload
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

      {upload.isPending && <p className="muted small">Re-encoding image…</p>}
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
                {asset.kind} · {asset.width}×{asset.height}
              </span>
            </figcaption>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => {
                if (window.confirm('Remove this asset? Scenes using it will be detached.')) {
                  remove.mutate(asset.id)
                }
              }}
            >
              Remove
            </button>
          </figure>
        ))}
        {assets.length === 0 && <p className="muted">No assets yet.</p>}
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
        <h2>Live table</h2>
        {live && <span className="tag tag-live">live</span>}
      </div>
      <ErrorNote error={error} />

      {live ? (
        <>
          <p className="small">
            {scenes.find((scene) => scene.id === live.session.sceneId)?.name ?? 'Scene'} · started{' '}
            {formatDateTime(live.session.createdAt)}
          </p>

          <ul className="invite-list">
            {live.invites.map((invite) => (
              <InviteRow
                key={invite.id}
                invite={invite}
                onRevoke={() => revoke.mutate(invite.id)}
                busy={revoke.isPending}
              />
            ))}
            {live.invites.length === 0 && <li className="muted">No invite links.</li>}
          </ul>

          <div className="row wrap">
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() => addInvite.mutate(live.session.id)}
              disabled={addInvite.isPending}
            >
              New invite
            </button>
            <button
              className="btn btn-danger btn-sm"
              type="button"
              onClick={() => {
                if (window.confirm('End the live session? Invite links stop working.')) {
                  end.mutate(live.session.id)
                }
              }}
              disabled={end.isPending}
            >
              End session
            </button>
          </div>
        </>
      ) : (
        <form className="stack-sm" onSubmit={submit}>
          <Field label="Scene to share">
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
            <Field label="Invite lasts (h)">
              <input
                type="number"
                min={1}
                max={168}
                value={ttlHours}
                onChange={(event) => setTtlHours(Number(event.target.value))}
              />
            </Field>
            <Field label="Max uses">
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
            {start.isPending ? 'Starting…' : 'Start session'}
          </button>
          <p className="muted small">
            Starting a new session ends the campaign&rsquo;s current live table.
          </p>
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
  const revoked = invite.revokedAt !== null
  const expired = invite.expiresAt < Date.now()
  const dead = revoked || expired || invite.uses >= invite.maxUses

  return (
    <li className={`invite${dead ? ' dead' : ''}`}>
      <div className="invite-code">{invite.code}</div>
      <div className="muted small">
        {invite.uses}/{invite.maxUses} used ·{' '}
        {revoked ? 'revoked' : expired ? 'expired' : `expires in ${timeLeft(invite.expiresAt)}`}
      </div>
      <div className="row wrap">
        <CopyButton value={invite.url} label="Copy invite" />
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={onRevoke}
          disabled={revoked || busy}
        >
          Revoke
        </button>
      </div>
    </li>
  )
}
