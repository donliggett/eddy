// Demo content, so every kind of source can be heard with no files of your own.
//
// `eddy demo` renders these with a tiny offline synth (no samples, nothing copyrighted)
// and ingests them the same way your own material would be:
//
//   Harbor      an adaptive score: eight stems in two states (calm, flow) plus a riser
//   Glasshouse  a long-form bed: 32 seconds of texture, to be stretched to hours
//   Lantern     a MIDI file whose four tracks become score layers
//
// If ffmpeg is on the PATH, one stem is also made as FLAC and the bed as MP3, so all
// four accepted formats get exercised.

import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeMidi } from '../web/shared/midi.js';
import { mulberry32 } from '../web/shared/rng.js';

const RATE = 44100;
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

/** Add a note to `out`. Anything past the end wraps to the start, so loops are seamless. */
function tone(out, start, length, midi, { gain = 0.1, attack = 0.01, release = 0.2, decay = 0, partials = [1] } = {}) {
  const frequency = hz(midi);
  const first = Math.floor(start * RATE);
  const total = Math.floor((length + release) * RATE);
  for (let i = 0; i < total; i++) {
    const t = i / RATE;
    let envelope = Math.min(1, t / attack);
    if (decay) envelope *= Math.exp(-t / decay);
    if (t > length) envelope *= 1 - (t - length) / release;
    let sample = 0;
    for (let k = 0; k < partials.length; k++) sample += partials[k] * Math.sin(2 * Math.PI * frequency * (k + 1) * t);
    out[(first + i) % out.length] += sample * envelope * gain;
  }
}

function noise(out, start, length, random, { gain = 0.1, decay = 0.03, shape = null, highpass = 0.9 } = {}) {
  const first = Math.floor(start * RATE);
  const total = Math.floor(length * RATE);
  let previous = 0;
  let filtered = 0;
  for (let i = 0; i < total; i++) {
    const t = i / RATE;
    const white = random() * 2 - 1;
    filtered = highpass * (filtered + white - previous);
    previous = white;
    const envelope = shape ? shape(t / length) : Math.exp(-t / decay);
    out[(first + i) % out.length] += filtered * envelope * gain;
  }
}

function kick(out, start, gain = 0.5) {
  const first = Math.floor(start * RATE);
  const total = Math.floor(0.35 * RATE);
  let phase = 0;
  for (let i = 0; i < total; i++) {
    const t = i / RATE;
    const frequency = 46 + 110 * Math.exp(-t / 0.035);
    phase += (2 * Math.PI * frequency) / RATE;
    out[(first + i) % out.length] += Math.sin(phase) * Math.exp(-t / 0.11) * gain;
  }
}

/** 16-bit mono WAV. */
export function wavBytes(samples) {
  let peak = 0;
  for (const x of samples) peak = Math.max(peak, Math.abs(x));
  const scale = peak > 0.95 ? 0.95 / peak : 1;
  const bytes = Buffer.alloc(44 + samples.length * 2);
  bytes.write('RIFF', 0, 'latin1');
  bytes.writeUInt32LE(36 + samples.length * 2, 4);
  bytes.write('WAVEfmt ', 8, 'latin1');
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(RATE, 24);
  bytes.writeUInt32LE(RATE * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36, 'latin1');
  bytes.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i] * scale)) * 32767), 44 + i * 2);
  }
  return bytes;
}

// ---- Harbor: D major, 96 BPM, four bars -------------------------------------------------

const BPM = 96;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const CHORDS = [
  { pad: [50, 57, 62, 66], bass: 38, tones: [62, 66, 69, 74] },   // D
  { pad: [47, 54, 62, 66], bass: 35, tones: [59, 62, 66, 71] },   // Bm
  { pad: [43, 55, 62, 67], bass: 31, tones: [59, 62, 67, 71] },   // G
  { pad: [45, 57, 61, 64], bass: 33, tones: [57, 61, 64, 69] },   // A
];

