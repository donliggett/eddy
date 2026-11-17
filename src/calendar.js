// Calendar as a signal: busy or free, and how long until the next event. Nothing else.
//
// Eddy reads an iCalendar (.ics) file or URL the user points it at. The parser below
// keeps only times: start, end, duration, recurrence, and whether an event counts as
// busy. Titles, descriptions, locations and attendees are never read into memory as
// fields; lines that are not on the short list are skipped where they stand, and the
// file's text is dropped as soon as the times are out.
//
// Recurrence support is deliberately modest: DAILY, WEEKLY (with BYDAY), MONTHLY and
// YEARLY, with INTERVAL, COUNT, UNTIL and EXDATE. All-day events are ignored: they are
// usually markers, not meetings.

import { readFile } from 'node:fs/promises';

const KEEP = new Set(['DTSTART', 'DTEND', 'DURATION', 'RRULE', 'EXDATE', 'STATUS', 'TRANSP']);
const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const HORIZON_DAYS = 7;

/** Offset of `zone` from UTC, in ms, at the instant `utc`. */
function zoneOffset(utc, zone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(utc));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(utc / 1000) * 1000;
}

/** A wall-clock time { y, mo, d, h, mi, s } in a zone ('utc', 'local' or an IANA name) as epoch ms. */
function toEpoch(wall, zone) {
  const asUtc = Date.UTC(wall.y, wall.mo - 1, wall.d, wall.h, wall.mi, wall.s);
  if (zone === 'utc') return asUtc;
  if (zone === 'local') return new Date(wall.y, wall.mo - 1, wall.d, wall.h, wall.mi, wall.s).getTime();
  try {
    let guess = asUtc - zoneOffset(asUtc, zone);
    guess = asUtc - zoneOffset(guess, zone);
    return guess;
  } catch {
    // An unknown zone name: treat it as local time rather than drop the event.
    return new Date(wall.y, wall.mo - 1, wall.d, wall.h, wall.mi, wall.s).getTime();
  }
}

function parseDateTime(value, params) {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
  if (!match) return null;
  if (!match[4]) return { allDay: true };
  const wall = { y: +match[1], mo: +match[2], d: +match[3], h: +match[4], mi: +match[5], s: +match[6] };
  const zone = match[7] ? 'utc' : params.TZID || 'local';
  return { wall, zone };
}

function parseDuration(value) {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!match) return 0;
  const ms = ((+match[2] || 0) * 7 * 86400 + (+match[3] || 0) * 86400 + (+match[4] || 0) * 3600 + (+match[5] || 0) * 60 + (+match[6] || 0)) * 1000;
  return match[1] === '-' ? 0 : ms;
}

/**
 * Pull the busy events out of iCalendar text.
 * Returns [{ start: { wall, zone }, lengthMs, rule, exdates: number[] }].
 */
export function parseEvents(text) {
  const events = [];
  let event = null;
  // Unfold: a line starting with a space or tab continues the one before.
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      event = { start: null, end: null, lengthMs: null, rule: null, exdates: [], busy: true };
      continue;
    }
    if (!event) continue;
    if (line === 'END:VEVENT') {
      if (event.busy && event.start && !event.start.allDay) {
        const startMs = toEpoch(event.start.wall, event.start.zone);
        let lengthMs = event.lengthMs;
        if (event.end && !event.end.allDay) lengthMs = toEpoch(event.end.wall, event.end.zone) - startMs;
        if (!(lengthMs > 0)) lengthMs = 30 * 60000;
        events.push({ start: event.start, lengthMs, rule: event.rule, exdates: event.exdates });
      }
      event = null;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const head = line.slice(0, colon).split(';');
    const name = head[0].toUpperCase();
    if (!KEEP.has(name)) continue;      // everything descriptive stops here
    const value = line.slice(colon + 1);
    const params = {};
    for (const part of head.slice(1)) {
      const eq = part.indexOf('=');
      if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, '');
    }
    if (name === 'DTSTART') event.start = parseDateTime(value, params);
    else if (name === 'DTEND') event.end = parseDateTime(value, params);
    else if (name === 'DURATION') event.lengthMs = parseDuration(value);
    else if (name === 'STATUS' && value.trim().toUpperCase() === 'CANCELLED') event.busy = false;
    else if (name === 'TRANSP' && value.trim().toUpperCase() === 'TRANSPARENT') event.busy = false;
    else if (name === 'EXDATE') {
      for (const item of value.split(',')) {
        const parsed = parseDateTime(item, params);
        if (parsed && !parsed.allDay) event.exdates.push(toEpoch(parsed.wall, parsed.zone));
      }
    } else if (name === 'RRULE') {
      const rule = {};
      for (const part of value.split(';')) {
        const [key, val] = part.split('=');
        if (key && val) rule[key.toUpperCase()] = val;
      }
      event.rule = rule;
    }
  }
  return events;
}

