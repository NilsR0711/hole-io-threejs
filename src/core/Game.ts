/**
 * Game: State-Machine (menu → playing → gameover) und Game-Loop.
 * Steckt alle Module über die Verträge aus contracts.ts zusammen.
 */
import * as THREE from 'three';
import { CONFIG } from './config';
import { EventBus, type GamePhase, type HoleState, type Prop } from './types';
import type { IHoleVisual, IPlayerController, ISwallowSystem, IMenu, IAudioSystem, IParticles } from './contracts';
import { Input } from './Input';
import { CameraRig } from './CameraRig';
import { City } from '../world';
import { GroundMaterial, HoleVisual, PlayerController, createHoleState } from '../hole';
import { SwallowSystem } from '../physics';
import { BotController, BOT_NAMES, BOT_COLORS } from '../ai';
import { HUD, Menu } from '../ui';
import { AudioSystem } from '../audio';
import { PostFX, Particles } from '../fx';

/** Maximaler Zeitschritt pro Frame (Sekunden) */
const MAX_DT = 1 / 30;
/** Aktualisierungsintervall der Rangliste (Sekunden, 5 Hz) */
const LEADERBOARD_INTERVAL = 0.2;
/** Verzögerung zwischen Spieler-Tod und Game-Over (Sekunden) */
const PLAYER_DEATH_DELAY = 1;
/** Verzögerung bis ein Bot neu spawnt (Sekunden) */
const BOT_RESPAWN_DELAY = 3;
/** Mindestabstand zwischen zwei Wachstums-Sounds (Sekunden) */
const GROW_SOUND_INTERVAL = 0.5;
/** Hörweite für Schluck-Geräusche fremder Löcher (Welt-Einheiten) */
const SWALLOW_AUDIO_RANGE = 40;
/** Menü-Orbit */
const MENU_ORBIT_RADIUS = 40;
const MENU_ORBIT_HEIGHT = 30;
const MENU_ORBIT_SPEED = 0.12;
/** Boden-Layer-Erkennung: Meshes flacher als dieser Wert bekommen den Loch-Shader */
const GROUND_LAYER_MAX_HEIGHT = 0.4;

export class Game {
  // ------------------------------------------------------------- Rendering
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly cameraRig: CameraRig;
  private readonly postfx: PostFX;
  private readonly particles: IParticles;
  private fallbackLight: THREE.DirectionalLight | null = null;

  // ----------------------------------------------------------------- Welt
  private city: City;
  private groundMaterial: GroundMaterial;
  private readonly patchedMaterials = new Set<THREE.Material>();
  /** Alles, was die City in die Szene gehängt hat (Root, Boden, Lichter) – für den Reset */
  private readonly cityObjects: THREE.Object3D[] = [];

  // -------------------------------------------------------------- Systeme
  private readonly input: Input;
  private readonly playerController: IPlayerController;
  private readonly swallow: ISwallowSystem;
  private readonly bots: BotController;
  private readonly hud: HUD;
  private readonly menu: IMenu;
  private readonly audio: IAudioSystem;
  private readonly bus = new EventBus();

  // -------------------------------------------------------------- Zustand
  private phase: GamePhase = 'menu';
  private player: HoleState | null = null;
  private readonly holes: HoleState[] = [];
  private readonly botHoles: HoleState[] = [];
  private readonly visuals: IHoleVisual[] = [];
  /** Respawn-Countdown pro Bot (parallel zu botHoles), 0 = aktiv */
  private readonly botRespawnTimers: number[] = [];
  /** Wiederverwendete Arbeitslisten (keine Allokation im Frame) */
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
  private lastPlayerName = 'Spieler';
  private lastPlayerColor = 0xff5c8a;

  // ---------------------------------------------------------------- Loop
  private readonly clock = new THREE.Clock(false);
  private rafId = 0;
  private running = false;

  // Hilfsobjekte für den Frame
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

    // Szene
    this.scene.background = new THREE.Color(CONFIG.colors.sky);
    this.scene.fog = new THREE.Fog(CONFIG.colors.sky, CONFIG.colors.fogNear, CONFIG.colors.fogFar);

    this.cameraRig = new CameraRig(window.innerWidth / Math.max(1, window.innerHeight));

    // Welt
    this.city = this.createCity();
    this.groundMaterial = new GroundMaterial();
    this.attachCity();

    // Systeme
    this.input = new Input(canvas, uiRoot);
    this.playerController = new PlayerController(this.input);
    this.swallow = new SwallowSystem();
    this.bots = new BotController(this.roundSeed);
    this.hud = new HUD(uiRoot);
    this.menu = new Menu(uiRoot);
    this.audio = new AudioSystem();
    this.postfx = new PostFX(this.renderer, this.scene, this.cameraRig.camera);
    this.particles = new Particles();
    this.scene.add(this.particles.object);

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
  // Öffentliche API
  // ======================================================================

