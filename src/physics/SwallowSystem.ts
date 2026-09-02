/**
 * SwallowSystem – fall physics, swallowing, hole growth and hole-vs-hole.
 *
 * Hot-path rule: no allocations per frame. All vectors are module temporaries,
 * fall entries are reused from a pool.
 */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { EventBus, HoleState, Prop } from '../core/types';
import type { ICity, ISwallowSystem } from '../core/contracts';

/** Internal entry for a falling prop. */
interface FallingEntry {
  prop: Prop;
  /** Hole being fallen into (reference stays valid even after its death). */
  hole: HoleState;
  /** Original mesh scale so the shrinking runs relative to it. */
  baseScaleX: number;
  baseScaleY: number;
  baseScaleZ: number;
  /** Depth at which this prop counts as swallowed (negative). */
  swallowY: number;
}

/** Internal entry for a wobbling (too large) prop. */
interface WobbleEntry {
  prop: Prop;
  baseRotX: number;
  baseRotZ: number;
  time: number;
  amplitude: number;
  touched: boolean;
}

// Module temporaries (no allocations in the hot path)

/** Points that correspond to a radius according to the growth curve (inverse function). */
export function scoreForRadius(radius: number): number {
  const d = Math.max(0, radius - CONFIG.holeStartRadius);
  return Math.pow(d / CONFIG.growthCoef, 1 / CONFIG.growthExponent);
}

/** Radius after absorbing `points` – incremental so respawns stay correct. */
export function growRadius(radius: number, points: number): number {
  const s = scoreForRadius(radius) + points;
  return Math.min(CONFIG.holeMaxRadius, CONFIG.holeStartRadius + CONFIG.growthCoef * Math.pow(s, CONFIG.growthExponent));
}

const tmpNear: Prop[] = [];
const tmpOffset = new THREE.Vector3();
const tmpDir = new THREE.Vector3();

/** Visible height of the hole's inner wall – props must vanish below it. */
const WALL_HEIGHT = 8;
/** Spring constant for horizontally centering falling props. */
const CENTER_SPRING = 30;
/** Horizontal damping. */
const CENTER_DAMPING = 6;
/** Target scale at the bottom ("sucked in"). */
const BOTTOM_SCALE = 0.6;
/** Wobble amplitude in rad (~2°). */
const WOBBLE_AMPLITUDE = 0.035;
const WOBBLE_FREQ = 14;

export class SwallowSystem implements ISwallowSystem {
  private readonly falling: FallingEntry[] = [];
  private readonly fallingPool: FallingEntry[] = [];
  private readonly wobbling: WobbleEntry[] = [];
  private readonly wobblePool: WobbleEntry[] = [];
  /** Radius at the last `grow` event per hole ID (throttling). */
  private readonly lastGrowRadius = new Map<number, number>();

  update(dt: number, holes: HoleState[], city: ICity, bus: EventBus): void {
    if (dt <= 0) return;
    // Frame cap: very large dt (tab switch) would shoot props through the floor.
    const step = Math.min(dt, 1 / 20);

    this.detectFalls(holes, city);
    this.simulateFalling(step, city, bus);
    this.updateWobble(step);
    this.growHoles(step, holes, bus);
    this.holeVsHole(holes, bus);
  }

  /** Resets all internal state (new round). Props/meshes are not touched. */
  reset(): void {
    for (const e of this.falling) this.fallingPool.push(e);
    this.falling.length = 0;
    for (const w of this.wobbling) {
      w.prop.mesh.rotation.x = w.baseRotX;
      w.prop.mesh.rotation.z = w.baseRotZ;
      this.wobblePool.push(w);
    }
    this.wobbling.length = 0;
    this.lastGrowRadius.clear();
  }

  /** Number of currently falling props (debug/HUD). */
  get fallingCount(): number {
    return this.falling.length;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 1: check idle props against holes
  // ─────────────────────────────────────────────────────────────────────────
  private detectFalls(holes: HoleState[], city: ICity): void {
    for (let h = 0; h < holes.length; h++) {
      const hole = holes[h];
      if (!hole.alive) continue;
      const hr = hole.radius;

      tmpNear.length = 0;
      city.queryNear(hole.position, hr + 2, tmpNear);

      for (let i = 0; i < tmpNear.length; i++) {
        const prop = tmpNear[i];
        if (prop.state !== 'idle') continue;

        const dx = prop.mesh.position.x - hole.position.x;
        const dz = prop.mesh.position.z - hole.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);

        if (prop.radius <= hr * 1.02) {
          // Fits: falls as soon as most of the footprint hangs over the void
          if (dist < hr + prop.radius * 0.25) {
            this.startFalling(prop, hole, dx, dz, dist);
          }
        } else if (prop.radius <= hr * 1.4 && dist < prop.radius) {
          // Slightly too large: gentle wobble as feedback ("almost!")
          this.touchWobble(prop);
        }
      }
    }
  }

