export interface Point {
  x: number
  y: number
}

/** Corners in the order top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point, Point, Point, Point]

/**
 * CSS `matrix3d()` that maps a `width × height` element (transform-origin 0 0, sitting at
 * the page origin) onto an arbitrary screen quad, perspective included. This is what lets a
 * DOM element (an image, a YouTube iframe) sit exactly on a mirror of the WebGL ball.
 */
export function quadToMatrix(width: number, height: number, q: Quad): number[] {
  const [p0, p1, p2, p3] = q
  const dx1 = p1.x - p2.x
  const dx2 = p3.x - p2.x
  const dx3 = p0.x - p1.x + p2.x - p3.x
  const dy1 = p1.y - p2.y
  const dy2 = p3.y - p2.y
  const dy3 = p0.y - p1.y + p2.y - p3.y
  const det = dx1 * dy2 - dx2 * dy1 || 1e-9
  const g = (dx3 * dy2 - dx2 * dy3) / det
  const h = (dx1 * dy3 - dx3 * dy1) / det
  const a = p1.x - p0.x + g * p1.x
  const b = p3.x - p0.x + h * p3.x
  const d = p1.y - p0.y + g * p1.y
  const e = p3.y - p0.y + h * p3.y
  // Column-major, as CSS wants it.
  return [a / width, d / width, 0, g / width, b / height, e / height, 0, h / height, 0, 0, 1, 0, p0.x, p0.y, 0, 1]
}

export const matrixToCss = (m: number[]) => `matrix3d(${m.map((v) => +v.toFixed(7)).join(',')})`

/** Apply a matrix from `quadToMatrix` to a point of the element. */
export function applyMatrix(m: number[], x: number, y: number): Point {
  const w = m[3] * x + m[7] * y + m[15]
  return { x: (m[0] * x + m[4] * y + m[12]) / w, y: (m[1] * x + m[5] * y + m[13]) / w }
}

export const lerpQuad = (a: Quad, b: Quad, t: number): Quad =>
  a.map((p, i) => ({ x: p.x + (b[i].x - p.x) * t, y: p.y + (b[i].y - p.y) * t })) as Quad

export const rectQuad = (x: number, y: number, w: number, h: number): Quad => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
]
