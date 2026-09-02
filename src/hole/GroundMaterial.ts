/**
 * Boden-Material mit Loch-Ausschnitt.
 *
 * Technik: Ein normales MeshStandardMaterial wird per `onBeforeCompile` um ein
 * Uniform-Array `uHoles` (x = Welt-X, y = Welt-Z, z = Radius) erweitert. Der
 * Fragment-Shader verwirft alle Fragmente innerhalb eines Loch-Kreises, dunkelt
 * einen weichen Randbereich ab (Fake-Ambient-Occlusion) und legt ein dezentes
 * prozedurales Muster über den Boden.
 *
 * Die Uniform-Objekte werden einmal erzeugt und von ALLEN gepatchten Materialien
 * (Boden, Straßen, Gehwege …) geteilt – ein `setHoles()`-Aufruf aktualisiert alles.
 */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { HoleState } from '../core/types';
import type { IGroundMaterial } from '../core/contracts';

const MAX_HOLES = CONFIG.maxHoles;

/** Faktor, bis zu dem der Rand außerhalb des Radius abgedunkelt wird */
const RIM_FACTOR = 1.12;
/** Minimale Helligkeit direkt an der Lochkante */
const RIM_DARKEN = 0.38;

type CompiledShader = THREE.WebGLProgramParametersWithUniforms;

/** Gemeinsame Uniform-Referenzen – ein Satz für alle gepatchten Materialien */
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

/** Discard + Randabdunklung; läuft vor clipping_planes_fragment */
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

/** Bodenmuster: großflächiges Rauschen + feine Plattenfugen (nur für den Boden) */
const FRAGMENT_PATTERN = /* glsl */ `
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

const FRAGMENT_APPLY_RIM = /* glsl */ `
diffuseColor.rgb *= holeRimShade;
`;

/* --------------------------------------------------------------- Klasse ---- */

export class GroundMaterial implements IGroundMaterial {
  readonly material: THREE.MeshStandardMaterial;

  private readonly uniforms: HoleUniforms;
  private readonly patched = new WeakSet<THREE.Material>();

  constructor() {
    this.uniforms = {
      uHoles: { value: Array.from({ length: MAX_HOLES }, () => new THREE.Vector4(0, 0, 0, 0)) },
      uHoleCount: { value: 0 },
    };

    this.material = new THREE.MeshStandardMaterial({
      color: CONFIG.colors.ground,
      roughness: 0.95,
      metalness: 0.0,
    });
    this.material.name = 'GroundMaterial';
    this.patchMaterial(this.material, true);
  }

  /**
   * Loch-Daten in die gemeinsamen Uniforms schreiben. Nur lebende Löcher zählen,
   * restliche Slots werden genullt. Keine Allokationen.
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
   * Beliebiges Three-Material (Standard, Lambert, Phong, Basic …) mit dem
   * Loch-Ausschnitt versehen. Uniforms werden geteilt, sodass `setHoles()`
   * alle gepatchten Materialien gleichzeitig aktualisiert.
   *
   * @param withPattern Prozedurales Bodenmuster einblenden (nur für den Hauptboden sinnvoll)
   */
  patchMaterial(mat: THREE.Material, withPattern = false): void {
    if (this.patched.has(mat)) return;
    this.patched.add(mat);

    const uniforms = this.uniforms;
    const cacheKey = withPattern ? 'hole-cutout-ground' : 'hole-cutout';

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
        ? `#include <color_fragment>\n${FRAGMENT_PATTERN}\n${FRAGMENT_APPLY_RIM}`
        : `#include <color_fragment>\n${FRAGMENT_APPLY_RIM}`;
      frag = frag.replace('#include <color_fragment>', colorInject);

      shader.fragmentShader = frag;
    };

    // Konstanter Key → Programm wird pro Materialtyp genau einmal kompiliert
    mat.customProgramCacheKey = () => cacheKey;
    mat.needsUpdate = true;
  }

  /** Prüft, ob ein Material bereits den Loch-Shader trägt */
  isPatched(mat: THREE.Material): boolean {
    return this.patched.has(mat);
  }

  dispose(): void {
    this.material.dispose();
  }
}

/**
 * Bequemer Wrapper: Straßen-/Gehweg-Material des World-Moduls mit demselben
 * Loch-Ausschnitt versehen wie den Boden (geteilte Uniforms).
 */
export function applyHoleCutout(material: THREE.Material, ground: GroundMaterial): void {
  ground.patchMaterial(material, false);
}
