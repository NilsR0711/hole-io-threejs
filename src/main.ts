/** Bootstrap: grab canvas & UI root, check WebGL2, start the game. */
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
    throw new Error('index.html: #game (canvas) or #ui-root is missing.');
  }

  const probe = document.createElement('canvas');
  if (!probe.getContext('webgl2')) {
    showFallback(
      root,
      'Your browser does not support WebGL 2. Please update your browser ' +
        'or enable hardware acceleration to play HOLE.IO.',
    );
    return;
  }

  try {
    const game = new Game(canvas, root);
    if (import.meta.env.DEV) (window as unknown as { __game: Game }).__game = game;
    game.start();
  } catch (err) {
    console.error(err);
    showFallback(root, 'The game could not be started. Please reload the page.');
  }
}

boot();
