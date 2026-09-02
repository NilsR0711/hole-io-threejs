/** Bootstrap: Canvas & UI-Root greifen, WebGL2 prüfen, Spiel starten. */
import { Game } from './core/Game';

function showFallback(root: HTMLElement, message: string): void {
  const box = document.createElement('div');
  box.className = 'fallback';
  box.style.cssText =
    'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;' +
    'padding:24px;text-align:center;color:#e8ecf5;background:#0b0f1a;font:16px/1.5 system-ui,sans-serif;';
  box.textContent = message;
  root.appendChild(box);
}

function boot(): void {
  const canvas = document.getElementById('game');
  const root = document.getElementById('ui-root');
  if (!(canvas instanceof HTMLCanvasElement) || !(root instanceof HTMLElement)) {
    throw new Error('index.html: #game (canvas) oder #ui-root fehlt.');
  }

  const probe = document.createElement('canvas');
  if (!probe.getContext('webgl2')) {
    showFallback(
      root,
      'Dein Browser unterstützt kein WebGL 2. Bitte aktualisiere deinen Browser ' +
        'oder aktiviere die Hardware-Beschleunigung, um HOLE.IO zu spielen.',
    );
    return;
  }

  try {
    const game = new Game(canvas, root);
    if (import.meta.env.DEV) (window as unknown as { __game: Game }).__game = game;
    game.start();
  } catch (err) {
    console.error(err);
    showFallback(root, 'Das Spiel konnte nicht gestartet werden. Bitte lade die Seite neu.');
  }
}

boot();
