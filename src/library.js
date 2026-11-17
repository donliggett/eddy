// The library: ingesting what a user feeds Eddy, and listing it.
//
// Two shapes of content:
//
//   score  layered stems grouped into states (a folder of WAV, FLAC or MP3 files, or a
//          MIDI file whose tracks become layers). Tags come from file and folder names,
//          or from a score.json the user wrote.
//   bed    one piece of audio (or a MIDI file) to be stretched into a long, slow bed.
//
// Ingesting copies the files into <home>/library and writes a manifest next to them.
// The manifests are plain JSON on purpose: edit them to fix a tempo, move an anchor or
// retag a layer. Formats: eddy-score/1 (web/shared/scoremodel.js) and eddy-bed/1.

import { copyFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { estimateKey, parseKey } from '../web/shared/music.js';
import { parseMidi, pitchHistogram } from '../web/shared/midi.js';
import { BED_FORMAT, evenScenes } from '../web/shared/scenes.js';
import { ROLE_ENTRY, SCORE_FORMAT, normalizeScore } from '../web/shared/scoremodel.js';
import { audioInfo, isAudio, isMidi } from './audioinfo.js';
import { slug } from './store.js';

const ROLE_WORDS = {
  pad: 'pad', pads: 'pad', strings: 'pad', drone: 'pad', chords: 'pad', synth: 'pad', organ: 'pad',
  texture: 'texture', fx: 'texture', atmos: 'texture', noise: 'texture', amb: 'texture', ambience: 'texture', field: 'texture',
  bass: 'bass', sub: 'bass',
  keys: 'keys', piano: 'keys', rhodes: 'keys', guitar: 'keys', gtr: 'keys',
  pulse: 'pulse', arp: 'pulse', seq: 'pulse', pluck: 'pulse', ostinato: 'pulse',
  drums: 'drums', drum: 'drums', perc: 'drums', percussion: 'drums', beat: 'drums', kick: 'drums', hats: 'drums', kit: 'drums',
  lead: 'melody', melody: 'melody', mel: 'melody', vox: 'melody', vocal: 'melody', theme: 'melody', solo: 'melody',
};

const STINGER_WORDS = new Set(['stinger', 'transition', 'riser', 'fill', 'sweep']);

// Where a state sits in mood space if its name gives a hint.
const STATE_HINTS = [
  [/^(calm|rest|low|ambient|quiet|soft|still|idle|intro|chill|sparse)$/, { energy: 0.2, tension: 0.1 }],
  [/^(mid|flow|cruise|work|medium|groove|steady|walk)$/, { energy: 0.5, tension: 0.2 }],
  [/^(high|drive|peak|intense|full|busy|push|climax|run)$/, { energy: 0.85, tension: 0.3 }],
  [/^(tense|dark|combat|danger|alert|stress|storm)$/, { energy: 0.6, tension: 0.85 }],
];

const VOICE_FOR_ROLE = { pad: 'pad', texture: 'air', bass: 'bass', keys: 'keys', pulse: 'pluck', melody: 'glass', drums: 'kit' };

/** Read tags out of a stem's path: state, role, intensity level, tempo, stinger. */
export function readStemName(relativePath) {
  const parts = relativePath.split(/[\\/]/);
  const file = parts.pop();
  const stem = file.replace(/\.[^.]+$/, '');
  const tokens = stem.toLowerCase().split(/[\s_\-.]+/).filter(Boolean);
  const tags = { state: null, role: null, level: null, bpm: null, stinger: false, label: stem };
  if (parts.length) tags.state = slug(parts[parts.length - 1]);
  const rest = [];
  for (const token of tokens) {
    let match;
    if ((match = /^(\d{2,3})bpm$/.exec(token))) tags.bpm = Number(match[1]);
    else if ((match = /^(?:i|int|l|lvl|level)([1-5])$/.exec(token))) tags.level = Number(match[1]);
    else if (STINGER_WORDS.has(token)) tags.stinger = true;
    else if (ROLE_WORDS[token] && !tags.role) tags.role = ROLE_WORDS[token];
    else rest.push(token);
  }
  // A lone trailing digit is a level too: "calm_pad_2".
  if (tags.level === null && rest.length && /^[1-5]$/.test(rest[rest.length - 1])) tags.level = Number(rest.pop());
  tags.candidate = rest.length ? slug(rest[0]) : null;
  return tags;
}

function walk(folder, depth = 0) {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = join(folder, entry.name);
    if (entry.isDirectory()) {
      if (depth < 2) found.push(...walk(full, depth + 1));
    } else if (isAudio(full) || isMidi(full)) {
      found.push(full);
    }
  }
  return found.sort();
}

