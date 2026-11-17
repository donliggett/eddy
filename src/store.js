// Where Eddy keeps a user's data: one folder of plain JSON and audio files.
//
//   <home>/config.json            settings (port, sensors, calendar)
//   <home>/state.json             what was playing, so a restart resumes it
//   <home>/modes/<id>.json        tuned core modes and custom modes
//   <home>/library/scores/<id>/   score.json + stems
//   <home>/library/beds/<id>/     bed.json + source audio
//   <home>/feedback.jsonl         one line per piece of feedback
//   <home>/trash/<date>/...       anything removed through Eddy lands here, not in the bin
//
// <home> is $EDDY_HOME, or ~/.eddy.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export function dataDir() {
  return resolve(process.env.EDDY_HOME || join(homedir(), '.eddy'));
}

export class Store {
  constructor(root = dataDir()) {
    this.root = root;
    mkdirSync(root, { recursive: true });
  }

  path(...parts) {
    return join(this.root, ...parts);
  }

  ensure(...parts) {
    const dir = this.path(...parts);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  exists(...parts) {
    return existsSync(this.path(...parts));
  }

  readJson(relative, fallback = null) {
    try {
      return JSON.parse(readFileSync(this.path(relative), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(`[eddy] could not read ${relative}: ${error.message}`);
      return fallback;
    }
  }

  /** Write through a temporary file so a crash cannot leave half a file behind. */
  writeJson(relative, value) {
    const target = this.path(relative);
    mkdirSync(dirname(target), { recursive: true });
    const temporary = `${target}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(temporary, target);
  }

  appendLine(relative, value) {
    const target = this.path(relative);
    mkdirSync(dirname(target), { recursive: true });
    appendFileSync(target, `${JSON.stringify(value)}\n`);
  }

  readLines(relative) {
    try {
      return readFileSync(this.path(relative), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  }

  list(relative) {
    try {
      return readdirSync(this.path(relative), { withFileTypes: true });
    } catch {
      return [];
    }
  }

  /** Move a file or folder into trash/<date>/<same relative path>. Returns the new path. */
  trash(relative) {
    const source = this.path(relative);
    if (!existsSync(source)) return null;
    const date = new Date().toISOString().slice(0, 10);
    let target = this.path('trash', date, relative);
    for (let n = 2; existsSync(target); n++) target = this.path('trash', date, `${relative}.${n}`);
    mkdirSync(dirname(target), { recursive: true });
    renameSync(source, target);
    return target;
  }
}

/** A file-system-safe id from a name: "Wind down" -> "wind-down". */
export function slug(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}
