/**
 * Menu – start screen (name, color, map, play) and game-over screen (rank, score, record, leaderboard).
 * Persisted via localStorage: holeio.name, holeio.color, holeio.map, holeio.best
 */
import type { IMenu } from '../core/contracts';
import type { HoleState } from '../core/types';
import { MAPS, DEFAULT_MAP_ID, isMapId, type MapId } from '../world/maps';
import { LeaderboardView, formatScore } from './leaderboard';

const LS_NAME = 'holeio.name';
const LS_COLOR = 'holeio.color';
const LS_MAP = 'holeio.map';
const LS_BEST = 'holeio.best';

const DEFAULT_NAME = 'You';
const MAX_NAME = 12;
const DEFAULT_COLOR = 0x3b82f6;

/** Selection of hole colors (vivid, easy to tell apart on dark ground) */
export const HOLE_COLORS: readonly number[] = [
  0x3b82f6, // Blue
  0xa855f7, // Purple
  0xec4899, // Pink
  0xef4444, // Red
  0xf97316, // Orange
  0xfacc15, // Yellow
  0x22c55e, // Green
  0x06b6d4, // Cyan
];

function lsGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* private mode or similar – ignore */ }
}

function hexCss(c: number): string {
  return '#' + c.toString(16).padStart(6, '0');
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
  private readonly mapEls: HTMLButtonElement[] = [];
  private selectedMapId: MapId = DEFAULT_MAP_ID;
  private onStart: ((name: string, color: number, mapId: MapId) => void) | null = null;
  private onMapChangeCb: ((mapId: MapId) => void) | null = null;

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
    // ---------- Start screen ----------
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
    nameLabel.textContent = 'Your name';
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
    colorLabel.textContent = 'Your color';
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
      b.setAttribute('aria-label', 'Color ' + css);
      b.addEventListener('click', () => this.selectColor(c));
      swatches.appendChild(b);
      this.swatchEls.push(b);
    }
    colorField.append(colorLabel, swatches);

    // Map picker: one card per theme, side by side
    const mapField = document.createElement('div');
    mapField.className = 'field';
    const mapLabel = document.createElement('span');
    mapLabel.className = 'label';
    mapLabel.id = 'map-label';
    mapLabel.textContent = 'Map';
    const maps = document.createElement('div');
    maps.className = 'maps';
    maps.setAttribute('role', 'radiogroup');
    maps.setAttribute('aria-labelledby', mapLabel.id);
    const storedMap = lsGet(LS_MAP);
    if (isMapId(storedMap)) this.selectedMapId = storedMap;
    for (const m of MAPS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'map-card';
      b.setAttribute('role', 'radio');
      b.dataset['map'] = m.id;
      b.style.setProperty('--swatch-a', hexCss(m.swatch[0]));
      b.style.setProperty('--swatch-b', hexCss(m.swatch[1]));
      const name = document.createElement('span');
      name.className = 'map-name';
      name.textContent = m.name;
      const tagline = document.createElement('span');
      tagline.className = 'map-tagline';
      tagline.textContent = m.tagline;
      b.append(name, tagline);
      b.addEventListener('click', () => this.selectMap(m.id, true));
      b.addEventListener('keydown', (e) => this.onMapKey(e, m.id));
      maps.appendChild(b);
      this.mapEls.push(b);
    }
    mapField.append(mapLabel, maps);

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'btn';
    playBtn.textContent = 'Play';
    playBtn.addEventListener('click', () => this.start());

    const rules = document.createElement('p');
    rules.className = 'rules';
    rules.textContent = 'Swallow everything smaller than you. Become the biggest hole in the city within 2 minutes.';

    this.bestEl = document.createElement('div');
    this.bestEl.className = 'best';
    this.bestEl.append('Best score: ');
    this.bestValue = document.createElement('strong');
    this.bestEl.appendChild(this.bestValue);

    card.append(title, subtitle, nameField, colorField, mapField, playBtn, rules, this.bestEl);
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
    scoreCaption.textContent = 'Score';
    this.scoreValue = document.createElement('span');
    this.scoreEl.append(scoreCaption, this.scoreValue);

    this.recordBadge = document.createElement('span');
    this.recordBadge.className = 'badge';
    this.recordBadge.textContent = 'New record!';
    this.recordBadge.hidden = true;

    this.overBest = document.createElement('div');
    this.overBest.className = 'best';
    this.overBest.append('Best score: ');
    this.overBestValue = document.createElement('strong');
    this.overBest.appendChild(this.overBestValue);

    const divider = document.createElement('div');
    divider.className = 'divider';

    this.overLeaderboard = new LeaderboardView(8);

    const againBtn = document.createElement('button');
    againBtn.type = 'button';
    againBtn.className = 'btn';
    againBtn.textContent = 'Play again';
    againBtn.addEventListener('click', () => this.restart());

    const hint = document.createElement('div');
    hint.className = 'best';
    hint.textContent = 'Enter or Space to restart';

    overCard.append(this.headlineEl, this.rankEl, this.scoreEl, this.recordBadge, this.overBest, divider, this.overLeaderboard.el, againBtn, hint);
    this.overEl.appendChild(overCard);

    root.append(this.startEl, this.overEl);

    window.addEventListener('keydown', this.onKey);
    this.selectColor(this.selectedColor);
    this.selectMap(this.selectedMapId, false);
  }

  // ---------- IMenu ----------

  showStart(onStart: (playerName: string, colorHex: number, mapId: MapId) => void): void {
    this.onStart = onStart;
    this.overEl.classList.remove('visible');
    this.nameInput.value = lsGet(LS_NAME) ?? this.nameInput.value ?? DEFAULT_NAME;
    this.refreshBest(this.bestValue, this.bestEl);
    this.startEl.classList.add('visible');
    this.screen = 'start';
    this.shownAt = performance.now();
    // Focus only after the fade-in so the keyboard doesn't pop up immediately on mobile devices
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
    if (result.eaten) headline = 'Swallowed!';
    else if (rank === 1) headline = 'VICTORY!';
    else if (rank <= 3) headline = 'So close!';
    else headline = "Time's up";
    this.headlineEl.textContent = headline;
    this.headlineEl.classList.toggle('lose', rank > 3 || !!result.eaten);
    this.rankEl.textContent = `Rank ${rank} of ${total}`;
    this.scoreValue.textContent = formatScore(score);

    // Track the record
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

  onMapChange(cb: (mapId: MapId) => void): void {
    this.onMapChangeCb = cb;
  }

  get selectedMap(): MapId {
    return this.selectedMapId;
  }

  hide(): void {
    this.startEl.classList.remove('visible');
    this.overEl.classList.remove('visible');
    this.nameInput.blur();
    this.screen = 'none';
  }

  // ---------- Extras ----------

  /** Currently selected color (e.g. for preview rendering in the background). */
  get color(): number {
    return this.selectedColor;
  }

  /** Currently entered, sanitized name. */
  get playerName(): string {
    return sanitizeName(this.nameInput.value);
  }

  /** Stored record (0 if none exists). */
  readBest(): number {
    const v = Number.parseInt(lsGet(LS_BEST) ?? '', 10);
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  /** Remove listeners (in case the menu is ever disposed). */
  dispose(): void {
    window.removeEventListener('keydown', this.onKey);
    this.startEl.remove();
    this.overEl.remove();
  }

  // ---------- internal ----------

  private selectColor(c: number): void {
    this.selectedColor = c;
    lsSet(LS_COLOR, String(c));
    for (let i = 0; i < HOLE_COLORS.length; i++) {
      this.swatchEls[i].classList.toggle('selected', HOLE_COLORS[i] === c);
    }
  }

  private selectMap(id: MapId, notify: boolean): void {
    const changed = id !== this.selectedMapId;
    this.selectedMapId = id;
    lsSet(LS_MAP, id);
    for (const el of this.mapEls) {
      const active = el.dataset['map'] === id;
      el.classList.toggle('selected', active);
      el.setAttribute('aria-checked', active ? 'true' : 'false');
      el.tabIndex = active ? 0 : -1;
    }
    if (notify && changed) this.onMapChangeCb?.(id);
  }

  /** Radio-group keyboard handling: arrows move the selection, Space/Enter confirm */
  private onMapKey(e: KeyboardEvent, id: MapId): void {
    const idx = MAPS.findIndex((m) => m.id === id);
    let next = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % MAPS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + MAPS.length) % MAPS.length;
    else if (e.key === ' ') {
      e.preventDefault();
      this.selectMap(id, true);
      return;
    }
    if (next < 0) return;
    e.preventDefault();
    const target = MAPS[next];
    this.selectMap(target.id, true);
    this.mapEls[next]?.focus();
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
    cb(name, this.selectedColor, this.selectedMapId);
  }

  private restart(): void {
    if (this.screen !== 'gameover' || !this.onRestart) return;
    const cb = this.onRestart;
    this.hide();
    cb();
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (this.screen === 'none') return;
    // Brief lockout after fade-in so held keys don't immediately click through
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
