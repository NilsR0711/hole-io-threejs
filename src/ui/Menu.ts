/**
 * Menü – Startbildschirm (Name, Farbe, Spielen) und Game-Over-Screen (Rang, Punkte, Rekord, Bestenliste).
 * Persistenz über localStorage: holeio.name, holeio.color, holeio.best
 */
import type { IMenu } from '../core/contracts';
import type { HoleState } from '../core/types';
import { LeaderboardView, formatScore } from './leaderboard';

const LS_NAME = 'holeio.name';
const LS_COLOR = 'holeio.color';
const LS_BEST = 'holeio.best';

const DEFAULT_NAME = 'Du';
const MAX_NAME = 12;
const DEFAULT_COLOR = 0x3b82f6;

/** Auswahl an Lochfarben (kräftig, gut unterscheidbar auf dunklem Boden) */
export const HOLE_COLORS: readonly number[] = [
  0x3b82f6, // Blau
  0xa855f7, // Violett
  0xec4899, // Pink
  0xef4444, // Rot
  0xf97316, // Orange
  0xfacc15, // Gelb
  0x22c55e, // Grün
  0x06b6d4, // Cyan
];

function lsGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* privater Modus o. ä. – ignorieren */ }
}

function sanitizeName(raw: string): string {
  const s = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  return s.length > 0 ? s : DEFAULT_NAME;
}

type Screen = 'none' | 'start' | 'gameover';

export class Menu implements IMenu {
  // Start
  private readonly startEl: HTMLDivElement;
  private readonly nameInput: HTMLInputElement;
  private readonly swatchEls: HTMLButtonElement[] = [];
  private readonly bestEl: HTMLDivElement;
  private readonly bestValue: HTMLElement;
  private selectedColor = DEFAULT_COLOR;
  private onStart: ((name: string, color: number) => void) | null = null;

  // Game Over
  private readonly overEl: HTMLDivElement;
  private readonly headlineEl: HTMLHeadingElement;
  private readonly rankEl: HTMLDivElement;
  private readonly scoreEl: HTMLDivElement;
  private readonly scoreValue: HTMLSpanElement;
  private readonly recordBadge: HTMLSpanElement;
  private readonly overBest: HTMLDivElement;
  private readonly overBestValue: HTMLElement;
  private readonly overLeaderboard: LeaderboardView;
  private onRestart: (() => void) | null = null;

  private screen: Screen = 'none';
  private shownAt = 0;

  constructor(root: HTMLElement) {
    // ---------- Startbildschirm ----------
    this.startEl = document.createElement('div');
    this.startEl.className = 'overlay';
    const card = document.createElement('div');
    card.className = 'card glass interactive';

    const title = document.createElement('h1');
    title.className = 'title';
    title.textContent = 'HOLE.IO';
    const subtitle = document.createElement('div');
    subtitle.className = 'subtitle';
    subtitle.textContent = 'Three.js Edition';

    const nameField = document.createElement('label');
    nameField.className = 'field';
    const nameLabel = document.createElement('span');
    nameLabel.className = 'label';
    nameLabel.textContent = 'Dein Name';
    this.nameInput = document.createElement('input');
    this.nameInput.className = 'input';
    this.nameInput.type = 'text';
    this.nameInput.maxLength = MAX_NAME;
    this.nameInput.placeholder = DEFAULT_NAME;
    this.nameInput.autocomplete = 'off';
    this.nameInput.spellcheck = false;
    this.nameInput.setAttribute('enterkeyhint', 'go');
    this.nameInput.value = lsGet(LS_NAME) ?? DEFAULT_NAME;
    this.nameInput.addEventListener('input', () => lsSet(LS_NAME, sanitizeName(this.nameInput.value)));
    nameField.append(nameLabel, this.nameInput);

    const colorField = document.createElement('div');
    colorField.className = 'field';
    const colorLabel = document.createElement('span');
    colorLabel.className = 'label';
    colorLabel.textContent = 'Deine Farbe';
    const swatches = document.createElement('div');
    swatches.className = 'swatches';
    const storedColor = Number.parseInt(lsGet(LS_COLOR) ?? '', 10);
    if (HOLE_COLORS.includes(storedColor)) this.selectedColor = storedColor;
    for (const c of HOLE_COLORS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      const css = '#' + c.toString(16).padStart(6, '0');
      b.style.background = css;
      b.style.setProperty('--swatch-color', css);
      b.setAttribute('aria-label', 'Farbe ' + css);
      b.addEventListener('click', () => this.selectColor(c));
      swatches.appendChild(b);
      this.swatchEls.push(b);
    }
    colorField.append(colorLabel, swatches);

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'btn';
    playBtn.textContent = 'Spielen';
    playBtn.addEventListener('click', () => this.start());

    const rules = document.createElement('p');
    rules.className = 'rules';
    rules.textContent = 'Verschlucke alles, was kleiner ist als du. Werde in 2 Minuten das größte Loch der Stadt.';

    this.bestEl = document.createElement('div');
    this.bestEl.className = 'best';
    this.bestEl.append('Bester Score: ');
    this.bestValue = document.createElement('strong');
    this.bestEl.appendChild(this.bestValue);

    card.append(title, subtitle, nameField, colorField, playBtn, rules, this.bestEl);
    this.startEl.appendChild(card);

    // ---------- Game Over ----------
    this.overEl = document.createElement('div');
    this.overEl.className = 'overlay';
    const overCard = document.createElement('div');
    overCard.className = 'card glass interactive';

    this.headlineEl = document.createElement('h2');
    this.headlineEl.className = 'headline';
    this.rankEl = document.createElement('div');
    this.rankEl.className = 'rank-line';

    this.scoreEl = document.createElement('div');
    this.scoreEl.className = 'final-score';
    const scoreCaption = document.createElement('small');
    scoreCaption.textContent = 'Punkte';
    this.scoreValue = document.createElement('span');
    this.scoreEl.append(scoreCaption, this.scoreValue);

    this.recordBadge = document.createElement('span');
    this.recordBadge.className = 'badge';
    this.recordBadge.textContent = 'Neuer Rekord!';
    this.recordBadge.hidden = true;

    this.overBest = document.createElement('div');
    this.overBest.className = 'best';
    this.overBest.append('Bester Score: ');
    this.overBestValue = document.createElement('strong');
    this.overBest.appendChild(this.overBestValue);

    const divider = document.createElement('div');
    divider.className = 'divider';

    this.overLeaderboard = new LeaderboardView(8);

    const againBtn = document.createElement('button');
    againBtn.type = 'button';
    againBtn.className = 'btn';
    againBtn.textContent = 'Nochmal';
    againBtn.addEventListener('click', () => this.restart());

    const hint = document.createElement('div');
    hint.className = 'best';
    hint.textContent = 'Enter oder Leertaste zum Neustart';

    overCard.append(this.headlineEl, this.rankEl, this.scoreEl, this.recordBadge, this.overBest, divider, this.overLeaderboard.el, againBtn, hint);
    this.overEl.appendChild(overCard);

    root.append(this.startEl, this.overEl);

    window.addEventListener('keydown', this.onKey);
    this.selectColor(this.selectedColor);
  }

