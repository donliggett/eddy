// The desk: the one place that knows what should be playing.
//
// Agents (through MCP), the player's own buttons, the command line and passive mode
// all call the same methods here, each saying who they are (`actor`). The desk decides
// whether the change is allowed (a hold stops agents and passive mode, never the user),
// works out the new target, and publishes a snapshot. Players ease toward the snapshot
// on bar lines; the desk never touches audio.

import { EventEmitter } from 'node:events';
import { CONTROLS, NUDGE_SIZES, applyOffsets, clamp01, fullMood, moodDistance, sumOffsets } from '../web/shared/controls.js';
import { PALETTE_IDS } from '../web/shared/palettes.js';
import { Context, validateSignals } from './context.js';
import { FEEDBACK_TAGS, LEARN_RATE, deltasFor, tagsFromNote } from './feedback.js';
import { moodOf } from './modes.js';
import { Autopilot, PASSIVE_DEFAULTS, eveningOffsets, infer, levelOffsets, reactiveOffsets } from './passive.js';

/** Thrown when a hold refuses a change. `held` carries the hold for the reply. */
export class HeldError extends Error {
  constructor(message, held) {
    super(message);
    this.name = 'HeldError';
    this.held = held;
  }
}

/** Thrown for a request that cannot be carried out as asked. The message is for the caller. */
export class DeskError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DeskError';
  }
}

// Events a coding tool or agent can send, and the gesture each becomes.
// The player decides the notes; this is only the kind of gesture.
export const MOMENTS = {
  tests_passed: { gesture: 'resolve', about: 'A quiet resolve.' },
  build_succeeded: { gesture: 'resolve', about: 'A quiet resolve.' },
  fixed: { gesture: 'resolve', about: 'A quiet resolve.' },
  task_done: { gesture: 'lift', about: 'A short rising figure and a warm swell.' },
  committed: { gesture: 'lift', about: 'A short rising figure.' },
  deployed: { gesture: 'lift', about: 'A short rising figure.' },
  milestone: { gesture: 'lift', about: 'A short rising figure and a warm swell.' },
  tests_failed: { gesture: 'dip', about: 'A soft, low, unresolved step. Not a buzzer.' },
  build_failed: { gesture: 'dip', about: 'A soft, low, unresolved step.' },
  error: { gesture: 'dip', about: 'A soft, low, unresolved step.' },
  message: { gesture: 'ping', about: 'One soft note.' },
  reminder: { gesture: 'ping', about: 'One soft note.' },
  saved: { gesture: 'shimmer', about: 'Two high, faint notes.' },
  idea: { gesture: 'shimmer', about: 'Two high, faint notes.' },
  break: { gesture: 'breath', about: 'The music closes and dips for two bars, then returns.' },
  deep_breath: { gesture: 'breath', about: 'The music closes and dips for two bars, then returns.' },
};

export const MOMENT_TYPES = Object.keys(MOMENTS);
export const GESTURES = ['resolve', 'lift', 'dip', 'ping', 'shimmer', 'breath'];

const MINUTE = 60000;

export class Desk extends EventEmitter {
  /**
   * @param {{ store, modes, library, now?: () => number, settings?: object }} options
   */
  constructor({ store, modes, library, now = Date.now, settings = {} }) {
    super();
    this.store = store;
    this.modes = modes;
    this.library = library;
    this.now = now;
    this.settings = { ...PASSIVE_DEFAULTS, ...settings };
    this.context = new Context(now);
    this.autopilot = new Autopilot(this.settings);

    this.rev = 0;
    this.playing = true;
    this.stopReason = null;
    this.modeId = 'focus';
    this.mood = moodOf(modes.get('focus'));
    this.sourceOverride = null;
    this.paletteOverride = null;
    this.modeSince = now();
    this.hold = null;
    this.ducked = null;
    this.passive = { enabled: false, reason: null, level: 'normal', suggests: null };
    this.offsets = {};
    this.offsetParts = {};
    this.transition = { kind: 'start', on: 'now', bars: 0, by: 'system', at: now() };
    this.players = new Map();
    this.recentMoments = [];
    this.momentSeq = 0;
    this.lastGestureAt = {};
    this.restore();
  }

  // ---- persistence -------------------------------------------------------------------