  /** Bootet ins Menü und startet den Render-Loop */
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
    this.clearHoles();
    this.renderer.dispose();
  }

  // ======================================================================
  // Phasen
  // ======================================================================

  private setPhase(phase: GamePhase): void {
    this.phase = phase;
    this.bus.emit('phase', { phase });
  }

  /** Menü: Stadt lebt mit Bots weiter, Kamera kreist um die Stadtmitte */
  private enterMenu(): void {
    this.setPhase('menu');
    this.hud.hide();
    this.buildWorld(false);
    this.menu.showStart((name, color) => this.startRound(name, color));
  }

  private startRound(playerName: string, colorHex: number): void {
    this.lastPlayerName = playerName.trim() || 'Spieler';
    this.lastPlayerColor = colorHex;

    this.audio.unlock();
    this.audio.setMusic(true);
    this.menu.hide();

    this.buildWorld(true);

    this.timer = CONFIG.roundSeconds;
    this.leaderboardCooldown = 0;
    this.lastTickSecond = -1;
    this.playerDeathTimer = -1;
    this.lastGrowSound = -Infinity;

    // Kamera weich vom Menü-Orbit zum Spieler ziehen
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
      () => this.startRound(this.lastPlayerName, this.lastPlayerColor),
    );
  }

  // ======================================================================
  // Welt-Aufbau
  // ======================================================================

  /** Baut Stadt, Löcher und Visuals neu auf – der robusteste Reset. */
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
    const visual = new HoleVisual(hole);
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
    this.groundMaterial = new GroundMaterial();
    this.bots.reset();
    this.attachCity();
  }

  /** Erzeugt die Stadt und merkt sich alle Objekte, die sie der Szene hinzugefügt hat */
  private createCity(): City {
    const before = new Set(this.scene.children);
    const city = new City(this.scene, this.roundSeed);
    for (const child of this.scene.children) {
      if (!before.has(child)) this.cityObjects.push(child);
    }
    return city;
  }

  /** Stadt in die Szene hängen, Loch-Shader auf Boden-Layer anwenden, Licht sicherstellen */
  private attachCity(): void {
    if (!this.city.root.parent) this.scene.add(this.city.root);
    if (!this.city.ground.parent) this.scene.add(this.city.ground);

    this.city.ground.material = this.groundMaterial.material;
    this.city.ground.receiveShadow = true;

    // Flache Meshes (Straßen, Gehwege, Markierungen) bekommen ebenfalls den Loch-Ausschnitt
    this.city.root.traverse((obj: THREE.Object3D) => {
      if (!(obj instanceof THREE.Mesh) || obj === this.city.ground) return;
      const mesh = obj as THREE.Mesh;
      const flagged = mesh.userData['isGroundLayer'] === true;
      if (!flagged && !this.isFlatGeometry(mesh.geometry)) return;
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

  /** Falls die Stadt keine eigenen Lichter mitbringt, ein Standard-Setup ergänzen */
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
      this.hud.popScore('Loch verschluckt!', this.screenPos.x, this.screenPos.y, `#${eater.color.getHexString()}`);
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

    // rAF pausiert in versteckten Tabs von selbst; dt wird nur geklemmt.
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
    cam.position.set(
      Math.cos(this.menuAngle) * MENU_ORBIT_RADIUS,
      MENU_ORBIT_HEIGHT,
      Math.sin(this.menuAngle) * MENU_ORBIT_RADIUS,
    );
    this.tmpVec.set(0, 0, 0);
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

    // Ende der Runde
    if (!player.alive) {
      if (this.playerDeathTimer < 0) this.playerDeathTimer = PLAYER_DEATH_DELAY;
      this.playerDeathTimer -= dt;
      if (this.playerDeathTimer <= 0) this.endRound();
      return;
    }
    if (this.timer <= 0) this.endRound();
  }

  private updateGameOver(dt: number): void {
    // Welt läuft hinter dem Ergebnis-Screen weiter
    this.simulateBots(dt);
    this.updateVisuals(dt);
    this.particles.update(dt);
    if (this.player) this.cameraRig.update(this.player, dt);
  }

  /** Bots bewegen, Physik/Verschlucken, Boden-Shader, Bot-Respawn */
  private simulateBots(dt: number): void {
    this.collectAlive();
    this.bots.update(dt, this.aliveBots, this.aliveHoles, this.city);
    this.swallow.update(dt, this.aliveHoles, this.city, this.bus);

    // Verschluckte Bots nach Verzögerung neu spawnen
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
  // Browser-Events
  // ======================================================================

  private readonly onResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // Versteckte Tabs/Panes melden 0×0 – das würde Kamera und Composer zerstören
    if (w < 2 || h < 2) return;
    this.renderer.setSize(w, h);
    this.cameraRig.resize(w, h);
    this.postfx.resize(w, h);
  };

  private readonly onVisibility = (): void => {
    // Nach Rückkehr in den Tab den aufgelaufenen Zeitsprung verwerfen
    if (!document.hidden) {
      this.clock.getDelta();
      this.onResize();
    }
  };
}
