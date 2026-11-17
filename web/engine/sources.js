// The three things that can make sound, behind one small interface.
//
//   SynthSource  live synthesis: the composer writes each bar, the voices play it
//   ScoreSource  an adaptive score: stems (or MIDI tracks) in states, layered by intensity
//   BedSource    a long-form bed: audio smeared out by granular stretching, in scenes
//
// The engine drives a source with:
//   load()                       fetch and decode whatever it needs (may be slow)
//   begin(time, bar, fade)       start sounding at a bar line, fading in
//   bar({ local, time, dur, controls, behavior })   write one bar, at its bar line
//   tick(now, controls, ahead)   anything continuous (grains)
//   release(time, fade)          fade out and stop
//   tempo(controls), harmony(), describe()
//
// Each source owns two output gains, `wet` (goes to the reverb too) and `dry`.

import { composeBar, createComposer } from '../shared/composer.js';
import { paletteOf, tempoFor } from '../shared/palettes.js';
import { analyseScenes, pickScene } from '../shared/scenes.js';
import { intensityOf, mixFor, pickState } from '../shared/scoremodel.js';

class Source {
  constructor(engine) {
    this.engine = engine;
    this.ctx = engine.ctx;
    this.wet = this.ctx.createGain();
    this.dry = this.ctx.createGain();
    this.wet.gain.value = 0;
    this.dry.gain.value = 0;
    this.wet.connect(engine.bus.wet);
    this.dry.connect(engine.bus.dry);
    this.startBar = 0;
    this.endTime = Infinity;
    this.fixedTempo = false;
  }

  async load() {}

  begin(time, bar, fade) {
    this.startBar = bar;
    for (const out of [this.wet, this.dry]) {
      out.gain.cancelScheduledValues(time);
      out.gain.setValueAtTime(0, time);
      out.gain.linearRampToValueAtTime(1, time + Math.max(0.05, fade));
    }
  }

  release(time, fade) {
    const length = Math.max(0.05, fade);
    for (const out of [this.wet, this.dry]) {
      // Hold wherever a fade-in has got to, then fade from there.
      if (out.gain.cancelAndHoldAtTime) {
        out.gain.cancelAndHoldAtTime(time);
      } else {
        out.gain.cancelScheduledValues(time);
        out.gain.setValueAtTime(out.gain.value, time);
      }
      out.gain.linearRampToValueAtTime(0, time + length);
    }
    this.closing = true;
    this.endTime = time + length + 0.2;
  }

  /** Called when playback resumes after a stop, so loops restart from their top. */
  resync(bar) {
    this.startBar = bar;
  }

  bar() {}

  tick() {}

  harmony() {
    return null;
  }

  dispose() {
    this.wet.disconnect();
    this.dry.disconnect();
  }
}

// ---- live synthesis ---------------------------------------------------------------------

// How loud each voice sits in the mix, before its own velocity.
const MIX = {
  pad: 1, soft: 1, air: 1, drone: 1, keys: 1, pluck: 0.8, mallet: 0.9, glass: 0.75,
  bass: 0.9, sub: 0.9, kick: 0.8, hat: 0.7, rim: 0.7, tick: 1,
  furnace: 1, hum: 1, grind: 0.9, wire: 0.8, metal: 0.7, thud: 0.9, clank: 0.7, hiss: 0.7,
};

export class SynthSource extends Source {
  constructor(engine, paletteId, seed) {
    super(engine);
    this.palette = paletteOf(paletteId);
    this.key = `synth:${this.palette.id}`;
    this.composer = createComposer(seed);
    this.info = null;
  }

  tempo(controls) {
    return tempoFor(this.palette, controls.energy);
  }

  bar({ local, time, dur, controls, behavior }) {
    if (this.closing) return;
    const { events, info } = composeBar(this.composer, { bar: local, controls, palette: this.palette, behavior });
    this.info = info;
    const step = dur / 16;
    const voices = this.engine.voices;
    for (const event of events) {
      voices.play(event.voice, voices.isDry(event.voice) ? this.dry : this.wet, {
        midi: event.midi,
        time: time + event.step * step,
        dur: event.len * step,
        vel: event.vel * (MIX[event.voice] ?? 1),
        tone: controls.brightness,
      });
    }
  }

