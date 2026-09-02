/**
 * Game: state machine (menu → playing → gameover) and game loop.
 * Wires all modules together via the contracts in contracts.ts.
 */
import * as THREE from 'three';
import { CONFIG } from './config';
import { EventBus, type GamePhase, type HoleState, type Prop } from './types';
import type { IHoleVisual, IPlayerController, ISwallowSystem, IMenu, IAudioSystem, IParticles } from './contracts';
import { Input } from './Input';
import { CameraRig } from './CameraRig';
import { City, getMap, type MapId, type MapTheme } from '../world';
import { GroundMaterial, HoleVisual, PlayerController, createHoleState } from '../hole';
import { SwallowSystem } from '../physics';
import { BotController, BOT_NAMES, BOT_COLORS } from '../ai';
import { HUD, Menu } from '../ui';
import { AudioSystem } from '../audio';
import { PostFX, Particles } from '../fx';

/** Maximum time step per frame (seconds) */
const MAX_DT = 1 / 30;
/** Leaderboard refresh interval (seconds, 5 Hz) */
const LEADERBOARD_INTERVAL = 0.2;
/** Delay between player death and game over (seconds) */
const PLAYER_DEATH_DELAY = 1;
/** Delay before a bot respawns (seconds) */
const BOT_RESPAWN_DELAY = 3;
/** Minimum gap between two growth sounds (seconds) */
const GROW_SOUND_INTERVAL = 0.5;
/** Audible range for swallow sounds of other holes (world units) */
const SWALLOW_AUDIO_RANGE = 40;
/** Menu orbit */
const MENU_ORBIT_RADIUS = 40;
const MENU_ORBIT_HEIGHT = 30;
const MENU_ORBIT_SPEED = 0.12;
/** Ground layer detection: meshes flatter than this value get the hole shader */
const GROUND_LAYER_MAX_HEIGHT = 0.4;
/** Debounce for rebuilding the menu backdrop after a map selection (ms) */
const MAP_CHANGE_DEBOUNCE = 300;

export class Game {
  // ------------------------------------------------------------- Rendering
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly cameraRig: CameraRig;
  private readonly postfx: PostFX;
  private readonly particles: IParticles;
  private fallbackLight: THREE.DirectionalLight | null = null;

  // ---------------------------------------------------------------- World
  private theme: MapTheme;
  private city: City;
  private groundMaterial: GroundMaterial;
  private mapChangeTimer = 0;
  private readonly patchedMaterials = new Set<THREE.Material>();
  /** Everything the City added to the scene (root, ground, lights) – for the reset */
  private readonly cityObjects: THREE.Object3D[] = [];

  // -------------------------------------------------------------- Systems
  private readonly input: Input;
  private readonly playerController: IPlayerController;
  private readonly swallow: ISwallowSystem;
  private readonly bots: BotController;
  private readonly hud: HUD;
  private readonly menu: IMenu;
  private readonly audio: IAudioSystem;
  private readonly bus = new EventBus();

  // ---------------------------------------------------------------- State
  private phase: GamePhase = 'menu';
  private player: HoleState | null = null;
  private readonly holes: HoleState[] = [];
  private readonly botHoles: HoleState[] = [];
  private readonly visuals: IHoleVisual[] = [];
  /** Respawn countdown per bot (parallel to botHoles), 0 = active */
  private readonly botRespawnTimers: number[] = [];
  /** Reused working lists (no allocation per frame) */
  private readonly aliveHoles: HoleState[] = [];
  private readonly aliveBots: HoleState[] = [];
  private readonly sortedHoles: HoleState[] = [];

  private timer: number = CONFIG.roundSeconds;
  private leaderboardCooldown = 0;
  private lastTickSecond = -1;
  private playerDeathTimer = -1;
  private lastGrowSound = -Infinity;
  private menuAngle = 0;
  private roundSeed = 1;
  private lastPlayerName = 'Player';
  private lastPlayerColor = 0xff5c8a;

  // ---------------------------------------------------------------- Loop
  private readonly clock = new THREE.Clock(false);
  private rafId = 0;
  private running = false;

  // Helper objects for the frame
  private readonly screenPos = { x: 0, y: 0 };
  private readonly tmpVec = new THREE.Vector3();
  private readonly bbox = new THREE.Box3();
  private readonly bboxSize = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    // Renderer
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.cameraRig = new CameraRig(window.innerWidth / Math.max(1, window.innerHeight));

    // Menu first – it restores the persisted map selection the world is built from
    this.menu = new Menu(uiRoot);
    this.theme = getMap(this.menu.selectedMap);

