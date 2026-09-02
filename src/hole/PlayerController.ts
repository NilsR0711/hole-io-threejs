/**
 * Spieler-Steuerung: setzt Eingabe in eine träge, gewichtige Bewegung um.
 * Keine Allokationen im Hot-Path.
 */
import * as THREE from 'three';
import { CONFIG } from '../core/config';
import type { HoleState } from '../core/types';
import type { IInput, IPlayerController } from '../core/contracts';

/** Geschwindigkeits-Response (1/s) – höher = direkter, niedriger = schwerer */
const ACCEL_RESPONSE = 10;
const EPS = 1e-4;

const _desired = new THREE.Vector3();

export class PlayerController implements IPlayerController {
  private readonly velocity = new THREE.Vector3();

  constructor(private readonly input: IInput) {}

  update(state: HoleState, dt: number, half: number): void {
    const speed = CONFIG.holeBaseSpeed + state.radius * CONFIG.holeSpeedRadiusFactor;

    // Eingabe normalisieren (Diagonale nicht schneller als gerade)
    let mx = this.input.move.x;
    let mz = this.input.move.z;
    const len = Math.hypot(mx, mz);
    if (len > 1) {
      mx /= len;
      mz /= len;
    }
    _desired.set(mx * speed, 0, mz * speed);

    // Träge Annäherung an die Wunschgeschwindigkeit
    const k = 1 - Math.exp(-ACCEL_RESPONSE * dt);
    this.velocity.lerp(_desired, k);

    const pos = state.position;
    pos.x += this.velocity.x * dt;
    pos.z += this.velocity.z * dt;
    pos.y = 0;

    // Auf Stadtgrenzen begrenzen – am Rand Geschwindigkeitsanteil abbauen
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

  /** Geschwindigkeit zurücksetzen (z. B. bei Rundenstart) */
  reset(): void {
    this.velocity.set(0, 0, 0);
  }
}
