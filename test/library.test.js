import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { audioInfo } from '../src/audioinfo.js';
import { hasFfmpeg, renderDemo, wavBytes } from '../src/demo.js';
import { Library, guessTempo, readStemName } from '../src/library.js';
import { Store } from '../src/store.js';
import { parseMidi, writeMidi } from '../web/shared/midi.js';
import { estimateKey, parseKey } from '../web/shared/music.js';
import { analyseScenes, pickScene } from '../web/shared/scenes.js';
import { intensityOf, layerLevel, mixFor, normalizeScore, pickState } from '../web/shared/scoremodel.js';
import { tempHome } from './helpers.js';

const ffmpeg = hasFfmpeg();
const demoFolder = join(tempHome(), 'demo');
const demo = renderDemo(demoFolder, { ffmpeg });

function freshLibrary() {
  const store = new Store(tempHome());
  return { store, library: new Library(store) };
}

test('stem names carry the tags', () => {
  assert.deepEqual(
    (({ state, role, level, stinger, candidate }) => ({ state, role, level, stinger, candidate }))(readStemName('calm_pad_i1.wav')),
    { state: null, role: 'pad', level: 1, stinger: false, candidate: 'calm' },
  );
  assert.equal(readStemName('Drive - Drums - L4.flac').role, 'drums');
  assert.equal(readStemName('Drive - Drums - L4.flac').level, 4);
  assert.equal(readStemName('peak/lead 96bpm.mp3').state, 'peak');
  assert.equal(readStemName('peak/lead 96bpm.mp3').bpm, 96);
  assert.equal(readStemName('peak/lead 96bpm.mp3').role, 'melody');
  assert.equal(readStemName('flow_riser.wav').stinger, true);
  assert.equal(readStemName('calm_keys_2.wav').level, 2);
});

test('tempo is read from the loop length when nobody says', () => {
  assert.deepEqual(guessTempo(10), { tempo: 96, bars: 4, assumed: true });
  assert.deepEqual(guessTempo(16), { tempo: 120, bars: 8, assumed: true });
  assert.deepEqual(guessTempo(10, 48), { tempo: 48, bars: 2, assumed: false });
});

test('WAV header: duration, rate, channels', () => {
  const info = audioInfo(join(demo.stems, 'calm_pad_i1.wav'));
  assert.equal(info.format, 'wav');
  assert.equal(info.duration, 10);
  assert.equal(info.sampleRate, 44100);
  assert.equal(info.channels, 1);
});

test('FLAC and MP3 headers', { skip: !ffmpeg && 'ffmpeg is not installed' }, () => {
  const flac = audioInfo(join(demo.stems, 'flow_bass_i2.flac'));
  assert.equal(flac.format, 'flac');
  assert.equal(flac.duration, 10);
  assert.equal(flac.sampleRate, 44100);
  const mp3 = audioInfo(demo.bed);
  assert.equal(mp3.format, 'mp3');
  assert.ok(Math.abs(mp3.duration - 32) < 0.2, `about 32 s (got ${mp3.duration})`);
});

test('a folder of stems becomes an adaptive score', () => {
  const { library, store } = freshLibrary();
  const result = library.ingest(demo.stems, { name: 'Harbor', key: 'D' });
  assert.equal(result.kind, 'score');
  assert.equal(result.id, 'harbor');
  const score = library.get('score', 'harbor');
  assert.equal(score.format, 'eddy-score/1');
  assert.equal(score.tempo, 96);
  assert.equal(score.loopBars, 4);
  assert.deepEqual(score.states.map((s) => s.id), ['calm', 'flow']);
  assert.deepEqual(score.states[0].anchor, { energy: 0.2, tension: 0.1 });
  assert.equal(score.layers.length, 8);
  assert.deepEqual(score.key, { root: 2, scale: 'major' });
  const drums = score.layers.find((l) => l.role === 'drums');
  assert.equal(drums.state, 'flow');
  assert.deepEqual(drums.intensity, [0.6, 1]);
  assert.equal(drums.bars, 4);
  const calmPad = score.layers.find((l) => l.name === 'calm_pad_i1');
  assert.deepEqual(calmPad.intensity, [0, 1], 'the first layer of a state always sounds');
  assert.equal(score.transitions.stingers.length, 1);
  assert.equal(score.transitions.stingers[0].to, 'flow');
  assert.equal(score.transitions.stingers[0].leadBars, 1);
  for (const layer of score.layers) assert.ok(library.mediaPath('score', 'harbor', layer.file), `${layer.file} was copied`);
  assert.ok(store.exists('library', 'scores', 'harbor', 'score.json'));
  assert.equal(library.list().scores[0].layers, 8);
});

