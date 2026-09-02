/**
 * Hole.io-style follow camera: angled from above, smoothly follows the hole
 * and zooms out as the radius grows.
 */
import * as THREE from 'three';
import type { ICameraRig } from './contracts';
import type { HoleState } from './types';

const FOLLOW_RATE = 6;
const ZOOM_RATE = 2;

export class CameraRig implements ICameraRig {
  readonly camera: THREE.PerspectiveCamera;

  private readonly currentPos = new THREE.Vector3();
  private readonly currentLook = new THREE.Vector3();
  private smoothRadius = 1;
  private initialized = false;

  // Reused helper vectors (no allocations per frame)
  private readonly lookTarget = new THREE.Vector3();
  private readonly desiredPos = new THREE.Vector3();
  private readonly projected = new THREE.Vector3();

  constructor(aspect = 1) {
    this.camera = new THREE.PerspectiveCamera(50, aspect, 0.5, 400);
    this.camera.position.set(0, 30, 20);
    this.camera.lookAt(0, 0, 0);
  }

  /** Camera offset relative to the look-at point as a function of radius */
  private static heightFor(radius: number): number {
    return 22 + radius * 3.2;
  }

  private static distanceFor(radius: number): number {
    return 12 + radius * 1.6;
  }

  update(target: HoleState, dt: number): void {
    if (!this.initialized) {
      this.smoothRadius = target.radius;
      this.initialized = true;
    }

    // Zoom responds more slowly than position
    this.smoothRadius += (target.radius - this.smoothRadius) * (1 - Math.exp(-ZOOM_RATE * dt));

    // Look-at point: hole position, slightly offset in the movement direction
    this.lookTarget
      .copy(target.dir)
      .multiplyScalar(target.radius * 0.5)
      .add(target.position);
    this.lookTarget.y = 0;

    this.desiredPos.set(
      this.lookTarget.x,
      CameraRig.heightFor(this.smoothRadius),
      this.lookTarget.z + CameraRig.distanceFor(this.smoothRadius),
    );

    const k = 1 - Math.exp(-FOLLOW_RATE * dt);
    this.currentPos.lerp(this.desiredPos, k);
    this.currentLook.lerp(this.lookTarget, k);

    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
  }

  /**
   * Adopts the current camera pose as the starting point for smoothing
   * (e.g. after the menu orbit camera) so the transition is seamless.
   */
  sync(lookAt: THREE.Vector3, radius: number): void {
    this.currentPos.copy(this.camera.position);
    this.currentLook.copy(lookAt);
    this.smoothRadius = radius;
    this.initialized = true;
  }

  /** Sets the camera immediately (without smoothing) to the target pose */
  snap(target: HoleState): void {
    this.smoothRadius = target.radius;
    this.initialized = true;
    this.currentLook.copy(target.position);
    this.currentLook.y = 0;
    this.currentPos.set(
      this.currentLook.x,
      CameraRig.heightFor(this.smoothRadius),
      this.currentLook.z + CameraRig.distanceFor(this.smoothRadius),
    );
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  /** World position → normalized screen coordinates (0..1, y downward) */
  worldToScreen(pos: THREE.Vector3, out: { x: number; y: number }): void {
    this.projected.copy(pos).project(this.camera);
    out.x = (this.projected.x + 1) * 0.5;
    out.y = (1 - this.projected.y) * 0.5;
  }
}
