// Modes: a named preset of mood values, a sound palette, a source and a few behaviors.
//
// The five core modes ship here. A user can tune any of them (the tuned copy is saved
// to <home>/modes/<id>.json and can be reset) and can save modes of their own.

import { CONTROLS, clamp01, fullMood } from '../web/shared/controls.js';
import { PALETTE_IDS } from '../web/shared/palettes.js';
import { slug } from './store.js';

export const MODE_FORMAT = 'eddy-mode/1';

// What a mode may set besides mood values. Every field is optional.
//   drift          how far density, brightness, space and melody wander on their own (0 = fixed)
//   driftMinutes   how long one slow wander takes
//   fadeMinutes    above 0, the mode fades to silence over this long, then stops
//   typingPullback how far the music recedes while you type (0..1)
//   moments        how audible small gestures are (0 = ignore events)
//   voiceClear     keep the speech band clear, for spoken prompts
//   silence        how readily bars are left empty (0..1)
//   hooks          false: never repeat a melodic figure
//   even           true: flatten note-to-note dynamics
export const BEHAVIOR_DEFAULTS = {
  drift: 0.04,
  driftMinutes: 6,
  fadeMinutes: 0,
  typingPullback: 0.25,
  moments: 0.5,
  voiceClear: false,
  silence: 0,
  hooks: true,
  even: false,
};

export const CORE_MODES = [
  {
    id: 'drive',
    name: 'Drive',
    feel: 'Steady, forward motion; stays clear of navigation prompts',
    controls: { energy: 0.7, density: 0.55, brightness: 0.55, tension: 0.22, pulse: 0.85, space: 0.3, melody: 0.35, volume: 0.62 },
    palette: 'motorik',
    behavior: { drift: 0.05, typingPullback: 0, moments: 0.4, voiceClear: true },
  },
  {
    id: 'debug',
    name: 'Debug',
    feel: 'Low-key and even; nothing hooky that pulls attention',
    controls: { energy: 0.35, density: 0.35, brightness: 0.35, tension: 0.2, pulse: 0.35, space: 0.45, melody: 0.08, volume: 0.5 },
    palette: 'lowlight',
    behavior: { drift: 0.03, typingPullback: 0.25, moments: 0.7, hooks: false, even: true },
  },
  {
    id: 'write',
    name: 'Write',
    feel: 'Sparse and roomy; silence is allowed',
    controls: { energy: 0.2, density: 0.18, brightness: 0.45, tension: 0.1, pulse: 0.05, space: 0.8, melody: 0.3, volume: 0.5 },
    palette: 'paper',
    behavior: { drift: 0.04, typingPullback: 0.6, moments: 0.4, silence: 0.5 },
  },
  {
    id: 'focus',
    name: 'Focus',
    feel: 'Close to static, very slow drift',
    controls: { energy: 0.25, density: 0.3, brightness: 0.3, tension: 0.1, pulse: 0, space: 0.55, melody: 0, volume: 0.5 },
    palette: 'stillwater',
    behavior: { drift: 0.02, driftMinutes: 15, typingPullback: 0.1, moments: 0.2, hooks: false, even: true },
  },
  {
    id: 'wind-down',
    name: 'Wind down',
    feel: 'Warm, gradually fading',
    controls: { energy: 0.22, density: 0.3, brightness: 0.25, tension: 0.08, pulse: 0.08, space: 0.7, melody: 0.22, volume: 0.5 },
    palette: 'ember',
    behavior: { drift: 0.03, fadeMinutes: 45, typingPullback: 0.2, moments: 0.2 },
  },
].map((mode) => normalizeMode({ ...mode, core: true }));

const CORE_IDS = new Set(CORE_MODES.map((m) => m.id));

function normalizeSource(source) {
  if (!source || source.type === 'synth' || !source.type) return { type: 'synth' };
  if (source.type !== 'score' && source.type !== 'bed') throw new Error('mode.source.type must be "synth", "score" or "bed"');
  if (!source.id || typeof source.id !== 'string') throw new Error(`mode.source.id is needed for a ${source.type}`);
  return { type: source.type, id: source.id };
}

