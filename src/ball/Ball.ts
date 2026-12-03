import {
  DataArrayTexture,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix3,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Ray,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Vector2,
  Vector3,
} from 'three'
import { facetAt, mulberry32, type BallLayout } from './layout'
import { FILL_LEFT, FILL_RIGHT, PLATE } from './plate'
import { LIGHT_COUNT, type LightRig } from '../scene/lights'
import type { ClusterInfo } from '../data/library'

export const BALL_RADIUS = 1
/** Most mirrors that can be marked as playing at once. */
export const MAX_LIVE = 8
/** Mirrors cover this much of their cell; the rest is grout. */
const COVER = 0.92
/** Added to a name plate's tile layer so the shader can tell it from a picture. */
const TITLE_FLAG = 1000
/** Most playlists whose plate controls the shader can drive. */
export const MAX_GROUPS = 16
/** GLSL float literal. */
const glsl = (n: number) => n.toFixed(4)

// Everything here is deliberately flat. A mirror is one grey: what it reflects is worked out
// once per mirror, in the vertex shader, and snapped to a handful of tones. A picture is a
// coarse black-and-white print. No bevels, no gradients, no glow.

const vertexShader = /* glsl */ `
  attribute vec4 aInfo; // x: tile layer (-1 mirror, -2 socket)  y: cluster  z: random  w: facet id
  attribute float aSticker; // layer of this mirror's stickers, or -1

  uniform float uHover;
  uniform float uCursor;
  uniform float uLive[${MAX_LIVE}];      // facets with a video loaded
  uniform float uLiveState[${MAX_LIVE}]; // 0 on screen, 1 still loading, 2 paused
  uniform vec2 uGroup[${MAX_GROUPS}];    // per playlist: x 0 idle / 1 playing / 2 paused, y progress 0..1
  uniform float uTime;
  uniform vec3 uLightDir[${LIGHT_COUNT}];
  uniform float uLightPow[${LIGHT_COUNT}];

  varying vec2 vUv;
  varying vec4 vInfo;
  varying float vTone;
  varying float vMark; // 0 nothing, 1 pointed at, 2 playing, 3 loading, 4 paused
  varying vec2 vGroup;
  varying float vSticker;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  // What a mirror sees: a dark room in blotchy light, two strip lights behind the viewer,
  // the spill around each lamp, and the ball's own dots crawling over the walls.
  float room(vec3 r) {
    float up = r.y * 0.5 + 0.5;
    float blot = 0.5 + 0.5 * sin(r.x * 3.1 + sin(r.y * 2.3 + 1.7) * 1.9) * sin(r.z * 2.7 + sin(r.x * 1.9) * 2.1);
    float c = mix(0.0, 0.17, up * up) * (0.05 + blot * blot * 1.7);

    float az = atan(r.x, r.z);
    c += step(abs(r.y - 0.42), 0.035) * step(abs(az - 0.5), 0.9) * 0.9;
    c += step(abs(r.y + 0.1), 0.025) * step(abs(az + 1.25), 0.6) * 0.5;

    for (int i = 0; i < ${LIGHT_COUNT}; i++) {
      float d = max(dot(r, uLightDir[i]), 0.0);
      c += uLightPow[i] * (pow(d, 8.0) * 0.03 + pow(d, 60.0) * 0.2);
    }

    float turn = uTime * 0.06;
    vec2 g = vec2((atan(r.z, r.x) + turn) / 6.2831853 * 26.0, acos(clamp(r.y, -1.0, 1.0)) / 3.14159265 * 13.0);
    vec2 cell = floor(g);
    vec2 f = fract(g) - (0.3 + 0.4 * vec2(hash(cell + 2.0), hash(cell + 5.0)));
    c += step(length(f), 0.16) * step(0.45, hash(cell + 11.0)) * 0.9;
    return c;
  }

  void main() {
    vUv = uv;
    vInfo = aInfo;
    vSticker = aSticker;
    mat4 m = modelMatrix * instanceMatrix;
    vec3 n = normalize(m[2].xyz);
    vec3 centre = m[3].xyz;
    vec3 R = reflect(-normalize(cameraPosition - centre), n);

    float tone = room(R);
    for (int i = 0; i < ${LIGHT_COUNT}; i++) {
      float d = max(dot(R, uLightDir[i]), 0.0);
      tone += uLightPow[i] * (pow(d, 520.0) * 22.0 + pow(d, 70.0) * 0.9);
    }
    vTone = tone * mix(0.25, 1.0, aInfo.z);

    vGroup = aInfo.y > -0.5 ? uGroup[int(min(aInfo.y, ${MAX_GROUPS - 1}.0) + 0.5)] : vec2(0.0);

    vMark = 0.0;
    if (abs(aInfo.w - uHover) < 0.5 || abs(aInfo.w - uCursor) < 0.5) vMark = 1.0;
    for (int i = 0; i < ${MAX_LIVE}; i++) {
      if (abs(aInfo.w - uLive[i]) < 0.5) vMark = 2.0 + uLiveState[i];
    }

    gl_Position = projectionMatrix * viewMatrix * m * vec4(position, 1.0);
  }
`

