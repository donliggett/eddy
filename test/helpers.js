import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Desk } from '../src/desk.js';
import { Library } from '../src/library.js';
import { Modes } from '../src/modes.js';
import { Store } from '../src/store.js';

export const tempHome = () => mkdtempSync(join(tmpdir(), 'eddy-test-'));

/** A desk on a throwaway data folder with a clock the test controls. */
export function makeDesk({ at = Date.parse('2026-11-16T14:00:00'), settings } = {}) {
  const clock = { now: at };
  const store = new Store(tempHome());
  const modes = new Modes(store);
  const library = new Library(store);
  const desk = new Desk({ store, modes, library, now: () => clock.now, settings });
  const states = [];
  const moments = [];
  desk.on('state', (snapshot) => states.push(snapshot));
  desk.on('moment', (moment) => moments.push(moment));
  return {
    desk, store, modes, library, clock, states, moments,
    advance(seconds) {
      clock.now += seconds * 1000;
    },
    /** Pretend a player is open, so moments have somewhere to play. */
    openPlayer() {
      desk.reportPlayer('test-player', { audio: 'running', bar: 1, tempo: 60, current: desk.mood });
    },
  };
}
