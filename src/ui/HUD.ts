/**
 * HUD – Anzeige während der Runde: Timer, Bestenliste, Spieler-Panel, Punkte-Pops.
 * Alle Elemente werden einmal erzeugt; Updates ändern nur textContent/Styles.
 */
import { CONFIG } from '../core/config';
import type { IHUD } from '../core/contracts';
import type { HoleState } from '../core/types';
import { LeaderboardView, formatScore } from './leaderboard';

const LEVELS: readonly { max: number; label: string }[] = [
  { max: 0.06, label: 'Winzig' },
  { max: 0.16, label: 'Klein' },
  { max: 0.3, label: 'Mittel' },
  { max: 0.46, label: 'Groß' },
  { max: 0.64, label: 'Riesig' },
  { max: 0.85, label: 'Gigantisch' },
  { max: Infinity, label: 'KOSMISCH' },
];

/** Größenstufe aus dem Radius ableiten (0..1 zwischen Start- und Maximalradius) */
export function levelForRadius(radius: number): string {
  const t = (radius - CONFIG.holeStartRadius) / (CONFIG.holeMaxRadius - CONFIG.holeStartRadius);
  for (const l of LEVELS) if (t < l.max) return l.label;
  return LEVELS[LEVELS.length - 1].label;
}

const MAX_POPS = 20;
const POP_LIFETIME_MS = 900;
const HINT_MS = 6000;
const SCORE_TWEEN_TAU = 0.09; // Zeitkonstante in s → nach ~300 ms praktisch am Ziel

export class HUD implements IHUD {
  private readonly el: HTMLDivElement;
  private readonly timerEl: HTMLDivElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly leaderboard: LeaderboardView;
  private readonly nameEl: HTMLSpanElement;
  private readonly nameDot: HTMLSpanElement;
  private readonly scoreEl: HTMLDivElement;
  private readonly barFill: HTMLDivElement;
  private readonly levelEl: HTMLElement;
  private readonly radiusEl: HTMLSpanElement;
  private readonly hintEl: HTMLDivElement;

  private pops: HTMLDivElement[] = [];
  private lastTimerText = '';
  private lastUrgent = false;
  private lastLevel = '';
  private lastRadiusText = '';
  private lastBarPct = -1;

  // Punkte-Tween
  private displayedScore = 0;
  private targetScore = 0;
  private lastShownScore = -1;
  private tweenRaf = 0;
  private tweenLast = 0;

  private hintTimer = 0;
  private muteCb: (() => void) | null = null;

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'hud';

    // Timer
    this.timerEl = document.createElement('div');
    this.timerEl.className = 'hud-timer glass';
    this.timerEl.textContent = '02:00';

    // Mute-Button
    this.muteBtn = document.createElement('button');
    this.muteBtn.className = 'icon-btn hud-mute';
    this.muteBtn.type = 'button';
    this.muteBtn.textContent = '🔊';
    this.muteBtn.setAttribute('aria-label', 'Ton an/aus');
    this.muteBtn.addEventListener('click', () => this.muteCb?.());

    // Bestenliste
    const lbWrap = document.createElement('div');
    lbWrap.className = 'hud-leaderboard glass';
    const lbTitle = document.createElement('div');
    lbTitle.className = 'lb-title';
    lbTitle.textContent = 'Bestenliste';
    this.leaderboard = new LeaderboardView(5);
    lbWrap.append(lbTitle, this.leaderboard.el);

    // Spieler-Panel
    const player = document.createElement('div');
    player.className = 'hud-player glass';
    const nameWrap = document.createElement('div');
    nameWrap.className = 'hud-name';
    this.nameDot = document.createElement('span');
    this.nameDot.className = 'lb-dot';
    this.nameEl = document.createElement('span');
    this.nameEl.textContent = 'Du';
    nameWrap.append(this.nameDot, this.nameEl);
    this.scoreEl = document.createElement('div');
    this.scoreEl.className = 'hud-score';
    this.scoreEl.textContent = '0';
    const bar = document.createElement('div');
    bar.className = 'hud-bar';
    this.barFill = document.createElement('div');
    this.barFill.className = 'hud-bar-fill';
    bar.appendChild(this.barFill);
    const level = document.createElement('div');
    level.className = 'hud-level';
    const levelLabel = document.createElement('span');
    levelLabel.textContent = 'Größe · ';
    this.levelEl = document.createElement('strong');
    levelLabel.appendChild(this.levelEl);
    this.radiusEl = document.createElement('span');
    level.append(levelLabel, this.radiusEl);
    player.append(nameWrap, this.scoreEl, bar, level);

    // Hinweis
    this.hintEl = document.createElement('div');
    this.hintEl.className = 'hud-hint glass';
    const kbd = (t: string): HTMLElement => { const k = document.createElement('kbd'); k.textContent = t; return k; };
    this.hintEl.append(kbd('WASD'), ' / ', kbd('Pfeiltasten'), ' / Maus ziehen');