  harmony() {
    if (!this.info) return { root: this.palette.root, scale: this.palette.ladder[0] };
    return { root: this.info.root, scale: this.info.scale, chord: this.info.chord };
  }

  describe() {
    return {
      type: 'synth',
      name: this.palette.name,
      detail: this.info ? `${this.info.chord} · ${this.info.scale}` : this.palette.about,
      chord: this.info ? this.info.chord : null,
    };
  }
}

// ---- adaptive scores --------------------------------------------------------------------

const DRY_ROLES = new Set(['bass', 'drums']);

export class ScoreSource extends Source {
  constructor(engine, id) {
    super(engine);
    this.id = id;
    this.key = `score:${id}`;
    this.fixedTempo = true;
    this.score = null;
    this.buffers = new Map();
    this.song = null;
    this.layers = new Map();      // layer id -> { layer, gain, level }
    this.stateId = null;
    this.stateStart = 0;
    this.plan = null;             // a state switch waiting for its line
    this.levels = {};
  }

  async load() {
    const engine = this.engine;
    this.score = await engine.fetchJson(`/api/library/score/${this.id}`);
    const base = `/media/score/${this.id}/`;
    const jobs = [];
    if (this.score.midi) {
      jobs.push(engine.fetchJson(base + this.score.midi.file).then((song) => {
        this.song = song;
      }));
    }
    const files = new Set(this.score.layers.filter((l) => l.file).map((l) => l.file));
    for (const stinger of this.score.transitions.stingers || []) files.add(stinger.file);
    for (const file of files) {
      jobs.push(engine.fetchAudio(base + encodeURIComponent(file)).then((buffer) => this.buffers.set(file, buffer)));
    }
    await Promise.all(jobs);
    for (const layer of this.score.layers) {
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      gain.connect(DRY_ROLES.has(layer.role) ? this.dry : this.wet);
      this.layers.set(layer.id, { layer, gain, level: 0 });
    }
  }

  tempo() {
    return this.score.tempo;
  }

  begin(time, bar, fade) {
    super.begin(time, bar, fade);
    this.stateId = null;
  }

  resync(bar) {
    super.resync(bar);
    this.stateStart = 0;
  }

  layersOf(stateId) {
    return [...this.layers.values()].filter((entry) => entry.layer.state === stateId || entry.layer.state === '*');
  }

  /** Start one pass of every layer in the state whose loop begins on this bar. */
  trigger(local, time, dur) {
    const beat = dur / this.score.meter;
    for (const entry of this.layersOf(this.stateId)) {
      const { layer, gain } = entry;
      const since = local - this.stateStart;
      if (layer.file) {
        const bars = layer.bars || this.score.loopBars;
        if (since % bars !== 0) continue;
        const buffer = this.buffers.get(layer.file);
        if (!buffer) continue;
        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(gain);
        source.start(time);
        source.onended = () => source.disconnect();
      } else if (this.song && layer.track !== null) {
        // MIDI layer: play the notes that fall in this bar of the loop.
        const track = this.song.tracks[layer.track];
        if (!track) continue;
        const from = (since % this.score.loopBars) * this.score.meter;
        const to = from + this.score.meter;
        for (const [start, length, midi, velocity] of track.notes) {
          if (start < from || start >= to) continue;
          this.engine.voices.play(layer.voice || 'keys', gain, {
            midi,
            time: time + (start - from) * beat,
            dur: length * beat,
            vel: velocity,
            tone: this.lastControls ? this.lastControls.brightness : 0.5,
          });
        }
      }
    }
  }

  ramp(entry, level, time, seconds) {
    const param = entry.gain.gain;
    param.cancelScheduledValues(time);
    param.setValueAtTime(entry.level, time);
    param.linearRampToValueAtTime(level, time + Math.max(0.03, seconds));
    entry.level = level;
  }