  restore() {
    const saved = this.store.readJson('state.json');
    if (!saved) return;
    const mode = saved.modeId && this.modes.get(saved.modeId);
    if (mode) {
      this.modeId = mode.id;
      this.mood = fullMood(saved.mood || {}, moodOf(mode));
    }
    if (saved.sourceOverride && this.sourceExists(saved.sourceOverride)) this.sourceOverride = saved.sourceOverride;
    if (mode && PALETTE_IDS.includes(saved.paletteOverride)) this.paletteOverride = saved.paletteOverride;
    if (saved.hold && saved.hold.until > this.now()) this.hold = saved.hold;
    this.passive.enabled = Boolean(saved.passive);
    this.playing = saved.playing !== false;
    // A fade starts over on a restart rather than resuming halfway down.
    this.modeSince = this.now();
  }

  persist() {
    this.store.writeJson('state.json', {
      modeId: this.modeId,
      mood: this.mood,
      sourceOverride: this.sourceOverride,
      paletteOverride: this.paletteOverride,
      hold: this.hold,
      passive: this.passive.enabled,
      playing: this.playing,
    });
  }

  // ---- reading -----------------------------------------------------------------------

  get mode() {
    return this.modes.get(this.modeId) || this.modes.get('focus');
  }

  sourceExists(source) {
    if (!source || source.type === 'synth') return true;
    return Boolean(this.library && this.library.get(source.type, source.id));
  }

  /** The source that should sound: the override if any, else the mode's, else the synth. */
  source() {
    const wanted = this.sourceOverride || this.mode.source;
    if (this.sourceExists(wanted)) return wanted;
    return { type: 'synth', missing: wanted };
  }

  activeHold() {
    if (this.hold && this.hold.until <= this.now()) this.hold = null;
    return this.hold;
  }

  /** Everything a player needs to play, and the UI needs to draw. */
  snapshot() {
    const mode = this.mode;
    const hold = this.activeHold();
    return {
      rev: this.rev,
      at: this.now(),
      playing: this.playing,
      stopReason: this.stopReason,
      mode: {
        id: mode.id,
        name: mode.name,
        feel: mode.feel,
        core: mode.core,
        tuned: Boolean(mode.tuned),
        // The palette in use: the one chosen for now, else the mode's own.
        palette: this.paletteOverride || mode.palette,
        ownPalette: mode.palette,
        behavior: mode.behavior,
        base: moodOf(mode),
        since: this.modeSince,
      },
      source: this.source(),
      mood: this.mood,
      offsets: this.offsets,
      offsetParts: this.offsetParts,
      effective: applyOffsets(this.mood, this.offsets),
      transition: this.transition,
      duck: this.ducked,
      hold,
      passive: { ...this.passive },
      context: this.context.describe(),
      players: this.players.size,
      current: this.playerStatus(),
    };
  }

  playerStatus() {
    let latest = null;
    for (const player of this.players.values()) {
      if (!latest || player.seenAt > latest.seenAt) latest = player;
    }
    return latest ? latest.status : null;
  }

  /** The compact view an agent reads. */
  describe() {
    const snap = this.snapshot();
    const status = snap.current;
    const hold = snap.hold;
    const offsets = {};
    for (const [part, values] of Object.entries(this.offsetParts)) {
      if (Object.keys(values).length) offsets[part] = values;
    }
    return {
      playing: snap.playing,
      ...(snap.stopReason ? { stopped_because: snap.stopReason } : {}),
      mode: { id: snap.mode.id, name: snap.mode.name, feel: snap.mode.feel, palette: snap.mode.palette },
      source: snap.source,
      mood: {
        target: snap.mood,
        effective: snap.effective,
        sounding: status ? status.current : null,
      },
      offsets,
      transport: status ? { tempo: status.tempo, bar: status.bar, chord: status.chord, settled: status.settled } : null,
      last_change: {
        kind: snap.transition.kind,
        by: snap.transition.by,
        seconds_ago: Math.round((this.now() - snap.transition.at) / 1000),
        lands: describeLanding(snap.transition),
      },
      hold: hold ? {
        minutes_left: Math.max(1, Math.round((hold.until - this.now()) / MINUTE)),
        until: new Date(hold.until).toISOString(),
        set_by: hold.by,
        reason: hold.reason || null,
        moments_allowed: hold.moments,
      } : null,
      passive: {
        enabled: snap.passive.enabled,
        suggests: snap.passive.suggests,
        because: snap.passive.reason,
        level: snap.passive.level,
      },
      context: Object.fromEntries(Object.entries(snap.context).map(([name, entry]) => [name, entry.value])),
      player: {
        connected: snap.players > 0,
        count: snap.players,
        audio: status ? status.audio : null,
        ...(snap.players === 0 ? { hint: 'No player is open, so nothing is sounding. Ask the user to open the player page or run `eddy desktop`.' } : {}),
      },
      recent_moments: this.recentMoments.slice(-5).map((m) => ({ type: m.type, seconds_ago: Math.round((this.now() - m.at) / 1000) })),
    };
  }

