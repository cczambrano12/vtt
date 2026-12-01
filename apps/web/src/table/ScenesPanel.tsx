import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Scene } from '@vtt/shared'
import { assetThumbUrl, getCampaign, sceneThumbUrl, switchScene } from '../app/api'
import { useT } from '../i18n'
import { ConfirmButton, ErrorNote } from '../ui/common'

/** GM: the campaign's scenes; showing one takes everyone at the table there. */
export function ScenesPanel({ scene, sessionId }: { scene: Scene; sessionId: string }) {
  const t = useT()
  const queryClient = useQueryClient()
  const campaign = useQuery({
    queryKey: ['campaign', scene.campaignId],
    queryFn: () => getCampaign(scene.campaignId),
    staleTime: 30_000,
  })
  const show = useMutation({
    mutationFn: (sceneId: string) => switchScene(sessionId, sceneId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['campaign', scene.campaignId] }),
  })
  const thumb = (entry: Scene) =>
    entry.mapKind === 'drawn'
      ? sceneThumbUrl(entry)
      : entry.mapAssetId
        ? assetThumbUrl(entry.mapAssetId)
        : null

  return (
    <section className="sidebar-section" data-testid="scenes-panel">
      <p className="sidebar-title">{t('scenes.title')}</p>
      <ErrorNote error={show.error ?? campaign.error} />
      <ul className="handout-list">
        {(campaign.data?.scenes ?? []).map((entry) => {
          const active = entry.id === scene.id
          const picture = thumb(entry)
          return (
            <li key={entry.id} className={active ? 'active' : undefined}>
              {picture ? <img src={picture} alt="" /> : <span className="scene-blank" />}
              <span className="roster-name">{active ? scene.name : entry.name}</span>
              {active ? (
                <span className="muted small">{t('scenes.showing')}</span>
              ) : (
                <ConfirmButton
                  className="btn btn-primary btn-sm"
                  onConfirm={() => show.mutate(entry.id)}
                  data-testid={`scene-show-${entry.id}`}
                >
                  {t('scenes.show')}
                </ConfirmButton>
              )}
            </li>
          )
        })}
      </ul>
      <p className="muted small">{t('scenes.help')}</p>
    </section>
  )
}
