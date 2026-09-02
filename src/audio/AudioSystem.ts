/**
 * AudioSystem – komplett prozedurale WebAudio-Klänge, keine Dateien.
 * Graph: Quellen → (musicGain) → compressor → master → destination
 */
import type { IAudioSystem } from '../core/contracts';

const LS_MUTED = 'holeio.muted';

/** Höchstens so viele Schluck-Sounds pro Sekunde (weitere werden verworfen) */
const MAX_SWALLOWS_PER_SECOND = 25;
const MIN_SWALLOW_INTERVAL = 1 / MAX_SWALLOWS_PER_SECOND;

/** Musik: 100 BPM, 4 Akkorde à 2 Takte */
const BPM = 100;
const BEAT = 60 / BPM;
/** Akkordwechsel alle zwei 4/4-Takte */
const CHORD_BARS = 2;
const MUSIC_LEVEL = 0.125; // ≈ -18 dB
/** Akkordfolge (Frequenzen in Hz): Am – F – C – G, tief gelegt */
const CHORDS: readonly (readonly number[])[] = [
  [110.0, 130.81, 164.81, 220.0],   // A2 C3 E3 A3
  [87.31, 130.81, 174.61, 220.0],   // F2 C3 F3 A3
  [98.0, 130.81, 164.81, 196.0],    // G2 C3 E3 G3  (C/G)
  [98.0, 123.47, 146.83, 196.0],    // G2 B2 D3 G3
];

interface MusicGraph {
  gain: GainNode;
  filter: BiquadFilterNode;
  lfo: OscillatorNode;
  lfoGain: GainNode;
  oscs: OscillatorNode[];
  scheduler: number;
  nextBeat: number;
  beatIndex: number;
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

export class AudioSystem implements IAudioSystem {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private music: MusicGraph | null = null;
  private musicWanted = false;
  private _muted = false;
  private lastSwallowAt = -1;

  constructor() {
    try {
      this._muted = localStorage.getItem(LS_MUTED) === '1';
    } catch {
      this._muted = false;
    }
  }

  get muted(): boolean {
    return this._muted;
  }

  // ---------- Lebenszyklus ----------

  /** Nach der ersten User-Geste aufrufen. Idempotent. */
  unlock(): void {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = new Ctor({ latencyHint: 'interactive' });
      this.ctx = ctx;

      this.master = ctx.createGain();
      this.master.gain.value = this._muted ? 0 : 1;
      this.master.connect(ctx.destination);

      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 6;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.18;
      this.compressor.connect(this.master);

      // 1 s weißes Rauschen für Bursts
      const len = ctx.sampleRate;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;

      if (this.musicWanted) this.startMusic();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  /** Alles stoppen und den Kontext freigeben. */
  dispose(): void {
    this.stopMusic(true);
    if (this.ctx) void this.ctx.close();
    this.ctx = null;
    this.master = null;
    this.compressor = null;
    this.noiseBuffer = null;
  }

  // ---------- Effekte ----------

  playSwallow(mass: number): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastSwallowAt < MIN_SWALLOW_INTERVAL) return; // Rate-Limit
    this.lastSwallowAt = now;

    // t: 0 = winzig … 1 = riesig (logarithmisch über die Masse)
    const t = Math.min(1, Math.max(0, Math.log10(Math.max(1, mass)) / 3));
    const detune = rand(0.92, 1.08);
    const vol = (0.18 + 0.32 * t) * detune;

    // Blip / Gulp – Tonhöhe fällt schnell ab
    const startF = (1150 - 1000 * t) * detune;
    const endF = startF * (0.45 - 0.15 * t);
    const dur = 0.09 + 0.16 * t;
    const osc = ctx.createOscillator();
    osc.type = t < 0.5 ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(startF, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, endF), now + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(vol, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.03);
    osc.connect(g).connect(this.bus());
    osc.start(now);
    osc.stop(now + dur + 0.05);

    // Ab mittlerer Masse: Thump mit Sub und Rausch-Burst
    if (t > 0.35) {
      const w = (t - 0.35) / 0.65;
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(70 * detune, now);
      sub.frequency.exponentialRampToValueAtTime(34, now + 0.35);
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0.0001, now);
      sg.gain.exponentialRampToValueAtTime(0.5 * w, now + 0.012);
      sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);
      sub.connect(sg).connect(this.bus());
      sub.start(now);
      sub.stop(now + 0.45);

