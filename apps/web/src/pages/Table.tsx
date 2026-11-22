import { useQuery } from '@tanstack/react-query'
import type { JoinResult, SessionDetail } from '@vtt/shared'
import { assetFileUrl, getSession, loadMember } from '../app/api'
import { Link } from '../app/router'
import { CopyButton, ErrorNote, Loading } from '../ui/common'

export function Table({ sessionId }: { sessionId: string }) {
  const member = loadMember(sessionId)
  const gm = useQuery({
    queryKey: ['session', sessionId],
    queryFn: () => getSession(sessionId),
    retry: 0,
    enabled: member === null,
  })

  if (member) return <MemberTable member={member} />
  if (gm.isPending) return <Loading label="Opening the table…" />
  if (gm.isError) {
    return (
      <div className="page narrow">
        <div className="hero">
          <span className="hero-mark" aria-hidden="true">
            ◆
          </span>
          <h1>No seat on this table</h1>
          <p className="lede">
            Open the invite link the GM sent you. If you were already playing, ask for a fresh link.
          </p>
        </div>
        <Link href="/" className="btn">
          Back to the lobby
        </Link>
      </div>
    )
  }

  return <GmTable detail={gm.data} />
}

function MemberTable({ member }: { member: JoinResult }) {
  const { scene, campaign, member: seat } = member
  return (
    <div className="table-screen">
      <div className="table-strip">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ◆
          </span>
          <span className="brand-name">VTT</span>
          <span className="brand-system">{campaign.name}</span>
        </div>
        <div className="strip-center">
          <span className="eyebrow">Scene</span>
          <strong>{scene.name}</strong>
        </div>
        <span className="member-chip" style={{ borderColor: seat.color }}>
          <span className="member-dot" style={{ background: seat.color }} />
          {seat.displayName}
          <span className="muted small">player</span>
        </span>
      </div>

      <div className="table-stage">
        <Board scene={scene} />
        <div className="table-overlay">
          <p className="eyebrow">Phase 2</p>
          <h2>Your seat is ready</h2>
          <p className="muted">
            Realtime tokens, dice and lighting arrive in the next phase. Keep this tab open —
            refreshing this device rejoins the same seat.
          </p>
        </div>
      </div>

      <div className="table-status">
        <span>session {member.session.id}</span>
        <span className="sep" />
        <span>
          {Math.round(scene.width)} × {Math.round(scene.height)} px
        </span>
        <span className="spacer" />
        <span>seated as {seat.displayName}</span>
      </div>
    </div>
  )
}

function GmTable({ detail }: { detail: SessionDetail }) {
  const { session, campaign, scene, invites } = detail
  return (
    <div className="table-screen">
      <div className="table-strip">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ◆
          </span>
          <span className="brand-name">VTT</span>
          <span className="brand-system">{campaign.name}</span>
        </div>
        <div className="strip-center">
          <span className="tag tag-live">live</span>
          <strong>{scene.name}</strong>
        </div>
        <div className="row">
          <Link href={`/campaigns/${campaign.id}`} className="btn btn-ghost btn-sm">
            Campaign
          </Link>
          <span className="member-chip gm-chip">GM</span>
        </div>
      </div>

      <div className="table-stage">
        <Board scene={scene} mapUrl={scene.mapAssetId ? assetFileUrl(scene.mapAssetId) : null} />
        <div className="table-overlay gm-overlay">
          <p className="eyebrow">GM view</p>
          <h2>{campaign.name}</h2>
          <p className="muted">
            The shared board and realtime tools arrive in Phase 2. Invite links work now.
          </p>
        </div>
      </div>

      <div className="table-status">
        <span>session {session.id}</span>
        <span className="sep" />
        <span>{invites.length} invite link(s)</span>
        <span className="spacer" />
        {invites[0] && <CopyButton value={invites[0].url} label="Copy invite" />}
      </div>
    </div>
  )
}

function Board({
  scene,
  mapUrl,
}: {
  scene: { width: number; height: number; gridSize: number; gridType: string }
  mapUrl?: string | null
}) {
  const cols = Math.max(1, Math.round(scene.width / scene.gridSize))
  const rows = Math.max(1, Math.round(scene.height / scene.gridSize))

  return (
    <div className="board-wrap">
      <div
        className="board"
        style={{
          aspectRatio: `${scene.width} / ${scene.height}`,
          ['--ratio' as string]: String(scene.width / scene.height),
          ['--cols' as string]: String(cols),
          ['--rows' as string]: String(rows),
        }}
        data-grid={scene.gridType}
      >
        {mapUrl && <img className="board-map" src={mapUrl} alt="" />}
        <div className="board-grid" aria-hidden="true" />
        <div className="board-token" aria-hidden="true">
          ◆
        </div>
      </div>
    </div>
  )
}