  // ---- guarding ----------------------------------------------------------------------

  /** Refuse agents and passive mode while a hold is on. The user is never refused. */
  guard(actor, what) {
    if (actor === 'user') return;
    const hold = this.activeHold();
    if (!hold) return;
    const minutes = Math.max(1, Math.round((hold.until - this.now()) / MINUTE));
    throw new HeldError(
      `Held: the user asked for no changes for another ${minutes} minute${minutes === 1 ? '' : 's'}`
      + `${hold.reason ? ` (${hold.reason})` : ''}. Not done: ${what}. Leave it be until the hold ends; do not retry.`,
      hold,
    );
  }

  publish(transition, actor = 'system') {
    this.rev += 1;
    if (transition) this.transition = { ...transition, by: actor, at: this.now() };
    this.offsets = sumOffsets(...Object.values(this.offsetParts));
    this.persist();
    const snapshot = this.snapshot();
    this.emit('state', snapshot);
    return snapshot;
  }

  // ---- steering ----------------------------------------------------------------------

  setMode(name, { actor = 'agent', on = 'phrase', reason = null } = {}) {
    const mode = this.modes.find(name);
    if (!mode) {
      throw new DeskError(`There is no mode called "${name}". Modes: ${this.modes.all().map((m) => m.id).join(', ')}.`);
    }
    this.guard(actor, `switch to ${mode.name}`);
    if (!['phrase', 'bar', 'now'].includes(on)) on = 'phrase';
    const changed = mode.id !== this.modeId;
    this.modeId = mode.id;
    this.mood = moodOf(mode);
    this.sourceOverride = null;
    this.paletteOverride = null;
    this.modeSince = this.now();
    this.offsetParts.fade = {};
    if (!this.playing && actor === 'user') this.resume();
    if (actor !== 'passive' && this.passive.enabled) this.autopilot.override(this.passive.suggests);
    if (actor !== 'passive') this.refreshOffsets();
    this.publish({ kind: 'mode', on, bars: 4, reason }, actor);
    return { mode: mode.id, name: mode.name, changed, lands: describeLanding(this.transition) };
  }

  /** Set some controls to exact values. */
  setMood(values, { actor = 'agent', bars = 4, on = 'bar' } = {}) {
    const clean = this.checkControls(values, 0, 1);
    this.guard(actor, 'change the mood');
    const before = { ...this.mood };
    this.mood = fullMood({ ...this.mood, ...clean });
    this.publish({ kind: 'mood', on, bars: Math.max(0, Math.min(32, bars)) }, actor);
    return { changed: diff(before, this.mood), mood: this.mood, lands: describeLanding(this.transition) };
  }

  /** Move some controls by a relative amount. */
  nudge(deltas, { actor = 'agent', bars = 2 } = {}) {
    const clean = this.checkControls(deltas, -1, 1);
    this.guard(actor, 'nudge the mood');
    const before = { ...this.mood };
    const next = { ...this.mood };
    for (const [name, delta] of Object.entries(clean)) next[name] = clamp01(next[name] + delta);
    this.mood = fullMood(next);
    this.publish({ kind: 'nudge', on: 'bar', bars }, actor);
    return { changed: diff(before, this.mood), mood: this.mood, lands: describeLanding(this.transition) };
  }

