// Eddy's built-in voices: a handful of small Web Audio patches.
//
// Every voice is play(dest, note) with note = { midi, time, dur, vel, tone }:
// `time` and `dur` in seconds on the audio clock, `vel` 0..1, `tone` 0..1 (brightness).
// A voice schedules its own end, so nothing needs to hold on to it.
//
// These were written without being heard by their author. docs/LISTENING.md is the
// check a person should run; levels and envelopes here are the place to adjust.

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

// setTargetAtTime throughout: it never clicks, and a later change can start from
// wherever the level happens to be.
function swell(param, time, peak, attack) {
  param.setValueAtTime(0, time);
  param.setTargetAtTime(peak, time, Math.max(0.002, attack / 3));
}

function fall(param, time, seconds) {
  param.setTargetAtTime(0, time, Math.max(0.004, seconds / 4));
}

function osc(ctx, type, frequency, time, detune = 0) {
  const node = ctx.createOscillator();
  node.type = type;
  node.frequency.value = frequency;
  if (detune) node.detune.value = detune;
  node.start(time);
  return node;
}

/** Stop the sources at `end` and free the graph when the first one finishes. */
function finish(sources, last, end) {
  for (const source of sources) source.stop(end);
  sources[0].onended = () => last.disconnect();
}

function lowpass(ctx, frequency, q = 0.7) {
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = frequency;
  filter.Q.value = q;
  return filter;
}

const curves = new Map();

/** A soft-clipping curve. Higher drive clips harder. Shared with the mixer's grit stage. */
export function driveCurve(drive) {
  if (!curves.has(drive)) {
    const points = 2048;
    const curve = new Float32Array(points);
    const top = Math.tanh(drive);
    for (let i = 0; i < points; i++) curve[i] = Math.tanh(((i / (points - 1)) * 2 - 1) * drive) / top;
    curves.set(drive, curve);
  }
  return curves.get(drive);
}

function shaper(ctx, drive) {
  const node = ctx.createWaveShaper();
  node.curve = driveCurve(drive);
  node.oversample = '2x';
  return node;
}

function noiseBuffer(ctx, seed = 20261116) {
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let a = seed >>> 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    data[i] = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  }
  return buffer;
}

