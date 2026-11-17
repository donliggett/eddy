// The engine: a transport, a mixer and a scheduler.
//
// The server says where the mood should be. The engine gets it there on musical
// boundaries:
//
//   mood controls   start moving on the next bar line and arrive on a bar line (Glide)
//   notes           are written one bar at a time, at the bar line, from the mood as it
//                   stands then, so nothing changes mid-bar
//   palette/source  swap on a phrase line, with a two-bar crossfade
//   duck and stop   are the exceptions: they act at once, on the output level only
//
// Timing follows the usual Web Audio pattern: a timer ticks often (from a Worker, so a
// background tab keeps time) and schedules everything in the next third of a second
// against the audio clock.
//
// Signal path:
//   source.dry ─┐
//   source.wet ─┼─► mix ─► grit ─► tilt ─► carve ─► master ─► breath ─► duck ─► fade ─► comp ─► out
//        └─► reverb/delay ─┘ (dirt) (brightness) (speech) (volume)
//
// Grit sits before brightness on purpose: clipping adds highs, and the brightness
// control should still be able to take them away. Dark and dirty is grit up, brightness
// down.

import { CONTROLS, applyOffsets, moodDistance } from '../shared/controls.js';
import { Glide, boundary } from '../shared/glide.js';
import { playGesture } from './gestures.js';
import { BedSource, ScoreSource, SilentSource, SynthSource } from './sources.js';
import { createVoices, driveCurve, impulseResponse } from './voices.js';

const AHEAD = 0.35;          // seconds scheduled ahead of the audio clock
const TICK_MS = 50;
export const PHRASE = 4;     // bars: where modes and sources swap
const CROSSFADE_BARS = 2;
const MAX_TEMPO_STEP = 2.5;  // BPM per bar

const DRIFTING = ['density', 'brightness', 'space', 'melody'];

// Grit, from 0 to 1. The gain into the clipper rises exponentially between these two
// values, so the lower half of the fader is warmth and bite and only the top is ruin.
const GRIT_DRIVE = [0.5, 5];

/**
 * Gains for the grit stage: [clean, drive, dirty]. Clean and dirty cross over linearly
 * (they are the same signal, so their amplitudes add), and the dirty side is turned down
 * as the drive goes up. The numbers were set by measuring the output, so that grit
 * changes the texture more than the loudness. Clipping also flattens dynamics, so a very
 * quiet mode does get louder at high grit; that is what a clipper is.
 */
export function gritGains(grit) {
  const g = Math.min(1, Math.max(0, grit || 0));
  const blend = g === 0 ? 0 : g ** 0.7;
  return [1 - blend, GRIT_DRIVE[0] * (GRIT_DRIVE[1] / GRIT_DRIVE[0]) ** g, blend / (1.5 + 3 * g)];
}

export class Engine {
  /**
   * @param {{ fetchJson: (url) => Promise<any>, postJson: (url, body) => Promise<any>, onError?: (message) => void }} host
   */
  constructor(host) {
    this.fetchJson = host.fetchJson;
    this.postJson = host.postJson;
    this.onError = host.onError || (() => {});
    this.ctx = null;
    this.started = false;
    this.halted = false;
    this.desk = null;
    this.rev = -1;
    this.behavior = {};
    this.sources = [];
    this.active = null;
    this.pending = null;
    this.bars = [];
    this.barIndex = 0;
    this.nextBarTime = 0;
    this.tempo = null;
    this.glide = null;
    this.sounding = null;
    this.landings = [];        // recent changes: { kind, requested, start, end }
    this.seed = (Date.now() % 100000) + 1;
    this.audioCache = new Map();
  }

  // ---- setting up ----------------------------------------------------------------------

  /** Build the audio graph and start the clock. Call from a click (browsers require it). */
  async start() {
    if (this.started) {
      if (this.ctx.state === 'suspended' && !this.halted) await this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'playback' });
    this.ctx = ctx;
    this.voices = createVoices(ctx);

