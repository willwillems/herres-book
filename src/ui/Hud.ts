import { MathUtils, Vector3 } from 'three'
import type { Ball } from '../ball/Ball'
import type { BallLayout } from '../ball/layout'
import { videoOnFacet, type ClusterInfo } from '../data/library'
import type { Navigator, NavState } from '../nav/Navigator'
import type { Stage } from '../scene/Stage'
import { el, pad2 } from './dom'

/**
 * All the chrome there is: a label for whatever mirror the pointer is on. Playlist names and
 * their controls are not chrome; they are tiles on the ball.
 */
export class Hud {
  private readonly tip = document.getElementById('tip')!
  private readonly point = new Vector3()
  private tipFacet = -1

  constructor(
    nav: Navigator,
    private readonly ball: Ball,
    private readonly stage: Stage,
    private readonly layout: BallLayout,
    private readonly clusters: ClusterInfo[],
  ) {
    nav.onChange((state) => this.render(state))
    this.render(nav.state)
  }

  private render(state: NavState) {
    const facet = state.hover >= 0 ? state.hover : state.cursor
    const info = facet >= 0 ? this.layout.facets[facet] : null
    const hit = facet >= 0 ? videoOnFacet(facet) : null
    if (info?.title) {
      const c = this.clusters[info.cluster]
      this.tip.replaceChildren(
        el('strong', {}, c.title),
        el('span', {}, `${pad2(c.videos.length)} ${c.videos.length === 1 ? 'set' : 'sets'}`),
        c.description ? el('p', {}, c.description) : '',
      )
    } else if (hit) {
      this.tip.replaceChildren(el('strong', {}, hit.video.title), hit.video.channel ? el('span', {}, hit.video.channel) : '')
    }
    this.tipFacet = info?.title || hit ? facet : -1
    this.tip.hidden = this.tipFacet < 0
    this.stage.renderer.domElement.classList.toggle('is-pointing', state.hover >= 0)
  }

  update() {
    if (this.tipFacet < 0) return
    const [tl, tr] = this.ball.corners(this.tipFacet)
    const a = this.stage.project(tl, this.point)
    const ax = a.x
    const ay = a.y
    const b = this.stage.project(tr, this.point)
    const half = this.tip.offsetWidth / 2 + 6
    const x = MathUtils.clamp((ax + b.x) / 2, half, Math.max(half, this.stage.width - half))
    // Sits above the mirror; never pushed off the top of the screen.
    const y = Math.max(this.tip.offsetHeight + 6, Math.min(ay, b.y) - 8)
    this.tip.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`
  }
}
