/**
 * Modul-Verträge. Jedes Modul implementiert genau diese Schnittstellen,
 * damit die Teile unabhängig entwickelt und in Game.ts zusammengesteckt werden können.
 */
import type * as THREE from 'three';
import type { EventBus, HoleState, Prop } from './types';

/** src/world/City.ts */
export interface ICity {
  /** Alle Props (auch bereits verschluckte bleiben in der Liste, state = 'swallowed') */
  readonly props: Prop[];
  /** Root-Gruppe der Stadt (Boden ist separat, siehe ground) */
  readonly root: THREE.Group;
  /** Boden-Mesh; Material wird vom HoleRenderer-Modul mit dem Loch-Shader versehen */
  readonly ground: THREE.Mesh;
  /** Halbe Kantenlänge (Welt geht von -half..+half in X und Z) */
  readonly half: number;
  /** Props im Umkreis (XZ) – über Spatial Hash, schnell */
  queryNear(position: THREE.Vector3, radius: number, out?: Prop[]): Prop[];
  /** Prop aus Spatial Hash + Szene entfernen (nach dem Verschlucken) */
  removeProp(prop: Prop): void;
  /** Spatial-Hash-Zelle aktualisieren, falls ein Prop bewegt wurde (fallend) */
  updateProp(prop: Prop): void;
  /** Freie Position ohne Gebäude in der Nähe (für Spawn) */
  findSpawnPoint(minClearRadius: number, avoid?: readonly THREE.Vector3[], avoidDistance?: number): THREE.Vector3;
}

/** src/hole/GroundMaterial.ts */
export interface IGroundMaterial {
  readonly material: THREE.Material;
  /** Loch-Positionen/Radien an den Shader übergeben (max CONFIG.maxHoles) */
  setHoles(holes: readonly HoleState[]): void;
}

/** src/hole/HoleRenderer.ts – visuelle Darstellung eines Lochs (Rand, Innenwand, Glow) */
export interface IHoleVisual {
  readonly object: THREE.Object3D;
  update(state: HoleState, dt: number): void;
  dispose(): void;
}

/** src/hole/PlayerController.ts */
export interface IPlayerController {
  /** Bewegt state.position anhand der Eingabe, clamped auf Stadtgrenzen */
  update(state: HoleState, dt: number, half: number): void;
}

/** src/core/Input.ts */
export interface IInput {
  /** Normalisierter Bewegungsvektor (x,z) im Bereich [-1,1] */
  readonly move: { x: number; z: number };
  readonly active: boolean;
  dispose(): void;
}

/** src/core/CameraRig.ts */
export interface ICameraRig {
  readonly camera: THREE.PerspectiveCamera;
  /** Folgt dem Loch, zoomt mit Radius heraus */
  update(target: HoleState, dt: number): void;
  resize(width: number, height: number): void;
}

/** src/physics/SwallowSystem.ts */
export interface ISwallowSystem {
  /** Prüft Props gegen alle Löcher, animiert Fallende, verschluckt, lässt Löcher wachsen, Loch-vs-Loch */
  update(dt: number, holes: HoleState[], city: ICity, bus: EventBus): void;
}

/** src/ai/BotController.ts */
export interface IBotController {
  /** Setzt dir/speed der Bot-Löcher und bewegt sie */
  update(dt: number, bots: HoleState[], allHoles: HoleState[], city: ICity): void;
}

/** src/ui/HUD.ts */
export interface IHUD {
  show(): void;
  hide(): void;
  setTimer(remainingSeconds: number): void;
  setLeaderboard(holes: readonly HoleState[], playerId: number): void;
  setPlayer(hole: HoleState): void;
  /** Kurze Punkt-Einblendung an Bildschirmposition (0..1) */
  popScore(text: string, screenX: number, screenY: number, color?: string): void;
}

/** src/ui/Menu.ts */
export interface IMenu {
  showStart(onStart: (playerName: string, colorHex: number) => void): void;
  showGameOver(result: { rank: number; total: number; score: number; leaderboard: readonly HoleState[]; playerId: number; eaten?: boolean }, onRestart: () => void): void;
  hide(): void;
}

/** src/audio/AudioSystem.ts */
export interface IAudioSystem {
  /** Muss nach User-Geste aufgerufen werden */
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
  /** Kurzer Screen-Shake/Chroma-Puls beim großen Schluck */
  pulse(strength: number): void;
}

/** src/fx/Particles.ts */
export interface IParticles {
  readonly object: THREE.Object3D;
  burst(position: THREE.Vector3, color: THREE.Color, count: number, radius: number): void;
  update(dt: number): void;
}
