// Glide: how a mood change becomes a fader move.
//
// Positions are in bars (floats). A change is given a start and a length; the engine
// passes whole-bar starts and lengths, so a change begins on a bar line and arrives on
// a bar line. Until the start, each control keeps doing whatever it was doing, so a
// change that arrives mid-move carries on smoothly from wherever the fader is.
//
// Pure: no clock, no audio. The engine asks `at(position)`.

import { CONTROLS } from './controls.js';

const smooth = (t) => t * t * (3 - 2 * t);

function evaluate(segment, position) {
  if (position >= segment.end) return segment.to;
  if (position <= segment.start) return segment.from;
  return segment.from + (segment.to - segment.from) * smooth((position - segment.start) / (segment.end - segment.start));
}

export class Glide {
  constructor(values) {
    this.active = {};
    this.pending = {};
    for (const name of CONTROLS) {
      this.active[name] = { from: values[name], to: values[name], start: 0, end: 0 };
    }
    /** The most recent change: { start, end }. For status displays and tests. */
    this.last = null;
  }

  /**
   * Head for `values`, starting at `start` and arriving `bars` later.
   * A newer call replaces a change that has not started yet.
   */
  retarget(values, start, bars) {
    const end = start + Math.max(0, bars);
    for (const name of CONTROLS) {
      if (!Number.isFinite(values[name])) continue;
      this.pending[name] = { to: values[name], start, end };
    }
    this.last = { start, end };
  }

  /** Jump with no easing (used when the engine first starts). */
  set(values, position = 0) {
    for (const name of CONTROLS) {
      if (!Number.isFinite(values[name])) continue;
      this.active[name] = { from: values[name], to: values[name], start: position, end: position };
      delete this.pending[name];
    }
  }

  valueOf(name, position) {
    const next = this.pending[name];
    if (next && position >= next.start) {
      const from = evaluate(this.active[name], next.start);
      this.active[name] = { from, to: next.to, start: next.start, end: next.end };
      delete this.pending[name];
    }
    return evaluate(this.active[name], position);
  }

  at(position) {
    const values = {};
    for (const name of CONTROLS) values[name] = this.valueOf(name, position);
    return values;
  }

  /** Where every control will end up once all changes have landed. */
  target() {
    const values = {};
    for (const name of CONTROLS) values[name] = (this.pending[name] || this.active[name]).to;
    return values;
  }

  /** True when nothing is moving or waiting to move at `position`. */
  settled(position) {
    for (const name of CONTROLS) {
      if (this.pending[name]) return false;
      if (position < this.active[name].end) return false;
    }
    return true;
  }
}

/**
 * The bar position where a change should begin.
 * on: 'now' (immediately), 'bar' (next bar line), 'phrase' (next phrase line).
 * A position already on a line counts as that line.
 */
export function boundary(position, on = 'bar', phraseBars = 4) {
  if (on === 'now') return position;
  const eps = 1e-6;
  if (on === 'phrase') return Math.ceil((position - eps) / phraseBars) * phraseBars;
  return Math.ceil(position - eps);
}
