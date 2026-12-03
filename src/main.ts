import '@fontsource-variable/archivo/wdth.css'
import '@fontsource-variable/jetbrains-mono'
import './styles/main.css'

import { MathUtils } from 'three'
import { Ball, PLATE_FONT } from './ball/Ball'
import { atlas, clusters, layout, videoOnFacet } from './data/library'
import { Ink } from './ink/Ink'
import { Marker } from './ink/Marker'
import { Stickers } from './ink/Stickers'
import { Navigator } from './nav/Navigator'
import { bindRouter } from './nav/router'
import { LightRig } from './scene/lights'
import { Room } from './scene/Room'
import { Stage } from './scene/Stage'
import { Hud } from './ui/Hud'
import { buildIndex } from './ui/indexList'
import { Mirrors } from './ui/Mirrors'

const bootBar = document.getElementById('boot-bar')!

async function fetchTiles(size: number): Promise<ImageBitmap> {
  const res = await fetch(`${import.meta.env.BASE_URL}tiles/tiles-${size}.webp`)
  if (!res.ok || !res.body) throw new Error(`tiles: ${res.status}`)
  const total = Number(res.headers.get('content-length')) || 0
  const reader = res.body.getReader()
  const chunks: BlobPart[] = []
  let got = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    got += value.byteLength
    if (total) bootBar.style.transform = `scaleX(${Math.min(1, got / total)})`
  }
  return createImageBitmap(new Blob(chunks, { type: 'image/webp' }))
}

function start() {
  buildIndex(clusters)
  const canvas = document.getElementById('stage') as HTMLCanvasElement
  let stage: Stage
  try {
    stage = new Stage(canvas)
  } catch {
    // No WebGL2: fall back to the plain index of links.
    document.body.classList.add('no-gl')
    return
  }

  const lights = new LightRig()
  const ball = new Ball(layout, clusters, lights, atlas.order.length)
  const room = new Room(layout, lights)
  stage.scene.add(room.mesh, ball.group)

  const nav = new Navigator(stage, ball, layout, clusters, canvas)
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  nav.reducedMotion = motion.matches
  motion.addEventListener('change', () => (nav.reducedMotion = motion.matches))
  if (stage.quality === 'low') nav.maxLive = 4

  const hud = new Hud(nav, ball, stage, layout, clusters)
  const mirrors = new Mirrors(nav, ball, stage)

  // The tab carries the name of what is playing: whichever mirror was started or resumed last.
  const homeTitle = document.title
  let onAir = -1
  nav.onChange((state, prev) => {
    const running = (s: typeof state) => s.loaded.filter((f) => !s.paused.includes(f))
    const before = running(prev)
    const now = running(state)
    const started = now.filter((f) => !before.includes(f)).at(-1)
    if (started !== undefined) onAir = started
    else if (!now.includes(onAir)) onAir = now.at(-1) ?? -1
    document.title = (onAir >= 0 && videoOnFacet(onAir)?.video.title) || homeTitle
  })
  const inkSize = stage.quality === 'high' ? 160 : 112
  const stickers = new Stickers(ball, stage.quality === 'high' ? 256 : 160, 48)
  const marker = new Marker(nav, ball, stage, new Ink(layout, ball, inkSize, stickers))

  const resize = () => stage.resize(innerWidth, innerHeight)
  addEventListener('resize', resize)
  resize()

  if (import.meta.env.DEV) Object.assign(window, { nav, marker })
  bindRouter(nav, clusters)
  nav.settle()

  let showStart = Infinity
  let last = performance.now()
  let time = 0

  const frame = (now: number) => {
    const dt = Math.min(Math.max(0, now - last) / 1000, 1 / 20)
    last = now
    time += dt
    const state = nav.state

    nav.update(dt)

    const since = time - showStart
    lights.power = nav.reducedMotion ? (since > 0 ? 1 : 0) : MathUtils.clamp(since / 2.6, 0, 1)
    lights.update(time, nav.reducedMotion)

    const u = ball.uniforms
    u.uTime.value = time
    u.uReveal.value = MathUtils.clamp((since - 0.7) / 1.9, 0, 1)
    // A picture being dragged in lights up the mirror it would land on.
    u.uHover.value = marker.dropTarget >= 0 ? marker.dropTarget : state.hover
    u.uCursor.value = state.cursor
    // The print's dot size follows the screen, not the canvas resolution.
    u.uCell.value = Math.max(1, Math.round(stage.pixelRatio * 1.5))
    mirrors.writeUniforms(u.uLive.value, u.uLiveState.value)
    // Each playlist's plate shows the state of the video its controls act on.
    for (const c of clusters) {
      const group = u.uGroup.value[c.index]
      if (!group) continue
      const current = nav.currentOf(c.index)
      const held = nav.scrub?.cluster === c.index ? nav.scrub.fraction : null
      group.set(current < 0 ? 0 : state.paused.includes(current) ? 2 : 1, held ?? (current < 0 ? 0 : mirrors.progress(current)))
    }
    room.uniforms.uTime.value = time
    ball.worldToLocal(room.ballInverse)

    marker.update(dt)
    hud.update()
    mirrors.update()
    stage.render(dt)
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)

  const tile = stage.quality === 'high' ? 256 : 128
  // The name plates are typeset on a canvas, so their face has to be in before we draw.
  const face = document.fonts.load(`900 extra-condensed 64px ${PLATE_FONT}`).catch(() => [])
  Promise.all([fetchTiles(tile).catch(() => null), face])
    .then(([image]) => {
      // Without pictures the ball still works: the plates are made either way.
      ball.setTiles(image, tile, atlas.cols)
      image?.close()
    })
    .finally(() => {
      showStart = time + 0.15
      document.body.classList.add('is-live')
    })
}

start()
