import { describe, expect, it } from 'vitest'
import { FILL_LEFT, FILL_RIGHT, PLATE, plateZone } from '../src/ball/plate'

describe('name plate zones', () => {
  it('gives the top of the tile to the name', () => {
    expect(plateZone(0.5, 0.2)).toEqual({ zone: 'title' })
  })

  it('finds play, next and eject on their symbols', () => {
    expect(plateZone(PLATE.playX, PLATE.iconY)).toEqual({ zone: 'play' })
    expect(plateZone(PLATE.nextX, PLATE.iconY)).toEqual({ zone: 'next' })
    expect(plateZone(PLATE.ejectX, PLATE.iconY)).toEqual({ zone: 'eject' })
  })

  it('keeps the three symbols in order, inside the margins', () => {
    expect(PLATE.playX).toBeLessThan(PLATE.nextX)
    expect(PLATE.nextX).toBeLessThan(PLATE.ejectX)
    expect(PLATE.playX - PLATE.icon / 2).toBeGreaterThanOrEqual(PLATE.margin - 1e-9)
    expect(PLATE.ejectX + PLATE.icon / 2).toBeLessThanOrEqual(1 - PLATE.margin + 1e-9)
  })

  it('maps the seeker to a 0..1 position along its fill, clamped at the ends', () => {
    const y = (PLATE.boxTop + PLATE.boxBottom) / 2
    expect(plateZone((FILL_LEFT + FILL_RIGHT) / 2, y)).toEqual({ zone: 'seek', fraction: 0.5 })
    expect(plateZone(0, y)).toEqual({ zone: 'seek', fraction: 0 })
    expect(plateZone(1, y)).toEqual({ zone: 'seek', fraction: 1 })
  })
})
