// Read just enough of an audio file's header to know how long it is.
//
// Eddy never decodes audio on the server (the browser does that when it plays). But to
// lay out a score or a bed it needs durations, and those are in the first few bytes of
// WAV, FLAC and MP3 files.

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { extname } from 'node:path';

export const AUDIO_EXTENSIONS = ['.wav', '.flac', '.mp3'];
export const MIDI_EXTENSIONS = ['.mid', '.midi'];

export const isAudio = (path) => AUDIO_EXTENSIONS.includes(extname(path).toLowerCase());
export const isMidi = (path) => MIDI_EXTENSIONS.includes(extname(path).toLowerCase());

export const MEDIA_TYPES = {
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.mp3': 'audio/mpeg',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
};

const ascii = (buffer, start, length) => buffer.toString('latin1', start, start + length);

function wavInfo(buffer, fileSize) {
  if (ascii(buffer, 0, 4) !== 'RIFF' || ascii(buffer, 8, 4) !== 'WAVE') throw new Error('not a WAV file');
  let offset = 12;
  let format = null;
  while (offset + 8 <= buffer.length) {
    const id = ascii(buffer, offset, 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      format = {
        channels: buffer.readUInt16LE(offset + 10),
        sampleRate: buffer.readUInt32LE(offset + 12),
        byteRate: buffer.readUInt32LE(offset + 16),
        bits: buffer.readUInt16LE(offset + 22),
      };
    } else if (id === 'data') {
      if (!format) throw new Error('WAV data chunk came before the format chunk');
      // Some writers leave the size as 0 or 0xFFFFFFFF when streaming; fall back to the file size.
      const bytes = size && size !== 0xffffffff ? Math.min(size, fileSize - offset - 8) : fileSize - offset - 8;
      return { format: 'wav', duration: bytes / format.byteRate, sampleRate: format.sampleRate, channels: format.channels };
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error('WAV file has no data chunk in its first 64 KB');
}

function skipId3(buffer) {
  if (ascii(buffer, 0, 3) !== 'ID3') return 0;
  const size = ((buffer[6] & 0x7f) << 21) | ((buffer[7] & 0x7f) << 14) | ((buffer[8] & 0x7f) << 7) | (buffer[9] & 0x7f);
  return 10 + size + (buffer[5] & 0x10 ? 10 : 0);
}

function flacInfo(buffer) {
  if (ascii(buffer, 0, 4) !== 'fLaC') throw new Error('not a FLAC file');
  // The first metadata block is always STREAMINFO: 4 header bytes, then 34 of content.
  const at = 8;
  const sampleRate = (buffer[at + 10] << 12) | (buffer[at + 11] << 4) | (buffer[at + 12] >> 4);
  const channels = ((buffer[at + 12] >> 1) & 0x07) + 1;
  const totalSamples = (buffer[at + 13] & 0x0f) * 2 ** 32 + buffer.readUInt32BE(at + 14);
  if (!sampleRate) throw new Error('FLAC file has no sample rate');
  return { format: 'flac', duration: totalSamples / sampleRate, sampleRate, channels };
}

const MP3_BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function mp3Info(buffer, fileSize, start) {
  for (let i = start; i + 4 < buffer.length; i++) {
    if (buffer[i] !== 0xff || (buffer[i + 1] & 0xe0) !== 0xe0) continue;
    const version = (buffer[i + 1] >> 3) & 0x03;      // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
    const layer = (buffer[i + 1] >> 1) & 0x03;        // 1 = Layer III
    const bitrateIndex = buffer[i + 2] >> 4;
    const rateIndex = (buffer[i + 2] >> 2) & 0x03;
    if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) continue;
    const sampleRate = MP3_RATES[version][rateIndex];
    const bitrate = MP3_BITRATES[version === 3 ? 1 : 2][bitrateIndex] * 1000;
    const mono = (buffer[i + 3] >> 6) === 3;
    const samplesPerFrame = version === 3 ? 1152 : 576;
    // A Xing or Info tag in the first frame gives the exact frame count.
    const side = version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
    const tag = i + 4 + side;
    if (tag + 12 < buffer.length) {
      const name = ascii(buffer, tag, 4);
      if ((name === 'Xing' || name === 'Info') && buffer.readUInt32BE(tag + 4) & 1) {
        const frames = buffer.readUInt32BE(tag + 8);
        return { format: 'mp3', duration: (frames * samplesPerFrame) / sampleRate, sampleRate, channels: mono ? 1 : 2 };
      }
    }
    return { format: 'mp3', duration: ((fileSize - i) * 8) / bitrate, sampleRate, channels: mono ? 1 : 2, estimated: true };
  }
  throw new Error('no MP3 frame found');
}

/**
 * @returns {{ format: 'wav'|'flac'|'mp3', duration: number, sampleRate: number, channels: number, estimated?: boolean }}
 */
export function audioInfo(path) {
  const fd = openSync(path, 'r');
  try {
    const fileSize = fstatSync(fd).size;
    let buffer = Buffer.alloc(Math.min(fileSize, 65536));
    readSync(fd, buffer, 0, buffer.length, 0);
    let start = skipId3(buffer);
    if (start >= buffer.length - 64 && start < fileSize) {
      // A large ID3 tag (cover art): read again from just past it.
      const base = start;
      buffer = Buffer.alloc(Math.min(fileSize - base, 65536));
      readSync(fd, buffer, 0, buffer.length, base);
      const info = ascii(buffer, 0, 4) === 'fLaC' ? flacInfo(buffer) : mp3Info(buffer, fileSize - base, 0);
      return round(info);
    }
    const magic = ascii(buffer, start, 4);
    if (magic === 'RIFF') return round(wavInfo(buffer, fileSize));
    if (magic === 'fLaC') return round(flacInfo(buffer.subarray(start)));
    return round(mp3Info(buffer, fileSize, start));
  } finally {
    closeSync(fd);
  }
}

function round(info) {
  if (!(info.duration > 0)) throw new Error('could not read a duration from the file');
  return { ...info, duration: Math.round(info.duration * 1000) / 1000 };
}
