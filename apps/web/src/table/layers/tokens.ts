import type { Token } from '@vtt/shared'
import { Container, Graphics, Sprite, Text, Texture } from 'pixi.js'
import { assetThumbUrl } from '../../app/api'
import type { Vec2 } from '../../canvas/coords'
import { loadBitmap, safeDestroy } from '../images'
import { conditionGlyphs, initials, KIND_COLOR, tokenRadius } from '../token-visuals'

export type TokenView = {
  token: Token
  root: Container
  shadow: Graphics
  disc: Graphics
  art: Sprite
  mask: Graphics
  label: Text
  badge: Text
  lock: Text
  hpBar: Graphics
  /** Style signature; lets us skip redraws on pure moves. */
  signature: string
  artAssetId: string | null
}

const TOKEN_TEXTURE_LIMIT = 96
const REMOTE_PREVIEW_MS = 1400
const DEG_TO_RAD = Math.PI / 180

/** HP and max HP from the token's stats, or null when it has none. */
export function hitPoints(token: Token): { hp: number; max: number } | null {
  const hp = Number(token.stats.hp)
  const max = Number(token.stats.maxHp)
  if (!Number.isFinite(hp) || !Number.isFinite(max) || max <= 0) return null
  return { hp: Math.max(0, Math.min(hp, max)), max }
}

const styleSignature = (token: Token, showHp: boolean): string =>
  [
    showHp ? `${token.stats.hp ?? ''}/${token.stats.maxHp ?? ''}` : '-',
    token.w,
    token.h,
    token.rotation,
    token.kind,
    token.assetId ?? '',
    token.conditions.join(','),
    token.locked ? '1' : '0',
    token.name,
  ].join('|')

/**
 * Token sprites, their art textures (a bounded LRU) and remote drag previews.
 * Positions come from the store; `isDragging` lets the stage keep a token it is
 * dragging under the pointer while patches for other tokens arrive.
 */
export class TokenLayer {
  readonly container = new Container()
  readonly views = new Map<string, TokenView>()
  tokens = new Map<string, Token>()

