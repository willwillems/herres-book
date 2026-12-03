import { BackSide, BoxGeometry, Matrix3, Mesh, ShaderMaterial } from 'three'
import type { BallLayout } from '../ball/layout'
import { LIGHT_COUNT, type LightRig } from './lights'

const MAX_RINGS = 32

const vertexShader = /* glsl */ `
  varying vec3 vWorld;
  varying vec3 vNormal;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    vNormal = -normalize(mat3(modelMatrix) * normal); // facing into the room
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`

// The room is black. The only thing in it is the ball's light: hard white squares on the
// walls. They are not a texture. For every point on a wall we ask which mirror would have to
// exist to bounce lamp i onto this spot (its normal is the half vector between "towards the
// lamp" and "towards the wall"), then look up whether the real ball, in its current rotation,
// has a mirror there. So the squares are the true projection of the tiling and turn exactly
// as the ball turns.
const fragmentShader = /* glsl */ `
  uniform mat3 uBallInv;
  uniform float uSegs[${MAX_RINGS}];
  uniform float uPhase[${MAX_RINGS}];
  uniform float uRings;
  uniform float uH;
  uniform vec3 uLightDir[${LIGHT_COUNT}];
  uniform float uLightPow[${LIGHT_COUNT}];
  uniform float uTime;

  varying vec3 vWorld;
  varying vec3 vNormal;

  const float TAU = 6.28318530718;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  // n: the mirror normal that would light this point. spot: square half-size in cell units.
  float mirrorAt(vec3 n, float spot) {
    float fr = acos(clamp(n.y, -1.0, 1.0)) / uH;
    float ring = clamp(floor(fr), 0.0, uRings - 1.0);
    int ri = int(ring);
    float segs = uSegs[ri];
    float u = atan(n.z, n.x) / TAU * segs - uPhase[ri];
    vec2 id = vec2(mod(floor(u), segs), ring);
    vec2 c = vec2(fract(u), fract(fr)) - 0.5;
    // Each mirror is glued on slightly crooked, which knocks its square off the grid.
    c -= (vec2(hash(id + 3.1), hash(id + 7.7)) - 0.5) * 0.5;
    vec2 a = abs(c);
    float gone = step(hash(id + 1.3), 0.03);
    return step(max(a.x, a.y), spot) * (1.0 - gone) * mix(0.4, 1.0, hash(id + 5.5));
  }

  void main() {
    vec3 N = normalize(vNormal);
    float dist = length(vWorld);
    vec3 d = vWorld / dist;
    float facing = max(dot(N, -d), 0.0);
    // Square size: the mirror's own width plus the lamp's beam spread, seen from the ball.
    float spot = 0.24 / dist + 0.058;

    float light = 0.0;
    for (int i = 0; i < ${LIGHT_COUNT}; i++) {
      vec3 hv = d + uLightDir[i];
      float hl = length(hv);
      if (hl < 0.02) continue;
      // hl -> 0 is the far side of the ball from the lamp: grazing bounce, nothing arrives.
      light = max(light, uLightPow[i] * mirrorAt(uBallInv * (hv / hl), spot) * step(0.3, hl));
    }
    light *= 90.0 / (10.0 + dist * dist) * pow(facing, 0.6);

    // Four tones: black, two greys, white.
    float g = floor(clamp(light, 0.0, 1.0) * 3.0 + 0.35) / 3.0;
    g += (hash(gl_FragCoord.xy * 0.37 + fract(uTime * 7.13) * 91.0) - 0.5) * 0.05;
    gl_FragColor = vec4(vec3(clamp(g, 0.0, 1.0)), 1.0);
  }
`

export class Room {
  readonly mesh: Mesh
  private readonly material: ShaderMaterial
  readonly ballInverse = new Matrix3()

  constructor(layout: BallLayout, lights: LightRig) {
    if (layout.rings > MAX_RINGS) throw new Error(`room shader supports at most ${MAX_RINGS} rings`)
    const pad = (values: number[]) => [...values, ...new Array(MAX_RINGS - values.length).fill(1)]
    this.material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      side: BackSide,
      uniforms: {
        uBallInv: { value: this.ballInverse },
        uSegs: { value: pad(layout.segs) },
        uPhase: { value: pad(layout.phase) },
        uRings: { value: layout.rings },
        uH: { value: layout.h },
        uLightDir: { value: lights.dirs },
        uLightPow: { value: lights.levels },
        uTime: { value: 0 },
      },
    })
    // Ball hangs at the origin: ceiling 4 above it, back wall 10 behind.
    this.mesh = new Mesh(new BoxGeometry(28, 11, 34), this.material)
    this.mesh.position.set(0, -1.5, 7)
  }

  get uniforms() {
    return this.material.uniforms
  }
}