  bar({ local, time, dur, controls }) {
    if (this.closing || !this.score) return;
    this.lastControls = controls;
    const score = this.score;
    const transitions = score.transitions;

    // Which state does the mood belong to?
    const wanted = pickState(score, controls, this.plan ? this.plan.to : this.stateId);
    if (this.stateId === null) {
      this.stateId = wanted;
      this.stateStart = local;
    } else if (wanted !== this.stateId && (!this.plan || this.plan.to !== wanted)) {
      const target = score.states.find((s) => s.id === wanted);
      const stinger = (transitions.stingers || []).find((s) => s.to === wanted) || (transitions.stingers || []).find((s) => s.to === '*');
      const lead = stinger ? Math.max(0, stinger.leadBars || 0) : 0;
      let at = local + lead;
      if (target.enter.on === 'phrase') at = Math.ceil(at / score.phraseBars) * score.phraseBars;
      this.plan = { to: wanted, at, stinger, lead, crossfade: target.enter.crossfadeBars ?? transitions.crossfadeBars };
    } else if (this.plan && wanted === this.stateId) {
      this.plan = null;        // the mood came back before the switch: stay
    }

    if (this.plan && this.plan.stinger && local === this.plan.at - this.plan.lead) {
      const buffer = this.buffers.get(this.plan.stinger.file);
      if (buffer) {
        const source = this.ctx.createBufferSource();
        const gain = this.ctx.createGain();
        gain.gain.value = this.plan.stinger.gain ?? 0.8;
        source.buffer = buffer;
        source.connect(gain).connect(this.wet);
        source.start(time);
        source.onended = () => gain.disconnect();
      }
    }

    let fadeBars = transitions.layerFadeBars;
    if (this.plan && local >= this.plan.at) {
      // The switch: the old state's layers fade and are not started again; the new
      // state's loops start from their top on this line.
      for (const entry of this.layersOf(this.stateId)) {
        if (entry.layer.state !== '*') this.ramp(entry, 0, time, this.plan.crossfade * dur);
      }
      this.stateId = this.plan.to;
      this.stateStart = local;
      fadeBars = this.plan.crossfade;
      this.plan = null;
    }

    this.trigger(local, time, dur);
    const mix = mixFor(score, this.stateId, controls);
    this.levels = {};
    for (const entry of this.layersOf(this.stateId)) {
      const level = mix[entry.layer.id] ?? 0;
      if (Math.abs(level - entry.level) > 0.001) this.ramp(entry, level, time, fadeBars * dur);
      this.levels[entry.layer.name] = level;
    }
    this.intensity = intensityOf(score, controls);
  }

  harmony() {
    const key = this.score && this.score.key;
    return key ? { root: 48 + key.root, scale: key.scale } : null;
  }

  describe() {
    const sounding = Object.entries(this.levels).filter(([, level]) => level > 0.05).map(([name]) => name);
    return {
      type: 'score',
      id: this.id,
      name: this.score ? this.score.name : this.id,
      state: this.stateId,
      next: this.plan ? this.plan.to : null,
      intensity: this.intensity ?? 0,
      layers: this.levels,
      detail: `state ${this.stateId}${this.plan ? ` → ${this.plan.to}` : ''} · ${sounding.length} of ${Object.keys(this.levels).length} layers`,
    };
  }
}

// ---- long-form beds ---------------------------------------------------------------------

function hannCurve(points = 128) {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) curve[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (points - 1));
  return curve;
}

export class BedSource extends Source {
  constructor(engine, id) {
    super(engine);
    this.id = id;
    this.key = `bed:${id}`;
    this.bed = null;
    this.buffer = null;
    this.song = null;
    this.clouds = [];
    this.scene = -1;
    this.sceneSince = 0;
    this.curve = hannCurve();
    this.random = Math.random;
  }

