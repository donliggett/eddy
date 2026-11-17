// Standard MIDI Files: read into plain notes, and write (for the demo and for tests).
//
// parseMidi returns
//   { bpm, meter, beats, tracks: [{ name, channel, program, notes: [[start, length, midi, velocity], ...] }] }
// with start and length in beats (quarter notes) and velocity 0..1. Only the first
// tempo is kept: Eddy loops a MIDI score at one tempo.

const text = (bytes) => String.fromCharCode(...bytes);

export function parseMidi(input) {
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 14 || text(data.subarray(0, 4)) !== 'MThd') throw new Error('not a MIDI file (no MThd header)');
  const headerLength = view.getUint32(4);
  const trackCount = view.getUint16(10);
  const division = view.getUint16(12);
  if (division & 0x8000) throw new Error('SMPTE-timed MIDI files are not supported');
  const ppq = division || 480;

  let bpm = null;
  let meter = null;
  let lastTick = 0;
  const tracks = [];
  let offset = 8 + headerLength;

  for (let t = 0; t < trackCount && offset + 8 <= data.length; t++) {
    const id = text(data.subarray(offset, offset + 4));
    const length = view.getUint32(offset + 4);
    const end = Math.min(data.length, offset + 8 + length);
    let p = offset + 8;
    offset = end;
    if (id !== 'MTrk') continue;

    const track = { name: '', channel: null, program: null, notes: [] };
    const open = new Map();
    let tick = 0;
    let status = 0;
    const readVar = () => {
      let value = 0;
      for (let i = 0; i < 4 && p < end; i++) {
        const byte = data[p++];
        value = (value << 7) | (byte & 0x7f);
        if (!(byte & 0x80)) break;
      }
      return value;
    };
    const noteOff = (key, at) => {
      const started = open.get(key);
      if (!started) return;
      open.delete(key);
      track.notes.push([started.tick / ppq, Math.max(1, at - started.tick) / ppq, key & 0x7f, started.velocity / 127]);
    };

    while (p < end) {
      tick += readVar();
      let byte = data[p];
      if (byte & 0x80) {
        status = byte;
        p++;
      }
      if (status === 0xff) {
        const type = data[p++];
        const size = readVar();
        const body = data.subarray(p, p + size);
        p += size;
        if (type === 0x03 && !track.name) track.name = new TextDecoder().decode(body).trim();
        else if (type === 0x51 && size === 3 && bpm === null) bpm = 60000000 / ((body[0] << 16) | (body[1] << 8) | body[2]);
        else if (type === 0x58 && size >= 2 && meter === null) meter = [body[0], 2 ** body[1]];
        else if (type === 0x2f) break;
        status = 0;
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        p += readVar();
        status = 0;
        continue;
      }
      const kind = status & 0xf0;
      const channel = status & 0x0f;
      if (kind === 0x90 || kind === 0x80) {
        const key = data[p++];
        const velocity = data[p++];
        const id2 = (channel << 8) | key;
        if (kind === 0x90 && velocity > 0) {
          noteOff(id2, tick);
          open.set(id2, { tick, velocity });
          if (track.channel === null) track.channel = channel;
        } else {
          noteOff(id2, tick);
        }
      } else if (kind === 0xc0) {
        if (track.program === null) track.program = data[p];
        p += 1;
      } else if (kind === 0xd0) {
        p += 1;
      } else if (kind === 0xa0 || kind === 0xb0 || kind === 0xe0) {
        p += 2;
      } else {
        // A data byte with no status to run under: skip it rather than loop forever.
        p += 1;
      }
    }
    for (const key of [...open.keys()]) noteOff(key, tick);
    lastTick = Math.max(lastTick, tick);
    track.notes.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
    if (track.notes.length) tracks.push(track);
  }

  let beats = 0;
  for (const track of tracks) for (const note of track.notes) beats = Math.max(beats, note[0] + note[1]);
  beats = Math.max(beats, lastTick / ppq);
  return { bpm: Math.round((bpm || 120) * 100) / 100, meter: meter || [4, 4], beats, tracks };
}

function varLength(value) {
  const bytes = [value & 0x7f];
  let rest = value >>> 7;
  while (rest > 0) {
    bytes.unshift((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  return bytes;
}

/**
 * Write a format-1 MIDI file.
 * @param {{ bpm: number, tracks: { name?, channel?, program?, notes: number[][] }[] }} song
 *   notes as [start, length, midi, velocity] in beats and 0..1
 */
export function writeMidi(song, ppq = 480) {
  const chunks = [];
  const chunk = (id, body) => {
    const out = new Uint8Array(8 + body.length);
    for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
    new DataView(out.buffer).setUint32(4, body.length);
    out.set(body, 8);
    chunks.push(out);
  };
  const header = new Uint8Array(6);
  const headerView = new DataView(header.buffer);
  headerView.setUint16(0, 1);
  headerView.setUint16(2, song.tracks.length + 1);
  headerView.setUint16(4, ppq);
  chunk('MThd', header);

  const micros = Math.round(60000000 / (song.bpm || 120));
  chunk('MTrk', Uint8Array.from([
    0, 0xff, 0x51, 3, (micros >> 16) & 0xff, (micros >> 8) & 0xff, micros & 0xff,
    0, 0xff, 0x58, 4, 4, 2, 24, 8,
    0, 0xff, 0x2f, 0,
  ]));

  song.tracks.forEach((track, index) => {
    const channel = track.channel === undefined || track.channel === null ? index % 16 : track.channel;
    const bytes = [];
    if (track.name) {
      const name = new TextEncoder().encode(track.name);
      bytes.push(0, 0xff, 0x03, ...varLength(name.length), ...name);
    }
    if (Number.isFinite(track.program)) bytes.push(0, 0xc0 | channel, track.program & 0x7f);
    const events = [];
    for (const [start, length, midi, velocity] of track.notes) {
      const on = Math.round(start * ppq);
      const off = Math.max(on + 1, Math.round((start + length) * ppq));
      events.push({ tick: on, order: 1, data: [0x90 | channel, midi & 0x7f, Math.max(1, Math.min(127, Math.round(velocity * 127)))] });
      events.push({ tick: off, order: 0, data: [0x80 | channel, midi & 0x7f, 0] });
    }
    events.sort((a, b) => a.tick - b.tick || a.order - b.order);
    let tick = 0;
    for (const event of events) {
      bytes.push(...varLength(event.tick - tick), ...event.data);
      tick = event.tick;
    }
    bytes.push(0, 0xff, 0x2f, 0);
    chunk('MTrk', Uint8Array.from(bytes));
  });

  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** How much of each pitch class sounds in a parsed file (12 weights, by duration). */
export function pitchHistogram(song) {
  const histogram = new Array(12).fill(0);
  for (const track of song.tracks) {
    if (track.channel === 9) continue;
    for (const [, length, midi] of track.notes) histogram[((midi % 12) + 12) % 12] += length;
  }
  return histogram;
}
