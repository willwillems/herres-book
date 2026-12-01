import { describe, expect, it } from 'vitest'
import { applyMatrix, lerpQuad, quadToMatrix, rectQuad, type Quad } from '../src/lib/homography'

describe('quadToMatrix', () => {
  const cases: Quad[] = [
    rectQuad(40, 60, 320, 180),
    [
      { x: 100, y: 80 },
      { x: 190, y: 96 },
      { x: 181, y: 170 },
      { x: 92, y: 151 },
    ],
    [
      { x: 500, y: 300 },
      { x: 560, y: 290 },
      { x: 575, y: 371 },
      { x: 490, y: 340 },
    ],
  ]

  it('sends the element corners to the quad corners', () => {
    for (const quad of cases) {
      const m = quadToMatrix(640, 360, quad)
      const corners = [
        [0, 0],
        [640, 0],
        [640, 360],
        [0, 360],
      ]
      corners.forEach(([x, y], i) => {
        const p = applyMatrix(m, x, y)
        expect(p.x).toBeCloseTo(quad[i].x, 6)
        expect(p.y).toBeCloseTo(quad[i].y, 6)
      })
    }
  })

  it('is a plain translate + scale for an axis-aligned rectangle', () => {
    const m = quadToMatrix(640, 360, rectQuad(40, 60, 320, 180))
    expect(m[0]).toBeCloseTo(0.5)
    expect(m[5]).toBeCloseTo(0.5)
    expect(m[3]).toBeCloseTo(0)
    expect(m[7]).toBeCloseTo(0)
    expect(m[12]).toBeCloseTo(40)
    expect(m[13]).toBeCloseTo(60)
  })

  it('interpolates quads corner by corner', () => {
    const mid = lerpQuad(cases[0], cases[1], 0.5)
    expect(mid[0]).toEqual({ x: 70, y: 70 })
  })
})