const fragmentShader = /* glsl */ `
  precision highp sampler2DArray;

  uniform sampler2DArray uTiles;
  uniform float uReveal; // pictures switching on, 0..1
  uniform float uTime;
  uniform float uCell;   // dither cell, in device pixels
  uniform sampler2DArray uInk; // paint on the glass: r covered, g how thick; one layer per mirror
  uniform float uInkSize;      // texels across one layer
  uniform float uInkOn;        // 0 until there is a paint layer at all
  uniform float uInkWipe;      // 1 normally; runs to 0 as the ball is cleaned
  uniform sampler2DArray uStickers; // stickers stuck on mirrors: r grey, g where there is sticker

  varying vec2 vUv;
  varying float vSticker;
  varying vec4 vInfo;
  varying float vTone;
  varying float vMark;
  varying vec2 vGroup;

  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  const float BAYER[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);

  float bayer(vec2 p) {
    int i = int(mod(p.x, 4.0)) + int(mod(p.y, 4.0)) * 4;
    return (BAYER[i] + 0.5) / 16.0;
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), f.x), f.y);
  }

  // Paint marker on a mirror. Returns x: how much of this pixel is paint, y: how much is
  // the thin rim around it (both 0..1).
  vec2 marker() {
    vec2 s = texture(uInk, vec3(vUv.x, 1.0 - vUv.y, vInfo.w)).rg;
    float cov = s.r;
    if (cov < 0.004) return vec2(0.0);

    // Up close: a hard edge at half coverage, antialiased over one screen pixel.
    float aa = max(fwidth(cov), 0.002) * 0.9;
    float ink = smoothstep(0.5 - aa, 0.5 + aa, cov);

    // Thin paint breaks up. Where the nib was dragged fast the glass shows through in
    // little streaks; where it was slow or held, the coat is solid.
    float thick = s.g / max(cov, 0.001);
    vec2 tex = vUv * uInkSize;
    float grain = vnoise(tex * vec2(0.55, 0.22) + vInfo.w * 7.31) * 0.65 + vnoise(tex * 1.3 + 3.7) * 0.35;
    ink *= smoothstep(-0.06, 0.06, (0.34 + thick * 0.72) - grain);

    // The raised rim of the paint line, a hair wide.
    float rim = smoothstep(0.14, 0.4, cov) * (1.0 - ink);

    // Far away the line is thinner than a pixel: print what coverage there is in the same
    // ordered dither as the pictures, so it holds up instead of shimmering.
    float texelsPerPixel = length(fwidth(tex));
    float far = smoothstep(1.2, 2.6, texelsPerPixel);
    ink = mix(ink, step(bayer(floor(gl_FragCoord.xy / uCell)), cov * 1.15), far);
    rim *= 1.0 - far;

    // Cleaning: the paint lifts off in blotches, not all at once.
    float wipe = smoothstep(0.0, 0.12, uInkWipe * 1.15 - vnoise(vUv * 2.6 + vInfo.w * 1.7));
    ink *= wipe;
    rim *= wipe;

    return vec2(ink, rim);
  }

  void main() {
    float layer = vInfo.x;
    float rnd = vInfo.z;
    vec2 q = abs(vUv - 0.5) * 2.0;
    float edge = max(q.x, q.y);

    // g is a display grey, 0 black .. 1 white. tint, when set, replaces it with colour.
    float g;
    vec3 tint = vec3(-1.0);
    bool plate = layer > ${TITLE_FLAG - 1}.5;
    if (layer < -1.5) {
      g = 0.0; // a mirror has fallen off
    } else if (layer < -0.5 || rnd > uReveal) {
      // Glass: one flat tone, six possible greys.
      g = floor(sqrt(clamp(vTone, 0.0, 1.0)) * 5.0 + 0.5) / 5.0;
      // How light it is under the pen, before any dither: what the marker has to show up on.
      float under = g;

      // Plain glass, and only that, takes stickers and writing.
      if (layer < -0.5 && vSticker > -0.5) {
        vec2 st = texture(uStickers, vec3(vUv.x, 1.0 - vUv.y, vSticker)).rg;
        float aa = max(fwidth(st.g), 0.002) * 0.9;
        float on = smoothstep(0.5 - aa, 0.5 + aa, st.g);
        // Printed like the pictures: grey, contrast pushed, ordered dither.
        float lum = clamp((st.r / max(st.g, 0.004) - 0.5) * 1.35 + 0.54, 0.0, 1.0);
        float printed = floor(lum * 2.0 + bayer(floor(gl_FragCoord.xy / uCell))) / 2.0;
        // A sticker sits a hair proud of the glass: a dark line just outside its edge.
        float lip = smoothstep(0.04, 0.4, st.g) * (1.0 - on);
        g = mix(g * (1.0 - lip * 0.6), printed, on);
        under = mix(under, lum, on);
      }

      if (uInkOn > 0.5 && layer < -0.5) {
        // The marker is white, but white on a light mirror is no writing at all. Like a
        // difference blend in one bit: on light glass (or the light parts of a sticker) the
        // paint prints black, and the thin rim around it always takes the other colour, so
        // a line reads the same on every grey, even one halfway between.
        vec2 m = marker();
        float pen = under > 0.5 ? 0.04 : 0.97;
        g = mix(g, 1.0 - pen, m.y * 0.9);
        g = mix(g, pen, m.x);
      }
    } else if (plate) {
      // Name plate: white type on black, printed clean, with the playlist's transport
      // drawn underneath it. Pointing at the plate inverts it.
      g = texture(uTiles, vec3(vUv.x, 1.0 - vUv.y, layer - ${TITLE_FLAG}.0)).r;
      g = smoothstep(0.25, 0.75, g);

      vec2 t = vec2(vUv.x, 1.0 - vUv.y); // tile coordinates, origin top left
      bool running = vGroup.x > 0.5 && vGroup.x < 1.5;

      // Play, or two bars while this playlist's video is running.
      vec2 a = (t - vec2(${glsl(PLATE.playX)}, ${glsl(PLATE.iconY)})) / ${glsl(PLATE.icon)};
      float play = running
        ? step(abs(abs(a.x) - 0.25), 0.14) * step(abs(a.y), 0.5)
        : step(-0.42, a.x) * step(abs(a.y), 0.5 * (0.5 - a.x) / 0.92);

      // Next: a triangle running into a bar.
      vec2 b = (t - vec2(${glsl(PLATE.nextX)}, ${glsl(PLATE.iconY)})) / ${glsl(PLATE.icon)};
      float next = max(step(-0.5, b.x) * step(abs(b.y), 0.5 * (0.22 - b.x) / 0.72), step(abs(b.x - 0.4), 0.1) * step(abs(b.y), 0.5));

      // Eject, turned a quarter to the right: a bar with a triangle pointing away from it.
      // On to the next playlist. (c is the symbol's own frame: triangle up, bar underneath.)
      vec2 e = (t - vec2(${glsl(PLATE.ejectX)}, ${glsl(PLATE.iconY)})) / ${glsl(PLATE.icon)};
      vec2 c = vec2(e.y, -e.x);
      float eject = max(
        step(-0.5, c.y) * step(c.y, 0.14) * step(abs(c.x), 0.5 * (c.y + 0.5) / 0.64),
        step(abs(c.x), 0.5) * step(abs(c.y - 0.39), 0.11)
      );

      // Seeker: a white-bordered box, a gap, and a white fill that grows with the video.
      vec2 centre = vec2(${glsl((PLATE.boxLeft + PLATE.boxRight) / 2)}, ${glsl((PLATE.boxTop + PLATE.boxBottom) / 2)});
      vec2 halfBox = vec2(${glsl((PLATE.boxRight - PLATE.boxLeft) / 2)}, ${glsl((PLATE.boxBottom - PLATE.boxTop) / 2)});
      vec2 d = abs(t - centre);
      float inBox = step(d.x, halfBox.x) * step(d.y, halfBox.y);
      float inHole = step(d.x, halfBox.x - ${glsl(PLATE.boxLine)}) * step(d.y, halfBox.y - ${glsl(PLATE.boxLine)});
      float inFill = step(d.x, halfBox.x - ${glsl(PLATE.boxLine + PLATE.boxGap)}) * step(d.y, halfBox.y - ${glsl(PLATE.boxLine + PLATE.boxGap)});
      float along = (t.x - ${glsl(FILL_LEFT)}) / ${glsl(FILL_RIGHT - FILL_LEFT)};
      float seeker = max(inBox - inHole, inFill * step(along, vGroup.y) * step(0.5, vGroup.x));

      g = max(g, max(max(play, next), max(eject, seeker)));
      if (vMark > 0.5) g = 1.0 - g;
    } else {
      // Picture: a cheap colour copy. Contrast pushed, then each ink printed with the same
      // ordered dither, three steps a channel, so the colour comes out of the same grit.
      vec3 tex = pow(texture(uTiles, vec3(vUv.x, 1.0 - vUv.y, layer)).rgb, vec3(1.0 / 2.2));
      tex = clamp((tex - 0.5) * 1.35 + 0.54, 0.0, 1.0);
      float b = bayer(floor(gl_FragCoord.xy / uCell));
      tint = floor(tex * 2.0 + b) / 2.0;
      g = dot(tint, vec3(0.2126, 0.7152, 0.0722));
      // The moment a mirror is given a video it shows its own thumbnail clean, so the click
      // visibly lands; the video itself takes over a second or two later.
      if (vMark > 1.5) tint = pow(texture(uTiles, vec3(vUv.x, 1.0 - vUv.y, layer)).rgb, vec3(1.0 / 2.2));
    }

    if (vMark > 0.5 && !plate) {
      // Hard white frame: pointed at, or carrying a video (running, loading or paused).
      g = mix(g, 1.0, step(0.84, edge));
    }

    vec3 col = tint.r < 0.0 ? vec3(g) : mix(tint, vec3(1.0), step(0.84, edge) * step(0.5, vMark));
    col += (hash(gl_FragCoord.xy + fract(uTime * 7.13) * vec2(193.0, 71.0)) - 0.5) * 0.07;
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`

