/**
 * Player control: turns input into sluggish, weighty movement.
 * No allocations in the hot path.
 */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { HoleState } from '../core/types';
import type { IInput, IPlayerController } from '../core/contracts';

/** Velocity response (1/s) – higher = more direct, lower = heavier */
const ACCEL_RESPONSE = 10;
const EPS = 1e-4;

const _desired = new THREE.Vector3();

export class PlayerController implements IPlayerController {
  private readonly velocity = new THREE.Vector3();

  constructor(private readonly input: IInput) {}

  update(state: HoleState, dt: number, half: number): void {
    const speed = CONFIG.holeBaseSpeed + state.radius * CONFIG.holeSpeedRadiusFactor;

    // Normalize input (diagonal no faster than straight)
    let mx = this.input.move.x;
    let mz = this.input.move.z;
    const len = Math.hypot(mx, mz);
    if (len > 1) {
      mx /= len;
      mz /= len;
    }
    _desired.set(mx * speed, 0, mz * speed);

    // Sluggish approach toward the desired velocity
    const k = 1 - Math.exp(-ACCEL_RESPONSE * dt);
    this.velocity.lerp(_desired, k);

    const pos = state.position;
    pos.x += this.velocity.x * dt;
    pos.z += this.velocity.z * dt;
    pos.y = 0;

    // Clamp to city bounds – kill the velocity component at the edge
    const limit = Math.max(0, half - state.radius);
    if (pos.x > limit) { pos.x = limit; if (this.velocity.x > 0) this.velocity.x = 0; }
    else if (pos.x < -limit) { pos.x = -limit; if (this.velocity.x < 0) this.velocity.x = 0; }
    if (pos.z > limit) { pos.z = limit; if (this.velocity.z > 0) this.velocity.z = 0; }
    else if (pos.z < -limit) { pos.z = -limit; if (this.velocity.z < 0) this.velocity.z = 0; }

    const vLen = Math.hypot(this.velocity.x, this.velocity.z);
    state.speed = vLen;
    if (vLen > EPS) {
      state.dir.set(this.velocity.x / vLen, 0, this.velocity.z / vLen);
    }
  }

  /** Reset velocity (e.g. at round start) */
  reset(): void {
    this.velocity.set(0, 0, 0);
  }
}
