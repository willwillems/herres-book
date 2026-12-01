/** The parts of a wheel event that tell a mouse wheel from a trackpad. */
export interface WheelLike {
  deltaX: number
  deltaY: number
  /** 0 pixels, 1 lines, 2 pages. */
  deltaMode: number
  /** Legacy vertical delta (Chrome, Safari); absent in Firefox. */
  wheelDeltaY?: number
}

/**
 * Is this wheel event from a notched mouse wheel, rather than two fingers on a trackpad?
 *
 * Both arrive as `wheel`, and they should do different things here: a wheel zooms, a
 * trackpad swipe moves the ball. There is no flag for it, so we go by how browsers report
 * the two:
 *  - anything in lines or pages is a wheel (trackpads always report pixels);
 *  - the legacy delta of a wheel comes in notches of 120 whatever the pixel delta is, while
 *    a Mac trackpad's is exactly minus three times its pixel delta;
 *  - sideways movement means fingers.
 * When there is nothing to go on (Firefox, pixel mode) we assume a trackpad.
 */
export function isMouseWheel(e: WheelLike): boolean {
  if (e.deltaMode !== 0) return true
  if (e.deltaX !== 0 || e.wheelDeltaY === undefined || e.wheelDeltaY === 0) return false
  const notched = Math.abs(e.wheelDeltaY) % 120 === 0
  const trackpadRatio = Math.abs(e.wheelDeltaY + 3 * e.deltaY) < 0.5
  return notched && !trackpadRatio
}
