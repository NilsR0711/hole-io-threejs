/**
 * Module contracts. Each module implements exactly these interfaces
 * so the parts can be developed independently and wired together in Game.ts.
 */
import type * as THREE from 'three';
import type { EventBus, HoleState, Prop } from './types';
import type { MapId } from '../world/maps/MapTheme';

/** src/world/City.ts */
export interface ICity {
  /** All props (already swallowed ones stay in the list, state = 'swallowed') */
  readonly props: Prop[];
  /** Root group of the city (ground is separate, see ground) */
  readonly root: THREE.Group;
  /** Ground mesh; the HoleRenderer module assigns the hole shader as its material */
  readonly ground: THREE.Mesh;
  /** Half edge length (world spans -half..+half in X and Z) */
  readonly half: number;
  /** Props within a radius (XZ) – via spatial hash, fast */
  queryNear(position: THREE.Vector3, radius: number, out?: Prop[]): Prop[];
  /** Remove prop from spatial hash + scene (after swallowing) */
  removeProp(prop: Prop): void;
  /** Update the spatial hash cell if a prop has moved (falling) */
  updateProp(prop: Prop): void;
  /** Free position with no buildings nearby (for spawning) */
  findSpawnPoint(minClearRadius: number, avoid?: readonly THREE.Vector3[], avoidDistance?: number): THREE.Vector3;
}

/** src/hole/GroundMaterial.ts */
export interface IGroundMaterial {
  readonly material: THREE.Material;
  /** Pass hole positions/radii to the shader (max CONFIG.maxHoles) */
  setHoles(holes: readonly HoleState[]): void;
}

/** src/hole/HoleRenderer.ts – visual representation of a hole (rim, inner wall, glow) */
export interface IHoleVisual {
  readonly object: THREE.Object3D;
  update(state: HoleState, dt: number): void;
  dispose(): void;
}

/** src/hole/PlayerController.ts */
export interface IPlayerController {
  /** Moves state.position based on input, clamped to city bounds */
  update(state: HoleState, dt: number, half: number): void;
}

/** src/core/Input.ts */
export interface IInput {
  /** Normalized movement vector (x,z) in the range [-1,1] */
  readonly move: { x: number; z: number };
  readonly active: boolean;
  dispose(): void;
}

/** src/core/CameraRig.ts */
export interface ICameraRig {
  readonly camera: THREE.PerspectiveCamera;
  /** Follows the hole, zooms out with radius */
  update(target: HoleState, dt: number): void;
  resize(width: number, height: number): void;
}

/** src/physics/SwallowSystem.ts */
export interface ISwallowSystem {
  /** Tests props against all holes, animates falling ones, swallows, grows holes, hole-vs-hole */
  update(dt: number, holes: HoleState[], city: ICity, bus: EventBus): void;
}

/** src/ai/BotController.ts */
export interface IBotController {
  /** Sets dir/speed of the bot holes and moves them */
  update(dt: number, bots: HoleState[], allHoles: HoleState[], city: ICity): void;
}

/** src/ui/HUD.ts */
export interface IHUD {
  show(): void;
  hide(): void;
  setTimer(remainingSeconds: number): void;
  setLeaderboard(holes: readonly HoleState[], playerId: number): void;
  setPlayer(hole: HoleState): void;
  /** Brief score pop-up at screen position (0..1) */
  popScore(text: string, screenX: number, screenY: number, color?: string): void;
}

/** src/ui/Menu.ts */
export interface IMenu {
  showStart(onStart: (playerName: string, colorHex: number, mapId: MapId) => void): void;
  /** Fires whenever the player picks another map on the start screen (for the backdrop) */
  onMapChange(cb: (mapId: MapId) => void): void;
  /** Currently selected map (persisted in localStorage) */
  readonly selectedMap: MapId;
  showGameOver(result: { rank: number; total: number; score: number; leaderboard: readonly HoleState[]; playerId: number; eaten?: boolean }, onRestart: () => void): void;
  hide(): void;
}

/** src/audio/AudioSystem.ts */
export interface IAudioSystem {
  /** Must be called after a user gesture */
  unlock(): void;
  playSwallow(mass: number): void;
  playGrow(): void;
  playHoleEaten(isPlayerVictim: boolean): void;
  playTick(): void;
  playGameOver(win: boolean): void;
  setMusic(on: boolean): void;
  setMuted(muted: boolean): void;
  readonly muted: boolean;
}

/** src/fx/PostFX.ts */
export interface IPostFX {
  render(dt: number): void;
  resize(width: number, height: number): void;
  /** Brief screen shake/chroma pulse on a big swallow */
  pulse(strength: number): void;
}

/** src/fx/Particles.ts */
export interface IParticles {
  readonly object: THREE.Object3D;
  burst(position: THREE.Vector3, color: THREE.Color, count: number, radius: number): void;
  update(dt: number): void;
}