  // ---------- IMenu ----------

  showStart(onStart: (playerName: string, colorHex: number) => void): void {
    this.onStart = onStart;
    this.overEl.classList.remove('visible');
    this.nameInput.value = lsGet(LS_NAME) ?? this.nameInput.value ?? DEFAULT_NAME;
    this.refreshBest(this.bestValue, this.bestEl);
    this.startEl.classList.add('visible');
    this.screen = 'start';
    this.shownAt = performance.now();
    // Fokus erst nach der Einblendung, damit die Tastatur auf Mobilgeräten nicht sofort aufspringt
    if (!isTouchDevice()) setTimeout(() => this.nameInput.focus({ preventScroll: true }), 250);
  }

  showGameOver(
    result: {
      rank: number;
      total: number;
      score: number;
      leaderboard: readonly HoleState[];
      playerId: number;
      eaten?: boolean;
    },
    onRestart: () => void,
  ): void {
    this.onRestart = onRestart;
    this.startEl.classList.remove('visible');

    const { rank, total, score } = result;
    let headline: string;
    if (result.eaten) headline = 'Verschluckt!';
    else if (rank === 1) headline = 'SIEG!';
    else if (rank <= 3) headline = 'Fast geschafft!';
    else headline = 'Zeit abgelaufen';
    this.headlineEl.textContent = headline;
    this.headlineEl.classList.toggle('lose', rank > 3 || !!result.eaten);
    this.rankEl.textContent = `Platz ${rank} von ${total}`;
    this.scoreValue.textContent = formatScore(score);

    // Rekord verwalten
    const prevBest = this.readBest();
    const isRecord = score > 0 && score > prevBest;
    if (isRecord) lsSet(LS_BEST, String(Math.round(score)));
    this.recordBadge.hidden = !isRecord;
    this.refreshBest(this.overBestValue, this.overBest);

    this.overLeaderboard.update(result.leaderboard, result.playerId);

    this.overEl.classList.add('visible');
    this.screen = 'gameover';
    this.shownAt = performance.now();
  }

  hide(): void {
    this.startEl.classList.remove('visible');
    this.overEl.classList.remove('visible');
    this.nameInput.blur();
    this.screen = 'none';
  }

  // ---------- Extras ----------

  /** Aktuell gewählte Farbe (z. B. für Vorschau-Rendering im Hintergrund). */
  get color(): number {
    return this.selectedColor;
  }

  /** Aktuell eingegebener, bereinigter Name. */
  get playerName(): string {
    return sanitizeName(this.nameInput.value);
  }

  /** Gespeicherter Rekord (0, wenn keiner vorhanden). */
  readBest(): number {
    const v = Number.parseInt(lsGet(LS_BEST) ?? '', 10);
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  /** Listener entfernen (falls das Menü jemals entsorgt wird). */
  dispose(): void {
    window.removeEventListener('keydown', this.onKey);
    this.startEl.remove();
    this.overEl.remove();
  }

  // ---------- intern ----------

  private selectColor(c: number): void {
    this.selectedColor = c;
    lsSet(LS_COLOR, String(c));
    for (let i = 0; i < HOLE_COLORS.length; i++) {
      this.swatchEls[i].classList.toggle('selected', HOLE_COLORS[i] === c);
    }
  }

  private refreshBest(valueEl: HTMLElement, wrap: HTMLElement): void {
    const best = this.readBest();
    wrap.hidden = best <= 0;
    valueEl.textContent = formatScore(best);
  }

  private start(): void {
    if (this.screen !== 'start' || !this.onStart) return;
    const name = sanitizeName(this.nameInput.value);
    this.nameInput.value = name;
    lsSet(LS_NAME, name);
    const cb = this.onStart;
    this.hide();
    cb(name, this.selectedColor);
  }

  private restart(): void {
    if (this.screen !== 'gameover' || !this.onRestart) return;
    const cb = this.onRestart;
    this.hide();
    cb();
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (this.screen === 'none') return;
    // Kurze Sperre nach dem Einblenden, damit gehaltene Tasten nicht sofort weiterklicken
    if (performance.now() - this.shownAt < 400) return;
    if (this.screen === 'start') {
      if (e.key === 'Enter') { e.preventDefault(); this.start(); }
    } else if (this.screen === 'gameover') {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.restart(); }
    }
  };
}

function isTouchDevice(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
}
