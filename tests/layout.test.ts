import { describe, expect, it } from 'vitest'
import { angleBetween, buildLayout, facetAt, verticalNeighbour } from '../src/ball/layout'
import library from '../src/data/library.json'

const sizes = library.playlists.map((p) => p.videos.length)
const layout = buildLayout({ rings: 22, clusterSizes: sizes })

describe('ball layout', () => {
  it('tiles the sphere with roughly 4·rings²/π facets', () => {
    expect(layout.facets.length).toBeGreaterThan(560)
    expect(layout.facets.length).toBeLessThan(680)
    expect(layout.segs.reduce((a, b) => a + b, 0)).toBe(layout.facets.length)
  })

  it('is deterministic', () => {
    const again = buildLayout({ rings: 22, clusterSizes: sizes })
    expect(again.facets.map((f) => f.cluster)).toEqual(layout.facets.map((f) => f.cluster))
    expect(again.clusters.map((c) => c.facets)).toEqual(layout.clusters.map((c) => c.facets))
  })

  it('gives every video exactly one facet', () => {
    expect(layout.clusters.map((c) => c.facets.length).sort()).toEqual([...sizes].sort())
    const all = layout.clusters.flatMap((c) => [...c.facets, c.titleFacet])
    expect(new Set(all).size).toBe(all.length)
    for (const c of layout.clusters) {
      c.facets.forEach((fi, v) => {
        expect(layout.facets[fi].cluster).toBe(c.index)
        expect(layout.facets[fi].video).toBe(v)
        expect(layout.facets[fi].dead).toBe(false)
        expect(layout.facets[fi].title).toBe(false)
      })
    }
  })

  it('puts one name plate in the middle of every cluster', () => {
    for (const c of layout.clusters) {
      const plate = layout.facets[c.titleFacet]
      expect(plate.title).toBe(true)
      expect(plate.cluster).toBe(c.index)
      expect(plate.video).toBe(-1)
      expect(plate.dead).toBe(false)
      expect(c.facets).not.toContain(c.titleFacet)
      const nearest = Math.min(...c.facets.map((fi) => angleBetween(layout.facets[fi].dir, c.dir)))
      expect(angleBetween(plate.dir, c.dir)).toBeLessThanOrEqual(nearest)
    }
    expect(layout.facets.filter((f) => f.title).length).toBe(layout.clusters.length)
  })

  it('keeps clusters apart: no facet of one cluster touches another cluster', () => {
    const video = layout.facets.filter((f) => f.cluster >= 0)
    for (const a of video) {
      for (const b of video) {
        if (a.cluster === b.cluster) continue
        expect(angleBetween(a.dir, b.dir)).toBeGreaterThan(layout.h * 1.5)
      }
    }
  })

  it('keeps each cluster in one piece', () => {
    for (const c of layout.clusters) {
      const left = new Set([...c.facets, c.titleFacet])
      const queue = [c.titleFacet]
      left.delete(c.titleFacet)
      while (queue.length) {
        const cur = layout.facets[queue.pop()!]
        for (const i of [...left]) {
          if (angleBetween(cur.dir, layout.facets[i].dir) < layout.h * 1.5) {
            left.delete(i)
            queue.push(i)
          }
        }
      }
      expect(left.size).toBe(0)
    }
  })

  it('keeps clusters off the poles and inside their bounding radius', () => {
    for (const c of layout.clusters) {
      expect(Math.abs(c.lat)).toBeLessThan(0.75)
      for (const fi of [...c.facets, c.titleFacet]) expect(angleBetween(layout.facets[fi].dir, c.dir)).toBeLessThan(c.radius)
    }
  })

  it('walks once around the ball in navigation order', () => {
    // Forward = decreasing phi, so the summed step between neighbours is one full turn.
    let turned = 0
    for (let i = 0; i < layout.clusters.length; i++) {
      const a = layout.clusters[i].phi
      const b = layout.clusters[(i + 1) % layout.clusters.length].phi
      let step = a - b
      while (step < 0) step += Math.PI * 2
      turned += step
    }
    expect(turned).toBeCloseTo(Math.PI * 2, 5)
  })

  it('maps a facet direction back to that facet', () => {
    for (const f of layout.facets) expect(facetAt(layout, f.dir)).toBe(f.index)
  })

  it('finds vertical neighbours inside the cluster only', () => {
    for (const c of layout.clusters) {
      for (const fi of c.facets) {
        for (const delta of [-1, 1] as const) {
          const n = verticalNeighbour(layout, fi, delta)
          if (n === -1) continue
          expect(layout.facets[n].cluster).toBe(c.index)
          expect(layout.facets[n].ring).toBe(layout.facets[fi].ring + delta)
        }
      }
    }
  })
})