function harborStems() {
  const make = () => new Float32Array(Math.round(BAR * 4 * RATE));
  const random = mulberry32(96);
  const stems = {};

  const calmPad = make();
  const flowPad = make();
  CHORDS.forEach((chord, bar) => {
    for (const midi of chord.pad) {
      tone(calmPad, bar * BAR, BAR - 0.3, midi, { gain: 0.085, attack: 0.7, release: 0.9, partials: [1, 0.3, 0.1] });
      tone(flowPad, bar * BAR, BAR - 0.2, midi, { gain: 0.05, attack: 0.25, release: 0.6, partials: [1, 0.5, 0.33, 0.25, 0.2] });
      tone(flowPad, bar * BAR, BAR - 0.2, midi + 12, { gain: 0.02, attack: 0.4, release: 0.6, partials: [1, 0.4] });
    }
  });
  stems.calm_pad_i1 = calmPad;
  stems.flow_pad_i1 = flowPad;

  const calmKeys = make();
  CHORDS.forEach((chord, bar) => {
    chord.tones.forEach((midi, beat) => {
      tone(calmKeys, bar * BAR + beat * BEAT, 0.5, midi, { gain: 0.13, attack: 0.008, release: 1.2, decay: 0.7, partials: [1, 0.25] });
    });
  });
  stems.calm_keys_i3 = calmKeys;

  const calmLead = make();
  for (const [beat, beats, midi] of [[0, 2, 78], [2, 2, 81], [4, 2, 78], [6, 2, 74], [8, 1.5, 71], [9.5, 1, 74], [10.5, 1.5, 79], [12, 3, 76]]) {
    tone(calmLead, beat * BEAT, beats * BEAT * 0.9, midi, { gain: 0.11, attack: 0.02, release: 0.9, decay: 1.4, partials: [1, 0.45, 0.15] });
  }
  stems.calm_lead_i4 = calmLead;

  const flowBass = make();
  CHORDS.forEach((chord, bar) => {
    for (let eighth = 0; eighth < 8; eighth++) {
      tone(flowBass, bar * BAR + eighth * BEAT / 2, 0.2, chord.bass + (eighth === 6 ? 12 : 0), {
        gain: eighth % 2 ? 0.2 : 0.27, attack: 0.006, release: 0.08, decay: 0.3, partials: [1, 0.55, 0.3, 0.12],
      });
    }
  });
  stems.flow_bass_i2 = flowBass;

  const flowPulse = make();
  CHORDS.forEach((chord, bar) => {
    for (let step = 0; step < 16; step++) {
      if (step % 4 === 3) continue;
      tone(flowPulse, bar * BAR + step * BEAT / 4, 0.08, chord.tones[(step * 3) % 4] + 12, {
        gain: step % 4 === 0 ? 0.09 : 0.06, attack: 0.004, release: 0.1, decay: 0.09, partials: [1, 0.6, 0.35, 0.2],
      });
    }
  });
  stems.flow_pulse_i3 = flowPulse;

  const flowDrums = make();
  for (let beat = 0; beat < 16; beat++) {
    kick(flowDrums, beat * BEAT, 0.45);
    noise(flowDrums, beat * BEAT + BEAT / 2, 0.12, random, { gain: 0.12, decay: 0.025 });
    if (beat % 2 === 1) noise(flowDrums, beat * BEAT + BEAT * 0.75, 0.08, random, { gain: 0.05, decay: 0.015 });
  }
  stems.flow_drums_i4 = flowDrums;

  const flowLead = make();
  for (const [beat, beats, midi] of [
    [0, 1, 78], [1, 0.5, 81], [1.5, 1.5, 83], [3, 1, 81], [4, 1.5, 78], [5.5, 0.5, 76], [6, 2, 74],
    [8, 1, 79], [9, 0.5, 78], [9.5, 1.5, 74], [11, 1, 79], [12, 1, 76], [13, 1, 73], [14, 2, 76],
  ]) {
    tone(flowLead, beat * BEAT, beats * BEAT * 0.85, midi, { gain: 0.1, attack: 0.01, release: 0.35, decay: 0.8, partials: [1, 0.5, 0.3, 0.12] });
  }
  stems.flow_lead_i4 = flowLead;

  // One bar of rising air, played into the switch to "flow".
  const riser = new Float32Array(Math.round(BAR * RATE));
  noise(riser, 0, BAR - 0.02, random, { gain: 0.16, shape: (x) => x * x * x, highpass: 0.97 });
  stems.flow_riser = riser;
  return stems;
}

// ---- Glasshouse: a texture with a dark half and a bright half ---------------------------

function glasshouse() {
  const seconds = 32;
  const out = new Float32Array(seconds * RATE);
  const random = mulberry32(2026);
  const scale = [0, 2, 4, 7, 9];
  const pick = (low, octaves) => low + 12 * Math.floor(random() * octaves) + scale[Math.floor(random() * scale.length)];
  for (let i = 0; i < 46; i++) {
    const start = random() * 15;
    tone(out, start, 2 + random() * 3, pick(38, 2), { gain: 0.035, attack: 1.2, release: 2.2, partials: [1, 0.2] });
  }
  for (let i = 0; i < 90; i++) {
    const start = 16 + random() * 14;
    tone(out, start, 0.8 + random() * 2, pick(62, 3), { gain: 0.05, attack: 0.3, release: 1.6, partials: [1, 0.5, 0.25, 0.12] });
  }
  noise(out, 16, 15.5, random, { gain: 0.012, shape: (x) => Math.sin(Math.PI * x), highpass: 0.98 });
  return out;
}

// ---- Lantern: A minor, 84 BPM, eight bars of MIDI ---------------------------------------

