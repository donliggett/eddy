// Context: what Eddy is allowed to know about the moment.
//
// Signals, not content. Every signal is a category from a fixed list, a number or a
// yes/no. There is no field that can hold a window title, a file name, a message or a
// calendar entry, and anything outside this table is refused rather than stored. That
// is the privacy promise, enforced here in one place.
//
// Signals expire: a signal nobody refreshes stops counting after its `ttl` seconds.

const MINUTE = 60;
const HOUR = 3600;

export const SIGNALS = {
  activity: {
    type: 'enum',
    values: ['coding', 'debugging', 'writing', 'reading', 'focus', 'driving', 'meeting', 'winding_down', 'away'],
    ttl: 2 * HOUR,
    about: 'What the user is doing, in one word. Usually something they told you.',
  },
  app: {
    type: 'enum',
    values: ['editor', 'terminal', 'docs', 'notes', 'browser', 'comms', 'call', 'media', 'design', 'game', 'other'],
    ttl: 5 * MINUTE,
    about: 'The kind of app in focus. A category only: never an app name, window title or URL.',
  },
  typing: {
    type: 'enum',
    values: ['none', 'light', 'steady', 'burst'],
    ttl: 20,
    about: 'Typing pace right now.',
  },
  typing_cpm: {
    type: 'number',
    min: 0,
    max: 1500,
    ttl: 20,
    about: 'Keystrokes per minute, as a count. Never the keys.',
  },
  idle_seconds: {
    type: 'number',
    min: 0,
    max: 7 * 24 * HOUR,
    ttl: 2 * MINUTE,
    about: 'Seconds since the last keyboard or pointer input.',
  },
  calendar: {
    type: 'enum',
    values: ['free', 'busy', 'focus_block'],
    ttl: 30 * MINUTE,
    about: 'Whether the calendar shows the user as busy right now. Never what the event is.',
  },
  next_event_minutes: {
    type: 'number',
    min: 0,
    max: 7 * 24 * 60,
    ttl: 15 * MINUTE,
    about: 'Minutes until the next calendar event starts.',
  },
  car_connected: {
    type: 'boolean',
    ttl: 12 * HOUR,
    about: 'A phone has connected to a car.',
  },
  tests: {
    type: 'enum',
    values: ['passing', 'failing'],
    ttl: HOUR,
    about: 'The last test run a coding tool reported.',
  },
};

export const SIGNAL_NAMES = Object.keys(SIGNALS);

/**
 * Check reported signals against the table.
 * Returns { accepted: { name: value | null }, refused: [message, ...] }.
 * A value of null clears a signal.
 */
export function validateSignals(input) {
  const accepted = {};
  const refused = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { accepted, refused: ['signals must be an object of name: value pairs'] };
  }
  for (const [name, value] of Object.entries(input)) {
    const spec = SIGNALS[name];
    if (!spec) {
      refused.push(`"${name}" is not a signal Eddy accepts. Eddy takes signals, not content; the accepted signals are ${SIGNAL_NAMES.join(', ')}.`);
      continue;
    }
    if (value === null) {
      accepted[name] = null;
      continue;
    }
    if (spec.type === 'enum') {
      if (typeof value !== 'string' || !spec.values.includes(value)) {
        refused.push(`${name} must be one of: ${spec.values.join(', ')}.`);
        continue;
      }
    } else if (spec.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < spec.min || value > spec.max) {
        refused.push(`${name} must be a number from ${spec.min} to ${spec.max}.`);
        continue;
      }
    } else if (spec.type === 'boolean') {
      if (typeof value !== 'boolean') {
        refused.push(`${name} must be true or false.`);
        continue;
      }
    }
    accepted[name] = value;
  }
  return { accepted, refused };
}

export function typingLevel(cpm) {
  if (cpm < 15) return 'none';
  if (cpm < 90) return 'light';
  if (cpm < 320) return 'steady';
  return 'burst';
}

export class Context {
  constructor(now = Date.now) {
    this.now = now;
    this.signals = new Map();
    // When the user was last seen typing, for "fill back in when you pause".
    this.typingStoppedAt = 0;
    this.wasTyping = false;
  }

  /** Store validated signals. `source` says who reported them (agent, sensor, calendar, user). */
  set(accepted, source = 'agent') {
    const at = this.now();
    for (const [name, value] of Object.entries(accepted)) {
      if (value === null) this.signals.delete(name);
      else this.signals.set(name, { value, at, source });
    }
    if ('typing_cpm' in accepted && accepted.typing_cpm !== null && !('typing' in accepted)) {
      this.signals.set('typing', { value: typingLevel(accepted.typing_cpm), at, source });
    }
    const typing = this.signals.get('typing');
    const isTyping = Boolean(typing && (typing.value === 'steady' || typing.value === 'burst' || typing.value === 'light'));
    if (this.wasTyping && !isTyping) this.typingStoppedAt = at;
    this.wasTyping = isTyping;
  }

  clear() {
    this.signals.clear();
    this.wasTyping = false;
  }

  /** The signals still in date, as plain values, plus a few derived ones. */
  current() {
    const now = this.now();
    const out = {};
    for (const [name, entry] of this.signals) {
      const age = (now - entry.at) / 1000;
      if (age > SIGNALS[name].ttl) {
        this.signals.delete(name);
        if (name === 'typing' && this.wasTyping) {
          this.wasTyping = false;
          this.typingStoppedAt = now;
        }
        continue;
      }
      out[name] = entry.value;
      // Idle time keeps counting between reports.
      if (name === 'idle_seconds') out[name] = Math.round(entry.value + age);
    }
    const date = new Date(now);
    out.hour = date.getHours() + date.getMinutes() / 60;
    out.sinceTyping = this.typingStoppedAt ? (now - this.typingStoppedAt) / 1000 : Infinity;
    return out;
  }

  /** For display: every live signal with who reported it and how long ago. */
  describe() {
    this.current();
    const now = this.now();
    const out = {};
    for (const [name, entry] of this.signals) {
      out[name] = { value: entry.value, source: entry.source, age_seconds: Math.round((now - entry.at) / 1000) };
    }
    return out;
  }
}