export const PLATE_FONT = '"Archivo Variable"'

/** A playlist's name plate: a black tile with the name in white, set top left, one word per line. */
function drawPlate(ctx: CanvasRenderingContext2D, size: number, title: string) {
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, size, size)

  // Break at spaces and after hyphens: "NEU-TECHNO" sets as NEU- / TECHNO.
  const lines = title.toUpperCase().split(/\s+|(?<=-)/).filter(Boolean)
  const font = (px: number) => `900 extra-condensed ${px}px ${PLATE_FONT}, "Arial Narrow", sans-serif`
  const CAP = 0.7 // cap height of the face, in ems
  const LEADING = 0.84
  ctx.font = font(100)
  const widest = Math.max(...lines.map((line) => ctx.measureText(line).width))
  // A little smaller than would fill the tile, so it sits in the corner rather than across
  // it, and never so tall that it runs into the controls drawn below it.
  const margin = size * PLATE.margin
  const room = (size - margin * 2) * 0.86
  const tall = size * (PLATE.titleBottom - PLATE.margin) * 0.95
  const px = Math.min((room / widest) * 100, tall / (CAP + (lines.length - 1) * LEADING))
  ctx.font = font(px)
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  // Heavy capitals carry a sliver of side bearing; pull them back so they line up with the margin.
  lines.forEach((line, i) => ctx.fillText(line, margin - px * 0.03, margin + CAP * px + i * LEADING * px))
}