export function createVoices(ctx) {
  const noise = noiseBuffer(ctx);
  let counter = 0;

  function noiseSource(time) {
    const source = ctx.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    source.start(time, ((counter++ * 0.173) % 1.7));
    return source;
  }

  const voices = {
    // Two detuned saws over a triangle an octave down. Slow in, slow out.
    pad(dest, n) {
      const f = hz(n.midi);
      const filter = lowpass(ctx, 320 + 2700 * n.tone * (0.6 + 0.4 * n.vel), 0.6);
      const amp = ctx.createGain();
      const sources = [];
      for (const [type, frequency, detune, level] of [['sawtooth', f, -7, 0.5], ['sawtooth', f, 7, 0.5], ['triangle', f / 2, 0, 0.5]]) {
        const source = osc(ctx, type, frequency, n.time, detune);
        const gain = ctx.createGain();
        gain.gain.value = level;
        source.connect(gain).connect(filter);
        sources.push(source);
      }
      filter.connect(amp).connect(dest);
      const attack = Math.min(1.2, Math.max(0.3, n.dur * 0.25));
      swell(amp.gain, n.time, n.vel * 0.11, attack);
      fall(amp.gain, n.time + n.dur, 2.2);
      finish(sources, amp, n.time + n.dur + 3.5);
    },

    // Triangle and sine: a pad with no edge at all.
    soft(dest, n) {
      const f = hz(n.midi);
      const filter = lowpass(ctx, 260 + 1900 * n.tone, 0.5);
      const amp = ctx.createGain();
      const a = osc(ctx, 'triangle', f, n.time, -4);
      const b = osc(ctx, 'sine', f * 2, n.time, 5);
      const upper = ctx.createGain();
      upper.gain.value = 0.25;
      a.connect(filter);
      b.connect(upper).connect(filter);
      filter.connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.17, Math.min(1.6, Math.max(0.4, n.dur * 0.3)));
      fall(amp.gain, n.time + n.dur, 3);
      finish([a, b], amp, n.time + n.dur + 4.5);
    },

    // A sine inside a band of noise: more room tone than note.
    air(dest, n) {
      const f = hz(n.midi);
      const amp = ctx.createGain();
      const tone = osc(ctx, 'sine', f, n.time);
      const toneGain = ctx.createGain();
      toneGain.gain.value = 0.7;
      const hiss = noiseSource(n.time);
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = f * 2;
      band.Q.value = 6;
      const hissGain = ctx.createGain();
      hissGain.gain.value = 0.5 + n.tone;
      tone.connect(toneGain).connect(amp);
      hiss.connect(band).connect(hissGain).connect(amp);
      amp.connect(dest);
      swell(amp.gain, n.time, n.vel * 0.075, Math.min(2.5, Math.max(0.8, n.dur * 0.35)));
      fall(amp.gain, n.time + n.dur, 4);
      finish([tone, hiss], amp, n.time + n.dur + 6);
    },

    // Three sines a fraction of a hertz apart, so the note beats slowly against itself.
    drone(dest, n) {
      const f = hz(n.midi);
      const filter = lowpass(ctx, 420 + 2400 * n.tone, 0.4);
      const amp = ctx.createGain();
      const sources = [osc(ctx, 'sine', f, n.time), osc(ctx, 'sine', f + 0.31, n.time), osc(ctx, 'sine', f - 0.23, n.time), osc(ctx, 'triangle', f * 2, n.time, 3)];
      sources.forEach((source, i) => {
        const gain = ctx.createGain();
        gain.gain.value = i === 3 ? 0.08 + 0.2 * n.tone : 0.34;
        source.connect(gain).connect(filter);
      });
      filter.connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.3, 5);
      fall(amp.gain, n.time + n.dur, 7);
      finish(sources, amp, n.time + n.dur + 10);
    },

    // Felt piano: a sine with a little second harmonic, struck softly and left to decay.
    keys(dest, n) {
      const f = hz(n.midi);
      const filter = lowpass(ctx, 900 + 3200 * n.tone, 0.5);
      const amp = ctx.createGain();
      const a = osc(ctx, 'sine', f, n.time);
      const b = osc(ctx, 'sine', f * 2, n.time, 2);
      const c = osc(ctx, 'triangle', f, n.time, -3);
      const second = ctx.createGain();
      second.gain.value = 0.22;
      const body = ctx.createGain();
      body.gain.value = 0.18;
      a.connect(filter);
      b.connect(second).connect(filter);
      c.connect(body).connect(filter);
      filter.connect(amp).connect(dest);
      const ring = Math.max(0.5, 1.5 - (n.midi - 60) * 0.02);
      swell(amp.gain, n.time, n.vel * 0.3, 0.014);
      amp.gain.setTargetAtTime(0, n.time + 0.03, ring);
      fall(amp.gain, n.time + Math.max(0.2, n.dur), 0.5);
      finish([a, b, c], amp, n.time + Math.max(0.2, n.dur) + 1.2);
    },

    // A saw through a filter that snaps shut.
    pluck(dest, n) {
      const f = hz(n.midi);
      const source = osc(ctx, 'sawtooth', f, n.time);
      const filter = lowpass(ctx, 500, 1.4);
      filter.frequency.setValueAtTime(500 + 5500 * n.tone, n.time);
      filter.frequency.setTargetAtTime(380, n.time, 0.07);
      const amp = ctx.createGain();
      source.connect(filter).connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.26, 0.005);
      amp.gain.setTargetAtTime(0, n.time + 0.01, 0.16 + 0.1 * Math.min(1, n.dur));
      finish([source], amp, n.time + 1.6);
    },

    // A soft mallet: a sine with a brief knock of FM at the start.
    mallet(dest, n) {
      const f = hz(n.midi);
      const carrier = osc(ctx, 'sine', f, n.time);
      const modulator = osc(ctx, 'sine', f * 4, n.time);
      const index = ctx.createGain();
      index.gain.setValueAtTime(f * (0.6 + 1.6 * n.tone), n.time);
      index.gain.setTargetAtTime(0, n.time, 0.03);
      modulator.connect(index).connect(carrier.frequency);
      const amp = ctx.createGain();
      carrier.connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.2, 0.006);
      amp.gain.setTargetAtTime(0, n.time + 0.012, 0.22);
      finish([carrier, modulator], amp, n.time + 1.8);
    },

    // A two-operator FM bell.
    glass(dest, n) {
      const f = hz(n.midi);
      const carrier = osc(ctx, 'sine', f, n.time);
      const modulator = osc(ctx, 'sine', f * 3.01, n.time);
      const index = ctx.createGain();
      index.gain.setValueAtTime(f * (1.2 + 2.6 * n.tone), n.time);
      index.gain.setTargetAtTime(f * 0.12, n.time, 0.2);
      modulator.connect(index).connect(carrier.frequency);
      const amp = ctx.createGain();
      carrier.connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.2, 0.008);
      amp.gain.setTargetAtTime(0, n.time + 0.02, 0.9);
      finish([carrier, modulator], amp, n.time + 5);
    },

    // Sine weight with a little saw edge.
    bass(dest, n) {
      const f = hz(n.midi);
      const sine = osc(ctx, 'sine', f, n.time);
      const saw = osc(ctx, 'sawtooth', f, n.time);
      const edge = ctx.createGain();
      edge.gain.value = 0.28;
      const filter = lowpass(ctx, 180 + 750 * n.tone, 0.8);
      const amp = ctx.createGain();
      sine.connect(filter);
      saw.connect(edge).connect(filter);
      filter.connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.42, 0.008);
      amp.gain.setTargetAtTime(n.vel * 0.3, n.time + 0.03, 0.25);
      fall(amp.gain, n.time + n.dur, 0.14);
      finish([sine, saw], amp, n.time + n.dur + 0.4);
    },

    // Nothing but the fundamental.
    sub(dest, n) {
      const f = hz(n.midi);
      const sine = osc(ctx, 'sine', f, n.time);
      const tri = osc(ctx, 'triangle', f, n.time);
      const edge = ctx.createGain();
      edge.gain.value = 0.15;
      const filter = lowpass(ctx, 240, 0.5);
      const amp = ctx.createGain();
      sine.connect(filter);
      tri.connect(edge).connect(filter);
      filter.connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.36, Math.min(0.4, Math.max(0.04, n.dur * 0.1)));
      fall(amp.gain, n.time + n.dur, 0.8);
      finish([sine, tri], amp, n.time + n.dur + 1.4);
    },

    kick(dest, n) {
      const source = ctx.createOscillator();
      source.type = 'sine';
      source.frequency.setValueAtTime(150, n.time);
      source.frequency.exponentialRampToValueAtTime(46, n.time + 0.11);
      source.start(n.time);
      const amp = ctx.createGain();
      source.connect(amp).connect(dest);
      amp.gain.setValueAtTime(n.vel * 0.7, n.time);
      amp.gain.setTargetAtTime(0, n.time + 0.03, 0.075);
      finish([source], amp, n.time + 0.6);
    },

    hat(dest, n) {
      const source = noiseSource(n.time);
      const high = ctx.createBiquadFilter();
      high.type = 'highpass';
      high.frequency.value = 6500 + 2500 * n.tone;
      const amp = ctx.createGain();
      source.connect(high).connect(amp).connect(dest);
      amp.gain.setValueAtTime(n.vel * 0.2, n.time);
      amp.gain.setTargetAtTime(0, n.time + 0.004, 0.014);
      finish([source], amp, n.time + 0.2);
    },

    rim(dest, n) {
      const source = noiseSource(n.time);
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = 1900;
      band.Q.value = 0.8;
      const body = osc(ctx, 'triangle', 185, n.time);
      const bodyGain = ctx.createGain();
      bodyGain.gain.setValueAtTime(0.5, n.time);
      bodyGain.gain.setTargetAtTime(0, n.time, 0.03);
      const amp = ctx.createGain();
      source.connect(band).connect(amp);
      body.connect(bodyGain).connect(amp);
      amp.connect(dest);
      amp.gain.setValueAtTime(n.vel * 0.3, n.time);
      amp.gain.setTargetAtTime(0, n.time + 0.008, 0.045);
      finish([source, body], amp, n.time + 0.4);
    },

    // A soft click: something to count by, not a drum.
    tick(dest, n) {
      const source = osc(ctx, 'sine', 1500 + 900 * n.tone, n.time);
      const filter = lowpass(ctx, 2600, 0.5);
      const amp = ctx.createGain();
      source.connect(filter).connect(amp).connect(dest);
      amp.gain.setValueAtTime(n.vel * 0.11, n.time);
      amp.gain.setTargetAtTime(0, n.time + 0.002, 0.012);
      finish([source], amp, n.time + 0.15);
    },

    // ---- industrial voices: everything below goes through a clipper ----------------

    // Bass with teeth: saw and square driven hard, then a filter that bites and closes.
    grind(dest, n) {
      const f = hz(n.midi);
      const saw = osc(ctx, 'sawtooth', f, n.time, -6);
      const square = osc(ctx, 'square', f, n.time, 7);
      const squareGain = ctx.createGain();
      squareGain.gain.value = 0.5;
      const drive = shaper(ctx, 6);
      const filter = lowpass(ctx, 300, 2.5);
      filter.frequency.setValueAtTime(400 + 2600 * n.tone, n.time);
      filter.frequency.setTargetAtTime(220 + 900 * n.tone, n.time, 0.09);
      const amp = ctx.createGain();
      saw.connect(drive);
      square.connect(squareGain).connect(drive);
      drive.connect(filter).connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.26, 0.005);
      amp.gain.setTargetAtTime(n.vel * 0.18, n.time + 0.02, 0.12);
      fall(amp.gain, n.time + n.dur, 0.09);
      finish([saw, square], amp, n.time + n.dur + 0.3);
    },

    // A pad from the furnace: wide saws, clipped, through a hollow resonant filter.
    furnace(dest, n) {
      const f = hz(n.midi);
      const drive = shaper(ctx, 3);
      const filter = lowpass(ctx, 240 + 1700 * n.tone, 3);
      const amp = ctx.createGain();
      const sources = [];
      for (const [type, frequency, detune, level] of [['sawtooth', f, -11, 0.4], ['sawtooth', f, 11, 0.4], ['square', f / 2, 0, 0.22]]) {
        const source = osc(ctx, type, frequency, n.time, detune);
        const gain = ctx.createGain();
        gain.gain.value = level;
        source.connect(gain).connect(drive);
        sources.push(source);
      }
      drive.connect(filter).connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.1, Math.min(1.5, Math.max(0.4, n.dur * 0.25)));
      fall(amp.gain, n.time + n.dur, 2.5);
      finish(sources, amp, n.time + n.dur + 4);
    },

    // Transformer hum: a fundamental with its odd harmonics, beating slowly, over a
    // floor of low rumble. Meant to be held for a long time.
    hum(dest, n) {
      const f = hz(n.midi);
      const drive = shaper(ctx, 2.5);
      const filter = lowpass(ctx, 300 + 2200 * n.tone, 0.6);
      const amp = ctx.createGain();
      const sources = [];
      for (const [ratio, offset, level] of [[1, 0, 0.5], [1, 0.37, 0.4], [2, 0, 0.26], [3, -0.2, 0.2], [5, 0, 0.05 + 0.12 * n.tone]]) {
        const source = osc(ctx, 'sine', f * ratio + offset, n.time);
        const gain = ctx.createGain();
        gain.gain.value = level;
        source.connect(gain).connect(drive);
        sources.push(source);
      }
      const rumble = noiseSource(n.time);
      const low = lowpass(ctx, 140, 0.7);
      const rumbleGain = ctx.createGain();
      rumbleGain.gain.value = 0.5;
      rumble.connect(low).connect(rumbleGain).connect(drive);
      sources.push(rumble);
      drive.connect(filter).connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.17, 5);
      fall(amp.gain, n.time + n.dur, 7);
      finish(sources, amp, n.time + n.dur + 10);
    },

    // A square through a ringing filter, clipped: the sequencer line.
    wire(dest, n) {
      const f = hz(n.midi);
      const source = osc(ctx, 'square', f, n.time);
      const filter = lowpass(ctx, 300, 7);
      filter.frequency.setValueAtTime(300 + 5000 * n.tone, n.time);
      filter.frequency.setTargetAtTime(260, n.time, 0.05);
      const drive = shaper(ctx, 4);
      const amp = ctx.createGain();
      source.connect(filter).connect(drive).connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.13, 0.004);
      amp.gain.setTargetAtTime(0, n.time + 0.008, 0.09 + 0.06 * Math.min(1, n.dur));
      finish([source], amp, n.time + 1.2);
    },

    // Struck metal: FM at ratios that are not harmonics, so it clangs instead of singing.
    metal(dest, n) {
      const f = hz(n.midi);
      const carrier = osc(ctx, 'sine', f, n.time);
      const partial = osc(ctx, 'sine', f * 2.76, n.time);
      const slow = osc(ctx, 'sine', f * 1.41, n.time);
      const fast = osc(ctx, 'sine', f * 3.53, n.time);
      const slowIndex = ctx.createGain();
      slowIndex.gain.setValueAtTime(f * (2 + 3 * n.tone), n.time);
      slowIndex.gain.setTargetAtTime(f * 0.4, n.time, 0.25);
      const fastIndex = ctx.createGain();
      fastIndex.gain.setValueAtTime(f * 1.2, n.time);
      fastIndex.gain.setTargetAtTime(0, n.time, 0.05);
      slow.connect(slowIndex).connect(carrier.frequency);
      fast.connect(fastIndex).connect(carrier.frequency);
      const partialGain = ctx.createGain();
      partialGain.gain.value = 0.3;
      const thin = ctx.createBiquadFilter();
      thin.type = 'highpass';
      thin.frequency.value = 300;
      const amp = ctx.createGain();
      carrier.connect(thin);
      partial.connect(partialGain).connect(thin);
      thin.connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.14, 0.004);
      amp.gain.setTargetAtTime(0, n.time + 0.01, 0.7);
      finish([carrier, partial, slow, fast], amp, n.time + 4);
    },

    // A kick with weight and a clipped edge.
    thud(dest, n) {
      const source = ctx.createOscillator();
      source.type = 'sine';
      source.frequency.setValueAtTime(130, n.time);
      source.frequency.exponentialRampToValueAtTime(38, n.time + 0.09);
      source.start(n.time);
      const click = noiseSource(n.time);
      const clickGain = ctx.createGain();
      clickGain.gain.setValueAtTime(0.5, n.time);
      clickGain.gain.setTargetAtTime(0, n.time, 0.004);
      const drive = shaper(ctx, 5);
      const filter = lowpass(ctx, 900, 0.5);
      const amp = ctx.createGain();
      source.connect(drive);
      click.connect(clickGain).connect(drive);
      drive.connect(filter).connect(amp).connect(dest);
      amp.gain.setValueAtTime(n.vel * 0.6, n.time);
      amp.gain.setTargetAtTime(0, n.time + 0.04, 0.1);
      finish([source, click], amp, n.time + 0.8);
    },

    // Metal on metal: three squares at unrelated pitches through a narrow band.
    clank(dest, n) {
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = 1500 + 1400 * n.tone;
      band.Q.value = 2.5;
      const drive = shaper(ctx, 3);
      const amp = ctx.createGain();
      const sources = [411, 617, 1033].map((frequency) => {
        const source = osc(ctx, 'square', frequency, n.time);
        source.connect(band);
        return source;
      });
      band.connect(drive).connect(amp).connect(dest);
      amp.gain.setValueAtTime(n.vel * 0.2, n.time);
      amp.gain.setTargetAtTime(0, n.time + 0.005, 0.045);
      finish(sources, amp, n.time + 0.5);
    },

    // A burst of steam.
    hiss(dest, n) {
      const source = noiseSource(n.time);
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = 5200 + 2000 * n.tone;
      band.Q.value = 0.9;
      const amp = ctx.createGain();
      source.connect(band).connect(amp).connect(dest);
      amp.gain.setValueAtTime(n.vel * 0.16, n.time);
      amp.gain.setTargetAtTime(0, n.time + 0.004, 0.028);
      finish([source], amp, n.time + 0.3);
    },

    // A breath of filtered noise that rises or falls: the gesture for music with no known key.
    breath(dest, n) {
      const source = noiseSource(n.time);
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.Q.value = 1.2;
      const [from, to] = n.rising ? [500, 3200] : [1400, 320];
      band.frequency.setValueAtTime(from, n.time);
      band.frequency.exponentialRampToValueAtTime(to, n.time + n.dur);
      const amp = ctx.createGain();
      source.connect(band).connect(amp).connect(dest);
      swell(amp.gain, n.time, n.vel * 0.16, n.dur * 0.5);
      fall(amp.gain, n.time + n.dur * 0.6, n.dur * 0.6);
      finish([source], amp, n.time + n.dur * 1.6 + 0.2);
    },
  };

  // MIDI drum notes onto the kit.
  const kit = (midi) => (midi <= 36 ? 'kick' : midi === 38 || midi === 40 || midi === 37 || midi === 39 ? 'rim' : midi >= 42 && midi <= 59 ? 'hat' : 'tick');

  return {
    names: Object.keys(voices),
    /** Voices that should stay out of the reverb. */
    isDry: (name) => name === 'bass' || name === 'sub' || name === 'kick' || name === 'grind' || name === 'thud',
    play(name, dest, note) {
      let voice = name;
      if (name === 'kit') voice = kit(note.midi);
      (voices[voice] || voices.pluck)(dest, { tone: 0.5, vel: 0.6, dur: 0.3, ...note });
    },
    kit,
  };
}

/** A generated room: decaying noise that darkens as it fades. */
export function impulseResponse(ctx, seconds) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const predelay = Math.floor(ctx.sampleRate * 0.014);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    let a = (7 + channel * 101) >>> 0;
    let low = 0;
    for (let i = predelay; i < length; i++) {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      const white = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
      const x = (i - predelay) / (length - predelay);
      low += (0.9 - 0.75 * x) * (white - low);
      data[i] = low * (1 - x) ** 2.2 * Math.exp(-3.2 * x);
    }
  }
  return buffer;
}
