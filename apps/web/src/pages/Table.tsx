import { useQuery } from '@tanstack/react-query'
import type { Member, Scene, SessionDetail, Token } from '@vtt/shared'
import { useEffect, useState, type FormEvent } from 'react'
import { assetPreviewUrl, getSession, loadMember } from '../app/api'
import { Link } from '../app/router'
import { connectTable, disconnectTable, sendIntent } from '../app/socket'
import { useTableStore, type ConnectionStatus } from '../store/table'
import { Board } from '../table/Board'
import { Loading } from '../ui/common'

type Fallback = {
  campaign: { id: string; name: string }
  scene: Scene
}

export function Table({ sessionId }: { sessionId: string }) {
  const member = loadMember(sessionId)
  const gm = useQuery({
    queryKey: ['session', sessionId],
    queryFn: () => getSession(sessionId),
    retry: 0,
    enabled: member === null,
  })

  if (member) {
    return (
      <TableScreen
        sessionId={sessionId}
        memberToken={member.memberToken}
        fallback={{ campaign: member.campaign, scene: member.scene }}
      />
    )
  }
  if (gm.isPending) return <Loading label="Opening the table…" />
  if (gm.isError) return <NoSeat />
  return <TableScreen sessionId={sessionId} fallback={fromDetail(gm.data)} />
}

function fromDetail(detail: SessionDetail): Fallback {
  return { campaign: detail.campaign, scene: detail.scene }
}

function NoSeat() {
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

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connecting: 'connecting…',
  live: 'live',
  reconnecting: 'reconnecting…',
  offline: 'offline',
  ended: 'ended',
}

function useTableConnection(sessionId: string, memberToken?: string): void {
  useEffect(() => {
    connectTable(sessionId, memberToken)
    return () => disconnectTable()
  }, [sessionId, memberToken])
}

function useMapImage(assetId: string | null, memberToken?: string): string | null {
  const url = assetId ? assetPreviewUrl(assetId) : null
  const [src, setSrc] = useState<string | null>(memberToken ? null : url)

  useEffect(() => {
    if (!url) {
      setSrc(null)
      return
    }
    if (!memberToken) {
      setSrc(url)
      return
    }

    let cancelled = false
    let objectUrl: string | null = null

    void fetch(url, {
      credentials: 'include',
      headers: { 'x-member-token': memberToken },
    })
      .then((response) => {
        if (!response.ok) throw new Error(`map request failed (${response.status})`)
        return response.blob()
      })
      .then((blob) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setSrc(objectUrl)
      })
      .catch(() => {
        if (!cancelled) setSrc(null)
      })

    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url, memberToken])

  return src
}

function TableScreen({
  sessionId,
  memberToken,
  fallback,
}: {
  sessionId: string
  memberToken?: string
  fallback: Fallback
}) {
  useTableConnection(sessionId, memberToken)

  const scene = useTableStore((state) => state.scene) ?? fallback.scene
  const campaign = fallback.campaign
  const tokens = useTableStore((state) => state.tokens)
  const members = useTableStore((state) => state.members)
  const online = useTableStore((state) => state.online)
  const status = useTableStore((state) => state.status)
  const rev = useTableStore((state) => state.rev)
  const isGm = useTableStore((state) => state.isGm)
  const selfMemberId = useTableStore((state) => state.selfMemberId)
  const hostOnline = useTableStore((state) => state.hostOnline)
  const problem = useTableStore((state) => state.problem)
  const selectedTokenId = useTableStore((state) => state.selectedTokenId)
  const selectToken = useTableStore((state) => state.selectToken)
  const noteProblem = useTableStore((state) => state.noteProblem)

  const mapSrc = useMapImage(scene.mapAssetId, memberToken)
  const tokenList = Object.values(tokens)
  const memberList = Object.values(members)
  const self = selfMemberId ? members[selfMemberId] : undefined
  const selected = selectedTokenId ? tokens[selectedTokenId] : undefined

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
          <span className={`conn-dot conn-${status}`} aria-hidden="true" />
          <strong>{scene.name}</strong>
          <span className="muted small">{STATUS_LABEL[status]}</span>
        </div>

        <div className="row">
          {isGm ? (
            <>
              <Link href={`/campaigns/${campaign.id}`} className="btn btn-ghost btn-sm">
                Campaign
              </Link>
              <span className="member-chip gm-chip">GM</span>
            </>
          ) : (
            self && (
              <span className="member-chip" style={{ borderColor: self.color }}>
                <span className="member-dot" style={{ background: self.color }} />
                {self.displayName}
              </span>
            )
          )}
        </div>
      </div>

      <div className="table-stage">
        <Board
          scene={scene}
          mapSrc={mapSrc}
          tokens={tokenList}
          isGm={isGm}
          selfMemberId={selfMemberId}
          selectedTokenId={selectedTokenId}
          onSelect={selectToken}
        />

        {tokenList.length === 0 && status === 'live' && (
          <div className="table-overlay">
            <p className="eyebrow">{isGm ? 'GM view' : 'Waiting'}</p>
            <h2>{isGm ? 'Place the first token' : 'The table is set'}</h2>
            <p className="muted">
              {isGm
                ? 'Add a token with the panel on the right, then drag it onto the map.'
                : 'The GM is preparing the scene. Tokens appear here as they are placed.'}
            </p>
          </div>
        )}

        {isGm && status !== 'ended' && (
          <GmTools scene={scene} members={memberList} selected={selected} />
        )}

        {problem && status !== 'ended' && (
          <div className="table-toast" role="status">
            <span>{problem}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => noteProblem(null)}
              aria-label="Dismiss message"
            >
              ×
            </button>
          </div>
        )}

        {status === 'ended' && (
          <div className="table-ended">
            <p className="eyebrow">Table closed</p>
            <h2>{problem ?? 'This session has ended.'}</h2>
            <Link href="/" className="btn btn-primary">
              Back to the lobby
            </Link>
          </div>
        )}
      </div>

      <div className="table-status">
        <span className={`conn-dot conn-${status}`} aria-hidden="true" />
        <span>{STATUS_LABEL[status]}</span>
        <span className="sep" />
        <span>rev {rev}</span>
        <span className="sep" />
        <span>
          {tokenList.length} token{tokenList.length === 1 ? '' : 's'}
        </span>
        {!isGm && !hostOnline && (
          <>
            <span className="sep" />
            <span className="status-warn">GM offline</span>
          </>
        )}
        <span className="spacer" />
        <Presence members={memberList} online={online} />
        <span className="sep" />
        <span>{sessionId}</span>
      </div>
    </div>
  )
}

