import type { Scene, Token } from '@vtt/shared'
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { sendIntent } from '../app/socket'
import { useTableStore } from '../store/table'

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const KIND_COLOR: Record<Token['kind'], string> = {
  pc: '#8ab4f8',
  npc: '#8fd6a0',
  monster: '#f07a7a',
  object: '#c9a227',
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2)
  return parts.map((part) => part[0]?.toUpperCase() ?? '').join('') || '?'
}

type DragState = {
  id: string
  x: number
  y: number
  moved: boolean
}

export function Board({
  scene,
  mapSrc,
  tokens,
  isGm,
  selfMemberId,
  selectedTokenId,
  onSelect,
}: {
  scene: Scene
  mapSrc: string | null
  tokens: Token[]
  isGm: boolean
  selfMemberId: string | null
  selectedTokenId: string | null
  onSelect: (id: string | null) => void
}) {
  const boardRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ id: string; offsetX: number; offsetY: number; moved: boolean } | null>(
    null,
  )
  const [drag, setDrag] = useState<DragState | null>(null)

  const cols = Math.max(1, Math.round(scene.width / scene.gridSize))
  const rows = Math.max(1, Math.round(scene.height / scene.gridSize))

  const toWorld = (event: ReactPointerEvent): { x: number; y: number } | null => {
    const rect = boardRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0 || rect.height === 0) return null
    return {
      x: ((event.clientX - rect.left) / rect.width) * scene.width,
      y: ((event.clientY - rect.top) / rect.height) * scene.height,
    }
  }

  const canDrag = (token: Token): boolean =>
    isGm || (token.ownerMemberId !== null && token.ownerMemberId === selfMemberId && !token.locked)

  const beginDrag = (event: ReactPointerEvent, token: Token) => {
    event.stopPropagation()
    onSelect(token.id)
    if (!canDrag(token) || event.button !== 0) return

    const point = toWorld(event)
    if (!point) return

    dragRef.current = {
      id: token.id,
      offsetX: point.x - token.x,
      offsetY: point.y - token.y,
      moved: false,
    }
    setDrag({ id: token.id, x: token.x, y: token.y, moved: false })
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const moveDrag = (event: ReactPointerEvent, token: Token) => {
    const current = dragRef.current
    if (!current || current.id !== token.id) return
    const point = toWorld(event)
    if (!point) return

    const x = clamp(point.x - current.offsetX, 0, scene.width)
    const y = clamp(point.y - current.offsetY, 0, scene.height)
    current.moved = true
    setDrag({ id: token.id, x, y, moved: true })
    sendIntent('drag:preview', { id: token.id, x, y })
  }

  const endDrag = (event: ReactPointerEvent, token: Token) => {
    const current = dragRef.current
    dragRef.current = null
    setDrag(null)
    if (!current || current.id !== token.id || !current.moved) return

    const point = toWorld(event)
    if (!point) return
    const x = clamp(point.x - current.offsetX, 0, scene.width)
    const y = clamp(point.y - current.offsetY, 0, scene.height)
    if (Math.abs(x - token.x) < 0.5 && Math.abs(y - token.y) < 0.5) return

    // Optimistic: the confirming patch will carry the same coordinates.
    useTableStore.getState().optimisticMove(token.id, x, y)
    sendIntent('token:move', { id: token.id, x, y })
  }

  return (
    <div className="board-wrap">
      <div
        ref={boardRef}
        className="board"
        style={{
          aspectRatio: `${scene.width} / ${scene.height}`,
          ['--ratio' as string]: String(scene.width / scene.height),
          ['--cols' as string]: String(cols),
          ['--rows' as string]: String(rows),
        }}
        data-grid={scene.gridType}
        onPointerDown={() => onSelect(null)}
      >
        {mapSrc && <img className="board-map" src={mapSrc} alt="" draggable={false} />}
        <div className="board-grid" aria-hidden="true" />

        {tokens.map((token) => {
          const position = drag?.id === token.id ? drag : token
          const draggable = canDrag(token)
          return (
            <div
              key={token.id}
              className={[
                'token',
                token.id === selectedTokenId ? 'selected' : '',
                token.locked ? 'locked' : '',
                draggable ? 'draggable' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={{
                left: `${(position.x / scene.width) * 100}%`,
                top: `${(position.y / scene.height) * 100}%`,
                width: `${(token.w / scene.width) * 100}%`,
                height: `${(token.h / scene.height) * 100}%`,
                ['--token-color' as string]: KIND_COLOR[token.kind],
              }}
              title={`${token.name}${token.locked ? ' (locked)' : ''}`}
              role="button"
              tabIndex={0}
              aria-label={`Token ${token.name}`}
              onPointerDown={(event) => beginDrag(event, token)}
              onPointerMove={(event) => moveDrag(event, token)}
              onPointerUp={(event) => endDrag(event, token)}
              onPointerCancel={() => {
                dragRef.current = null
                setDrag(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') onSelect(token.id)
              }}
            >
              <span className="token-face">{initials(token.name)}</span>
              {token.locked && (
                <span className="token-lock" aria-hidden="true">
                  ●
                </span>
              )}
              <span className="token-name">{token.name}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