  private startFalling(prop: Prop, hole: HoleState, dx: number, dz: number, dist: number): void {
    prop.state = 'falling';
    prop.fallingInto = hole.id;

    // Gentle pull toward the hole center, slight initial fall
    const pull = 1.5 + Math.random() * 1.0;
    if (dist > 1e-4) {
      prop.velocity.set((-dx / dist) * pull, -0.5, (-dz / dist) * pull);
    } else {
      prop.velocity.set(0, -0.5, 0);
    }
    // Random tumbling – large objects rotate more sluggishly
    const tumble = 1.6 / (1 + prop.radius * 0.5);
    prop.angularVelocity.set(
      (Math.random() - 0.5) * 2 * tumble,
      (Math.random() - 0.5) * 1.2 * tumble,
      (Math.random() - 0.5) * 2 * tumble,
    );

    // Stop wobbling if it was wobbling
    this.removeWobble(prop);

    const entry = this.fallingPool.pop() ?? ({} as FallingEntry);
    entry.prop = prop;
    entry.hole = hole;
    entry.baseScaleX = prop.mesh.scale.x;
    entry.baseScaleY = prop.mesh.scale.y;
    entry.baseScaleZ = prop.mesh.scale.z;
    // Deep enough that even the top edge ends up below the visible wall
    entry.swallowY = Math.min(
      CONFIG.swallowDepth,
      -hole.radius * 2,
      -(WALL_HEIGHT + Math.min(prop.height, 30) * 0.35),
    );
    this.falling.push(entry);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 2: simulate falling props
  // ─────────────────────────────────────────────────────────────────────────
  private simulateFalling(dt: number, city: ICity, bus: EventBus): void {
    const g = CONFIG.gravity;

    for (let i = this.falling.length - 1; i >= 0; i--) {
      const entry = this.falling[i];
      const prop = entry.prop;
      const hole = entry.hole;
      const mesh = prop.mesh;
      const pos = mesh.position;
      const vel = prop.velocity;

      // Gravity
      vel.y -= g * dt;

      // Horizontal spring toward the CURRENT hole position (holes move!)
      tmpOffset.set(pos.x - hole.position.x, 0, pos.z - hole.position.z);
      vel.x += (-CENTER_SPRING * tmpOffset.x - CENTER_DAMPING * vel.x) * dt;
      vel.z += (-CENTER_SPRING * tmpOffset.z - CENTER_DAMPING * vel.z) * dt;

      // Integration
      pos.x += vel.x * dt;
      pos.y += vel.y * dt;
      pos.z += vel.z * dt;

      // Below ground: clamp the offset to the hole interior so nothing pokes through the rim
      if (pos.y < 0) {
        const maxOff = Math.max(0, hole.radius - prop.radius * 0.5);
        tmpOffset.set(pos.x - hole.position.x, 0, pos.z - hole.position.z);
        const offLen = tmpOffset.length();
        if (offLen > maxOff) {
          const k = offLen > 1e-6 ? maxOff / offLen : 0;
          pos.x = hole.position.x + tmpOffset.x * k;
          pos.z = hole.position.z + tmpOffset.z * k;
          // Cap outward radial velocity
          if (offLen > 1e-6) {
            tmpDir.copy(tmpOffset).multiplyScalar(1 / offLen);
            const radial = vel.x * tmpDir.x + vel.z * tmpDir.z;
            if (radial > 0) {
              vel.x -= tmpDir.x * radial;
              vel.z -= tmpDir.z * radial;
            }
          }
        }
      }

      // Tumbling
      mesh.rotation.x += prop.angularVelocity.x * dt;
      mesh.rotation.y += prop.angularVelocity.y * dt;
      mesh.rotation.z += prop.angularVelocity.z * dt;

      // Shrinking ("sucked in") – linear over the fall depth
      const t = THREE.MathUtils.clamp(pos.y / entry.swallowY, 0, 1);
      const s = 1 - (1 - BOTTOM_SCALE) * t;
      mesh.scale.set(entry.baseScaleX * s, entry.baseScaleY * s, entry.baseScaleZ * s);

      city.updateProp(prop);

      // Swallowed?
      if (pos.y < entry.swallowY) {
        this.swallow(entry, city, bus);
        // swap-remove
        const last = this.falling.length - 1;
        this.falling[i] = this.falling[last];
        this.falling.length = last;
        this.fallingPool.push(entry);
      }
    }
  }

  private swallow(entry: FallingEntry, city: ICity, bus: EventBus): void {
    const { prop, hole } = entry;
    prop.state = 'swallowed';
    prop.velocity.set(0, 0, 0);
    prop.angularVelocity.set(0, 0, 0);
    // Reset mesh scale in case the city recycles the mesh
    prop.mesh.scale.set(entry.baseScaleX, entry.baseScaleY, entry.baseScaleZ);
    city.removeProp(prop);

    // Dead holes swallow silently (no score, no events)
    if (!hole.alive) return;

    const points = Math.max(1, Math.round(prop.mass));
    hole.score += points;
    // Area-based growth: the hole area grows proportionally to the mass.
    // Small holes therefore grow noticeably, large ones only slowly.
    hole.targetRadius = growRadius(hole.targetRadius, points);
    bus.emit('swallow', { hole, prop });
    bus.emit('scoreChanged', { hole });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 3: wobble of slightly too large props (pure polish)
  // ─────────────────────────────────────────────────────────────────────────
  private touchWobble(prop: Prop): void {
    for (let i = 0; i < this.wobbling.length; i++) {
      if (this.wobbling[i].prop === prop) {
        this.wobbling[i].touched = true;
        return;
      }
    }
    // Cap it – more than a handful never wobble visibly at the same time anyway
    if (this.wobbling.length >= 24) return;
    const w = this.wobblePool.pop() ?? ({} as WobbleEntry);
    w.prop = prop;
    w.baseRotX = prop.mesh.rotation.x;
    w.baseRotZ = prop.mesh.rotation.z;
    w.time = 0;
    w.amplitude = 0;
    w.touched = true;
    this.wobbling.push(w);
  }

  private removeWobble(prop: Prop): void {
    for (let i = 0; i < this.wobbling.length; i++) {
      const w = this.wobbling[i];
      if (w.prop === prop) {
        prop.mesh.rotation.x = w.baseRotX;
        prop.mesh.rotation.z = w.baseRotZ;
        const last = this.wobbling.length - 1;
        this.wobbling[i] = this.wobbling[last];
        this.wobbling.length = last;
        this.wobblePool.push(w);
        return;
      }
    }
  }

  private updateWobble(dt: number): void {
    for (let i = this.wobbling.length - 1; i >= 0; i--) {
      const w = this.wobbling[i];
      const mesh = w.prop.mesh;

      // Prop has since been swallowed / is falling → clean up immediately (do NOT reset
      // the rotation if it is falling, startFalling already handles that)
      if (w.prop.state !== 'idle') {
        const last = this.wobbling.length - 1;
        this.wobbling[i] = this.wobbling[last];
        this.wobbling.length = last;
        this.wobblePool.push(w);
        continue;
      }

      w.time += dt;
      const targetAmp = w.touched ? 1 : 0;
      w.amplitude += (targetAmp - w.amplitude) * Math.min(1, dt * 10);
      w.touched = false;

      const a = Math.sin(w.time * WOBBLE_FREQ) * WOBBLE_AMPLITUDE * w.amplitude;
      mesh.rotation.x = w.baseRotX + a * 0.6;
      mesh.rotation.z = w.baseRotZ + a;

      if (targetAmp === 0 && w.amplitude < 0.02) {
        mesh.rotation.x = w.baseRotX;
        mesh.rotation.z = w.baseRotZ;
        const last = this.wobbling.length - 1;
        this.wobbling[i] = this.wobbling[last];
        this.wobbling.length = last;
        this.wobblePool.push(w);
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 4: smooth growth
  // ─────────────────────────────────────────────────────────────────────────
  private growHoles(dt: number, holes: HoleState[], bus: EventBus): void {
    const k = 1 - Math.exp(-4 * dt);
    for (let i = 0; i < holes.length; i++) {
      const hole = holes[i];
      if (!hole.alive) continue;
      const diff = hole.targetRadius - hole.radius;
      if (Math.abs(diff) < 1e-4) {
        if (hole.radius !== hole.targetRadius) hole.radius = hole.targetRadius;
        continue;
      }
      hole.radius += diff * k;

      // Throttled `grow` event: only on >1 % change since the last event
      const last = this.lastGrowRadius.get(hole.id);
      if (last === undefined || Math.abs(hole.radius - last) > last * 0.01) {
        this.lastGrowRadius.set(hole.id, hole.radius);
        bus.emit('grow', { hole });
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Phase 5: hole eats hole
  // ─────────────────────────────────────────────────────────────────────────
  private holeVsHole(holes: HoleState[], bus: EventBus): void {
    for (let a = 0; a < holes.length; a++) {
      const A = holes[a];
      if (!A.alive) continue;
      for (let b = 0; b < holes.length; b++) {
        if (a === b) continue;
        const B = holes[b];
        if (!B.alive) continue;
        if (A.radius <= B.radius * 1.15) continue;

        const dx = A.position.x - B.position.x;
        const dz = A.position.z - B.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist >= A.radius - B.radius * 0.4) continue;

        // B gets eaten
        B.alive = false;
        A.score += Math.floor(B.score * 0.5) + 50;
        // Take over half of the victim's area
        A.targetRadius = growRadius(A.targetRadius, Math.floor(scoreForRadius(B.targetRadius) * 0.5));
        bus.emit('holeEaten', { eater: A, victim: B });
        bus.emit('scoreChanged', { hole: A });
      }
    }
  }
}