  async load() {
    const engine = this.engine;
    this.bed = await engine.fetchJson(`/api/library/bed/${this.id}`);
    const base = `/media/bed/${this.id}/`;
    if (this.bed.kind === 'midi') {
      this.song = await engine.fetchJson(base + this.bed.source);
      return;
    }
    this.buffer = await engine.fetchAudio(base + this.bed.source);
    const mono = new Float32Array(this.buffer.length);
    for (let channel = 0; channel < this.buffer.numberOfChannels; channel++) {
      const data = this.buffer.getChannelData(channel);
      for (let i = 0; i < mono.length; i++) mono[i] += data[i] / this.buffer.numberOfChannels;
    }
    // Sources arrive at any level. Bring the bed to about where the synth sits, by the
    // loudness of the whole file, so quiet scenes stay quieter than loud ones.
    let squares = 0;
    for (let i = 0; i < mono.length; i += 4) squares += mono[i] * mono[i];
    const rms = Math.sqrt(squares / Math.ceil(mono.length / 4));
    this.makeup = Math.min(12, 0.5 / Math.max(rms, 0.005));
    if (!this.bed.analysed) {
      // Measure the scenes once and give them to the server to keep.
      const scenes = analyseScenes(mono, this.buffer.sampleRate);
      if (scenes.length) {
        this.bed.scenes = scenes;
        this.bed.analysed = true;
        engine.postJson(`/api/library/bed/${this.id}/analysis`, { scenes }).catch(() => {});
      }
    }
    // The pulse control becomes a slow tremolo at the beat.
    this.tremolo = this.ctx.createGain();
    this.tremolo.connect(this.wet);
    this.lfo = this.ctx.createOscillator();
    this.lfo.frequency.value = 1;
    this.lfoDepth = this.ctx.createGain();
    this.lfoDepth.gain.value = 0;
    this.lfo.connect(this.lfoDepth).connect(this.tremolo.gain);
    this.lfo.start();
  }

  tempo(controls) {
    return 50 + 22 * controls.energy;
  }

  begin(time, bar, fade) {
    super.begin(time, bar, Math.max(fade, 4));
    this.began = time;
    this.cursor = 0;
  }

  release(time, fade) {
    super.release(time, Math.max(fade, 6));
  }

  openCloud(index, time, fadeSeconds) {
    const scene = this.bed.scenes[index];
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(1, time + fadeSeconds);
    gain.connect(this.tremolo);
    const span = Math.max(0.1, scene.end - scene.start);
    this.clouds.push({ scene, gain, read: scene.start + this.random() * span * 0.5, direction: 1, next: time, end: Infinity });
    this.scene = index;
    this.sceneSince = time;
  }

  bar({ time, dur, controls }) {
    if (this.closing || !this.bed) return;
    this.lastControls = controls;
    if (this.bed.kind === 'midi') return;
    if (this.lfo) {
      this.lfo.frequency.setTargetAtTime(4 / dur, time, 0.5);
      this.lfoDepth.gain.setTargetAtTime(0.35 * controls.pulse, time, 0.5);
    }
    const scenes = this.bed.scenes;
    if (this.scene < 0) {
      this.openCloud(pickScene(scenes, controls), time, 3);
      return;
    }
    if (scenes.length < 2) return;
    const held = time - this.sceneSince;
    const crossfade = Math.max(8, this.bed.crossfadeSeconds || 40);
    let next = this.scene;
    if (held > crossfade + 10) next = pickScene(scenes, controls, this.scene);
    // Nothing fits better, but it has been long enough: drift to the next best scene anyway.
    if (next === this.scene && held > (this.bed.sceneMinutes || 5) * 60) {
      const others = scenes.map((scene, index) => ({ scene, index })).filter((item) => item.index !== this.scene);
      next = others[pickScene(others.map((item) => item.scene), controls)].index;
    }
    if (next !== this.scene) {
      for (const cloud of this.clouds) {
        if (cloud.end !== Infinity) continue;
        cloud.gain.gain.cancelScheduledValues(time);
        cloud.gain.gain.setValueAtTime(1, time);
        cloud.gain.gain.linearRampToValueAtTime(0, time + crossfade);
        cloud.end = time + crossfade;
      }
      this.openCloud(next, time, crossfade);
    }
  }

  grain(cloud, time, length, offset, rate, level, pan) {
    const source = this.ctx.createBufferSource();
    source.buffer = this.buffer;
    source.playbackRate.value = rate;
    const amp = this.ctx.createGain();
    amp.gain.value = 0;
    amp.gain.setValueCurveAtTime(this.curve.map((x) => x * level), time, length);
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = pan;
    source.connect(amp).connect(panner).connect(cloud.gain);
    source.start(time, Math.max(0, offset), length * rate + 0.05);
    source.stop(time + length + 0.05);
    source.onended = () => panner.disconnect();
  }

