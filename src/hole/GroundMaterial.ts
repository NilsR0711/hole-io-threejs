/**
 * Ground material with hole cutout.
 *
 * Technique: a regular MeshStandardMaterial is extended via `onBeforeCompile` with a
 * uniform array `uHoles` (x = world X, y = world Z, z = radius). The fragment
 * shader discards all fragments inside a hole circle, darkens a soft rim area
 * (fake ambient occlusion) and lays a subtle procedural pattern over the ground
 * ('asphalt': slabs + grime, 'sand': fine grain + faint ripples).
 *
 * The uniform objects are created once and shared by ALL patched materials
 * (ground, roads, sidewalks …) – a single `setHoles()` call updates everything.
 */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { HoleState } from '../core/types';
import type { IGroundMaterial } from '../core/contracts';

const MAX_HOLES = CONFIG.maxHoles;

/** Factor up to which the rim outside the radius is darkened */
const RIM_FACTOR = 1.12;
/** Minimum brightness right at the hole edge */
const RIM_DARKEN = 0.38;

type CompiledShader = THREE.WebGLProgramParametersWithUniforms;

/** Shared uniform references – one set for all patched materials */
interface HoleUniforms {
  uHoles: { value: THREE.Vector4[] };
  uHoleCount: { value: number };
}

/* ---------------------------------------------------------------- GLSL ---- */

const VERTEX_PARS = /* glsl */ `
varying vec3 vHoleWorldPos;
`;

const VERTEX_MAIN = /* glsl */ `
vHoleWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;

const FRAGMENT_PARS = /* glsl */ `
#define HOLE_MAX ${MAX_HOLES}
uniform vec4 uHoles[HOLE_MAX];
uniform int uHoleCount;
varying vec3 vHoleWorldPos;

float holeHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float holeNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(holeHash(i), holeHash(i + vec2(1.0, 0.0)), u.x),
    mix(holeHash(i + vec2(0.0, 1.0)), holeHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
`;

/** Discard + rim darkening; runs before clipping_planes_fragment */
const FRAGMENT_CUTOUT = /* glsl */ `
float holeRimShade = 1.0;
for (int i = 0; i < HOLE_MAX; i++) {
  if (i >= uHoleCount) break;
  vec4 h = uHoles[i];
  float d = distance(vHoleWorldPos.xz, h.xy);
  if (d < h.z) discard;
  float rim = smoothstep(h.z, h.z * ${RIM_FACTOR.toFixed(3)}, d);
  rim = rim * rim * (3.0 - 2.0 * rim);
  holeRimShade *= mix(${RIM_DARKEN.toFixed(3)}, 1.0, rim);
}
`;

export type GroundPatternStyle = 'asphalt' | 'sand';

export interface GroundMaterialOptions {
  /** Base colour (default: CONFIG.colors.ground) */
  color?: number;
  /** Procedural pattern (default 'asphalt') */
  style?: GroundPatternStyle;
}

/** Ground pattern: large-scale noise + fine slab seams (ground only) */
const FRAGMENT_PATTERN_ASPHALT = /* glsl */ `
{
  vec2 p = vHoleWorldPos.xz;
  float n = holeNoise(p * 0.045) * 0.6 + holeNoise(p * 0.21) * 0.3 + holeNoise(p * 0.9) * 0.1;
  diffuseColor.rgb *= 0.86 + 0.28 * n;

  vec2 g = abs(fract(p * 0.25) - 0.5);
  float mg = max(g.x, g.y);
  float aa = fwidth(mg) * 1.5;
  float groove = smoothstep(0.485 - aa, 0.5, mg);
  diffuseColor.rgb *= mix(1.0, 0.8, groove);
}
`;

/** Sand: fine grain noise, sparse speckles and faint wind ripples */
const FRAGMENT_PATTERN_SAND = /* glsl */ `
{
  vec2 p = vHoleWorldPos.xz;
  float n = holeNoise(p * 0.07) * 0.5 + holeNoise(p * 0.45) * 0.3 + holeNoise(p * 2.6) * 0.2;
  diffuseColor.rgb *= 0.9 + 0.2 * n;

  float ripple = sin(p.x * 1.7 + holeNoise(p * 0.11) * 7.0 + p.y * 0.18);
  float lines = smoothstep(0.78, 1.0, ripple);
  diffuseColor.rgb *= 1.0 - 0.09 * lines;

  float speck = holeHash(floor(p * 7.0));
  diffuseColor.rgb *= 1.0 - 0.1 * step(0.94, speck);
  diffuseColor.rgb += 0.05 * step(0.985, speck);
}
`;

const FRAGMENT_PATTERNS: Record<GroundPatternStyle, string> = {
  asphalt: FRAGMENT_PATTERN_ASPHALT,
  sand: FRAGMENT_PATTERN_SAND,
};

const FRAGMENT_APPLY_RIM = /* glsl */ `
diffuseColor.rgb *= holeRimShade;
`;

/* ---------------------------------------------------------------- Class ---- */

export class GroundMaterial implements IGroundMaterial {
  readonly material: THREE.MeshStandardMaterial;

  private readonly uniforms: HoleUniforms;
  private readonly patched = new WeakSet<THREE.Material>();
  readonly style: GroundPatternStyle;

  constructor(options: GroundMaterialOptions = {}) {
    this.style = options.style ?? 'asphalt';
    this.uniforms = {
      uHoles: { value: Array.from({ length: MAX_HOLES }, () => new THREE.Vector4(0, 0, 0, 0)) },
      uHoleCount: { value: 0 },
    };

    this.material = new THREE.MeshStandardMaterial({
      color: options.color ?? CONFIG.colors.ground,
      roughness: 0.95,
      metalness: 0.0,
    });
    this.material.name = 'GroundMaterial';
    this.patchMaterial(this.material, true);
  }

  /**
   * Write hole data into the shared uniforms. Only living holes count,
   * remaining slots are zeroed. No allocations.
   */
  setHoles(holes: readonly HoleState[]): void {
    const arr = this.uniforms.uHoles.value;
    let n = 0;
    for (let i = 0; i < holes.length && n < MAX_HOLES; i++) {
      const h = holes[i];
      if (!h.alive || h.radius <= 0) continue;
      arr[n].set(h.position.x, h.position.z, h.radius, 0);
      n++;
    }
    for (let i = n; i < MAX_HOLES; i++) arr[i].set(0, 0, 0, 0);
    this.uniforms.uHoleCount.value = n;
  }

  /**
   * Apply the hole cutout to any Three material (Standard, Lambert, Phong, Basic …).
   * Uniforms are shared so that `setHoles()` updates all patched materials at once.
   *
   * @param withPattern Enable the procedural ground pattern (only sensible for the main ground)
   */
  patchMaterial(mat: THREE.Material, withPattern = false): void {
    if (this.patched.has(mat)) return;
    this.patched.add(mat);

    const uniforms = this.uniforms;
    const pattern = FRAGMENT_PATTERNS[this.style];
    const cacheKey = withPattern ? `hole-cutout-ground-${this.style}` : 'hole-cutout';

    mat.onBeforeCompile = (shader: CompiledShader) => {
      shader.uniforms.uHoles = uniforms.uHoles;
      shader.uniforms.uHoleCount = uniforms.uHoleCount;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
        .replace('#include <project_vertex>', `#include <project_vertex>\n${VERTEX_MAIN}`);

      let frag = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
        .replace('#include <clipping_planes_fragment>', `${FRAGMENT_CUTOUT}\n#include <clipping_planes_fragment>`);

      const colorInject = withPattern
        ? `#include <color_fragment>\n${pattern}\n${FRAGMENT_APPLY_RIM}`
        : `#include <color_fragment>\n${FRAGMENT_APPLY_RIM}`;
      frag = frag.replace('#include <color_fragment>', colorInject);

      shader.fragmentShader = frag;
    };

    // Constant key → program is compiled exactly once per material type
    mat.customProgramCacheKey = () => cacheKey;
    mat.needsUpdate = true;
  }

  /** Checks whether a material already carries the hole shader */
  isPatched(mat: THREE.Material): boolean {
    return this.patched.has(mat);
  }

  dispose(): void {
    this.material.dispose();
  }
}

/**
 * Convenience wrapper: give the world module's road/sidewalk material the same
 * hole cutout as the ground (shared uniforms).
 */
export function applyHoleCutout(material: THREE.Material, ground: GroundMaterial): void {
  ground.patchMaterial(material, false);
}