test('subfolders name the states, and a second ingest gets its own id', () => {
  const root = join(tempHome(), 'Night Shift');
  mkdirSync(join(root, 'low'), { recursive: true });
  mkdirSync(join(root, 'high'), { recursive: true });
  const loop = wavBytes(new Float32Array(44100 * 8).fill(0.01));
  writeFileSync(join(root, 'low', 'pad.wav'), loop);
  writeFileSync(join(root, 'low', 'bass.wav'), loop);
  writeFileSync(join(root, 'high', 'pad.wav'), loop);
  writeFileSync(join(root, 'high', 'drums 120bpm.wav'), loop);
  const { library } = freshLibrary();
  const first = library.ingest(root);
  assert.equal(first.id, 'night-shift');
  const score = library.get('score', 'night-shift');
  assert.deepEqual(score.states.map((s) => s.id).sort(), ['high', 'low']);
  assert.equal(score.tempo, 120);
  assert.equal(score.loopBars, 4);
  assert.deepEqual(score.states.find((s) => s.id === 'high').anchor, { energy: 0.85, tension: 0.3 });
  assert.equal(library.ingest(root).id, 'night-shift-2');
});

test('a hand-written score.json is honored', () => {
  const root = join(tempHome(), 'authored');
  mkdirSync(root, { recursive: true });
  const loop = wavBytes(new Float32Array(44100 * 4).fill(0.01));
  writeFileSync(join(root, 'a.wav'), loop);
  writeFileSync(join(root, 'b.wav'), loop);
  writeFileSync(join(root, 'score.json'), JSON.stringify({
    name: 'Authored',
    tempo: 60,
    intensity: { tension: 1 },
    states: [{ id: 'one', anchor: { tension: 0.2 } }, { id: 'two', anchor: { tension: 0.8 }, enter: { on: 'bar' } }],
    layers: [{ file: 'a.wav', state: 'one', role: 'pad' }, { file: 'b.wav', state: 'two', role: 'melody', intensity: [0.5, 1], gain: 0.7 }],
  }));
  const { library } = freshLibrary();
  library.ingest(root);
  const score = library.get('score', 'authored');
  assert.equal(score.tempo, 60);
  assert.deepEqual(score.intensity, { tension: 1 });
  assert.equal(score.states[1].enter.on, 'bar');
  assert.equal(score.layers[1].gain, 0.7);
  assert.equal(score.layers[0].bars, 1);
  writeFileSync(join(root, 'score.json'), JSON.stringify({ name: 'Broken', layers: [{ file: 'missing.wav' }] }));
  assert.throws(() => library.ingest(root), /not in the folder/);
});

test('MIDI round-trips, and a MIDI file becomes a score with a layer per track', () => {
  const song = parseMidi(readFileSync(demo.midi));
  assert.equal(song.bpm, 84);
  assert.equal(song.beats, 32);
  assert.deepEqual(song.tracks.map((t) => t.name), ['pad', 'bass', 'pulse', 'lead']);
  assert.equal(song.tracks[0].notes.length, 24);
  assert.deepEqual(song.tracks[1].notes[0], [0, 1.9, 45, 0.7].map((x, i) => (i === 3 ? Math.round(0.7 * 127) / 127 : x)));
  const again = parseMidi(writeMidi(song));
  assert.deepEqual(again.tracks.map((t) => t.notes.length), song.tracks.map((t) => t.notes.length));

  const { library } = freshLibrary();
  const result = library.ingest(demo.midi, { name: 'Lantern' });
  assert.equal(result.kind, 'score');
  const score = library.get('score', 'lantern');
  assert.equal(score.tempo, 84);
  assert.equal(score.loopBars, 8);
  assert.deepEqual(score.layers.map((l) => l.role), ['pad', 'bass', 'pulse', 'melody']);
  assert.deepEqual(score.layers.map((l) => l.voice), ['pad', 'bass', 'pluck', 'glass']);
  assert.equal(score.layers[0].intensity[0], 0);
  // Am F C G is as much C major as A minor; either reading puts gestures on the right notes.
  assert.ok(
    (score.key.root === 9 && score.key.scale === 'aeolian') || (score.key.root === 0 && score.key.scale === 'major'),
    `key heard as A minor or its relative major (got ${JSON.stringify(score.key)})`,
  );
  assert.ok(library.mediaPath('score', 'lantern', 'notes.json'));
});