/** Tempo and loop length for a stem of `duration` seconds, assuming whole bars in 4/4. */
export function guessTempo(duration, bpm = null) {
  if (bpm) return { tempo: bpm, bars: Math.max(1, Math.round((duration * bpm) / 240)), assumed: false };
  // Exactly one power-of-two bar count puts the tempo in 70..140.
  for (const bars of [1, 2, 4, 8, 16, 32, 64, 128]) {
    const tempo = (bars * 240) / duration;
    if (tempo >= 70 && tempo < 140) return { tempo: Math.round(tempo * 100) / 100, bars, assumed: true };
  }
  return { tempo: 100, bars: Math.max(1, Math.round((duration * 100) / 240)), assumed: true };
}

function anchorsFor(stateIds) {
  if (stateIds.length <= 1) return stateIds.map(() => ({}));
  return stateIds.map((id, index) => {
    for (const [pattern, anchor] of STATE_HINTS) if (pattern.test(id)) return anchor;
    return { energy: Math.round((0.15 + (0.7 * index) / (stateIds.length - 1)) * 100) / 100 };
  });
}

function trackRole(track) {
  if (track.channel === 9) return 'drums';
  for (const token of track.name.toLowerCase().split(/[\s_\-.]+/)) if (ROLE_WORDS[token]) return ROLE_WORDS[token];
  const notes = track.notes;
  const meanPitch = notes.reduce((sum, n) => sum + n[2], 0) / notes.length;
  const meanLength = notes.reduce((sum, n) => sum + n[1], 0) / notes.length;
  let overlaps = 0;
  for (let i = 1; i < notes.length; i++) if (notes[i][0] < notes[i - 1][0] + notes[i - 1][1] - 0.01) overlaps++;
  const polyphonic = overlaps / notes.length > 0.3;
  if (polyphonic) return meanLength >= 1.5 ? 'pad' : 'keys';
  if (meanPitch < 50) return 'bass';
  return meanLength < 0.4 ? 'pulse' : 'melody';
}

export class Library {
  constructor(store) {
    this.store = store;
    store.ensure('library', 'scores');
    store.ensure('library', 'beds');
  }

  folder(kind) {
    if (kind !== 'score' && kind !== 'bed') throw new Error('kind must be "score" or "bed"');
    return kind === 'score' ? 'library/scores' : 'library/beds';
  }

  manifestName(kind) {
    return kind === 'score' ? 'score.json' : 'bed.json';
  }

  get(kind, id) {
    if (!id || slug(id) !== id) return null;
    return this.store.readJson(`${this.folder(kind)}/${id}/${this.manifestName(kind)}`);
  }

