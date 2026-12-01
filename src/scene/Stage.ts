import { PerspectiveCamera, Scene, SRGBColorSpace, Vector3, WebGLRenderer } from 'three'

export type Quality = 'high' | 'low'

/** Renderer and camera. No post-processing: what the shaders draw is what you get. */
export class Stage {
  readonly renderer: WebGLRenderer
  readonly scene = new Scene()
  readonly camera = new PerspectiveCamera(34, 1, 0.05, 80)
  readonly quality: Quality
  width = 1
  height = 1
  pixelRatio = 1

  private slowFrames = 0

  constructor(canvas: HTMLCanvasElement) {
    const coarse = matchMedia('(pointer: coarse)').matches
    this.quality = coarse || Math.min(innerWidth, innerHeight) < 600 ? 'low' : 'high'
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false })
    this.renderer.outputColorSpace = SRGBColorSpace
    this.renderer.setClearColor(0x000000, 1)
    this.pixelRatio = Math.min(devicePixelRatio || 1, 2)
  }

  resize(width: number, height: number) {
    this.width = width
    this.height = height
    this.renderer.setPixelRatio(this.pixelRatio)
    this.renderer.setSize(width, height, false)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
  }

  /** World point → CSS pixel position. */
  project(world: Vector3, target = new Vector3()): Vector3 {
    target.copy(world).project(this.camera)
    target.x = (target.x * 0.5 + 0.5) * this.width
    target.y = (-target.y * 0.5 + 0.5) * this.height
    return target
  }

  render(dt: number) {
    this.renderer.render(this.scene, this.camera)
    // Drop resolution if the device can't hold the frame rate.
    if (dt > 1 / 38) this.slowFrames++
    else this.slowFrames = Math.max(0, this.slowFrames - 2)
    if (this.slowFrames > 90 && this.pixelRatio > 1) {
      this.pixelRatio = Math.max(1, this.pixelRatio - 0.5)
      this.slowFrames = 0
      this.resize(this.width, this.height)
    }
  }
}