test('one audio file becomes a long-form bed', () => {
  const { library } = freshLibrary();
  const result = library.ingest(demo.bed, { name: 'Glasshouse' });
  assert.equal(result.kind, 'bed');
  const bed = library.get('bed', 'glasshouse');
  assert.equal(bed.format, 'eddy-bed/1');
  assert.ok(Math.abs(bed.duration - 32) < 0.2);
  assert.ok(bed.duration * bed.stretch >= 7200, 'stretched to at least two hours');
  assert.equal(bed.analysed, false);
  assert.ok(bed.scenes.length >= 1);
  assert.equal(library.list().beds[0].id, 'glasshouse');

  const saved = library.saveBedAnalysis('glasshouse', [{ start: 0, end: 16, energy: 0.2, brightness: 0.1 }, { start: 16, end: 32, energy: 0.9, brightness: 0.8 }]);
  assert.equal(saved.length, 2);
  assert.equal(library.get('bed', 'glasshouse').analysed, true);
  assert.throws(() => library.saveBedAnalysis('glasshouse', [{ start: 5, end: 500 }]), /outside the audio/);
});

test('a MIDI file can be a bed, and the kind can be forced', () => {
  const { library } = freshLibrary();
  assert.equal(library.ingest(demo.midi, { kind: 'bed', name: 'Slow lantern' }).kind, 'bed');
  assert.equal(library.get('bed', 'slow-lantern').kind, 'midi');
  assert.equal(library.ingest(join(demo.stems, 'calm_pad_i1.wav'), { kind: 'score' }).kind, 'score');
});

test('what is not accepted is refused clearly', () => {
  const { library } = freshLibrary();
  const text = join(tempHome(), 'notes.txt');
  writeFileSync(text, 'hello');
  assert.throws(() => library.ingest(text), /WAV, FLAC, MP3 and MIDI/);
  assert.throws(() => library.ingest(join(tempHome(), 'nothing-here')), /nothing at/);
  assert.throws(() => library.ingest(demo.stems, { kind: 'bed' }), /a bed is one file/);
  assert.throws(() => library.ingest(demo.bed, { key: 'H sharp' }), /could not read the key/);
  assert.equal(library.mediaPath('score', 'harbor', '../../config.json'), null, 'no climbing out of a library folder');
});

test('removing moves to trash', () => {
  const { library, store } = freshLibrary();
  library.ingest(demo.bed, { name: 'Glasshouse' });
  const moved = library.remove('bed', 'glasshouse');
  assert.ok(moved.includes('trash'));
  assert.equal(library.get('bed', 'glasshouse'), null);
  assert.ok(store.exists('trash'));
});

// ---- the score model -------------------------------------------------------------------

const score = normalizeScore({
  name: 'Model',
  states: [{ id: 'calm', anchor: { energy: 0.2 } }, { id: 'flow', anchor: { energy: 0.6 } }],
  layers: [
    { file: 'a', state: 'calm', role: 'pad', intensity: [0, 1] },
    { file: 'b', state: 'calm', role: 'melody', intensity: [0.4, 1] },
    { file: 'c', state: 'flow', role: 'drums', intensity: [0.3, 1] },
  ],
});
const mood = (values) => ({ energy: 0.3, density: 0.3, brightness: 0.5, tension: 0.1, pulse: 0.5, space: 0.5, melody: 0.5, volume: 0.5, ...values });

test('score states: nearest anchor wins, with hysteresis at the border', () => {
  assert.equal(pickState(score, mood({ energy: 0.1 })), 'calm');
  assert.equal(pickState(score, mood({ energy: 0.9 })), 'flow');
  assert.equal(pickState(score, mood({ energy: 0.42 }), 'calm'), 'calm', 'just over the middle: stay');
  assert.equal(pickState(score, mood({ energy: 0.42 }), 'flow'), 'flow');
  assert.equal(pickState(score, mood({ energy: 0.38 }), 'flow'), 'flow', 'just under the middle: stay');
  assert.equal(pickState(score, mood({ energy: 0.5 }), 'calm'), 'flow', 'clearly across: go');
});