  checkControls(values, min, max) {
    if (!values || typeof values !== 'object') throw new DeskError('Give at least one mood control.');
    const clean = {};
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined || value === null) continue;
      if (!CONTROLS.includes(name)) throw new DeskError(`"${name}" is not a mood control. Controls: ${CONTROLS.join(', ')}.`);
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new DeskError(`${name} must be a number from ${min} to ${max}.`);
      }
      clean[name] = value;
    }
    if (!Object.keys(clean).length) throw new DeskError(`Give at least one mood control: ${CONTROLS.join(', ')}.`);
    return clean;
  }

  setSource(source, { actor = 'agent' } = {}) {
    if (!source || !['synth', 'score', 'bed'].includes(source.type)) {
      throw new DeskError('source.type must be "synth", "score" or "bed".');
    }
    const wanted = source.type === 'synth' ? { type: 'synth' } : { type: source.type, id: String(source.id || '') };
    if (!this.sourceExists(wanted)) {
      throw new DeskError(`There is no ${wanted.type} with id "${wanted.id}" in the library. Use list_library to see what is there.`);
    }
    if (source.palette !== undefined && source.palette !== null) {
      if (source.type !== 'synth') throw new DeskError('A palette only applies to the built-in synth (type "synth").');
      if (!PALETTE_IDS.includes(source.palette)) throw new DeskError(`There is no palette called "${source.palette}". Palettes: ${PALETTE_IDS.join(', ')}.`);
    }
    this.guard(actor, 'change the sound source');
    this.sourceOverride = wanted;
    // A palette chosen here lasts, like the source, until the mode changes or is saved.
    if (source.palette) this.paletteOverride = source.palette === this.mode.palette ? null : source.palette;
    this.publish({ kind: 'source', on: 'phrase', bars: 4 }, actor);
    return {
      source: wanted,
      ...(wanted.type === 'synth' ? { palette: this.paletteOverride || this.mode.palette } : {}),
      lands: 'next phrase line, crossfading',
    };
  }

  /** Drop the level quickly for a while (a spoken prompt, a quick word with someone). */
  duck({ seconds = 8, depth = 0.8, release = false, actor = 'agent' } = {}) {
    if (release) {
      this.ducked = null;
      this.publish({ kind: 'duck', on: 'now', bars: 0 }, actor);
      return { ducked: false };
    }
    const length = Math.max(1, Math.min(600, Number(seconds) || 8));
    this.ducked = { depth: clamp01(Number.isFinite(depth) ? depth : 0.8), until: this.now() + length * 1000 };
    this.publish({ kind: 'duck', on: 'now', bars: 0 }, actor);
    return { ducked: true, seconds: length, depth: this.ducked.depth };
  }

  /** Fade out and stop. Always allowed: less sound is never the wrong side of a hold. */
  stop({ fadeSeconds = 4, actor = 'agent', reason = null } = {}) {
    this.playing = false;
    this.stopReason = reason;
    this.publish({ kind: 'stop', on: 'now', bars: 0, fadeSeconds: Math.max(0, Math.min(60, Number(fadeSeconds) || 0)) }, actor);
    return { playing: false };
  }

  resume() {
    this.playing = true;
    this.stopReason = null;
    this.modeSince = this.now();
    this.offsetParts.fade = {};
  }

  play({ actor = 'agent' } = {}) {
    this.guard(actor, 'start playing');
    this.resume();
    this.publish({ kind: 'play', on: 'now', bars: 0 }, actor);
    return { playing: true };
  }

  // ---- respecting the user -----------------------------------------------------------

  setHold({ minutes, reason = null, moments = true, actor = 'agent' } = {}) {
    const length = Number(minutes);
    if (!Number.isFinite(length) || length < 1 || length > 1440) throw new DeskError('minutes must be a number from 1 to 1440.');
    const existing = this.activeHold();
    if (existing && existing.by === 'user' && actor !== 'user') {
      throw new HeldError('The user set this hold in the player; only they can change it there.', existing);
    }
    this.hold = {
      until: this.now() + length * MINUTE,
      by: actor === 'user' ? 'user' : 'agent',
      reason: reason ? String(reason).slice(0, 80) : null,
      moments: moments !== false,
      setAt: this.now(),
    };
    this.publish({ kind: 'hold', on: 'now', bars: 0 }, actor);
    return { held: true, minutes: length, until: new Date(this.hold.until).toISOString(), moments_allowed: this.hold.moments };
  }

  releaseHold({ actor = 'agent' } = {}) {
    const hold = this.activeHold();
    if (!hold) return { held: false, note: 'There was no hold.' };
    if (hold.by === 'user' && actor !== 'user') {
      throw new HeldError('The user set this hold in the player; only they can release it there.', hold);
    }
    this.hold = null;
    this.publish({ kind: 'hold', on: 'now', bars: 0 }, actor);
    return { held: false };
  }

  // ---- moments -----------------------------------------------------------------------

  moment({ type, intensity = 0.6, actor = 'agent' } = {}) {
    const key = String(type || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
    const known = MOMENTS[key];
    const gesture = known ? known.gesture : GESTURES.includes(key) ? key : null;
    if (!gesture) {
      throw new DeskError(`"${type}" is not a moment Eddy knows. Moments: ${MOMENT_TYPES.join(', ')}. Or name a gesture directly: ${GESTURES.join(', ')}.`);
    }
    if (key === 'tests_passed') this.context.set({ tests: 'passing' }, actor);
    if (key === 'tests_failed') this.context.set({ tests: 'failing' }, actor);

    const hold = this.activeHold();
    const level = clamp01(Number.isFinite(intensity) ? intensity : 0.6) * this.mode.behavior.moments;
    const now = this.now();
    let skipped = null;
    if (!this.playing) skipped = 'nothing is playing';
    else if (hold && !hold.moments && actor !== 'user') skipped = 'a hold is on and it includes moments';
    else if (level <= 0.01) skipped = `${this.mode.name} ignores moments`;
    else if (now - (this.lastGestureAt[gesture] || 0) < 1500) skipped = 'the same gesture just played';
    else if (this.players.size === 0) skipped = 'no player is open';
    if (skipped) return { played: false, why: skipped };

    this.lastGestureAt[gesture] = now;
    const event = { id: ++this.momentSeq, type: key, gesture, intensity: Math.round(level * 100) / 100, at: now };
    this.recentMoments.push(event);
    if (this.recentMoments.length > 20) this.recentMoments.shift();
    this.emit('moment', event);
    return { played: true, gesture, about: known ? known.about : undefined };
  }

  // ---- learning ----------------------------------------------------------------------

  feedback({ note = '', tags = [], actor = 'agent' } = {}) {
    const text = String(note || '').slice(0, 200);
    const given = Array.isArray(tags) ? tags : [];
    for (const tag of given) {
      if (!(tag in FEEDBACK_TAGS)) throw new DeskError(`"${tag}" is not a feedback tag. Tags: ${Object.keys(FEEDBACK_TAGS).join(', ')}.`);
    }
    const all = [...new Set([...given, ...tagsFromNote(text)])];
    if (!text && !all.length) throw new DeskError('Give a note in the user\'s words, or at least one tag.');
    const deltas = deltasFor(all);
    const mode = this.mode;
    const before = { ...this.mood };
    const held = Boolean(this.activeHold()) && actor !== 'user';

    const learnDeltas = {};
    for (const [control, delta] of Object.entries(deltas)) learnDeltas[control] = delta * LEARN_RATE;
    if (all.includes('just_right')) {
      // What is playing is right: lean the mode toward it.
      const base = moodOf(mode);
      for (const control of CONTROLS) {
        const gap = this.mood[control] - base[control];
        if (Math.abs(gap) > 0.02) learnDeltas[control] = (learnDeltas[control] || 0) + gap * 0.3;
      }
    }
    if (Object.keys(learnDeltas).length) this.modes.learn(mode.id, learnDeltas);

    if (!held && Object.keys(deltas).length) {
      const next = { ...this.mood };
      for (const [control, delta] of Object.entries(deltas)) next[control] = clamp01(next[control] + delta);
      this.mood = fullMood(next);
      this.publish({ kind: 'feedback', on: 'bar', bars: 2 }, actor);
    } else {
      this.publish(null, actor);
    }
    this.store.appendLine('feedback.jsonl', {
      at: new Date(this.now()).toISOString(),
      mode: mode.id,
      note: text,
      tags: all,
      mood: before,
      context: Object.fromEntries(Object.entries(this.context.describe()).map(([name, entry]) => [name, entry.value])),
    });
    return {
      logged: true,
      understood: all,
      changed_now: held ? {} : diff(before, this.mood),
      learned: Object.keys(learnDeltas).length ? { mode: mode.id, leaning: this.modes.get(mode.id).learned } : null,
      ...(held ? { note: 'A hold is on, so nothing changed now; the mode will remember this.' } : {}),
      ...(!all.length ? { note: 'Logged, but no adjustment was recognized. Add tags to act on it.' } : {}),
    };
  }

  // ---- library of modes --------------------------------------------------------------

  /** Save the current sound as a mode (new, or updating an existing one). */
  saveMode({ name, feel, controls, palette, source, behavior } = {}) {
    const current = this.mode;
    const target = name ? this.modes.find(name) : current;
    const baseMode = target || current;
    let mode;
    try {
      mode = this.modes.save({
        id: target ? target.id : undefined,
        name: target ? target.name : name,
        feel: feel !== undefined ? feel : target ? target.feel : '',
        controls: controls ? fullMood(this.checkControls(controls, 0, 1), this.mood) : this.mood,
        palette: palette || this.paletteOverride || baseMode.palette,
        source: source || this.sourceOverride || baseMode.source,
        behavior: { ...baseMode.behavior, ...(behavior || {}) },
        // Saving bakes in what feedback taught: the saved values are the new starting point.
        learned: {},
      });
    } catch (error) {
      throw new DeskError(error.message);
    }
    if (!this.sourceExists(mode.source)) {
      throw new DeskError(`There is no ${mode.source.type} with id "${mode.source.id}" in the library.`);
    }
    // The playing mode now carries these choices itself.
    if (mode.id === this.modeId) {
      this.paletteOverride = null;
      this.sourceOverride = null;
    }
    this.publish(null, 'system');
    this.emit('modes');
    return { saved: mode.id, name: mode.name, created: !target, mode };
  }

  removeMode(name) {
    const mode = this.modes.find(name);
    if (!mode) throw new DeskError(`There is no mode called "${name}".`);
    const result = this.modes.remove(mode.id);
    if (result.removed && this.modeId === mode.id) {
      this.modeId = 'focus';
      this.mood = moodOf(this.mode);
      this.sourceOverride = null;
      this.paletteOverride = null;
      this.modeSince = this.now();
      this.publish({ kind: 'mode', on: 'phrase', bars: 4 }, 'user');
    } else {
      if (result.reset && this.modeId === mode.id) this.mood = moodOf(this.mode);
      this.publish(result.reset ? { kind: 'mood', on: 'bar', bars: 4 } : null, 'user');
    }
    this.emit('modes');
    return result.reset ? { reset: mode.id } : { removed: mode.id };
  }

  // ---- context and passive mode ------------------------------------------------------

  setPassive(enabled, { actor = 'agent' } = {}) {
    this.guard(actor, `turn passive mode ${enabled ? 'on' : 'off'}`);
    this.passive.enabled = Boolean(enabled);
    this.autopilot = new Autopilot(this.settings);
    if (!this.passive.enabled) {
      this.offsetParts.level = {};
      this.offsetParts.evening = {};
      this.passive.level = 'normal';
    }
    this.evaluate({ immediate: true });
    this.publish({ kind: 'passive', on: 'bar', bars: 2 }, actor);
    return { passive: this.passive.enabled, suggests: this.passive.suggests, because: this.passive.reason };
  }

  /** Take in signals. Returns what was accepted and what was refused, and why. */
  reportContext(signals, { source = 'agent' } = {}) {
    const { accepted, refused } = validateSignals(signals);
    if (Object.keys(accepted).length) {
      this.context.set(accepted, source);
      this.evaluate();
    }
    return { accepted, refused };
  }

  /** Recompute the reactive offsets. Returns true if they moved. */
  refreshOffsets() {
    const signals = this.context.current();
    const mode = this.mode;
    const parts = this.offsetParts;
    const before = sumOffsets(...Object.values(parts));
    parts.typing = reactiveOffsets(signals, mode.behavior, this.settings);
    parts.fade = this.fadeOffsets();
    const after = sumOffsets(...Object.values(parts));
    return moodDistance(before, after) > 0.004;
  }

  fadeOffsets() {
    const minutes = this.mode.behavior.fadeMinutes;
    if (!(minutes > 0) || !this.playing) return {};
    const progress = Math.min(1, (this.now() - this.modeSince) / (minutes * MINUTE));
    if (progress <= 0) return {};
    const round = (x) => Math.round(x * 1000) / 1000;
    return {
      volume: round(-this.mood.volume * progress),
      energy: round(-0.12 * progress),
      density: round(-0.15 * progress),
      brightness: round(-0.1 * progress),
      melody: round(-0.15 * progress),
    };
  }

  /**
   * Housekeeping, run every couple of seconds and after new signals: expire holds and
   * ducks, move the reactive offsets, let passive mode act. Publishes if anything changed.
   */
  evaluate({ immediate = false } = {}) {
    const now = this.now();
    let changed = false;
    let bars = 2;

    if (this.hold && this.hold.until <= now) {
      this.hold = null;
      changed = true;
    }
    if (this.ducked && this.ducked.until <= now) {
      this.ducked = null;
      changed = true;
    }
    for (const [id, player] of this.players) {
      if (now - player.seenAt > 12000) {
        this.players.delete(id);
        changed = true;
      }
    }

    const signals = this.context.current();
    const mode = this.mode;
    if (this.refreshOffsets()) {
      changed = true;
      bars = 1;
    }

    // A mode with a fade stops once it has faded all the way.
    if (this.playing && mode.behavior.fadeMinutes > 0 && now - this.modeSince >= mode.behavior.fadeMinutes * MINUTE) {
      this.playing = false;
      this.stopReason = `${mode.name} finished fading`;
      this.publish({ kind: 'stop', on: 'now', bars: 0, fadeSeconds: 6 }, 'system');
      return;
    }

    if (this.passive.enabled) {
      const inference = infer(signals, this.settings);
      const partsBefore = sumOffsets(this.offsetParts.level, this.offsetParts.evening);
      this.offsetParts.level = levelOffsets(inference.level);
      this.offsetParts.evening = eveningOffsets(signals, this.settings);
      if (moodDistance(partsBefore, sumOffsets(this.offsetParts.level, this.offsetParts.evening)) > 0.004) changed = true;
      if (this.passive.level !== inference.level || this.passive.suggests !== inference.mode || this.passive.reason !== inference.reason) {
        this.passive.level = inference.level;
        this.passive.suggests = inference.mode;
        this.passive.reason = inference.reason;
        changed = true;
      }
      if (!this.activeHold() && this.playing) {
        const next = this.autopilot.step(inference, this.modeId, now, immediate);
        if (next && this.modes.get(next)) {
          this.setMode(next, { actor: 'passive', reason: inference.modeReason });
          return;
        }
      }
    }
    if (changed) this.publish({ kind: 'reactive', on: 'bar', bars }, 'system');
  }

  // ---- players -----------------------------------------------------------------------

  /** A player reports what is actually sounding. */
  reportPlayer(id, status) {
    const isNew = !this.players.has(id);
    this.players.set(id, { status, seenAt: this.now() });
    if (isNew) this.publish(null, 'system');
  }

  dropPlayer(id) {
    if (this.players.delete(id)) this.publish(null, 'system');
  }
}

function diff(before, after) {
  const changed = {};
  for (const name of CONTROLS) {
    if (Math.abs(before[name] - after[name]) > 0.0005) changed[name] = { from: before[name], to: after[name] };
  }
  return changed;
}

export function describeLanding(transition) {
  if (!transition) return null;
  const { on, bars, kind } = transition;
  if (kind === 'stop') return `fading out over ${transition.fadeSeconds ?? 4} seconds`;
  if (kind === 'duck' || kind === 'hold' || kind === 'play') return 'immediately';
  const where = on === 'now' ? 'immediately' : on === 'phrase' ? 'from the next phrase line' : 'from the next bar line';
  if (kind === 'mode' || kind === 'source') return `${where}; the mood eases over ${bars} bars`;
  return bars > 0 ? `${where}, easing over ${bars} bar${bars === 1 ? '' : 's'}` : where;
}

export { NUDGE_SIZES };
