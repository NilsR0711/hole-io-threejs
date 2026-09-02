/**
 * Eingabe: Tastatur (WASD / Pfeile), Maus (linke Taste gedrückt → Richtung zur Bildschirmmitte)
 * und Touch (virtueller Joystick). Liefert einen normalisierten Bewegungsvektor in der XZ-Ebene.
 * Konvention: x = Welt-X (rechts), z = Welt-Z (unten auf dem Bildschirm, Kamera blickt nach -Z).
 */
import type { IInput } from './contracts';

/** Tastencode → (x, z) */
const KEY_MAP: Readonly<Record<string, readonly [number, number]>> = {
  KeyW: [0, -1],
  ArrowUp: [0, -1],
  KeyS: [0, 1],
  ArrowDown: [0, 1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

/** Maus: Totzone und Radius für volle Auslenkung (Pixel) */
const MOUSE_DEAD_ZONE = 8;
const MOUSE_FULL_RADIUS = 120;
/** Touch-Joystick: maximale Knopf-Auslenkung und Totzone (Pixel) */
const JOY_RADIUS = 50;
const JOY_DEAD_ZONE = 4;

/** Selektor für UI-Elemente, deren Eingaben nicht als Spielsteuerung gelten */
const UI_SELECTOR = 'button, input, select, textarea, label, a, .menu';

export class Input implements IInput {
  readonly move = { x: 0, z: 0 };

  private readonly keys = new Set<string>();

  private pointerDown = false;
  private readonly pointer = { x: 0, y: 0 };
  private readonly centre = { x: 0, y: 0 };

  private touchId: number | null = null;
  private readonly touchOrigin = { x: 0, y: 0 };
  private readonly touchVec = { x: 0, z: 0 };

  private readonly joyBase: HTMLDivElement;
  private readonly joyKnob: HTMLDivElement;

  private readonly disposers: Array<() => void> = [];

  constructor(private readonly canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    // Virtueller Joystick (CSS-Klassen kommen aus ui.css, Positionierung inline)
    this.joyBase = document.createElement('div');
    this.joyBase.className = 'joystick-base';
    this.joyBase.style.position = 'fixed';
    this.joyBase.style.pointerEvents = 'none';
    this.joyBase.style.display = 'none';
    this.joyBase.style.transform = 'translate(-50%, -50%)';
    this.joyBase.style.zIndex = '20';

    this.joyKnob = document.createElement('div');
    this.joyKnob.className = 'joystick-knob';
    this.joyKnob.style.position = 'absolute';
    this.joyKnob.style.left = '50%';
    this.joyKnob.style.top = '50%';
    this.joyKnob.style.transform = 'translate(-50%, -50%)';

    this.joyBase.appendChild(this.joyKnob);
    uiRoot.appendChild(this.joyBase);

    this.listen(window, 'keydown', this.onKeyDown);
    this.listen(window, 'keyup', this.onKeyUp);
    this.listen(window, 'blur', this.onBlur);

    this.listen(canvas, 'pointerdown', this.onPointerDown);
    this.listen(window, 'pointermove', this.onPointerMove);
    this.listen(window, 'pointerup', this.onPointerUp);
    this.listen(window, 'pointercancel', this.onPointerUp);
    this.listen(canvas, 'contextmenu', this.onContextMenu);

    this.listen(window, 'touchstart', this.onTouchStart, { passive: false });
    this.listen(window, 'touchmove', this.onTouchMove, { passive: false });
    this.listen(window, 'touchend', this.onTouchEnd, { passive: false });
    this.listen(window, 'touchcancel', this.onTouchEnd, { passive: false });
  }

  /** true, sobald irgendeine Eingabe eine Bewegung erzeugt */
  get active(): boolean {
    return this.move.x !== 0 || this.move.z !== 0;
  }

  dispose(): void {
    for (const off of this.disposers) off();
    this.disposers.length = 0;
    this.joyBase.remove();
    this.keys.clear();
    this.pointerDown = false;
    this.touchId = null;
    this.move.x = 0;
    this.move.z = 0;
  }

  // ---------------------------------------------------------------- Helfer

  private listen<K extends keyof WindowEventMap>(
    target: Window,
    type: K,
    handler: (e: WindowEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void;
  private listen<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    handler: (e: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ): void;
  private listen(
    target: Window | HTMLElement,
    type: string,
    handler: (e: Event) => void,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, handler as EventListener, options);
    this.disposers.push(() => target.removeEventListener(type, handler as EventListener, options));
  }

  private static isUiTarget(e: Event): boolean {
    const el = e.target;
    return el instanceof Element && el.closest(UI_SELECTOR) !== null;
  }

  private updateCentre(): void {
    const r = this.canvas.getBoundingClientRect();
    this.centre.x = r.left + r.width * 0.5;
    this.centre.y = r.top + r.height * 0.5;
  }

  /** Priorität: Touch > Maus > Tastatur */
  private recompute(): void {
    if (this.touchId !== null) {
      this.move.x = this.touchVec.x;
      this.move.z = this.touchVec.z;
      return;
    }
    if (this.pointerDown) {
      const dx = this.pointer.x - this.centre.x;
      const dy = this.pointer.y - this.centre.y;
      const len = Math.hypot(dx, dy);
      if (len < MOUSE_DEAD_ZONE) {
        this.move.x = 0;
        this.move.z = 0;
      } else {
        const mag = Math.min(1, (len - MOUSE_DEAD_ZONE) / (MOUSE_FULL_RADIUS - MOUSE_DEAD_ZONE));
        this.move.x = (dx / len) * mag;
        this.move.z = (dy / len) * mag;
      }
      return;
    }
    let x = 0;
    let z = 0;
    for (const code of this.keys) {
      const v = KEY_MAP[code];
      if (v) {
        x += v[0];
        z += v[1];
      }
    }
    const len = Math.hypot(x, z);
    if (len > 1) {
      x /= len;
      z /= len;
    }
    this.move.x = x;
    this.move.z = z;
  }

  // ------------------------------------------------------------- Tastatur

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!(e.code in KEY_MAP)) return;
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
    e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    this.recompute();
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (!this.keys.delete(e.code)) return;
    this.recompute();
  };

  private readonly onBlur = (): void => {
    this.keys.clear();
    this.pointerDown = false;
    this.recompute();
  };

  // ----------------------------------------------------------------- Maus

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    if (Input.isUiTarget(e)) return;
    this.updateCentre();
    this.pointer.x = e.clientX;
    this.pointer.y = e.clientY;
    this.pointerDown = true;
    this.recompute();
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch' || !this.pointerDown) return;
    this.pointer.x = e.clientX;
    this.pointer.y = e.clientY;
    this.recompute();
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch' || !this.pointerDown) return;
    if (e.type === 'pointerup' && e.button !== 0) return;
    this.pointerDown = false;
    this.recompute();
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  // ---------------------------------------------------------------- Touch

  private readonly onTouchStart = (e: TouchEvent): void => {
    if (this.touchId !== null) return;
    if (Input.isUiTarget(e)) return;
    const t = e.changedTouches[0];
    if (!t) return;
    e.preventDefault();
    this.touchId = t.identifier;
    this.touchOrigin.x = t.clientX;
    this.touchOrigin.y = t.clientY;
    this.touchVec.x = 0;
    this.touchVec.z = 0;
    this.joyBase.style.left = `${t.clientX}px`;
    this.joyBase.style.top = `${t.clientY}px`;
    this.joyBase.style.display = 'block';
    this.setKnob(0, 0);
    this.recompute();
  };

  private readonly onTouchMove = (e: TouchEvent): void => {
    const t = this.findTouch(e);
    if (!t) return;
    e.preventDefault();
    let dx = t.clientX - this.touchOrigin.x;
    let dy = t.clientY - this.touchOrigin.y;
    const len = Math.hypot(dx, dy);
    if (len > JOY_RADIUS) {
      dx = (dx / len) * JOY_RADIUS;
      dy = (dy / len) * JOY_RADIUS;
    }
    this.setKnob(dx, dy);
    if (len < JOY_DEAD_ZONE) {
      this.touchVec.x = 0;
      this.touchVec.z = 0;
    } else {
      this.touchVec.x = dx / JOY_RADIUS;
      this.touchVec.z = dy / JOY_RADIUS;
    }
    this.recompute();
  };

  private readonly onTouchEnd = (e: TouchEvent): void => {
    const t = this.findTouch(e);
    if (!t) return;
    e.preventDefault();
    this.touchId = null;
    this.touchVec.x = 0;
    this.touchVec.z = 0;
    this.joyBase.style.display = 'none';
    this.recompute();
  };

  private findTouch(e: TouchEvent): Touch | null {
    if (this.touchId === null) return null;
    const list = e.changedTouches;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t && t.identifier === this.touchId) return t;
    }
    return null;
  }

  private setKnob(dx: number, dy: number): void {
    this.joyKnob.style.transform = `translate(-50%, -50%) translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
  }
}