    this.el.append(this.timerEl, this.muteBtn, lbWrap, player, this.hintEl);
    root.appendChild(this.el);
  }

  // ---------- IHUD ----------

  show(): void {
    this.el.classList.add('visible');
  }

  hide(): void {
    this.el.classList.remove('visible');
    this.hintEl.classList.remove('visible');
    if (this.hintTimer) { clearTimeout(this.hintTimer); this.hintTimer = 0; }
    // Laufende Pops sofort räumen
    for (const p of this.pops) p.remove();
    this.pops.length = 0;
  }

  setTimer(remainingSeconds: number): void {
    const s = Math.max(0, Math.ceil(remainingSeconds));
    const mm = Math.floor(s / 60);
    const ss = s % 60;
    const text = (mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss;
    if (text !== this.lastTimerText) {
      this.timerEl.textContent = text;
      this.lastTimerText = text;
    }
    const urgent = remainingSeconds <= 10 && remainingSeconds > 0;
    if (urgent !== this.lastUrgent) {
      this.timerEl.classList.toggle('urgent', urgent);
      this.lastUrgent = urgent;
    }
  }

  setLeaderboard(holes: readonly HoleState[], playerId: number): void {
    this.leaderboard.update(holes, playerId);
  }

  setPlayer(hole: HoleState): void {
    if (this.nameEl.textContent !== hole.name) this.nameEl.textContent = hole.name;
    const css = '#' + hole.color.getHexString();
    if (this.nameDot.style.background !== css) {
      this.nameDot.style.background = css;
      this.nameDot.style.color = css;
    }

    // Punkte-Tween anstoßen
    if (hole.score !== this.targetScore) {
      this.targetScore = hole.score;
      if (!this.tweenRaf) {
        this.tweenLast = performance.now();
        this.tweenRaf = requestAnimationFrame(this.tweenStep);
      }
    }

    // Größenbalken
    const t = Math.min(1, Math.max(0, (hole.radius - CONFIG.holeStartRadius) / (CONFIG.holeMaxRadius - CONFIG.holeStartRadius)));
    const pct = Math.round(t * 1000) / 10;
    if (pct !== this.lastBarPct) {
      this.barFill.style.width = pct + '%';
      this.lastBarPct = pct;
    }
    const level = levelForRadius(hole.radius);
    if (level !== this.lastLevel) {
      this.levelEl.textContent = level;
      this.lastLevel = level;
    }
    const radiusText = 'Ø ' + (hole.radius * 2).toFixed(1) + ' m';
    if (radiusText !== this.lastRadiusText) {
      this.radiusEl.textContent = radiusText;
      this.lastRadiusText = radiusText;
    }
  }

  popScore(text: string, screenX: number, screenY: number, color?: string): void {
    if (this.pops.length >= MAX_POPS) {
      const oldest = this.pops.shift();
      oldest?.remove();
    }
    const el = document.createElement('div');
    el.className = 'score-pop' + (text.length > 5 ? ' big' : '');
    el.textContent = text;
    el.style.left = (screenX * 100).toFixed(2) + 'vw';
    el.style.top = (screenY * 100).toFixed(2) + 'vh';
    if (color) el.style.color = color;
    this.el.appendChild(el);
    this.pops.push(el);
    setTimeout(() => {
      el.remove();
      const i = this.pops.indexOf(el);
      if (i >= 0) this.pops.splice(i, 1);
    }, POP_LIFETIME_MS);
  }

  // ---------- Extras (über den Vertrag hinaus) ----------

  /** Steuerungs-Hinweis unten links einblenden; blendet nach 6 s automatisch aus. */
  showHint(): void {
    this.hintEl.classList.add('visible');
    if (this.hintTimer) clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => {
      this.hintEl.classList.remove('visible');
      this.hintTimer = 0;
    }, HINT_MS);
  }

  /** Callback für Klick auf den Mute-Button (oben links). */
  onToggleMute(cb: () => void): void {
    this.muteCb = cb;
  }

  /** Icon des Mute-Buttons setzen. */
  setMuted(muted: boolean): void {
    this.muteBtn.textContent = muted ? '🔇' : '🔊';
    this.muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
  }

  /** Anzeige-Punktzahl sofort setzen (z. B. bei Rundenstart auf 0), ohne Tween. */
  resetScore(score = 0): void {
    this.displayedScore = score;
    this.targetScore = score;
    this.lastShownScore = -1;
    this.scoreEl.textContent = formatScore(score);
    if (this.tweenRaf) { cancelAnimationFrame(this.tweenRaf); this.tweenRaf = 0; }
  }

  // ---------- intern ----------

  private readonly tweenStep = (now: number): void => {
    const dt = Math.min(0.1, (now - this.tweenLast) / 1000);
    this.tweenLast = now;
    const diff = this.targetScore - this.displayedScore;
    if (Math.abs(diff) < 0.5) {
      this.displayedScore = this.targetScore;
      this.tweenRaf = 0;
    } else {
      // exponentielle Annäherung, mindestens 1 Punkt pro Frame damit es nie "klebt"
      const k = 1 - Math.exp(-dt / SCORE_TWEEN_TAU);
      const step = diff * k;
      this.displayedScore += Math.abs(step) < 1 ? Math.sign(diff) : step;
      this.tweenRaf = requestAnimationFrame(this.tweenStep);
    }
    const shown = Math.round(this.displayedScore);
    if (shown !== this.lastShownScore) {
      this.scoreEl.textContent = formatScore(shown);
      this.lastShownScore = shown;
    }
  };
}
