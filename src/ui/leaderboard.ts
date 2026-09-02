/**
 * Gemeinsame Bestenlisten-Ansicht für HUD und Game-Over-Screen.
 * Zeilen werden einmal angelegt und danach nur noch aktualisiert (keine DOM-Allokationen pro Update).
 */
import type { HoleState } from '../core/types';

interface Row {
  el: HTMLDivElement;
  rank: HTMLSpanElement;
  dot: HTMLSpanElement;
  name: HTMLSpanElement;
  score: HTMLSpanElement;
}

export class LeaderboardView {
  readonly el: HTMLDivElement;
  private rows: Row[] = [];
  private sorted: HoleState[] = [];

  /**
   * @param maxRows  Wie viele Top-Plätze gezeigt werden. Liegt der Spieler außerhalb,
   *                 wird er als zusätzliche (maxRows+1)-te Zeile mit echtem Rang angehängt.
   */
  constructor(private readonly maxRows: number) {
    this.el = document.createElement('div');
    this.el.className = 'leaderboard';
    for (let i = 0; i <= maxRows; i++) this.rows.push(this.createRow());
  }

  private createRow(): Row {
    const el = document.createElement('div');
    el.className = 'lb-row';
    const rank = document.createElement('span');
    rank.className = 'lb-rank';
    const dot = document.createElement('span');
    dot.className = 'lb-dot';
    const name = document.createElement('span');
    name.className = 'lb-name';
    const score = document.createElement('span');
    score.className = 'lb-score';
    el.append(rank, dot, name, score);
    el.hidden = true;
    this.el.appendChild(el);
    return { el, rank, dot, name, score };
  }

  update(holes: readonly HoleState[], playerId: number): void {
    const sorted = this.sorted;
    sorted.length = 0;
    for (const h of holes) sorted.push(h);
    // Lebende zuerst, dann nach Punkten absteigend
    sorted.sort((a, b) => {
      if (a.alive !== b.alive) return a.alive ? -1 : 1;
      return b.score - a.score;
    });

    const shown = Math.min(this.maxRows, sorted.length);
    let playerRank = -1;
    for (let i = 0; i < sorted.length; i++) if (sorted[i].id === playerId) { playerRank = i; break; }

    for (let i = 0; i < shown; i++) this.fillRow(this.rows[i], sorted[i], i + 1, playerId, false);

    const extra = this.rows[this.maxRows];
    if (playerRank >= shown) {
      this.fillRow(extra, sorted[playerRank], playerRank + 1, playerId, true);
    } else {
      extra.el.hidden = true;
    }
    for (let i = shown; i < this.maxRows; i++) this.rows[i].el.hidden = true;
  }

  private fillRow(row: Row, hole: HoleState, rank: number, playerId: number, separated: boolean): void {
    row.el.hidden = false;
    const isMe = hole.id === playerId;
    row.el.className = 'lb-row' + (isMe ? ' me' : '') + (separated ? ' sep' : '') + (hole.alive ? '' : ' dead');
    row.rank.textContent = String(rank);
    const css = '#' + hole.color.getHexString();
    row.dot.style.background = css;
    row.dot.style.color = css;
    row.name.textContent = hole.name;
    row.score.textContent = formatScore(hole.score);
  }
}

/** Punktzahl mit Tausender-Trennung (deutsch) */
export function formatScore(n: number): string {
  return Math.round(n).toLocaleString('de-DE');
}