const addDays = (wall, days) => {
  const date = new Date(Date.UTC(wall.y, wall.mo - 1, wall.d + days));
  return { ...wall, y: date.getUTCFullYear(), mo: date.getUTCMonth() + 1, d: date.getUTCDate() };
};
const addMonths = (wall, months) => {
  const date = new Date(Date.UTC(wall.y, wall.mo - 1 + months, 1));
  return { ...wall, y: date.getUTCFullYear(), mo: date.getUTCMonth() + 1 };
};
const weekday = (wall) => new Date(Date.UTC(wall.y, wall.mo - 1, wall.d)).getUTCDay();
const validDay = (wall) => new Date(Date.UTC(wall.y, wall.mo - 1, wall.d)).getUTCDate() === wall.d;

/** Every start time (epoch ms) of an event between `from` and `to`. */
export function occurrences(event, from, to) {
  const { wall, zone } = event.start;
  const first = toEpoch(wall, zone);
  const out = [];
  const consider = (ms) => {
    if (ms + event.lengthMs > from && ms <= to && !event.exdates.includes(ms)) out.push(ms);
  };
  const rule = event.rule;
  if (!rule || !rule.FREQ) {
    consider(first);
    return out;
  }
  const interval = Math.max(1, parseInt(rule.INTERVAL || '1', 10) || 1);
  const limit = rule.COUNT ? parseInt(rule.COUNT, 10) : Infinity;
  let until = Infinity;
  if (rule.UNTIL) {
    const parsed = parseDateTime(rule.UNTIL, {});
    if (parsed && parsed.allDay) until = Date.UTC(+rule.UNTIL.slice(0, 4), +rule.UNTIL.slice(4, 6) - 1, +rule.UNTIL.slice(6, 8) + 1);
    else if (parsed) until = toEpoch(parsed.wall, parsed.zone === 'local' ? zone : parsed.zone);
  }
  let made = 0;
  const emit = (candidate) => {
    const ms = toEpoch(candidate, zone);
    if (ms < first) return true;
    if (ms > until || made >= limit) return false;
    made++;
    consider(ms);
    return ms <= to;
  };

  if (rule.FREQ === 'WEEKLY') {
    const days = rule.BYDAY ? rule.BYDAY.split(',').map((code) => DAY_CODES.indexOf(code.slice(-2))).filter((d) => d >= 0).sort() : [weekday(wall)];
    const weekStart = addDays(wall, -weekday(wall));
    for (let week = 0; week < 3000; week += interval) {
      for (const day of days) {
        if (!emit(addDays(weekStart, week * 7 + day))) return out;
      }
    }
  } else if (rule.FREQ === 'DAILY') {
    for (let i = 0; i < 20000; i += interval) if (!emit(addDays(wall, i))) return out;
  } else if (rule.FREQ === 'MONTHLY' || rule.FREQ === 'YEARLY') {
    const step = rule.FREQ === 'YEARLY' ? 12 * interval : interval;
    for (let i = 0; i < 2400; i += step) {
      const candidate = { ...addMonths(wall, i), d: wall.d };
      if (!validDay(candidate)) continue;
      if (!emit(candidate)) return out;
    }
  } else {
    consider(first);
  }
  return out;
}

/** The two signals, from parsed events, at time `now` (epoch ms). */
export function calendarSignals(events, now = Date.now()) {
  let busy = false;
  let next = Infinity;
  const horizon = now + HORIZON_DAYS * 86400000;
  for (const event of events) {
    for (const start of occurrences(event, now, horizon)) {
      if (start <= now && now < start + event.lengthMs) busy = true;
      else if (start > now && start < next) next = start;
    }
  }
  const signals = { calendar: busy ? 'busy' : 'free' };
  signals.next_event_minutes = Number.isFinite(next) ? Math.round((next - now) / 60000) : null;
  return signals;
}

export class CalendarWatcher {
  constructor(report, log = () => {}) {
    this.report = report;
    this.log = log;
    this.source = null;
    this.events = [];
    this.error = null;
    this.lastRead = null;
    this.readTimer = null;
    this.tickTimer = null;
  }

  /** Start watching an .ics path or http(s) URL; null stops. */
  watch(source) {
    if (source === this.source) return;
    clearInterval(this.readTimer);
    clearInterval(this.tickTimer);
    this.source = source || null;
    this.events = [];
    this.error = null;
    if (!this.source) {
      this.report({ calendar: null, next_event_minutes: null });
      return;
    }
    this.read();
    this.readTimer = setInterval(() => this.read(), 5 * 60000);
    this.tickTimer = setInterval(() => this.tick(), 60000);
    this.readTimer.unref();
    this.tickTimer.unref();
  }

  async read() {
    const source = this.source;
    try {
      let text;
      if (/^(https?|webcal):\/\//i.test(source)) {
        const response = await fetch(source.replace(/^webcal:/i, 'https:'), { signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error(`calendar answered ${response.status}`);
        text = await response.text();
      } else {
        text = await readFile(source, 'utf8');
      }
      if (source !== this.source) return;
      this.events = parseEvents(text);
      this.error = null;
      this.lastRead = new Date().toISOString();
      this.tick();
    } catch (error) {
      this.error = error.message;
      this.log('calendar:', error.message);
    }
  }

  tick() {
    if (this.source) this.report(calendarSignals(this.events));
  }
}