    const gain = (value) => {
      const node = ctx.createGain();
      node.gain.value = value;
      return node;
    };
    this.mix = gain(1);
    this.tilt = ctx.createBiquadFilter();
    this.tilt.type = 'lowpass';
    this.tilt.Q.value = 0.5;
    this.tilt.frequency.value = 4000;
    this.carve = ctx.createBiquadFilter();
    this.carve.type = 'peaking';
    this.carve.frequency.value = 2200;
    this.carve.Q.value = 0.9;
    this.carve.gain.value = 0;
    this.master = gain(0);
    this.breath = gain(1);
    this.duck = gain(1);
    this.fade = gain(1);
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -18;
    this.comp.knee.value = 12;
    this.comp.ratio.value = 3;
    this.comp.attack.value = 0.01;
    this.comp.release.value = 0.25;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.85;
    // Grit: the whole mix through a clipper, blended with the clean signal. At zero the
    // clean path is untouched and the clipper is silent. The clipper is not oversampled:
    // that would delay it against the clean path and the two would comb.
    this.gritClean = gain(1);
    this.gritDrive = gain(1);
    this.gritShaper = ctx.createWaveShaper();
    this.gritShaper.curve = driveCurve(2.5);
    this.gritDirty = gain(0);
    this.mix.connect(this.gritClean).connect(this.tilt);
    this.mix.connect(this.gritDrive).connect(this.gritShaper).connect(this.gritDirty).connect(this.tilt);
    this.tilt.connect(this.carve).connect(this.master).connect(this.breath).connect(this.duck)
      .connect(this.fade).connect(this.comp).connect(this.analyser).connect(ctx.destination);

    // Space: a generated room and a quiet tempo-less echo.
    this.reverbSend = gain(0.2);
    this.convolver = ctx.createConvolver();
    this.convolver.buffer = impulseResponse(ctx, 3.4);
    this.reverbSend.connect(this.convolver).connect(this.mix);
    this.delaySend = gain(0);
    this.delay = ctx.createDelay(1.5);
    this.delay.delayTime.value = 0.42;
    const feedback = gain(0.35);
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 2400;
    this.delaySend.connect(this.delay).connect(damp).connect(feedback).connect(this.delay);
    damp.connect(this.mix);

    const wet = gain(1);
    const dry = gain(1);
    wet.connect(this.mix);
    wet.connect(this.reverbSend);
    wet.connect(this.delaySend);
    dry.connect(this.mix);
    this.bus = { wet, dry };
    this.gestureBus = gain(1);
    this.gestureBus.connect(wet);

    this.active = new SilentSource(this);
    this.sources = [this.active];
    this.nextBarTime = ctx.currentTime + 0.12;
    this.started = true;