  tick(now, controls, ahead) {
    if (!this.bed) return;
    if (this.bed.kind === 'midi') {
      this.tickMidi(now, controls, ahead);
      return;
    }
    const random = this.random;
    const length = 1.5 - 0.8 * controls.energy;
    const overlap = 3 + Math.round(controls.density * 3);
    const hop = length / overlap;
    const level = (1.6 / overlap) * (this.makeup || 1);
    this.clouds = this.clouds.filter((cloud) => {
      if (now > cloud.end + 2) {
        cloud.gain.disconnect();
        return false;
      }
      return true;
    });
    if (now > this.endTime) return;
    for (const cloud of this.clouds) {
      const { scene } = cloud;
      const top = Math.max(scene.start, Math.min(scene.end, this.buffer.duration) - length - 0.05);
      while (cloud.next < now + ahead) {
        const time = Math.max(cloud.next, now + 0.01);
        const offset = Math.min(top, Math.max(scene.start, cloud.read + (random() - 0.5) * 0.25));
        const detune = 2 ** (((random() - 0.5) * 50 * controls.tension) / 1200);
        this.grain(cloud, time, length, offset, detune, level, (random() - 0.5) * 1.2);
        // Thickness an octave down, and a shimmer an octave up for the melody control.
        if (random() < controls.density * 0.35) this.grain(cloud, time, length, offset, 0.5 * detune, level * 0.6, (random() - 0.5) * 0.8);
        if (random() < controls.melody * 0.3) this.grain(cloud, time, length * 0.7, offset, 2 * detune, level * 0.3, (random() - 0.5) * 1.6);
        // The read head creeps through the scene and turns round at its edges.
        cloud.read += (hop / this.bed.stretch) * cloud.direction;
        if (cloud.read >= top) cloud.direction = -1;
        if (cloud.read <= scene.start) cloud.direction = 1;
        cloud.next += hop * (0.85 + 0.3 * random());
      }
    }
  }

  /** A MIDI bed: the notes, many times slower, as overlapping soft pads. */
  tickMidi(now, controls, ahead) {
    if (now > this.endTime || this.began === undefined) return;
    const { bed, song } = this;
    const beat = 60 / song.bpm;
    const total = bed.duration * bed.stretch;
    const from = this.cursor;
    const to = now + ahead - this.began;
    if (to <= from) return;
    for (const track of song.tracks) {
      if (track.channel === 9) continue;
      for (const [start, length, midi, velocity] of track.notes) {
        const at = start * beat * bed.stretch;
        // The piece loops; find this note's next occurrence inside the window.
        const loops = Math.floor(from / total);
        for (const base of [loops * total, (loops + 1) * total]) {
          const time = base + at;
          if (time >= from && time < to) {
            this.engine.voices.play('soft', this.wet, {
              midi,
              time: this.began + time,
              dur: Math.min(40, length * beat * bed.stretch),
              vel: velocity * 0.55,
              tone: controls.brightness,
            });
          }
        }
      }
    }
    this.cursor = to;
  }

  harmony() {
    const key = this.bed && this.bed.key;
    return key ? { root: 48 + key.root, scale: key.scale } : null;
  }

  describe() {
    const scenes = this.bed ? this.bed.scenes.length : 0;
    return {
      type: 'bed',
      id: this.id,
      name: this.bed ? this.bed.name : this.id,
      scene: this.scene,
      scenes,
      crossfading: this.clouds.filter((c) => c.end !== Infinity).length > 0,
      detail: this.bed && this.bed.kind === 'midi'
        ? `MIDI, ${this.bed.stretch}× slower`
        : `scene ${this.scene + 1} of ${scenes} · ${this.bed ? this.bed.stretch : '?'}× slower`,
    };
  }

  dispose() {
    super.dispose();
    if (this.lfo) this.lfo.stop();
    for (const cloud of this.clouds) cloud.gain.disconnect();
  }
}

/** A silent stand-in while the real source loads. */
export class SilentSource extends Source {
  constructor(engine) {
    super(engine);
    this.key = 'silence';
  }

  tempo() {
    return 60;
  }

  describe() {
    return { type: 'none', name: 'Loading', detail: '' };
  }
}