/** Validate a mode and fill its defaults. Throws an Error that says what is wrong. */
export function normalizeMode(input) {
  if (!input || typeof input !== 'object') throw new Error('mode must be an object');
  const name = String(input.name || '').trim();
  if (!name) throw new Error('mode.name is missing');
  const id = input.id ? slug(input.id) : slug(name);
  if (!id) throw new Error('mode.name must contain letters or digits');
  if (input.palette !== undefined && !PALETTE_IDS.includes(input.palette)) {
    throw new Error(`mode.palette must be one of ${PALETTE_IDS.join(', ')}`);
  }
  const behavior = { ...BEHAVIOR_DEFAULTS };
  for (const [key, value] of Object.entries(input.behavior || {})) {
    if (!(key in BEHAVIOR_DEFAULTS)) throw new Error(`mode.behavior.${key} is not a known behavior`);
    if (typeof BEHAVIOR_DEFAULTS[key] === 'boolean') behavior[key] = Boolean(value);
    else if (!Number.isFinite(value) || value < 0) throw new Error(`mode.behavior.${key} must be a number, 0 or more`);
    else behavior[key] = value;
  }
  for (const key of ['typingPullback', 'moments', 'silence']) behavior[key] = clamp01(behavior[key]);
  behavior.drift = Math.min(0.2, behavior.drift);

  const learned = {};
  for (const control of CONTROLS) {
    const value = input.learned && input.learned[control];
    if (Number.isFinite(value) && value !== 0) learned[control] = Math.max(-0.3, Math.min(0.3, Math.round(value * 1000) / 1000));
  }
  return {
    format: MODE_FORMAT,
    id,
    name,
    feel: String(input.feel || '').slice(0, 200),
    core: Boolean(input.core),
    controls: fullMood(input.controls || {}),
    palette: input.palette || 'lowlight',
    source: normalizeSource(input.source),
    behavior,
    learned,
  };
}

/** The mood a mode starts from: its values plus what feedback has taught it. */
export function moodOf(mode) {
  const mood = {};
  for (const control of CONTROLS) mood[control] = clamp01(mode.controls[control] + (mode.learned[control] || 0));
  return fullMood(mood);
}

export class Modes {
  constructor(store) {
    this.store = store;
    this.modes = new Map();
    for (const mode of CORE_MODES) this.modes.set(mode.id, mode);
    for (const entry of store.list('modes')) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const saved = store.readJson(`modes/${entry.name}`);
      if (!saved) continue;
      try {
        const mode = normalizeMode({ ...saved, core: CORE_IDS.has(slug(saved.id || saved.name)) });
        mode.tuned = mode.core;
        this.modes.set(mode.id, mode);
      } catch (error) {
        console.error(`[eddy] skipped modes/${entry.name}: ${error.message}`);
      }
    }
  }

  all() {
    const core = CORE_MODES.map((m) => this.modes.get(m.id));
    const custom = [...this.modes.values()].filter((m) => !m.core).sort((a, b) => a.name.localeCompare(b.name));
    return [...core, ...custom];
  }

  get(id) {
    return this.modes.get(slug(id)) || null;
  }

  /** Find by id or by name, forgiving of case and spacing ("Wind Down", "wind_down"). */
  find(text) {
    const wanted = slug(text);
    return this.modes.get(wanted) || [...this.modes.values()].find((m) => slug(m.name) === wanted) || null;
  }

  /** Save a custom mode, or a tuned copy of a core mode. Returns the stored mode. */
  save(input) {
    const mode = normalizeMode(input);
    mode.core = CORE_IDS.has(mode.id);
    if (mode.core) {
      const original = CORE_MODES.find((m) => m.id === mode.id);
      mode.name = original.name;
      if (!mode.feel) mode.feel = original.feel;
      mode.tuned = true;
    }
    this.modes.set(mode.id, mode);
    const { tuned, ...stored } = mode;
    this.store.writeJson(`modes/${mode.id}.json`, stored);
    return mode;
  }

  /** Remove a custom mode, or put a core mode back to how it shipped. */
  remove(id) {
    const mode = this.get(id);
    if (!mode) return null;
    this.store.trash(`modes/${mode.id}.json`);
    if (mode.core) {
      const original = CORE_MODES.find((m) => m.id === mode.id);
      this.modes.set(mode.id, original);
      return { reset: true, mode: original };
    }
    this.modes.delete(mode.id);
    return { removed: true, mode };
  }

  /** Shift what a mode has learned from feedback. `deltas` is { control: change }. */
  learn(id, deltas) {
    const mode = this.get(id);
    if (!mode) return null;
    const learned = { ...mode.learned };
    for (const [control, delta] of Object.entries(deltas)) {
      if (!CONTROLS.includes(control) || !Number.isFinite(delta)) continue;
      learned[control] = (learned[control] || 0) + delta;
    }
    return this.save({ ...mode, learned });
  }
}