  /** A short listing for menus and for agents. */
  list() {
    const summarise = (kind) => this.store.list(this.folder(kind))
      .filter((entry) => entry.isDirectory())
      .map((entry) => this.get(kind, entry.name))
      .filter(Boolean)
      .map((m) => (kind === 'score'
        ? {
          id: m.id, name: m.name, tempo: m.tempo, states: m.states.map((s) => s.id), layers: m.layers.length,
          from: m.midi ? 'midi' : 'stems', key: m.key || null,
        }
        : {
          id: m.id, name: m.name, from: m.kind, source_seconds: m.duration, stretch: m.stretch,
          plays_for_minutes: Math.round((m.duration * m.stretch) / 60), scenes: m.scenes.length, analysed: Boolean(m.analysed),
        }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { scores: summarise('score'), beds: summarise('bed') };
  }

  /** The absolute path of a file inside a library item, or null if it would escape it. */
  mediaPath(kind, id, file) {
    if (slug(id) !== id) return null;
    const root = this.store.path(this.folder(kind), id);
    const full = resolve(root, file);
    if (full !== root && !full.startsWith(root + sep)) return null;
    return existsSync(full) ? full : null;
  }

  uniqueId(kind, name, replace) {
    const base = slug(name) || kind;
    if (replace) {
      this.store.trash(`${this.folder(kind)}/${base}`);
      return base;
    }
    let id = base;
    for (let n = 2; this.store.exists(this.folder(kind), id); n++) id = `${base}-${n}`;
    return id;
  }

  /**
   * Ingest a file or folder.
   * @param {string} path
   * @param {{ kind?: 'score'|'bed', name?: string, bpm?: number, key?: string, stretch?: number, replace?: boolean }} options
   * @returns {{ kind, id, name, notes: string[] }}
   */
  ingest(path, options = {}) {
    const source = resolve(path);
    if (!existsSync(source)) throw new Error(`nothing at ${source}`);
    const info = statSync(source);
    let kind = options.kind;
    if (kind && kind !== 'score' && kind !== 'bed') throw new Error('kind must be "score" or "bed"');
    if (options.key && !parseKey(options.key)) throw new Error(`could not read the key "${options.key}" (try "D", "F#:minor", "Bb dorian")`);
    if (options.bpm !== undefined && !(options.bpm >= 20 && options.bpm <= 300)) throw new Error('bpm must be between 20 and 300');

    if (info.isDirectory()) {
      if (kind === 'bed') throw new Error('a bed is one file; give the file, not a folder');
      return this.ingestStems(source, options);
    }
    if (basename(source).toLowerCase() === 'score.json') return this.ingestStems(resolve(source, '..'), options);
    if (isMidi(source)) return (kind === 'bed' ? this.ingestMidiBed(source, options) : this.ingestMidiScore(source, options));
    if (isAudio(source)) return (kind === 'score' ? this.ingestStems(source, options) : this.ingestAudioBed(source, options));
    throw new Error(`${extname(source) || 'that file type'} is not supported. Eddy accepts WAV, FLAC, MP3 and MIDI.`);
  }

  ingestStems(source, options) {
    const single = statSync(source).isFile();
    const root = single ? resolve(source, '..') : source;
    const files = single ? [source] : walk(root);
    const notes = [];
    const authored = single ? null : (existsSync(join(root, 'score.json')) ? JSON.parse(readFileSync(join(root, 'score.json'), 'utf8')) : null);
    const audio = files.filter(isAudio);
    if (!audio.length) {
      const midi = files.filter(isMidi);
      if (midi.length) return this.ingestMidiScore(midi[0], options);
      throw new Error(`no WAV, FLAC or MP3 files in ${root}`);
    }

    const name = options.name || (authored && authored.name) || basename(single ? source.replace(/\.[^.]+$/, '') : root);
    const id = this.uniqueId('score', name, options.replace);
    const target = this.store.ensure('library', 'scores', id);

    // Copy every stem in flat, keeping names unique.
    const stems = audio.map((full, index) => {
      const rel = relative(root, full);
      const flat = rel.split(/[\\/]/).join('__');
      copyFileSync(full, join(target, flat));
      const info = audioInfo(full);
      return { rel, file: flat, info, tags: readStemName(rel), index };
    });

    let manifest;
    if (authored) {
      // The user's manifest refers to files by their path in the folder.
      const flatOf = new Map(stems.map((s) => [s.rel.split(sep).join('/'), s.file]));
      const fix = (file) => flatOf.get(String(file).split(/[\\/]/).join('/')) || file;
      manifest = {
        ...authored,
        id,
        name,
        layers: (authored.layers || []).map((layer) => ({ ...layer, file: fix(layer.file) })),
        transitions: authored.transitions ? {
          ...authored.transitions,
          stingers: (authored.transitions.stingers || []).map((s) => ({ ...s, file: fix(s.file) })),
        } : undefined,
      };
      notes.push('used the score.json in the folder');
    } else {
      // States: a subfolder names one; otherwise a leading word shared by several files.
      const loops = stems.filter((s) => !s.tags.stinger);
      const byFolder = loops.some((s) => s.tags.state);
      let stateOf;
      if (byFolder) {
        stateOf = (s) => s.tags.state || 'main';
      } else {
        const counts = new Map();
        for (const s of loops) if (s.tags.candidate) counts.set(s.tags.candidate, (counts.get(s.tags.candidate) || 0) + 1);
        const named = counts.size >= 2 && loops.every((s) => s.tags.candidate);
        stateOf = (s) => (named ? s.tags.candidate : 'main');
      }
      const stateIds = [...new Set(loops.map(stateOf))];
      const longest = Math.max(...loops.map((s) => s.info.duration));
      const taggedBpm = options.bpm || (stems.find((s) => s.tags.bpm) || { tags: {} }).tags.bpm || null;
      const tempo = guessTempo(longest, taggedBpm);
      if (tempo.assumed) {
        notes.push(`tempo read as ${tempo.tempo} BPM from the loop length (assuming ${tempo.bars} bars of 4/4); pass a bpm if that is wrong`);
      }
      const barSeconds = 240 / tempo.tempo;
      const anchors = anchorsFor(stateIds);

      manifest = {
        id,
        name,
        tempo: tempo.tempo,
        meter: 4,
        phraseBars: Math.min(4, tempo.bars),
        loopBars: tempo.bars,
        key: options.key ? parseKey(options.key) : null,
        intensity: { energy: 1, density: 1 },
        states: stateIds.map((stateId, i) => ({
          id: stateId,
          anchor: anchors[i],
          loopBars: Math.max(1, Math.round(Math.max(...loops.filter((s) => stateOf(s) === stateId).map((s) => s.info.duration)) / barSeconds)),
        })),
        layers: loops.map((s, i) => {
          const role = s.tags.role || 'pad';
          return {
            id: `l${i}`,
            name: s.tags.label,
            file: s.file,
            state: stateOf(s),
            role,
            intensity: [s.tags.level ? (s.tags.level - 1) / 5 : ROLE_ENTRY[role], 1],
            bars: Math.max(1, Math.round(s.info.duration / barSeconds)),
          };
        }),
        transitions: {
          layerFadeBars: 1,
          crossfadeBars: 2,
          switchOn: 'phrase',
          stingers: stems.filter((s) => s.tags.stinger).map((s) => ({
            file: s.file,
            to: s.tags.candidate && stateIds.includes(s.tags.candidate) ? s.tags.candidate : '*',
            leadBars: Math.max(1, Math.round(s.info.duration / barSeconds)),
            gain: 0.8,
          })),
        },
      };
      // Something should always sound: the quietest layer of each state enters at zero.
      for (const stateId of stateIds) {
        const own = manifest.layers.filter((l) => l.state === stateId).sort((a, b) => a.intensity[0] - b.intensity[0]);
        if (own.length) own[0].intensity[0] = 0;
      }
      notes.push(`${stateIds.length} state${stateIds.length === 1 ? '' : 's'} (${stateIds.join(', ')}), ${manifest.layers.length} layers`);
    }

    const score = normalizeScore(manifest);
    // Keep the per-layer loop lengths that normalizeScore does not know about.
    score.layers.forEach((layer, i) => {
      const from = manifest.layers[i];
      const stem = stems.find((s) => s.file === layer.file);
      layer.bars = from.bars || (stem ? Math.max(1, Math.round(stem.info.duration / (240 / score.tempo))) : score.loopBars);
      if (layer.file && !stem) throw new Error(`score.json names "${layer.file}", which is not in the folder`);
    });
    this.store.writeJson(`library/scores/${id}/score.json`, score);
    return { kind: 'score', id, name: score.name, notes };
  }

  ingestMidiScore(source, options) {
    const song = parseMidi(readFileSync(source));
    if (!song.tracks.length) throw new Error('that MIDI file has no notes');
    const name = options.name || basename(source).replace(/\.[^.]+$/, '');
    const id = this.uniqueId('score', name, options.replace);
    const target = this.store.ensure('library', 'scores', id);
    copyFileSync(source, join(target, `source${extname(source).toLowerCase()}`));
    const notes = [];

    const tempo = options.bpm || song.bpm;
    const meter = song.meter[0] || 4;
    const loopBars = Math.max(1, Math.ceil(song.beats / meter - 0.01));
    const tagged = song.tracks.map((track) => readStemName(track.name || 'track'));
    const counts = new Map();
    for (const t of tagged) if (t.candidate) counts.set(t.candidate, (counts.get(t.candidate) || 0) + 1);
    const named = counts.size >= 2 && tagged.every((t) => t.candidate) && counts.size < song.tracks.length;
    const stateIds = named ? [...counts.keys()] : ['main'];
    const anchors = anchorsFor(stateIds);
    const key = options.key ? parseKey(options.key) : estimateKey(pitchHistogram(song));
    if (!options.key && key) notes.push(`key heard as ${['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'][key.root]} ${key.scale === 'aeolian' ? 'minor' : key.scale}`);

    const layers = song.tracks.map((track, i) => {
      const role = tagged[i].role || trackRole(track);
      return {
        id: `t${i}`,
        name: track.name || `Track ${i + 1}`,
        track: i,
        voice: VOICE_FOR_ROLE[role],
        state: named ? tagged[i].candidate : 'main',
        role,
        intensity: [tagged[i].level ? (tagged[i].level - 1) / 5 : ROLE_ENTRY[role], 1],
      };
    });
    for (const stateId of stateIds) {
      const own = layers.filter((l) => l.state === stateId).sort((a, b) => a.intensity[0] - b.intensity[0]);
      if (own.length) own[0].intensity[0] = 0;
    }
    const score = normalizeScore({
      id,
      name,
      tempo,
      meter,
      phraseBars: Math.min(4, loopBars),
      loopBars,
      key,
      states: stateIds.map((stateId, i) => ({ id: stateId, anchor: anchors[i] })),
      layers,
      midi: { file: 'notes.json', beats: loopBars * meter },
    });
    this.store.writeJson(`library/scores/${id}/notes.json`, song);
    this.store.writeJson(`library/scores/${id}/score.json`, score);
    notes.push(`${song.tracks.length} track${song.tracks.length === 1 ? '' : 's'} became layers: ${layers.map((l) => `${l.name} (${l.role})`).join(', ')}`);
    notes.push(`${tempo} BPM, loops every ${loopBars} bars; played by Eddy's own voices`);
    return { kind: 'score', id, name, notes };
  }

  ingestAudioBed(source, options) {
    const info = audioInfo(source);
    const name = options.name || basename(source).replace(/\.[^.]+$/, '');
    const id = this.uniqueId('bed', name, options.replace);
    const target = this.store.ensure('library', 'beds', id);
    const file = `source${extname(source).toLowerCase()}`;
    copyFileSync(source, join(target, file));
    // Slow enough that the whole source lasts at least two hours.
    const stretch = options.stretch || Math.max(4, Math.min(400, Math.ceil(7200 / info.duration)));
    const bed = {
      format: BED_FORMAT,
      id,
      name,
      kind: 'audio',
      source: file,
      duration: info.duration,
      stretch,
      scenes: evenScenes(info.duration),
      analysed: false,
      sceneMinutes: 5,
      crossfadeSeconds: 40,
      key: options.key ? parseKey(options.key) : null,
    };
    this.store.writeJson(`library/beds/${id}/bed.json`, bed);
    const notes = [
      `${Math.round(info.duration)} s of ${info.format.toUpperCase()} stretched ${stretch}x: about ${Math.round((info.duration * stretch) / 60)} minutes before it repeats`,
      'scenes are measured from the audio the first time a player loads it',
    ];
    if (info.estimated) notes.push('length estimated from the bitrate');
    return { kind: 'bed', id, name, notes };
  }

  ingestMidiBed(source, options) {
    const song = parseMidi(readFileSync(source));
    if (!song.tracks.length) throw new Error('that MIDI file has no notes');
    const name = options.name || basename(source).replace(/\.[^.]+$/, '');
    const id = this.uniqueId('bed', name, options.replace);
    const target = this.store.ensure('library', 'beds', id);
    copyFileSync(source, join(target, `source${extname(source).toLowerCase()}`));
    const duration = (song.beats * 60) / song.bpm;
    const stretch = options.stretch || Math.max(4, Math.min(64, Math.ceil(3600 / duration)));
    const bed = {
      format: BED_FORMAT,
      id,
      name,
      kind: 'midi',
      source: 'notes.json',
      duration: Math.round(duration * 1000) / 1000,
      stretch,
      scenes: evenScenes(duration),
      analysed: true,
      sceneMinutes: 5,
      crossfadeSeconds: 40,
      key: options.key ? parseKey(options.key) : estimateKey(pitchHistogram(song)),
    };
    this.store.writeJson(`library/beds/${id}/notes.json`, song);
    this.store.writeJson(`library/beds/${id}/bed.json`, bed);
    return {
      kind: 'bed', id, name,
      notes: [`${Math.round(duration)} s of MIDI stretched ${stretch}x and played as slow pads: about ${Math.round((duration * stretch) / 60)} minutes`],
    };
  }

  /** Keep the scenes a player measured from the audio. */
  saveBedAnalysis(id, scenes) {
    const bed = this.get('bed', id);
    if (!bed) throw new Error(`no bed "${id}"`);
    if (!Array.isArray(scenes) || !scenes.length || scenes.length > 32) throw new Error('scenes must be a list of 1 to 32 scenes');
    const clean = scenes.map((scene) => {
      const start = Number(scene.start);
      const end = Number(scene.end);
      if (!(start >= 0 && end > start && end <= bed.duration + 1)) throw new Error('a scene has a start or end outside the audio');
      return {
        start, end,
        energy: Math.max(0, Math.min(1, Number(scene.energy) || 0)),
        brightness: Math.max(0, Math.min(1, Number(scene.brightness) || 0)),
      };
    });
    this.store.writeJson(`library/beds/${id}/bed.json`, { ...bed, scenes: clean, analysed: true });
    return clean;
  }

  remove(kind, id) {
    if (!this.get(kind, id)) return null;
    return this.store.trash(`${this.folder(kind)}/${id}`);
  }
}

export { SCORE_FORMAT, BED_FORMAT };