    // Scene
    this.scene.background = new THREE.Color(this.theme.sky);
    this.scene.fog = new THREE.Fog(this.theme.sky, this.theme.fogNear, this.theme.fogFar);

    // World
    this.city = this.createCity();
    this.groundMaterial = this.createGroundMaterial();
    this.attachCity();

    // Systems
    this.input = new Input(canvas, uiRoot);
    this.playerController = new PlayerController(this.input);
    this.swallow = new SwallowSystem();
    this.bots = new BotController(this.roundSeed);
    this.hud = new HUD(uiRoot);
    this.audio = new AudioSystem();
    this.postfx = new PostFX(this.renderer, this.scene, this.cameraRig.camera);
    this.particles = new Particles();
    this.scene.add(this.particles.object);
    this.applyTheme();
    this.menu.onMapChange((id) => this.onMapSelected(id));

    this.hud.setMuted(this.audio.muted);
    this.hud.onToggleMute(() => {
      this.audio.setMuted(!this.audio.muted);
      this.hud.setMuted(this.audio.muted);
    });

    this.bindEvents();

    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.onResize();
  }

  // ======================================================================
  // Public API
  // ======================================================================

  /** Boots into the menu and starts the render loop */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.enterMenu();
    this.clock.start();
    this.rafId = requestAnimationFrame(this.frame);
  }

  dispose(): void {
    this.running = false;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.input.dispose();
    this.cancelMapChange();
    this.clearHoles();
    this.renderer.dispose();
  }

  // ======================================================================
  // Phases
  // ======================================================================

  private setPhase(phase: GamePhase): void {
    this.phase = phase;
    this.bus.emit('phase', { phase });
  }

  /** Menu: the city keeps living with bots, camera orbits the city center */
  private enterMenu(): void {
    this.setPhase('menu');
    this.hud.hide();
    this.buildWorld(false);
    this.menu.showStart((name, color, mapId) => this.startRound(name, color, mapId));
  }

  private startRound(playerName: string, colorHex: number, mapId: MapId = this.theme.id): void {
    this.lastPlayerName = playerName.trim() || 'Player';
    this.lastPlayerColor = colorHex;
    this.cancelMapChange();
    this.theme = getMap(mapId);

    this.audio.unlock();
    this.audio.setMusic(true);
    this.menu.hide();

    this.buildWorld(true);

    this.timer = CONFIG.roundSeconds;
    this.leaderboardCooldown = 0;
    this.lastTickSecond = -1;
    this.playerDeathTimer = -1;
    this.lastGrowSound = -Infinity;

    // Smoothly pull the camera from the menu orbit to the player
    this.tmpVec.set(0, 0, 0);
    this.cameraRig.sync(this.tmpVec, this.player ? this.player.radius : CONFIG.holeStartRadius);

    this.setPhase('playing');
    this.hud.show();
    this.hud.showHint();
    if (this.player) {
      this.hud.setPlayer(this.player);
      this.hud.setTimer(this.timer);
      this.refreshLeaderboard();
    }
  }

  private endRound(): void {
    if (this.phase !== 'playing' || !this.player) return;
    this.setPhase('gameover');

    this.sortHoles();
    const rank = this.sortedHoles.indexOf(this.player) + 1;

    this.hud.hide();
    this.audio.setMusic(false);
    this.audio.playGameOver(rank === 1);

    this.menu.showGameOver(
      {
        rank,
        total: this.holes.length,
        score: this.player.score,
        leaderboard: this.sortedHoles,
        playerId: this.player.id,
        eaten: !this.player.alive,
      },
      () => this.startRound(this.lastPlayerName, this.lastPlayerColor, this.theme.id),
    );
  }

  // ======================================================================
  // World setup
  // ======================================================================

  /** Rebuilds city, holes and visuals – the most robust reset. */
  private buildWorld(withPlayer: boolean): void {
    this.clearHoles();
    this.rebuildCity();

    let nextId = 0;

    if (withPlayer) {
      const spawn = this.city.findSpawnPoint(4);
      this.player = createHoleState(nextId++, this.lastPlayerName, true, this.lastPlayerColor, spawn);
      this.player.radius = CONFIG.holeStartRadius;
      this.player.targetRadius = CONFIG.holeStartRadius;
      this.addHole(this.player);
    } else {
      this.player = null;
    }

    const names = Game.shuffled(BOT_NAMES);
    const colors = Game.shuffled(BOT_COLORS.filter((c) => c !== this.lastPlayerColor || !withPlayer));
    const botCount = Math.min(CONFIG.botCount, CONFIG.maxHoles - (withPlayer ? 1 : 0));
    for (let i = 0; i < botCount; i++) {
      const name = names[i % names.length] ?? `Bot ${i + 1}`;
      const color = colors[i % colors.length] ?? 0x4fc3f7;
      const spawn = this.city.findSpawnPoint(4, this.holes.map((h) => h.position));
      const bot = createHoleState(nextId++, name, false, color, spawn);
      this.addHole(bot);
      this.botHoles.push(bot);
      this.botRespawnTimers.push(0);
    }
  }

  private addHole(hole: HoleState): void {
    this.holes.push(hole);
    const visual = new HoleVisual(hole, this.theme.ground, this.theme.holeInner);
    this.visuals.push(visual);
    this.scene.add(visual.object);
  }

  private clearHoles(): void {
    for (const v of this.visuals) {
      this.scene.remove(v.object);
      v.dispose();
    }
    this.visuals.length = 0;
    this.holes.length = 0;
    this.botHoles.length = 0;
    this.botRespawnTimers.length = 0;
    this.aliveHoles.length = 0;
    this.aliveBots.length = 0;
    this.sortedHoles.length = 0;
    this.player = null;
  }

  private rebuildCity(): void {
    for (const obj of this.cityObjects) this.scene.remove(obj);
    this.cityObjects.length = 0;
    this.scene.remove(this.city.root);
    this.scene.remove(this.city.ground);
    if (this.fallbackLight) {
      this.scene.remove(this.fallbackLight, this.fallbackLight.target);
      this.fallbackLight = null;
    }
    this.patchedMaterials.clear();
    this.groundMaterial.dispose();

    this.roundSeed = (this.roundSeed * 1103515245 + 12345) % 2147483647;
    this.city = this.createCity();
    this.groundMaterial = this.createGroundMaterial();
    this.bots.reset();
    this.attachCity();
    this.applyTheme();
  }

  /** Creates the city for the current theme and remembers all objects it added to the scene */
  private createCity(): City {
    const before = new Set(this.scene.children);
    const city = new City(this.scene, this.roundSeed, this.theme);
    for (const child of this.scene.children) {
      if (!before.has(child)) this.cityObjects.push(child);
    }
    return city;
  }

  private createGroundMaterial(): GroundMaterial {
    return new GroundMaterial({ color: this.theme.ground, style: this.theme.groundPatternStyle });
  }

  /** Sky, fog, exposure and bloom from the current theme */
  private applyTheme(): void {
    const t = this.theme;
    this.scene.background = new THREE.Color(t.sky);
    this.scene.fog = new THREE.Fog(t.sky, t.fogNear, t.fogFar);
    this.renderer.toneMappingExposure = t.toneMappingExposure;
    this.postfx.setBloomStrength(t.bloomStrength);
  }

  /** Map picked on the start screen: rebuild the backdrop (debounced) */
  private onMapSelected(id: MapId): void {
    this.cancelMapChange();
    if (id === this.theme.id) return;
    this.mapChangeTimer = window.setTimeout(() => {
      this.mapChangeTimer = 0;
      if (this.phase !== 'menu') return;
      this.theme = getMap(id);
      this.buildWorld(false);
    }, MAP_CHANGE_DEBOUNCE);
  }

  private cancelMapChange(): void {
    if (this.mapChangeTimer) {
      window.clearTimeout(this.mapChangeTimer);
      this.mapChangeTimer = 0;
    }
  }

  /** Attach the city to the scene, apply the hole shader to ground layers, ensure lighting */
  private attachCity(): void {
    if (!this.city.root.parent) this.scene.add(this.city.root);
    if (!this.city.ground.parent) this.scene.add(this.city.ground);

    this.city.ground.material = this.groundMaterial.material;
    this.city.ground.receiveShadow = true;

    // Flat meshes (roads, sidewalks, markings) also get the hole cutout
    this.city.root.traverse((obj: THREE.Object3D) => {
      if (!(obj instanceof THREE.Mesh) || obj === this.city.ground) return;
      const mesh = obj as THREE.Mesh;
      const flag = mesh.userData['isGroundLayer'];
      if (flag === false) return;
      if (flag !== true && !this.isFlatGeometry(mesh.geometry)) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (this.patchedMaterials.has(mat)) continue;
        this.patchedMaterials.add(mat);
        this.groundMaterial.patchMaterial(mat);
      }
    });

    this.ensureLighting();
  }

  private isFlatGeometry(geometry: THREE.BufferGeometry): boolean {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box) return false;
    this.bbox.copy(box).getSize(this.bboxSize);
    return this.bboxSize.y < GROUND_LAYER_MAX_HEIGHT && this.bboxSize.x > 2 && this.bboxSize.z > 2;
  }

  /** If the city brings no lights of its own, add a default setup */
  private ensureLighting(): void {
    let hasLight = false;
    this.scene.traverse((o) => {
      if (o instanceof THREE.Light) hasLight = true;
    });
    if (hasLight) return;

    const hemi = new THREE.HemisphereLight(0x9fb4d9, 0x2b2f3a, 0.7);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
    sun.position.set(40, 70, 30);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 200;
    sun.shadow.camera.left = -70;
    sun.shadow.camera.right = 70;
    sun.shadow.camera.top = 70;
    sun.shadow.camera.bottom = -70;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun, sun.target);
    this.fallbackLight = sun;
  }

  private static shuffled<T>(list: readonly T[]): T[] {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const a = out[i] as T;
      out[i] = out[j] as T;
      out[j] = a;
    }
    return out;
  }

  // ======================================================================
  // Events
  // ======================================================================

  private bindEvents(): void {
    this.bus.on('swallow', ({ hole, prop }) => this.onSwallow(hole, prop));
    this.bus.on('holeEaten', ({ eater, victim }) => this.onHoleEaten(eater, victim));
    this.bus.on('grow', ({ hole }) => {
      if (!hole.isPlayer || this.phase !== 'playing') return;
      const now = this.clock.elapsedTime;
      if (now - this.lastGrowSound < GROW_SOUND_INTERVAL) return;
      this.lastGrowSound = now;
      this.audio.playGrow();
    });
  }

  private onSwallow(hole: HoleState, prop: Prop): void {
    const mass = prop.mass;
    const pos = prop.mesh.position;
    const count = Math.round(THREE.MathUtils.clamp(6 + mass * 0.12, 6, 40));
    this.particles.burst(pos, hole.color, count, hole.radius);

    if (this.phase !== 'playing' || !this.player) return;

    const audible = hole.isPlayer || hole.position.distanceTo(this.player.position) < SWALLOW_AUDIO_RANGE;
    if (audible) this.audio.playSwallow(mass);

    if (hole.isPlayer) {
      this.cameraRig.worldToScreen(pos, this.screenPos);
      this.hud.popScore(`+${Math.round(mass)}`, this.screenPos.x, this.screenPos.y, `#${hole.color.getHexString()}`);
      if (mass > 100) this.postfx.pulse(Math.min(1, mass / 400));
      this.bus.emit('scoreChanged', { hole });
    }
  }

  private onHoleEaten(eater: HoleState, victim: HoleState): void {
    const count = Math.round(THREE.MathUtils.clamp(20 + victim.radius * 6, 20, 80));
    this.particles.burst(victim.position, victim.color, count, victim.radius);

    if (this.phase !== 'playing') return;
    this.audio.playHoleEaten(victim.isPlayer);

    if (eater.isPlayer) {
      this.cameraRig.worldToScreen(victim.position, this.screenPos);
      this.hud.popScore('Hole swallowed!', this.screenPos.x, this.screenPos.y, `#${eater.color.getHexString()}`);
      this.postfx.pulse(1);
      this.bus.emit('scoreChanged', { hole: eater });
    }
  }

  // ======================================================================
  // Loop
  // ======================================================================

  private readonly frame = (): void => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.frame);

    // rAF pauses on its own in hidden tabs; dt is only clamped.
    const dt = Math.min(this.clock.getDelta(), MAX_DT);

    switch (this.phase) {
      case 'menu':
        this.updateMenu(dt);
        break;
      case 'playing':
        this.updatePlaying(dt);
        break;
      case 'gameover':
        this.updateGameOver(dt);
        break;
    }

    this.postfx.render(dt);
  };

  private updateMenu(dt: number): void {
    this.simulateBots(dt);
    this.updateVisuals(dt);
    this.particles.update(dt);

    this.menuAngle += dt * MENU_ORBIT_SPEED;
    const cam = this.cameraRig.camera;
    const [fx, fz] = this.theme.menuFocus;
    cam.position.set(
      fx + Math.cos(this.menuAngle) * MENU_ORBIT_RADIUS,
      MENU_ORBIT_HEIGHT,
      fz + Math.sin(this.menuAngle) * MENU_ORBIT_RADIUS,
    );
    this.tmpVec.set(fx, 0, fz);
    cam.lookAt(this.tmpVec);
    this.updateShadowTarget(this.tmpVec);
  }

  private updatePlaying(dt: number): void {
    const player = this.player;
    if (!player) return;

    if (player.alive) {
      this.playerController.update(player, dt, this.city.half);
    }
    this.simulateBots(dt);
    this.updateVisuals(dt);
    this.cameraRig.update(player, dt);
    this.updateShadowTarget(player.position);
    this.particles.update(dt);

    // Timer & HUD
    this.timer = Math.max(0, this.timer - dt);
    this.hud.setTimer(this.timer);
    this.hud.setPlayer(player);

    this.leaderboardCooldown -= dt;
    if (this.leaderboardCooldown <= 0) {
      this.leaderboardCooldown = LEADERBOARD_INTERVAL;
      this.refreshLeaderboard();
    }

    const second = Math.ceil(this.timer);
    if (second !== this.lastTickSecond) {
      this.lastTickSecond = second;
      this.bus.emit('tick', { remaining: second });
      if (second <= 10 && second > 0) this.audio.playTick();
    }

    // End of round
    if (!player.alive) {
      if (this.playerDeathTimer < 0) this.playerDeathTimer = PLAYER_DEATH_DELAY;
      this.playerDeathTimer -= dt;
      if (this.playerDeathTimer <= 0) this.endRound();
      return;
    }
    if (this.timer <= 0) this.endRound();
  }

  private updateGameOver(dt: number): void {
    // The world keeps running behind the results screen
    this.simulateBots(dt);
    this.updateVisuals(dt);
    this.particles.update(dt);
    if (this.player) this.cameraRig.update(this.player, dt);
  }

  /** Move bots, physics/swallowing, ground shader, bot respawn */
  private simulateBots(dt: number): void {
    this.city.update(dt);
    this.collectAlive();
    this.bots.update(dt, this.aliveBots, this.aliveHoles, this.city);
    this.swallow.update(dt, this.aliveHoles, this.city, this.bus);

    // Respawn swallowed bots after a delay
    for (let i = 0; i < this.botHoles.length; i++) {
      const bot = this.botHoles[i] as HoleState;
      if (bot.alive) {
        this.botRespawnTimers[i] = 0;
        continue;
      }
      let t = this.botRespawnTimers[i] ?? 0;
      if (t <= 0) t = BOT_RESPAWN_DELAY;
      t -= dt;
      if (t <= 0) {
        this.bots.respawn(bot, this.city);
        t = 0;
      }
      this.botRespawnTimers[i] = t;
    }

    this.collectAlive();
    this.groundMaterial.setHoles(this.aliveHoles);
  }

  private collectAlive(): void {
    this.aliveHoles.length = 0;
    this.aliveBots.length = 0;
    for (const h of this.holes) {
      if (!h.alive) continue;
      this.aliveHoles.push(h);
      if (!h.isPlayer) this.aliveBots.push(h);
    }
  }

  private updateVisuals(dt: number): void {
    for (let i = 0; i < this.visuals.length; i++) {
      const hole = this.holes[i] as HoleState;
      const visual = this.visuals[i] as IHoleVisual;
      visual.object.visible = hole.alive;
      if (hole.alive) visual.update(hole, dt);
    }
  }

  private updateShadowTarget(pos: THREE.Vector3): void {
    this.city.updateShadowTarget(pos);
    const sun = this.fallbackLight;
    if (sun) {
      sun.position.set(pos.x + 40, 70, pos.z + 30);
      sun.target.position.copy(pos);
    }
  }

  private sortHoles(): void {
    this.sortedHoles.length = 0;
    for (const h of this.holes) this.sortedHoles.push(h);
    this.sortedHoles.sort((a, b) => b.score - a.score);
  }

  private refreshLeaderboard(): void {
    if (!this.player) return;
    this.sortHoles();
    this.hud.setLeaderboard(this.sortedHoles, this.player.id);
  }

  // ======================================================================
  // Browser events
  // ======================================================================

  private readonly onResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // Hidden tabs/panes report 0×0 – that would break the camera and composer
    if (w < 2 || h < 2) return;
    this.renderer.setSize(w, h);
    this.cameraRig.resize(w, h);
    this.postfx.resize(w, h);
  };

  private readonly onVisibility = (): void => {
    // After returning to the tab, discard the accumulated time jump
    if (!document.hidden) {
      this.clock.getDelta();
      this.onResize();
    }
  };
}
