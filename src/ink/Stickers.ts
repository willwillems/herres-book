import { DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, RGFormat, UnsignedByteType } from 'three'
import type { Ball } from '../ball/Ball'

/**
 * A sticker slapped on a mirror. Where it landed is decided once, at random, and never
 * changes: it can be written on, peeled off with undo, but not moved.
 */
export interface Sticker {
  /** The mirror it is stuck to. */
  f: number
  /** The picture, shrunk and kept as a data URL. */
  src: string
  /** Centre on the mirror (0..1, origin top left), turn in radians, longest side as a fraction of the mirror. */
  u: number
  v: number
  rot: number
  size: number
  /** How far one corner has come unstuck and folded over, as a fraction of the shorter side (0 for none). */
  fold: number
}

/** Longest side a dropped picture is kept at. */
const KEEP_PX = 224

/** Make a sticker from a dropped picture: shrink it, and throw it at the mirror. */
export async function makeSticker(file: Blob, facet: number): Promise<Sticker> {
  const bitmap = await createImageBitmap(file)
  const k = Math.min(1, KEEP_PX / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * k))
  canvas.height = Math.max(1, Math.round(bitmap.height * k))
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  let src = canvas.toDataURL('image/webp', 0.82)
  if (!src.startsWith('data:image/webp')) src = canvas.toDataURL('image/jpeg', 0.82)
  // Nobody lines a sticker up in a club toilet.
  const r = Math.random
  return {
    f: facet,
    src,
    u: 0.3 + r() * 0.4,
    v: 0.3 + r() * 0.4,
    rot: (r() - 0.5) * 0.9,
    size: 0.42 + r() * 0.3,
    fold: r() < 0.55 ? 0.12 + r() * 0.16 : 0,
  }
}

/**
 * The sticker print of the mirrors that have any: one texture layer per such mirror, holding
 * the stickers' grey (R) and where there is sticker at all (G). The shader prints the grey
 * with the same ordered dither as the pictures, so a sticker looks like it came off the same
 * photocopier.
 */
export class Stickers {
  readonly texture: DataArrayTexture
  private readonly data: Uint8Array
  private readonly slots = new Map<number, number>()
  private readonly free: number[]
  private readonly images = new Map<string, Promise<HTMLImageElement>>()
  private readonly ctx: CanvasRenderingContext2D
  /** Per mirror, bumped on each reprint so a slow image load can't print an old set over a newer one. */
  private readonly generation = new Map<number, number>()

  constructor(
    private readonly ball: Ball,
    readonly size: number,
    readonly capacity: number,
  ) {
    this.data = new Uint8Array(size * size * 2 * capacity)
    this.free = [...Array(capacity).keys()].reverse()
    this.texture = new DataArrayTexture(this.data, size, size, capacity)
    this.texture.format = RGFormat
    this.texture.type = UnsignedByteType
    this.texture.generateMipmaps = true
    this.texture.minFilter = LinearMipmapLinearFilter
    this.texture.magFilter = LinearFilter
    this.texture.needsUpdate = true
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    this.ctx = canvas.getContext('2d', { willReadFrequently: true })!
  }

  /** Is there room for stickers on one more mirror? */
  hasRoom(facet: number) {
    return this.slots.has(facet) || this.free.length > 0
  }

  private image(src: string): Promise<HTMLImageElement> {
    let p = this.images.get(src)
    if (!p) {
      p = new Promise((resolve, reject) => {
        const img = new Image()
        img.onload = () => resolve(img)
        img.onerror = reject
        img.src = src
      })
      this.images.set(src, p)
    }
    return p
  }

  /** Print a mirror's stickers, oldest at the bottom. An empty list peels them all off. */
  async print(facet: number, list: Sticker[]) {
    const gen = (this.generation.get(facet) ?? 0) + 1
    this.generation.set(facet, gen)
    if (list.length === 0) return this.release(facet)

    const images = await Promise.all(list.map((s) => this.image(s.src).catch(() => null)))
    if (this.generation.get(facet) !== gen) return
    let slot = this.slots.get(facet)
    if (slot === undefined) {
      slot = this.free.pop()
      if (slot === undefined) return
      this.slots.set(facet, slot)
    }

    const S = this.size
    const ctx = this.ctx
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
    ctx.clearRect(0, 0, S, S)
    list.forEach((s, i) => {
      const img = images[i]
      if (img) this.draw(ctx, s, img)
    })

    const px = ctx.getImageData(0, 0, S, S).data
    const base = slot * S * S * 2
    for (let i = 0, o = base; i < px.length; i += 4, o += 2) {
      const a = px[i + 3]
      // Canvas pixels come premultiplied-out; grey is the colour's own brightness.
      this.data[o] = a ? Math.round(px[i] * 0.2126 + px[i + 1] * 0.7152 + px[i + 2] * 0.0722) : 0
      this.data[o + 1] = a
    }
    this.texture.addLayerUpdate(slot)
    this.texture.needsUpdate = true
    this.ball.setStickerSlot(facet, slot)
  }

  /** Peel everything off. */
  clear() {
    for (const facet of [...this.slots.keys()]) {
      this.generation.set(facet, (this.generation.get(facet) ?? 0) + 1)
      this.release(facet)
    }
  }

  private release(facet: number) {
    const slot = this.slots.get(facet)
    if (slot === undefined) return
    this.slots.delete(facet)
    this.free.push(slot)
    this.ball.setStickerSlot(facet, -1)
  }

  private draw(ctx: CanvasRenderingContext2D, s: Sticker, img: HTMLImageElement) {
    const S = this.size
    const aspect = img.width / img.height
    const long = s.size * S
    const w = aspect >= 1 ? long : long * aspect
    const h = aspect >= 1 ? long / aspect : long
    const W = w / 2
    const H = h / 2
    ctx.save()
    ctx.translate(s.u * S, s.v * S)
    ctx.rotate(s.rot)
    ctx.drawImage(img, -W, -H, w, h)

    if (s.fold > 0) {
      // One corner has come unstuck and folded back on itself: cut it away, then lay the
      // flap (the sticker's plain backing) over where it folded to.
      const f = Math.min(W, H) * 2 * s.fold
      ctx.globalCompositeOperation = 'destination-out'
      ctx.beginPath()
      ctx.moveTo(W - f, -H - 1)
      ctx.lineTo(W + 1, -H - 1)
      ctx.lineTo(W + 1, -H + f)
      ctx.closePath()
      ctx.fill()
      ctx.globalCompositeOperation = 'source-over'
      ctx.beginPath()
      ctx.moveTo(W - f, -H)
      ctx.lineTo(W, -H + f)
      ctx.lineTo(W - f, -H + f)
      ctx.closePath()
      ctx.fillStyle = '#d6d6d6'
      ctx.fill()
    }
    ctx.restore()
  }
}
