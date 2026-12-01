import type { Scene } from '@vtt/shared'
import { Container, Graphics, Sprite, Texture } from 'pixi.js'
import { assetFileUrl, assetPreviewUrl } from '../../app/api'
import { loadBitmap, safeDestroy } from '../images'

/** Maps larger than this load the 2048 px preview to stay under GPU limits. */
const MAP_PREVIEW_THRESHOLD = 4096

/** The scene's map image, or a hatched placeholder while there is none. */
export class MapLayer {
  readonly container = new Container()
  private readonly sprite = new Sprite()
  private readonly placeholder = new Graphics()
  private texture: Texture | null = null
  private assetId: string | null = null
  private generation = 0
  private scene: Scene | null = null

  constructor(
    private readonly memberToken: string | undefined,
    private readonly onChange: () => void,
    private readonly isDestroyed: () => boolean,
  ) {
    this.sprite.visible = false
    this.sprite.anchor.set(0)
    this.container.addChild(this.placeholder, this.sprite)
    this.drawPlaceholder()
  }

  get hasTexture(): boolean {
    return this.texture !== null
  }

  setScene(scene: Scene): void {
    const previous = this.scene
    this.scene = scene
    this.sprite.width = scene.width
    this.sprite.height = scene.height
    const moved = previous !== null && previous.id !== scene.id
    // The last scene's map must not show under this one's lights while loading.
    if (moved) this.dispose()
    this.drawPlaceholder()
    if (moved || previous?.mapAssetId !== scene.mapAssetId) {
      this.assetId = null
      void this.sync()
    }
  }

  async sync(): Promise<void> {
    const scene = this.scene
    const generation = ++this.generation
    if (!scene?.mapAssetId) {
      this.dispose()
      this.assetId = null
      this.placeholder.visible = scene?.mapKind !== 'drawn'
      this.onChange()
      return
    }
    if (this.assetId === scene.mapAssetId && this.texture) {
      this.sprite.width = scene.width
      this.sprite.height = scene.height
      return
    }

    const longest = Math.max(scene.width, scene.height)
    const url =
      longest > MAP_PREVIEW_THRESHOLD
        ? assetPreviewUrl(scene.mapAssetId)
        : assetFileUrl(scene.mapAssetId)

    const bitmap = await loadBitmap(url, this.memberToken)
    if (!bitmap) return
    if (this.isDestroyed() || generation !== this.generation) {
      bitmap.close()
      return
    }

    const texture = Texture.from(bitmap)
    this.dispose()
    this.texture = texture
    this.assetId = scene.mapAssetId
    this.sprite.texture = texture
    this.sprite.width = scene.width
    this.sprite.height = scene.height
    this.sprite.visible = true
    this.placeholder.visible = false
    this.onChange()
  }

  /** After a lost GL context every texture is gone; load the map again. */
  reload(): void {
    this.dispose()
    this.assetId = null
    void this.sync()
  }

  dispose(): void {
    if (!this.texture) return
    safeDestroy(this.texture)
    this.texture = null
    this.sprite.texture = Texture.EMPTY
    this.sprite.visible = false
  }

  private drawPlaceholder(): void {
    const width = this.scene?.width ?? 3000
    const height = this.scene?.height ?? 2000
    const g = this.placeholder
    g.clear()
    g.rect(0, 0, width, height).fill({ color: 0x12121a })
    g.rect(0, 0, width, height).stroke({ width: 3, color: 0x2b2b38 })
    // A faint diagonal hatch makes an empty scene feel deliberate rather than broken.
    const step = 240
    for (let x = 0; x < width; x += step) {
      g.moveTo(x, 0).lineTo(x + height, height)
    }
    g.stroke({ width: 2, color: 0xffffff, alpha: 0.015 })
    this.placeholder.visible = !this.texture && this.scene?.mapKind !== 'drawn'
  }
}