export class Ball {
  readonly group = new Group()
  private readonly mesh: InstancedMesh
  private readonly material: ShaderMaterial
  private readonly instance = new Matrix4()
  private readonly inverse = new Matrix4()
  private readonly local = new Vector3()
  private readonly normal = new Vector3()
  private readonly quad = [new Vector3(), new Vector3(), new Vector3(), new Vector3()]
  private readonly layout: BallLayout
  private readonly stickerSlots: InstancedBufferAttribute

  /**
   * @param pictureLayers number of thumbnail layers in the atlas; name plates come after.
   */
  constructor(
    layout: BallLayout,
    private readonly clusters: ClusterInfo[],
    lights: LightRig,
    private readonly pictureLayers: number,
  ) {
    this.layout = layout
    const count = layout.facets.length
    const geometry = new PlaneGeometry(1, 1)
    const info = new Float32Array(count * 4)

    this.material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uTiles: { value: null },
        uReveal: { value: 0 },
        uHover: { value: -1 },
        uCursor: { value: -1 },
        uLive: { value: new Array(MAX_LIVE).fill(-1) },
        uLiveState: { value: new Array(MAX_LIVE).fill(0) },
        uGroup: { value: Array.from({ length: MAX_GROUPS }, () => new Vector2()) },
        uTime: { value: 0 },
        uCell: { value: 2 },
        uLightDir: { value: lights.dirs },
        uLightPow: { value: lights.levels },
        uInk: { value: null },
        uInkSize: { value: 128 },
        uInkOn: { value: 0 },
        uInkWipe: { value: 1 },
        uStickers: { value: null },
      },
    })

    this.mesh = new InstancedMesh(geometry, this.material, count)
    this.mesh.frustumCulled = false

    const tilt = mulberry32(77)
    const right = new Vector3()
    const up = new Vector3()
    const normal = new Vector3()
    const m = new Matrix4()

    for (const f of layout.facets) {
      const st = Math.sin(f.theta)
      const ct = Math.cos(f.theta)
      const sp = Math.sin(f.phi)
      const cp = Math.cos(f.phi)
      normal.set(st * cp, ct, st * sp)
      right.set(sp, 0, -cp)
      up.set(-ct * cp, st, -ct * sp)

      // Hand-glued mirrors never sit perfectly flat, so neighbours catch different light.
      // Picture mirrors are kept truer so their images don't shear.
      const wobble = f.cluster >= 0 ? 0.012 : 0.05
      const tx = (tilt() - 0.5) * wobble
      const ty = (tilt() - 0.5) * wobble
      normal.addScaledVector(right, tx).addScaledVector(up, ty).normalize()
      right.crossVectors(up, normal).normalize()
      up.crossVectors(normal, right).normalize()

      const w = f.arcWidth * BALL_RADIUS * COVER
      const h = f.arcHeight * BALL_RADIUS * COVER
      m.makeBasis(right.clone().multiplyScalar(w), up.clone().multiplyScalar(h), normal)
      m.setPosition(f.dir[0] * BALL_RADIUS, f.dir[1] * BALL_RADIUS, f.dir[2] * BALL_RADIUS)
      this.mesh.setMatrixAt(f.index, m)

      // Name plates use the layers after the last picture, one per cluster.
      const layer = f.dead
        ? -2
        : f.title
          ? TITLE_FLAG + this.pictureLayers + f.cluster
          : f.video >= 0
            ? clusters[f.cluster].videos[f.video].layer
            : -1
      info.set([layer, f.cluster, f.rand, f.index], f.index * 4)
    }
    this.mesh.instanceMatrix.needsUpdate = true
    geometry.setAttribute('aInfo', new InstancedBufferAttribute(info, 4))
    this.stickerSlots = new InstancedBufferAttribute(new Float32Array(count).fill(-1), 1)
    geometry.setAttribute('aSticker', this.stickerSlots)

    // Nothing holds it up. It just hangs there.
    const core = new Mesh(new SphereGeometry(BALL_RADIUS * 0.992, 48, 32), new MeshBasicMaterial({ color: 0x000000 }))
    this.group.add(core, this.mesh)
  }

  get uniforms() {
    return this.material.uniforms
  }

  /**
   * Build the texture array the mirrors print from: one layer per video, sliced out of the
   * thumbnail atlas, then one name plate per cluster, typeset here. Pass no image and the
   * pictures stay black but the plates still get made.
   */
  setTiles(image: CanvasImageSource | null, tile: number, cols: number) {
    const pictures = this.pictureLayers
    const layers = pictures + this.clusters.length
    const canvas = document.createElement('canvas')
    canvas.width = cols * tile
    canvas.height = Math.ceil(pictures / cols) * tile
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    const data = new Uint8Array(tile * tile * 4 * layers)

    if (image) {
      ctx.drawImage(image, 0, 0)
      for (let i = 0; i < pictures; i++) {
        const cell = ctx.getImageData((i % cols) * tile, Math.floor(i / cols) * tile, tile, tile)
        data.set(cell.data, i * tile * tile * 4)
      }
    }
    for (const c of this.clusters) {
      drawPlate(ctx, tile, c.title)
      data.set(ctx.getImageData(0, 0, tile, tile).data, (pictures + c.index) * tile * tile * 4)
    }

    const texture = new DataArrayTexture(data, tile, tile, layers)
    texture.colorSpace = SRGBColorSpace
    texture.generateMipmaps = true
    texture.minFilter = LinearMipmapLinearFilter
    texture.magFilter = LinearFilter
    texture.needsUpdate = true
    this.material.uniforms.uTiles.value = texture
  }

  /** Point a mirror at its layer of stickers, or -1 for none. */
  setStickerSlot(index: number, slot: number) {
    this.stickerSlots.setX(index, slot)
    this.stickerSlots.needsUpdate = true
  }

  /** A mirror's placement in ball-local space: x along its width, y up it, z out of the ball. */
  facetMatrix(index: number, target: Matrix4): Matrix4 {
    this.mesh.getMatrixAt(index, target)
    return target
  }

  /** World → ball-local rotation, for the room shader's projected dots. */
  worldToLocal(target: Matrix3): Matrix3 {
    this.group.updateWorldMatrix(true, false)
    return target.setFromMatrix4(this.inverse.copy(this.group.matrixWorld).invert())
  }

  /** Ball-local unit direction under a world-space ray, or null if the ray misses the ball. */
  hit(ray: Ray): Vector3 | null {
    this.group.updateWorldMatrix(true, false)
    const centre = this.local.setFromMatrixPosition(this.group.matrixWorld)
    const oc = ray.origin.clone().sub(centre)
    const b = oc.dot(ray.direction)
    const disc = b * b - (oc.lengthSq() - BALL_RADIUS * BALL_RADIUS)
    if (disc < 0) return null
    const t = -b - Math.sqrt(disc)
    if (t < 0) return null
    const point = ray.origin.clone().addScaledVector(ray.direction, t)
    return point.applyMatrix4(this.inverse.copy(this.group.matrixWorld).invert()).normalize()
  }

  /** The facet under a world-space ray, or -1. Only the near side of the ball counts. */
  pick(ray: Ray): number {
    const dir = this.hit(ray)
    return dir ? facetAt(this.layout, [dir.x, dir.y, dir.z]) : -1
  }

  /**
   * World-space corners of a facet as TL, TR, BR, BL. With `aspect` the quad keeps the
   * facet's height and plane but takes that width/height ratio (a 16:9 video frame behind a
   * square mirror); `scale` grows it about the facet's centre.
   * The returned vectors are reused between calls.
   */
  corners(index: number, aspect?: number, scale = 1): Vector3[] {
    const target = this.quad
    this.group.updateWorldMatrix(true, false)
    this.mesh.getMatrixAt(index, this.instance)
    const e = this.instance.elements
    let hx = 0.5 * scale
    const hy = 0.5 * scale
    if (aspect !== undefined) {
      const w = Math.hypot(e[0], e[1], e[2])
      const h = Math.hypot(e[4], e[5], e[6])
      hx = (hy * h * aspect) / w
    }
    target[0].set(-hx, hy, 0)
    target[1].set(hx, hy, 0)
    target[2].set(hx, -hy, 0)
    target[3].set(-hx, -hy, 0)
    for (const v of target) v.applyMatrix4(this.instance).applyMatrix4(this.group.matrixWorld)
    return target
  }

  /**
   * Where a world-space ray meets a facet's own plane, in tile coordinates (0..1, origin top
   * left). The point may lie outside the tile; null if the ray runs parallel to it.
   */
  hitUv(ray: Ray, index: number): { u: number; v: number } | null {
    this.group.updateWorldMatrix(true, false)
    this.mesh.getMatrixAt(index, this.instance)
    this.inverse.copy(this.instance).premultiply(this.group.matrixWorld).invert()
    const origin = this.local.copy(ray.origin).applyMatrix4(this.inverse)
    const direction = this.normal.copy(ray.direction).transformDirection(this.inverse)
    if (Math.abs(direction.z) < 1e-6) return null
    const t = -origin.z / direction.z
    return { u: origin.x + direction.x * t + 0.5, v: 0.5 - (origin.y + direction.y * t) }
  }

  /** How squarely a facet faces a world-space point: 1 head-on, 0 edge-on, negative behind. */
  facing(index: number, eye: Vector3): number {
    this.group.updateWorldMatrix(true, false)
    this.mesh.getMatrixAt(index, this.instance)
    this.instance.premultiply(this.group.matrixWorld)
    const e = this.instance.elements
    this.normal.set(e[8], e[9], e[10]).normalize()
    return this.normal.dot(this.local.set(eye.x - e[12], eye.y - e[13], eye.z - e[14]).normalize())
  }

  /** Width / height of a facet's mirror. */
  facetAspect(index: number): number {
    const f = this.layout.facets[index]
    return f.arcWidth / f.arcHeight
  }
}
