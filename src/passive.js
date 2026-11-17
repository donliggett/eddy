// Passive mode: choosing what to play from context alone.
//
// Two layers, both pure functions of the current signals:
//
//   infer()            which mode fits, and whether to step back (a call, being away)
//   reactiveOffsets()  small, quick moves inside a mode: receding while you type,
//                      thinning out when nobody is there
//
// Autopilot adds patience on top of infer(): a mode has to fit for a while before Eddy
// switches to it, so glancing at another window does not change the music.

const EDITING = new Set(['editor', 'terminal']);
const WRITING = new Set(['docs', 'notes']);

export const PASSIVE_DEFAULTS = {
  windDownHour: 21.5,     // 21:30
  morningHour: 5,
  thinAfterSeconds: 180,
  awayAfterSeconds: 900,
  asleepAfterSeconds: 2700,
  dwellSeconds: 45,
  minGapSeconds: 180,
};

const isLate = (hour, settings) => hour >= settings.windDownHour || hour < settings.morningHour;

/**
 * What the context suggests.
 * Returns { mode, reason, urgent, level } where
 *   mode    a core mode id, or null for "no opinion, keep what is playing"
 *   level   'normal' | 'hush' (step aside completely) | 'away' (quieter) | 'asleep' (silent)
 *   urgent  true to skip the usual wait before switching
 */
export function infer(signals, settings = PASSIVE_DEFAULTS) {
  const s = signals;
  const late = isLate(s.hour ?? 12, settings);
  const idle = s.idle_seconds ?? 0;

  if (s.car_connected === true || s.activity === 'driving') {
    return { mode: 'drive', reason: 'in the car', urgent: true, level: 'normal' };
  }

  let level = 'normal';
  let levelReason = null;
  if (s.activity === 'meeting' || s.app === 'call') [level, levelReason] = ['hush', 'on a call'];
  else if (s.calendar === 'busy') [level, levelReason] = ['hush', 'calendar shows busy'];
  else if (s.app === 'media' || s.app === 'game') [level, levelReason] = ['hush', 'something else is playing'];
  else if (s.activity === 'away' || idle >= settings.asleepAfterSeconds) [level, levelReason] = ['asleep', 'nobody here for a while'];
  else if (idle >= settings.awayAfterSeconds) [level, levelReason] = ['away', 'stepped away'];

  let mode = null;
  let reason = null;
  let urgent = false;
  if (s.activity === 'coding' || s.activity === 'debugging') [mode, reason, urgent] = ['debug', `told: ${s.activity}`, true];
  else if (s.activity === 'writing') [mode, reason, urgent] = ['write', 'told: writing', true];
  else if (s.activity === 'reading' || s.activity === 'focus') [mode, reason, urgent] = ['focus', `told: ${s.activity}`, true];
  else if (s.activity === 'winding_down') [mode, reason, urgent] = ['wind-down', 'told: winding down', true];
  else if (EDITING.has(s.app)) [mode, reason] = ['debug', s.app === 'terminal' ? 'terminal in focus' : 'code editor in focus'];
  else if (WRITING.has(s.app)) [mode, reason] = ['write', 'writing app in focus'];
  else if (s.calendar === 'focus_block') [mode, reason] = ['focus', 'calendar focus block'];
  else if (s.tests === 'failing') [mode, reason] = ['debug', 'tests are failing'];
  else if (late) [mode, reason] = ['wind-down', 'late in the day'];
  else if (s.app) [mode, reason] = [null, null];
  else [mode, reason] = ['focus', 'nothing in particular'];

  return { mode, reason: levelReason || reason, modeReason: reason, urgent, level, late };
}

/** Offsets for stepping back. */
export function levelOffsets(level) {
  if (level === 'hush' || level === 'asleep') return { volume: -1 };
  if (level === 'away') return { volume: -0.25, density: -0.15, melody: -0.15 };
  return {};
}

/**
 * Small moves inside a mode, driven by typing and idle time.
 * `behavior` is the playing mode's behavior block.
 */
export function reactiveOffsets(signals, behavior, settings = PASSIVE_DEFAULTS) {
  const offsets = {};
  const k = behavior.typingPullback || 0;
  const typing = signals.typing;
  if (k > 0 && (typing === 'steady' || typing === 'burst')) {
    offsets.density = -0.3 * k;
    offsets.melody = -0.4 * k;
    offsets.pulse = -0.1 * k;
  } else if (k > 0 && typing === 'light') {
    offsets.density = -0.15 * k;
    offsets.melody = -0.2 * k;
  } else if (k > 0 && signals.sinceTyping < 30) {
    // Just paused: fill back in, and a touch beyond, for half a minute.
    offsets.melody = 0.08 * k;
    offsets.density = 0.05 * k;
  }
  const idle = signals.idle_seconds ?? 0;
  if (idle >= settings.thinAfterSeconds && idle < settings.awayAfterSeconds) {
    offsets.density = (offsets.density || 0) - 0.1;
    offsets.melody = (offsets.melody || 0) - 0.08;
  }
  return offsets;
}

/** Softer at night, whatever is playing. */
export function eveningOffsets(signals, settings = PASSIVE_DEFAULTS) {
  return isLate(signals.hour ?? 12, settings) ? { brightness: -0.08, energy: -0.05 } : {};
}

export class Autopilot {
  constructor(settings = PASSIVE_DEFAULTS) {
    this.settings = settings;
    this.candidate = null;
    this.since = 0;
    this.lastSwitch = -Infinity;
    // Set when a person or agent picks a mode by hand: the suggestion that was in
    // force then is ignored until the context suggests something different.
    this.overridden = undefined;
  }

  override(suggestedMode) {
    this.overridden = suggestedMode;
    this.candidate = null;
  }

  /**
   * @param inference the result of infer()
   * @param currentMode the mode playing now
   * @param now milliseconds
   * @param immediate true to skip the wait (passive mode has just been switched on)
   * @returns a mode id to switch to, or null
   */
  step(inference, currentMode, now, immediate = false) {
    const wanted = inference.mode;
    if (this.overridden !== undefined) {
      if (wanted === this.overridden) return null;
      this.overridden = undefined;
    }
    if (!wanted || wanted === currentMode) {
      this.candidate = null;
      return null;
    }
    if (wanted !== this.candidate) {
      this.candidate = wanted;
      this.since = now;
    }
    const waited = (now - this.since) / 1000;
    const gap = (now - this.lastSwitch) / 1000;
    if (immediate || inference.urgent || (waited >= this.settings.dwellSeconds && gap >= this.settings.minGapSeconds)) {
      this.candidate = null;
      this.lastSwitch = now;
      return wanted;
    }
    return null;
  }
}