    const worker = new Worker(URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${TICK_MS});`], { type: 'text/javascript' })));
    worker.onmessage = () => this.tick();
    this.worker = worker;

    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    if (this.desk) this.apply(this.desk, true);
  }

  get audioState() {
    return this.ctx ? this.ctx.state : 'off';
  }

  async fetchAudio(url) {
    if (!this.audioCache.has(url)) {
      this.audioCache.set(url, fetch(url).then((response) => {
        if (!response.ok) throw new Error(`could not load ${url} (${response.status})`);
        return response.arrayBuffer();
      }).then((bytes) => this.ctx.decodeAudioData(bytes)));
    }
    return this.audioCache.get(url);
  }

  // ---- taking direction ----------------------------------------------------------------

  /** Take a snapshot from the server. */
  apply(desk, force = false) {
    this.desk = desk;
    if (!this.started) return;
    // The same snapshot twice needs nothing. (`at` tells a restarted server's low
    // revision numbers apart from ones already seen.)
    if (!force && desk.rev === this.rev && desk.at === this.at) return;
    this.rev = desk.rev;
    this.at = desk.at;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const position = this.positionAt(now);
    const transition = desk.transition || { on: 'bar', bars: 2 };
    this.behavior = desk.mode.behavior;

    // Mood: head for the new values from the next line.
    if (!this.glide) {
      this.glide = new Glide(desk.effective);
    } else if (moodDistance(this.glide.target(), desk.effective) > 0.0005) {
      // A mode change starts easing at the next bar; its palette follows on the phrase line.
      const on = transition.kind === 'mode' || transition.kind === 'source' ? 'bar' : transition.on || 'bar';
      const start = boundary(position, on, PHRASE);
      const bars = Math.max(transition.bars || 0, on === 'now' ? 0.25 : 1);
      this.glide.retarget(desk.effective, start, bars);
      this.landings.push({ kind: transition.kind, by: transition.by, requested: position, start, end: start + bars });
      if (this.landings.length > 12) this.landings.shift();
    }

    // Source: a different palette, score or bed swaps on a phrase line.
    const wantedKey = sourceKey(desk);
    const heading = this.pending ? this.pending.key : this.active.key;
    if (wantedKey !== heading) {
      if (this.pending) this.pending.source.dispose();
      if (wantedKey === this.active.key) {
        this.pending = null;
      } else {
        const source = this.createSource(desk);
        // The very first sound starts on the next bar; after that, swaps wait for their line.
        const opening = this.active instanceof SilentSource;
        const on = opening || transition.on === 'bar' ? 'bar' : 'phrase';
        const bar = opening ? this.barIndex : boundary(position + 0.05, on, PHRASE);
        const pending = { key: wantedKey, source, on, bar, ready: false, requested: position };
        this.pending = pending;
        source.load().then(() => {
          pending.ready = true;
        }).catch((error) => {
          if (this.pending === pending) this.pending = null;
          source.dispose();
          this.onError(`Could not load ${wantedKey}: ${error.message}`);
        });
      }
    }

    // Level-only things act at once.
    const duckTo = desk.duck ? 1 - desk.duck.depth : 1;
    this.duck.gain.setTargetAtTime(duckTo, now, desk.duck ? 0.07 : 0.5);
    this.carve.gain.setTargetAtTime(this.behavior.voiceClear ? -7 : 0, now, 1);

    if (!desk.playing && !this.halted) this.halt(transition.fadeSeconds ?? 4);
    else if (desk.playing && this.halted) this.resume();
  }

  createSource(desk) {
    const { source, mode } = desk;
    if (source.type === 'score') return new ScoreSource(this, source.id);
    if (source.type === 'bed') return new BedSource(this, source.id);
    return new SynthSource(this, mode.palette, this.seed++);
  }

  halt(fadeSeconds) {
    const now = this.ctx.currentTime;
    this.halted = true;
    this.fade.gain.cancelScheduledValues(now);
    this.fade.gain.setTargetAtTime(0, now, Math.max(0.02, fadeSeconds / 4));
    clearTimeout(this.sleepTimer);
    this.sleepTimer = setTimeout(() => {
      if (this.halted) this.ctx.suspend();
    }, (fadeSeconds + 1.5) * 1000);
  }

  async resume() {
    clearTimeout(this.sleepTimer);
    this.halted = false;
    await this.ctx.resume();
    const now = this.ctx.currentTime;
    this.nextBarTime = now + 0.15;
    for (const source of this.sources) source.resync(this.barIndex);
    this.fade.gain.cancelScheduledValues(now);
    this.fade.gain.setTargetAtTime(1, now, 0.4);
  }

  /** Play a moment the server sent. */
  moment(moment) {
    if (!this.started || this.halted || this.ctx.state !== 'running') return;
    try {
      playGesture(this, moment);
    } catch (error) {
      this.onError(`gesture failed: ${error.message}`);
    }
  }

  // ---- the clock -----------------------------------------------------------------------

  /** The bar that is sounding at the audio clock's current time. */
  currentBar() {
    const now = this.ctx.currentTime;
    for (let i = this.bars.length - 1; i >= 0; i--) {
      if (this.bars[i].time <= now) return this.bars[i];
    }
    return this.bars[0] || { index: 0, time: now, dur: 4 };
  }

  /** Position in bars (a float) at audio time `time`. */
  positionAt(time) {
    if (!this.bars.length) return 0;
    for (let i = this.bars.length - 1; i >= 0; i--) {
      const bar = this.bars[i];
      if (bar.time <= time) return bar.index + Math.min(1, (time - bar.time) / bar.dur);
    }
    return this.bars[0].index;
  }

  drift(time) {
    const amount = this.behavior.drift || 0;
    if (!amount) return null;
    const period = Math.max(30, (this.behavior.driftMinutes || 6) * 60);
    const offsets = {};
    DRIFTING.forEach((name, i) => {
      const phase = (2 * Math.PI * time) / period;
      offsets[name] = amount * (0.6 * Math.sin(phase + i * 1.7) + 0.4 * Math.sin(phase * 2.7 + i * 0.9));
    });
    return offsets;
  }

  controlsAt(position, time) {
    return applyOffsets(this.glide.at(position), this.drift(time));
  }

  scheduleBar() {
    const index = this.barIndex;
    const time = this.nextBarTime;

    // A swap lands on its line. If loading ran past it, it waits for the next such line.
    const due = this.pending && this.pending.ready && index >= this.pending.bar
      && (this.pending.on === 'bar' || index % PHRASE === 0);
    if (due) {
      const fade = this.tempo ? (240 / this.tempo) * CROSSFADE_BARS : 2;
      const next = this.pending.source;
      this.active.release(time, this.active instanceof SilentSource ? 0.05 : fade);
      next.begin(time, index, this.active instanceof SilentSource ? 1.5 : fade);
      this.landings.push({ kind: 'swap', requested: this.pending.requested, start: index, end: index + CROSSFADE_BARS, key: next.key });
      this.active = next;
      this.sources.push(next);
      this.pending = null;
      // A new source brings its own tempo. Gliding there would mean many bars of the
      // new sound at the old speed; the crossfade covers the step instead.
      this.tempo = null;
    }

    const controls = this.controlsAt(index, time);
    const source = this.active;
    const wanted = source.tempo(controls);
    if (this.tempo === null || source.fixedTempo) this.tempo = wanted;
    else this.tempo += Math.max(-MAX_TEMPO_STEP, Math.min(MAX_TEMPO_STEP, wanted - this.tempo));
    const dur = 240 / this.tempo;

    try {
      source.bar({ index, local: index - source.startBar, time, dur, controls, behavior: this.behavior });
    } catch (error) {
      this.onError(`bar ${index} failed: ${error.message}`);
    }

    this.bars.push({ index, time, dur, controls });
    if (this.bars.length > 16) this.bars.shift();
    this.nextBarTime = time + dur;
    this.barIndex = index + 1;
  }

  tick() {
    if (!this.started || !this.glide || this.halted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    // If the page was frozen, do not try to catch up on bars that are already past.
    if (this.nextBarTime < now - 0.2) this.nextBarTime = now + 0.05;
    while (this.nextBarTime < now + AHEAD) this.scheduleBar();

    const position = this.positionAt(now);
    const controls = this.controlsAt(position, now);
    this.sounding = controls;

    // Bus-level controls follow the faders continuously.
    this.master.gain.setTargetAtTime(0.9 * controls.volume ** 1.6, now, 0.08);
    this.tilt.frequency.setTargetAtTime(900 * 2 ** (controls.brightness * 4.5), now, 0.1);
    const [clean, drive, dirty] = gritGains(controls.grit);
    this.gritClean.gain.setTargetAtTime(clean, now, 0.1);
    this.gritDrive.gain.setTargetAtTime(drive, now, 0.1);
    this.gritDirty.gain.setTargetAtTime(dirty, now, 0.1);
    this.reverbSend.gain.setTargetAtTime(0.06 + 0.85 * controls.space ** 2, now, 0.2);
    this.delaySend.gain.setTargetAtTime(0.22 * Math.max(0, controls.space - 0.35), now, 0.2);

    this.sources = this.sources.filter((source) => {
      if (now > source.endTime + 12) {
        source.dispose();
        return false;
      }
      try {
        source.tick(now, controls, AHEAD);
      } catch (error) {
        this.onError(`source failed: ${error.message}`);
      }
      return true;
    });
  }

  // ---- reporting -----------------------------------------------------------------------

  /** Loudness of the output right now, 0..1, and a coarse spectrum for the display. */
  levels() {
    if (!this.analyser) return { level: 0, bands: [] };
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(data);
    const bands = [];
    const edges = [1, 3, 6, 12, 24, 48, 96, 192, 384];
    for (let b = 0; b < edges.length - 1; b++) {
      let sum = 0;
      for (let i = edges[b]; i < edges[b + 1]; i++) sum += data[i];
      bands.push(sum / (edges[b + 1] - edges[b]) / 255);
    }
    const wave = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(wave);
    let squares = 0;
    for (const x of wave) squares += x * x;
    return { level: Math.min(1, Math.sqrt(squares / wave.length) * 4), rms: Math.sqrt(squares / wave.length), bands };
  }

  /** Everything the display and the server want to know about what is sounding. */
  status() {
    if (!this.started || !this.glide) return { audio: this.audioState, started: this.started };
    const now = this.ctx.currentTime;
    const bar = this.currentBar();
    const position = this.positionAt(now);
    const describe = this.active.describe();
    const last = this.glide.last;
    return {
      audio: this.audioState,
      started: true,
      halted: this.halted,
      bar: bar.index + 1,
      beat: Math.min(3, Math.floor(((now - bar.time) / bar.dur) * 4)) + 1,
      position: Math.round(position * 1000) / 1000,
      tempo: Math.round((this.tempo || 0) * 10) / 10,
      current: this.sounding || this.glide.at(position),
      target: this.glide.target(),
      settled: this.glide.settled(position),
      moving: last && position < last.end ? { from: last.start, to: last.end } : null,
      swap: this.pending ? { key: this.pending.key, bar: this.pending.bar, ready: this.pending.ready } : null,
      source: describe,
      chord: describe.chord || null,
      landings: this.landings.slice(-6),
    };
  }
}

/** What identifies the thing that should be making sound. */
export function sourceKey(desk) {
  const { source, mode } = desk;
  if (source.type === 'score' || source.type === 'bed') return `${source.type}:${source.id}`;
  return `synth:${mode.palette}`;
}

export { CONTROLS };
