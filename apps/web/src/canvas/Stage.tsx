import type { Point } from '@vtt/shared'
import { Application } from 'pixi.js'
import { useEffect, useRef, useState } from 'react'
import { TableScene } from './scene'

export type StageReadout = {
  scale: number
  cursor: Point | null
}

type StageProps = {
  onReadout?: (readout: StageReadout) => void
}

export function Stage({ onReadout }: StageProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const readoutRef = useRef(onReadout)
  const lastCursorAt = useRef(0)
  const [status, setStatus] = useState<'booting' | 'ready' | 'error'>('booting')

  useEffect(() => {
    readoutRef.current = onReadout
  }, [onReadout])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let disposed = false
    let scene: TableScene | null = null
    let app: Application | null = null
    let cameraScale = 1

    const boot = async () => {
      try {
        const next = new Application()
        await next.init({
          background: '#08080c',
          antialias: true,
          resizeTo: host,
          resolution: Math.min(window.devicePixelRatio || 1, 2),
          autoDensity: true,
          preference: 'webgl',
        })

        if (disposed) {
          next.destroy(true, { children: true })
          return
        }

        if (!(next.canvas instanceof HTMLCanvasElement)) {
          setStatus('error')
          next.destroy(true, { children: true })
          return
        }

        app = next
        host.appendChild(next.canvas)

        scene = new TableScene(next, {
          onCamera: (camera) => {
            cameraScale = camera.scale
            readoutRef.current?.({ scale: camera.scale, cursor: null })
          },
          onCursor: (cursor) => {
            const now = performance.now()
            if (cursor && now - lastCursorAt.current < 50) return
            lastCursorAt.current = now
            readoutRef.current?.({ scale: cameraScale, cursor })
          },
        })
        scene.start()
        setStatus('ready')
      } catch (error) {
        console.error('Failed to start the renderer', error)
        if (!disposed) setStatus('error')
      }
    }

    void boot()

    return () => {
      disposed = true
      scene?.destroy()
      scene = null
      app?.destroy(true, { children: true })
      app = null
    }
  }, [])

  return (
    <div className="stage" ref={hostRef} data-status={status}>
      {status !== 'ready' && (
        <div className="stage-overlay">
          {status === 'error' ? 'WebGL is unavailable in this browser.' : 'Starting renderer…'}
        </div>
      )}
    </div>
  )
}
