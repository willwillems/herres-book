import { describe, expect, it } from 'vitest'
import { isMouseWheel } from '../src/nav/wheel'

describe('telling a mouse wheel from a trackpad', () => {
  it('treats line and page deltas as a wheel', () => {
    expect(isMouseWheel({ deltaX: 0, deltaY: 3, deltaMode: 1 })).toBe(true)
    expect(isMouseWheel({ deltaX: 0, deltaY: 1, deltaMode: 2 })).toBe(true)
  })

  it('recognises a notched wheel in Chrome and Safari', () => {
    // Windows: one notch is 100px. macOS: a notch is a few px. Both report 120 the old way.
    expect(isMouseWheel({ deltaX: 0, deltaY: 100, deltaMode: 0, wheelDeltaY: -120 })).toBe(true)
    expect(isMouseWheel({ deltaX: 0, deltaY: -4.000244140625, deltaMode: 0, wheelDeltaY: 120 })).toBe(true)
    expect(isMouseWheel({ deltaX: 0, deltaY: 12, deltaMode: 0, wheelDeltaY: -360 })).toBe(true)
  })

  it('recognises a Mac trackpad swipe, in any direction', () => {
    expect(isMouseWheel({ deltaX: 0, deltaY: 7, deltaMode: 0, wheelDeltaY: -21 })).toBe(false)
    expect(isMouseWheel({ deltaX: -12, deltaY: 3, deltaMode: 0, wheelDeltaY: -9 })).toBe(false)
    expect(isMouseWheel({ deltaX: 25, deltaY: 0, deltaMode: 0, wheelDeltaY: 0 })).toBe(false)
    // A fast swipe can land on a multiple of 120 by chance; the 3:1 ratio still gives it away.
    expect(isMouseWheel({ deltaX: 0, deltaY: 40, deltaMode: 0, wheelDeltaY: -120 })).toBe(false)
  })

  it('recognises a Windows touchpad (small pixel deltas, not in notches)', () => {
    expect(isMouseWheel({ deltaX: 0, deltaY: 5, deltaMode: 0, wheelDeltaY: -6 })).toBe(false)
  })

  it('assumes a trackpad when the browser gives nothing to go on', () => {
    expect(isMouseWheel({ deltaX: 0, deltaY: 16, deltaMode: 0 })).toBe(false)
  })
})