  private readonly textures = new Map<string, Texture>()
  private readonly pending = new Set<string>()
  private epoch = 0
  private readonly remote = new Map<string, Vec2>()
  private readonly remoteTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly memberToken: string | undefined,
    private readonly onChange: () => void,
    private readonly isDragging: (id: string) => boolean,
    private readonly isDestroyed: () => boolean,
    /** Who may see whose HP: the GM sees all, players their party and themselves. */
    private showHp: (token: Token) => boolean = () => false,
  ) {
    this.container.sortableChildren = true
  }

  /** Permissions changed (seat resolved, GM preview): restyle every bar. */
  setHpRule(rule: (token: Token) => boolean): void {
    this.showHp = rule
    for (const view of this.views.values()) {
      view.signature = styleSignature(view.token, rule(view.token))
      this.styleView(view)
    }
  }

  get textureCount(): number {
    return this.textures.size
  }

  setTokens(tokens: Token[]): void {
    const next = new Map<string, Token>()
    for (const token of tokens) next.set(token.id, token)
    this.tokens = next

    for (const [id, view] of this.views) {
      if (!next.has(id)) {
        this.views.delete(id)
        this.destroyView(view)
      }
    }

    for (const token of tokens) {
      let view = this.views.get(token.id)
      if (!view) {
        view = this.createView(token)
        this.views.set(token.id, view)
        this.container.addChild(view.root)
      }

      const changed = view.token !== token
      view.token = token
      view.root.zIndex = token.z
      if (changed) {
        const signature = styleSignature(token, this.showHp(token))
        if (signature !== view.signature) {
          view.signature = signature
          this.styleView(view)
        }
        this.ensureArt(view)
      }
      if (!this.isDragging(token.id)) this.position(view)
    }

    this.pruneTextures()
  }

  /** Moves a view to its committed position, or to a live remote preview. */
  position(view: TokenView): void {
    const preview = this.remote.get(view.token.id)
    if (preview) view.root.position.set(preview.x, preview.y)
    else view.root.position.set(view.token.x, view.token.y)
  }

  applyRemotePreview(id: string, x: number, y: number): void {
    if (this.isDragging(id)) return
    const view = this.views.get(id)
    if (!view) return

    this.remote.set(id, { x, y })
    view.root.position.set(x, y)
    this.onChange()

    const existing = this.remoteTimers.get(id)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.remote.delete(id)
      this.remoteTimers.delete(id)
      const current = this.views.get(id)
      if (current && !this.isDragging(id)) {
        this.position(current)
        this.onChange()
      }
    }, REMOTE_PREVIEW_MS)
    this.remoteTimers.set(id, timer)
  }

  /** Topmost token under a world point, with a minimum radius for fingers. */
  viewAt(world: Vec2, minHit: number, accept?: (view: TokenView) => boolean): TokenView | null {
    const sorted = [...this.views.values()].sort(
      (a, b) => b.token.z - a.token.z || b.token.createdAt - a.token.createdAt,
    )
    for (const view of sorted) {
      if (accept && !accept(view)) continue
      const token = view.token
      const halfW = Math.max(token.w / 2, minHit)
      const halfH = Math.max(token.h / 2, minHit)
      if (Math.abs(world.x - view.root.x) <= halfW && Math.abs(world.y - view.root.y) <= halfH) {
        return view
      }
    }
    return null
  }

  /** After a lost GL context: drop textures and reload art for every view. */
  reloadArt(): void {
    this.disposeTextures()
    for (const view of this.views.values()) {
      view.artAssetId = null
      view.art.visible = false
      view.label.visible = true
    }
    for (const view of this.views.values()) this.ensureArt(view)
  }

  destroy(): void {
    for (const timer of this.remoteTimers.values()) clearTimeout(timer)
    this.remoteTimers.clear()
    this.remote.clear()
    this.disposeTextures()
    for (const view of this.views.values()) this.destroyView(view)
    this.views.clear()
  }

  /* -------------------------------- views -------------------------------- */

  private createView(token: Token): TokenView {
    const root = new Container()
    const shadow = new Graphics()
    const disc = new Graphics()
    const art = new Sprite()
    const mask = new Graphics()
    const font = 'ui-sans-serif, system-ui, sans-serif'
    const label = new Text({
      text: initials(token.name),
      style: { fontFamily: font, fontSize: 24, fontWeight: '700', fill: '#10100a' },
    })
    const badge = new Text({
      text: '',
      style: { fontFamily: font, fontSize: 18, fill: '#f3f3fa' },
    })
    const hpBar = new Graphics()
    const lock = new Text({
      text: 'L',
      style: { fontFamily: font, fontSize: 14, fontWeight: '700', fill: '#1a1405' },
    })

    art.anchor.set(0.5)
    art.visible = false
    art.mask = mask
    art.eventMode = 'none'
    label.anchor.set(0.5)
    badge.anchor.set(1, 0)
    lock.anchor.set(0.5)

    root.eventMode = 'none'
    root.addChild(shadow, disc, art, mask, label, badge, lock, hpBar)

    const view: TokenView = {
      token,
      root,
      shadow,
      disc,
      art,
      mask,
      label,
      badge,
      lock,
      hpBar,
      signature: styleSignature(token, this.showHp(token)),
      artAssetId: null,
    }
    this.styleView(view)
    this.ensureArt(view)
    return view
  }

  private styleView(view: TokenView): void {
    const token = view.token
    const radius = tokenRadius(token)
    const color = KIND_COLOR[token.kind]

    view.shadow.clear()
    view.shadow.circle(0, radius * 0.08, radius + 2).fill({ color: 0x000000, alpha: 0.35 })

    view.disc.clear()
    view.disc
      .circle(0, 0, radius)
      .fill({ color })
      .stroke({ width: 2, color: 0xf2f2f8, alpha: 0.28 })

    view.mask.clear()
    view.mask.circle(0, 0, radius * 0.94)

    view.label.text = initials(token.name)
    view.label.style.fontSize = Math.max(10, Math.round(radius * 0.9))

    const glyphs = conditionGlyphs(token.conditions)
    view.badge.text = glyphs
    view.badge.visible = glyphs.length > 0
    view.badge.style.fontSize = Math.max(9, Math.round(radius * 0.55))
    view.badge.position.set(radius, -radius * 1.02)

    view.lock.visible = token.locked
    view.lock.style.fontSize = Math.max(8, Math.round(radius * 0.42))
    view.lock.position.set(-radius * 0.72, -radius * 0.72)

    this.drawHp(view, radius)

    view.root.rotation = token.rotation * DEG_TO_RAD
    view.root.alpha = 1

    if (!token.assetId) {
      view.art.visible = false
      view.label.visible = true
    }
    this.layoutArt(view)
  }

  /** A bar under the token: green, then amber below half, red below a quarter. */
  private drawHp(view: TokenView, radius: number): void {
    const bar = view.hpBar
    bar.clear()
    const points = this.showHp(view.token) ? hitPoints(view.token) : null
    if (!points) return
    const width = radius * 1.8
    const height = Math.max(5, radius * 0.16)
    const x = -width / 2
    const y = radius + height * 0.6
    const ratio = points.hp / points.max
    const color = ratio > 0.5 ? 0x4fbf7a : ratio > 0.25 ? 0xe6c65a : 0xe05252
    bar.roundRect(x, y, width, height, height / 2).fill({ color: 0x0b0b10, alpha: 0.85 })
    if (ratio > 0) {
      bar.roundRect(x, y, Math.max(height, width * ratio), height, height / 2).fill({ color })
    }
    bar.roundRect(x, y, width, height, height / 2).stroke({
      width: Math.max(1, height * 0.15),
      color: points.hp === 0 ? 0xe05252 : 0x000000,
      alpha: 0.8,
    })
    // The bar must not rotate with the token art.
    bar.rotation = -view.token.rotation * DEG_TO_RAD
  }

  private layoutArt(view: TokenView): void {
    const texture = view.art.texture
    if (!view.art.visible || !texture || texture === Texture.EMPTY) return
    const span = tokenRadius(view.token) * 1.88
    const sourceWidth = texture.width || 1
    const sourceHeight = texture.height || 1
    const scale = Math.max(span / sourceWidth, span / sourceHeight)
    view.art.width = sourceWidth * scale
    view.art.height = sourceHeight * scale
  }

  private ensureArt(view: TokenView): void {
    const assetId = view.token.assetId
    if (!assetId) {
      if (view.artAssetId !== null) {
        view.art.visible = false
        view.label.visible = true
        view.artAssetId = null
      }
      return
    }
    if (view.artAssetId === assetId && view.art.visible) return

    const cached = this.textures.get(assetId)
    if (cached) {
      this.assignArt(view, assetId, cached)
      return
    }
    void this.loadTexture(assetId)
  }

  private assignArt(view: TokenView, assetId: string, texture: Texture): void {
    view.artAssetId = assetId
    view.art.texture = texture
    view.art.visible = true
    view.label.visible = false
    this.layoutArt(view)
  }

  private async loadTexture(assetId: string): Promise<void> {
    if (this.pending.has(assetId)) return
    this.pending.add(assetId)
    const epoch = this.epoch
    const bitmap = await loadBitmap(assetThumbUrl(assetId), this.memberToken)
    this.pending.delete(assetId)
    if (!bitmap) return
    if (this.isDestroyed() || epoch !== this.epoch) {
      bitmap.close()
      return
    }
    const texture = Texture.from(bitmap)
    this.textures.set(assetId, texture)
    for (const view of this.views.values()) {
      if (view.token.assetId === assetId) this.assignArt(view, assetId, texture)
    }
    this.pruneTextures()
    this.onChange()
  }

  private pruneTextures(): void {
    if (this.textures.size <= TOKEN_TEXTURE_LIMIT) return
    const used = new Set<string>()
    for (const token of this.tokens.values()) {
      if (token.assetId) used.add(token.assetId)
    }
    for (const [assetId, texture] of this.textures) {
      if (this.textures.size <= TOKEN_TEXTURE_LIMIT) break
      if (used.has(assetId)) continue
      this.textures.delete(assetId)
      safeDestroy(texture)
    }
  }

  private disposeTextures(): void {
    this.epoch += 1
    this.pending.clear()
    for (const texture of this.textures.values()) safeDestroy(texture)
    this.textures.clear()
  }

  private destroyView(view: TokenView): void {
    view.root.parent?.removeChild(view.root)
    view.root.destroy({ children: true })
  }
}