test('score layers: intensity brings them in, roles follow melody and pulse', () => {
  assert.equal(intensityOf(score, mood({ energy: 0.6, density: 0.2 })), 0.4);
  const [pad, lead, drums] = score.layers;
  assert.equal(layerLevel(pad, 0, mood()), 1);
  assert.equal(layerLevel(lead, 0.2, mood()), 0, 'below its entry');
  assert.equal(layerLevel(lead, 0.8, mood()), 1);
  assert.equal(layerLevel(lead, 0.8, mood({ melody: 0 })), 0, 'the melody control mutes a melody layer');
  assert.equal(layerLevel(drums, 0.8, mood({ pulse: 0 })), 0, 'the pulse control mutes drums');
  const quiet = mixFor(score, 'calm', mood({ energy: 0.1, density: 0.1 }));
  assert.deepEqual(Object.keys(quiet), ['layer0', 'layer1']);
  assert.equal(quiet.layer0, 1);
  assert.equal(quiet.layer1, 0);
  const levels = [0.3, 0.36, 0.4, 0.44, 0.5].map((i) => layerLevel(lead, i, mood()));
  for (let i = 1; i < levels.length; i++) assert.ok(levels[i] >= levels[i - 1], 'a layer fades in, it does not snap');
});

test('score manifests are checked', () => {
  assert.throws(() => normalizeScore({ layers: [] }), /no layers/);
  assert.throws(() => normalizeScore({ layers: [{ file: 'a', state: 'nope' }] }), /is not a state/);
  assert.throws(() => normalizeScore({ intensity: { loudness: 1 }, layers: [{ file: 'a' }] }), /not a mood control/);
  assert.throws(() => normalizeScore({ tempo: 900, layers: [{ file: 'a' }] }), /tempo/);
});

// ---- bed scenes ------------------------------------------------------------------------

test('scenes are found where the audio changes, and tagged', () => {
  const rate = 8000;
  const samples = new Float32Array(rate * 60);
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    samples[i] = t < 30 ? 0.05 * Math.sin(2 * Math.PI * 110 * t) : 0.5 * Math.sin(2 * Math.PI * 1760 * t);
  }
  const scenes = analyseScenes(samples, rate, { count: 2 });
  assert.equal(scenes.length, 2);
  assert.ok(Math.abs(scenes[0].end - 30) <= 1, `the cut is at the change (got ${scenes[0].end})`);
  assert.equal(scenes[1].end, 60);
  assert.ok(scenes[0].energy < 0.2 && scenes[1].energy > 0.8);
  assert.ok(scenes[0].brightness < 0.2 && scenes[1].brightness > 0.8);

  assert.equal(pickScene(scenes, mood({ energy: 0.1, brightness: 0.2 })), 0);
  assert.equal(pickScene(scenes, mood({ energy: 0.9, brightness: 0.8 })), 1);
  assert.equal(pickScene(scenes, mood({ energy: 0.55, brightness: 0.5 }), 0), 0, 'a scene is not left for a marginal gain');
});

test('short and featureless audio still gets sensible scenes', () => {
  const rate = 8000;
  assert.equal(analyseScenes(new Float32Array(rate * 4).fill(0.1), rate).length, 1);
  const flat = analyseScenes(new Float32Array(rate * 100).fill(0.1), rate);
  assert.equal(flat.length, 7);
  assert.equal(flat[0].start, 0);
  assert.equal(flat.at(-1).end, 100);
  for (let i = 1; i < flat.length; i++) assert.equal(flat[i].start, flat[i - 1].end, 'scenes tile the audio');
});

test('keys', () => {
  assert.deepEqual(parseKey('D'), { root: 2, scale: 'major' });
  assert.deepEqual(parseKey('F#:minor'), { root: 6, scale: 'aeolian' });
  assert.deepEqual(parseKey('Bb dorian'), { root: 10, scale: 'dorian' });
  assert.equal(parseKey('H sharp'), null);
  const cMajor = [4, 0, 2, 0, 3, 2, 0, 3, 0, 2, 0, 1];
  assert.deepEqual(estimateKey(cMajor), { root: 0, scale: 'major' });
  assert.equal(estimateKey(new Array(12).fill(0)), null);
});