function lantern() {
  const chords = [[57, 60, 64], [53, 57, 60], [55, 60, 64], [55, 59, 62]];
  const roots = [45, 41, 36, 43];
  const pad = [];
  const bass = [];
  const pulse = [];
  for (let bar = 0; bar < 8; bar++) {
    const chord = chords[bar % 4];
    for (const midi of chord) pad.push([bar * 4, 3.9, midi, 0.55]);
    bass.push([bar * 4, 1.9, roots[bar % 4], 0.7], [bar * 4 + 2, 1.9, roots[bar % 4], 0.6]);
    for (let eighth = 0; eighth < 8; eighth++) {
      pulse.push([bar * 4 + eighth / 2, 0.22, chord[[0, 1, 2, 1, 0, 2, 1, 2][eighth]] + 12, eighth % 2 ? 0.45 : 0.6]);
    }
  }
  const lead = [
    [0, 2, 76, 0.7], [2, 1, 74, 0.6], [3, 1, 72, 0.6], [4, 3, 69, 0.7], [8, 2, 72, 0.65], [10, 2, 76, 0.7], [12, 4, 74, 0.65],
    [16, 2, 79, 0.75], [18, 1, 76, 0.6], [19, 1, 74, 0.6], [20, 3, 72, 0.7], [24, 2, 69, 0.65], [26, 2, 72, 0.65], [28, 4, 69, 0.7],
  ];
  return writeMidi({
    bpm: 84,
    tracks: [
      { name: 'pad', program: 89, notes: pad },
      { name: 'bass', program: 38, notes: bass },
      { name: 'pulse', program: 12, notes: pulse },
      { name: 'lead', program: 80, notes: lead },
    ],
  });
}

export const hasFfmpeg = () => {
  try {
    return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0;
  } catch {
    return false;
  }
};

function convert(from, to, args = []) {
  const result = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', from, ...args, to], { stdio: 'ignore', windowsHide: true });
  return result.status === 0;
}

/**
 * Render the demo sources into `folder` (replacing what is there).
 * @returns {{ stems: string, bed: string, midi: string, formats: string[] }}
 */
export function renderDemo(folder, { ffmpeg = hasFfmpeg() } = {}) {
  rmSync(folder, { recursive: true, force: true });
  const stemFolder = join(folder, 'harbor');
  mkdirSync(stemFolder, { recursive: true });
  const formats = ['WAV', 'MIDI'];

  for (const [name, samples] of Object.entries(harborStems())) {
    writeFileSync(join(stemFolder, `${name}.wav`), wavBytes(samples));
  }
  if (ffmpeg && convert(join(stemFolder, 'flow_bass_i2.wav'), join(stemFolder, 'flow_bass_i2.flac'))) {
    rmSync(join(stemFolder, 'flow_bass_i2.wav'));
    formats.push('FLAC');
  }

  let bed = join(folder, 'glasshouse.wav');
  writeFileSync(bed, wavBytes(glasshouse()));
  if (ffmpeg && convert(bed, join(folder, 'glasshouse.mp3'), ['-codec:a', 'libmp3lame', '-q:a', '4'])) {
    rmSync(bed);
    bed = join(folder, 'glasshouse.mp3');
    formats.push('MP3');
  }

  const midi = join(folder, 'lantern.mid');
  writeFileSync(midi, lantern());
  return { stems: stemFolder, bed, midi, formats };
}

export const DEMO_MODES = [
  {
    name: 'Harbor',
    feel: 'Demo adaptive score: stems in two states, calm and flow. Raise energy to cross over.',
    controls: { energy: 0.3, density: 0.45, brightness: 0.6, tension: 0.12, pulse: 0.5, space: 0.4, melody: 0.5, volume: 0.55 },
    source: { type: 'score', id: 'harbor' },
    behavior: { drift: 0.02, typingPullback: 0.3 },
  },
  {
    name: 'Glasshouse',
    feel: 'Demo long-form bed: half a minute of texture stretched over hours.',
    controls: { energy: 0.3, density: 0.4, brightness: 0.5, tension: 0.1, pulse: 0, space: 0.7, melody: 0.2, volume: 0.55 },
    source: { type: 'bed', id: 'glasshouse' },
    behavior: { drift: 0.03, typingPullback: 0.15 },
  },
  {
    name: 'Lantern',
    feel: 'Demo MIDI score: four tracks as layers, played by Eddy\'s own voices.',
    controls: { energy: 0.45, density: 0.6, brightness: 0.5, tension: 0.15, pulse: 0.5, space: 0.5, melody: 0.5, volume: 0.55 },
    source: { type: 'score', id: 'lantern' },
    behavior: { drift: 0.02, typingPullback: 0.3 },
  },
];

/**
 * Render and ingest the demo.
 * @param {{ folder: string, ingest: (path, options) => Promise<object>|object, saveMode: (mode) => Promise<object>|object, log?: Function }} hooks
 */
export async function installDemo({ folder, ingest, saveMode, log = () => {} }) {
  const made = renderDemo(folder);
  log(`rendered demo sources in ${folder} (${made.formats.join(', ')})`);
  const results = [
    await ingest(made.stems, { name: 'Harbor', replace: true, key: 'D' }),
    await ingest(made.bed, { name: 'Glasshouse', replace: true, key: 'D' }),
    await ingest(made.midi, { name: 'Lantern', replace: true }),
  ];
  for (const result of results) {
    log(`ingested ${result.kind} "${result.id}"`);
    for (const note of result.notes) log(`  ${note}`);
  }
  for (const mode of DEMO_MODES) {
    await saveMode(mode);
    log(`saved mode "${mode.name}"`);
  }
  return { formats: made.formats, items: results };
}