function Presence({ members, online }: { members: Member[]; online: string[] }) {
  return (
    <span className="presence" aria-label="Players at the table">
      {members.map((member) => (
        <span
          key={member.id}
          className={`presence-dot${online.includes(member.id) ? ' online' : ''}`}
          style={{ background: member.color }}
          title={`${member.displayName}${online.includes(member.id) ? '' : ' (away)'}`}
        />
      ))}
    </span>
  )
}

function GmTools({
  scene,
  members,
  selected,
}: {
  scene: Scene
  members: Member[]
  selected: Token | undefined
}) {
  const [name, setName] = useState('')
  const players = members.filter((member) => member.role === 'player')

  const addToken = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return

    const size = Math.max(24, scene.gridSize * 0.9)
    const x = selected ? selected.x + selected.w : scene.width / 2
    const y = selected ? selected.y : scene.height / 2
    sendIntent('token:add', {
      token: {
        name: trimmed,
        kind: 'npc',
        assetId: null,
        x: Math.min(x, scene.width),
        y: Math.min(y, scene.height),
        w: size,
        h: size,
        rotation: 0,
        z: 0,
        locked: false,
        ownerMemberId: null,
        stats: {},
        conditions: [],
        light: null,
      },
    })
    setName('')
  }

  return (
    <aside className="gm-tools">
      <p className="eyebrow">Tokens</p>
      <form className="row" onSubmit={addToken}>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Ogre"
          maxLength={80}
          aria-label="New token name"
        />
        <button className="btn btn-sm btn-primary" type="submit" disabled={!name.trim()}>
          Add
        </button>
      </form>

      {selected ? (
        <div className="gm-selected">
          <div className="row">
            <strong className="gm-selected-name" title={selected.name}>
              {selected.name}
            </strong>
            <span className="muted small">
              {Math.round(selected.x)}, {Math.round(selected.y)}
            </span>
          </div>

          <label className="gm-field">
            <span className="muted small">Owner</span>
            <select
              value={selected.ownerMemberId ?? ''}
              onChange={(event) =>
                sendIntent('token:update', {
                  id: selected.id,
                  patch: { ownerMemberId: event.target.value || null },
                })
              }
            >
              <option value="">GM only</option>
              {players.map((player) => (
                <option key={player.id} value={player.id}>
                  {player.displayName}
                </option>
              ))}
            </select>
          </label>

          <div className="row wrap">
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={() =>
                sendIntent('token:update', {
                  id: selected.id,
                  patch: { locked: !selected.locked },
                })
              }
            >
              {selected.locked ? 'Unlock' : 'Lock'}
            </button>
            <button
              className="btn btn-danger btn-sm"
              type="button"
              onClick={() => {
                sendIntent('token:remove', { id: selected.id })
                useTableStore.getState().selectToken(null)
              }}
            >
              Remove
            </button>
          </div>
        </div>
      ) : (
        <p className="muted small">Select a token to assign an owner, lock it, or remove it.</p>
      )}
    </aside>
  )
}