      this.noiseBurst(now, 0.12 + 0.2 * w, 0.22 * w, 900 - 500 * w, 'lowpass');
    }
  }

  playGrow(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    this.tone(now, 660, 0.22, 0.16, 'triangle');
    this.tone(now + 0.09, 990, 0.32, 0.16, 'triangle');
    this.tone(now + 0.09, 1980, 0.32, 0.03, 'sine');
  }

  playHoleEaten(isPlayerVictim: boolean): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (isPlayerVictim) {
      // Dramatischer Abwärts-Sweep
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(620, now);
      osc.frequency.exponentialRampToValueAtTime(60, now + 0.9);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 6;
      lp.frequency.setValueAtTime(2400, now);
      lp.frequency.exponentialRampToValueAtTime(120, now + 0.9);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.35, now + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 1.0);
      osc.connect(lp).connect(g).connect(this.bus());
      osc.start(now);
      osc.stop(now + 1.05);
      this.noiseBurst(now + 0.05, 0.5, 0.18, 500, 'lowpass');
      this.tone(now, 45, 0.9, 0.4, 'sine');
    } else {
      // Triumphaler Dur-Akkord
      const notes = [261.63, 329.63, 392.0, 523.25, 659.25];
      notes.forEach((f, i) => {
        this.tone(now + i * 0.03, f, 0.9, 0.14, 'triangle');
        this.tone(now + i * 0.03, f * 2, 0.6, 0.03, 'sine');
      });
      this.noiseBurst(now, 0.3, 0.08, 2500, 'highpass');
      this.tone(now, 65.4, 0.7, 0.3, 'sine');
    }
  }

  playTick(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1900, now);
    osc.frequency.exponentialRampToValueAtTime(1200, now + 0.04);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.12, now + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 800;
    osc.connect(hp).connect(g).connect(this.bus());
    osc.start(now);
    osc.stop(now + 0.06);
  }

  playGameOver(win: boolean): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (win) {
      // Fanfare: C E G C' – dann Schluss-Akkord
      const arp = [523.25, 659.25, 783.99, 1046.5];
      arp.forEach((f, i) => {
        this.tone(now + i * 0.13, f, 0.28, 0.16, 'square', 0.25);
        this.tone(now + i * 0.13, f / 2, 0.28, 0.1, 'triangle');
      });
      const chordT = now + 0.13 * arp.length + 0.05;
      [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
        this.tone(chordT, f, 1.6, 0.14 - i * 0.015, 'triangle');
      });
      this.tone(chordT, 130.81, 1.6, 0.3, 'sine');
      this.noiseBurst(chordT, 0.6, 0.1, 3000, 'highpass');
    } else {
      // Sanfte Moll-Auflösung: E4 → C4 → A3, dann Am-Akkord
      const seq = [329.63, 261.63, 220.0];
      seq.forEach((f, i) => this.tone(now + i * 0.28, f, 0.4, 0.12, 'triangle'));
      const chordT = now + 0.28 * seq.length;
      [110.0, 220.0, 261.63, 329.63].forEach((f) => this.tone(chordT, f, 2.0, 0.1, 'triangle', 0.4));
    }
  }

  // ---------- Musik ----------

  setMusic(on: boolean): void {
    this.musicWanted = on;
    if (!this.ctx) return; // wird in unlock() nachgeholt
    if (on) this.startMusic();
    else this.stopMusic(false);
  }

  private startMusic(): void {
    const ctx = this.ctx;
    if (!ctx || this.music || !this.compressor) return;
    const now = ctx.currentTime;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(MUSIC_LEVEL, now + 2.0);
    gain.connect(this.compressor);

    // Pad: verstimmte Sägezähne → Tiefpass mit LFO
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 520;
    filter.Q.value = 1.4;
    filter.connect(gain);

    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.09;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 260;
    lfo.connect(lfoGain).connect(filter.frequency);
    lfo.start(now);

    const oscs: OscillatorNode[] = [];
    const chord = CHORDS[0];
    const padGain = ctx.createGain();
    padGain.gain.value = 0.16;
    padGain.connect(filter);
    for (let n = 0; n < chord.length; n++) {
      for (const det of [-7, 0, 7]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = chord[n];
        o.detune.value = det;
        o.connect(padGain);
        o.start(now);
        oscs.push(o);
      }
    }

    this.music = { gain, filter, lfo, lfoGain, oscs, scheduler: 0, nextBeat: now + 0.1, beatIndex: 0 };
    this.music.scheduler = window.setInterval(() => this.scheduleMusic(), 100);
  }

  /** Lookahead-Scheduler: Kick pro Beat, Akkordwechsel alle CHORD_BARS Takte */
  private scheduleMusic(): void {
    const ctx = this.ctx;
    const m = this.music;
    if (!ctx || !m) return;
    const lookahead = ctx.currentTime + 0.25;
    while (m.nextBeat < lookahead) {
      const t = m.nextBeat;
      const beatInBar = m.beatIndex % 4;
      const bar = Math.floor(m.beatIndex / 4);

      if (beatInBar === 0 && bar % CHORD_BARS === 0) {
        const chord = CHORDS[(bar / CHORD_BARS) % CHORDS.length];
        for (let i = 0; i < m.oscs.length; i++) {
          const f = chord[Math.floor(i / 3)];
          m.oscs[i].frequency.setTargetAtTime(f, t, 0.12);
        }
      }

      // Kick auf 1 und 3, leiser Ghost auf 2 und 4
      const strong = beatInBar === 0 || beatInBar === 2;
      this.kick(t, strong ? 0.5 : 0.18, m.gain);
      if (beatInBar === 1 || beatInBar === 3) this.hat(t + BEAT / 2, 0.04, m.gain);

      m.nextBeat += BEAT;
      m.beatIndex++;
    }
  }

  private stopMusic(immediate: boolean): void {
    const ctx = this.ctx;
    const m = this.music;
    if (!ctx || !m) return;
    this.music = null;
    clearInterval(m.scheduler);
    const now = ctx.currentTime;
    const fade = immediate ? 0.05 : 1.2;
    m.gain.gain.cancelScheduledValues(now);
    m.gain.gain.setValueAtTime(Math.max(0.0001, m.gain.gain.value), now);
    m.gain.gain.exponentialRampToValueAtTime(0.0001, now + fade);
    const stopAt = now + fade + 0.05;
    for (const o of m.oscs) o.stop(stopAt);
    m.lfo.stop(stopAt);
    setTimeout(() => {
      m.gain.disconnect();
      m.filter.disconnect();
      m.lfoGain.disconnect();
    }, (fade + 0.2) * 1000);
  }

  private kick(t: number, vol: number, out: AudioNode): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.22);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 0.32);
  }

  private hat(t: number, vol: number, out: AudioNode): void {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    src.connect(hp).connect(g).connect(out);
    src.start(t, Math.random() * 0.5, 0.06);
  }

  // ---------- Mute ----------

  setMuted(muted: boolean): void {
    this._muted = muted;
    try { localStorage.setItem(LS_MUTED, muted ? '1' : '0'); } catch { /* ignorieren */ }
    if (!this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setValueAtTime(this.master.gain.value, now);
    this.master.gain.linearRampToValueAtTime(muted ? 0 : 1, now + 0.05);
  }

  /** Bequemer Umschalter; gibt den neuen Zustand zurück. */
  toggleMuted(): boolean {
    this.setMuted(!this._muted);
    return this._muted;
  }

  // ---------- Helfer ----------

  /** Kontext, wenn spielbereit (sonst null → Sound wird stumm übersprungen) */
  private ready(): AudioContext | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    if (ctx.state === 'suspended') void ctx.resume();
    if (this._muted) return null; // spart CPU: gar nicht erst Nodes anlegen
    return ctx;
  }

  private bus(): AudioNode {
    // ready() garantiert, dass compressor existiert
    return this.compressor as AudioNode;
  }

  /** Einfacher Ton mit Attack/Release-Hüllkurve */
  private tone(t: number, freq: number, dur: number, vol: number, type: OscillatorType, attack = 0.01): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.bus());
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  /** Gefilterter Rausch-Burst */
  private noiseBurst(t: number, dur: number, vol: number, cutoff: number, type: BiquadFilterType): void {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(cutoff, t);
    if (type === 'lowpass') f.frequency.exponentialRampToValueAtTime(Math.max(40, cutoff * 0.2), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.bus());
    src.start(t, Math.random() * 0.4, dur + 0.05);
  }
}
