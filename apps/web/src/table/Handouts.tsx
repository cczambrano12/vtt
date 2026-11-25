import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Handout, Scene } from '@vtt/shared'
import { useEffect, useState } from 'react'
import { assetFileUrl, assetThumbUrl, getCampaign, uploadAsset } from '../app/api'
import { sendIntent } from '../app/socket'
import { ErrorNote } from '../ui/common'
import { useT } from '../i18n'

/**
 * GM: the campaign's handout images, an upload button, and show/hide. A shown
 * handout is part of the session state, so a player who joins or reloads
 * later still gets it.
 */
export function HandoutsPanel({ scene, shown }: { scene: Scene; shown: Handout | null }) {
  const t = useT()
  const queryClient = useQueryClient()
  const campaign = useQuery({
    queryKey: ['campaign', scene.campaignId],
    queryFn: () => getCampaign(scene.campaignId),
    staleTime: 30_000,
  })
  const upload = useMutation({
    mutationFn: (file: File) => uploadAsset(scene.campaignId, file, 'handout'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['campaign', scene.campaignId] }),
  })
  const handouts = campaign.data?.assets.filter((asset) => asset.kind === 'handout') ?? []

  return (
    <section className="sidebar-section" data-testid="handouts-panel">
      <div className="row">
        <p className="sidebar-title grow">{t('handouts.title')}</p>
        <label className="btn btn-ghost btn-sm">
          {t('handouts.upload')}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) upload.mutate(file)
              event.target.value = ''
            }}
            data-testid="handout-upload"
          />
        </label>
      </div>
      <ErrorNote error={upload.error} />
      {handouts.length === 0 && <p className="muted small">{t('handouts.none')}</p>}
      <ul className="handout-list">
        {handouts.map((asset) => {
          const active = shown?.assetId === asset.id
          return (
            <li key={asset.id} className={active ? 'active' : undefined}>
              <img src={assetThumbUrl(asset.id)} alt="" />
              <span className="roster-name">{asset.originalName.replace(/\.[a-z0-9]+$/i, '')}</span>
              {active ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => sendIntent('handout:hide', {})}
                  data-testid="handout-hide"
                >
                  {t('handouts.hide')}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => sendIntent('handout:show', { assetId: asset.id, title: '' })}
                  data-testid={`handout-show-${asset.id}`}
                >
                  {t('handouts.show')}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/**
 * Everyone: the shown handout, large. Players can put it away and bring it
 * back; a new handout from the GM always opens.
 */
export function HandoutView({
  handout,
  memberToken,
  isGm,
}: {
  handout: Handout | null
  memberToken?: string
  isGm: boolean
}) {
  const t = useT()
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!handout) return
    let revoked = false
    let objectUrl: string | null = null
    setFailed(false)
    // Players have no cookie: fetch with their seat token, show a blob URL.
    fetch(assetFileUrl(handout.assetId), {
      credentials: 'include',
      headers: memberToken ? { 'x-member-token': memberToken } : undefined,
    })
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status))
        return response.blob()
      })
      .then((blob) => {
        if (revoked) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch(() => setFailed(true))
    return () => {
      revoked = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      setUrl(null)
    }
  }, [handout?.assetId, handout?.shownAt, memberToken])

  if (!handout) return null
  // The GM keeps their controls: a bar saying what players see, opened on demand.
  if (isGm && dismissed !== -handout.shownAt) {
    return (
      <div className="share-bar handout-bar" role="status" data-testid="handout-gm-bar">
        <span>
          {t('handouts.showing')} <strong>{handout.title || t('handouts.default')}</strong>
        </span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setDismissed(-handout.shownAt)}
          data-testid="handout-gm-view"
        >
          {t('handouts.view')}
        </button>
        <button
          type="button"
          className="btn btn-danger btn-sm"
          onClick={() => sendIntent('handout:hide', {})}
          data-testid="handout-gm-hide"
        >
          {t('handouts.hide')}
        </button>
      </div>
    )
  }
  if (!isGm && dismissed === handout.shownAt) {
    return (
      <button
        type="button"
        className="share-pill handout-pill"
        onClick={() => setDismissed(null)}
        data-testid="handout-reopen"
      >
        ▤ {handout.title || t('handouts.default')}
      </button>
    )
  }

  return (
    <div className="handout-backdrop" data-testid="handout-view">
      <figure className="handout-view">
        <figcaption className="share-head">
          <strong>{handout.title || t('handouts.default')}</strong>
          <span className="spacer" />
          {isGm && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => sendIntent('handout:hide', {})}
            >
              {t('handouts.hideAll')}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setDismissed(isGm ? null : handout.shownAt)}
            aria-label={t('handouts.putAway')}
            data-testid="handout-close"
          >
            ×
          </button>
        </figcaption>
        {failed ? (
          <p className="share-fail small">{t('handouts.failed')}</p>
        ) : url ? (
          <img src={url} alt={handout.title || t('handouts.default')} data-testid="handout-image" />
        ) : (
          <p className="muted small handout-loading">{t('common.loading')}</p>
        )}
      </figure>
    </div>
  )
}
