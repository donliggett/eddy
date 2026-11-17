#!/usr/bin/env node
// The eddy command. `eddy help` lists everything.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { act, baseUrl, defaultPort, ensureDaemon, getJson, probe } from '../src/client.js';
import { CONTROLS } from '../web/shared/controls.js';

const HELP = `Eddy: an MCP server that lets any AI agent score your day.

Run it
  eddy start [--port N] [--sense] [--open]   run the daemon here (Ctrl+C stops it)
  eddy desktop                               start it in the background and open the player as an app window
  eddy open                                  open the player in your browser
  eddy mcp                                   MCP over stdio, for agents that launch a command
  eddy quit                                  stop a background daemon

Steer it (the same things an agent can do)
  eddy status                                what is playing
  eddy mode <name>                           drive, debug, write, focus, wind-down, or one of yours
  eddy nudge <control> <amount>              e.g. eddy nudge brightness +0.1
  eddy set <control> <value>                 e.g. eddy set volume 0.4
  eddy palette [name]                        list palettes, or play this mode through one (e.g. foundry)
  eddy save ["New name"] [--feel "..."]      keep the current sound: tune this mode, or make a new one
  eddy presets [add <name>|all]              starter modes beyond the core five (industrial ones included)
  eddy moment <type>                         e.g. tests_passed, task_done, tests_failed
  eddy feedback "<words>"                    e.g. eddy feedback "too busy"
  eddy hold <minutes> | eddy release         keep agents from changing anything for a while
  eddy passive on|off                        let Eddy follow context by itself
  eddy context key=value ...                 report signals, e.g. eddy context activity=writing
  eddy duck [seconds] | eddy stop | eddy play

Feed it
  eddy ingest <path> [--kind score|bed] [--name N] [--bpm N] [--key "D minor"]
  eddy demo [--force]                        render and ingest demo content for every source type
  eddy library                               list ingested scores and beds

Controls: ${CONTROLS.join(', ')} (each 0 to 1).
Port: ${defaultPort()} (--port or EDDY_PORT). Data: ~/.eddy (--home or EDDY_HOME).`;

function parseFlags(args) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const name = arg.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[name] = next;
        i++;
      } else {
        flags[name] = true;
      }
    } else {
      rest.push(arg);
    }
  }
  return { flags, rest };
}

const print = (value) => console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));

function openInBrowser(url) {
  const [command, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]]
      : ['xdg-open', [url]];
  spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

function findAppBrowser() {
  const env = process.env;
  const candidates = process.platform === 'win32' ? [
    join(env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
    join(env.ProgramFiles || '', 'Microsoft/Edge/Application/msedge.exe'),
    join(env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
    join(env['ProgramFiles(x86)'] || '', 'Google/Chrome/Application/chrome.exe'),
    join(env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
  ] : process.platform === 'darwin' ? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ] : ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'].map((name) => {
    const found = spawnSync('which', [name], { encoding: 'utf8' });
    return found.status === 0 ? found.stdout.trim() : '';
  });
  return candidates.find((path) => path && existsSync(path)) || null;
}

/**
 * Open the player as its own window. A Chromium browser in app mode with its own
 * profile gives a chromeless window that is allowed to start audio unattended.
 */
function openDesktop(url, home) {
  const browser = findAppBrowser();
  if (!browser) {
    console.error('[eddy] No Edge or Chrome found for an app window; opening your browser instead.');
    openInBrowser(url);
    return;
  }
  spawn(browser, [
    `--app=${url}?desktop=1`,
    `--user-data-dir=${join(home, 'desktop-profile')}`,
    '--autoplay-policy=no-user-gesture-required',
    '--window-size=520,900',
    '--no-first-run',
    '--no-default-browser-check',
  ], { detached: true, stdio: 'ignore' }).unref();
}

function describeState(d) {
  const lines = [];
  lines.push(`${d.playing ? 'Playing' : 'Stopped'}: ${d.mode.name} (${d.mode.feel})`);
  lines.push(`Source: ${d.source.type}${d.source.id ? ` "${d.source.id}"` : ''}`);
  lines.push(`Mood:   ${CONTROLS.map((c) => `${c} ${d.mood.effective[c].toFixed(2)}`).join('  ')}`);
  if (d.transport) lines.push(`Now:    bar ${d.transport.bar}, ${Math.round(d.transport.tempo)} BPM${d.transport.chord ? `, ${d.transport.chord}` : ''}`);
  if (d.hold) lines.push(`Hold:   ${d.hold.minutes_left} min left (set by ${d.hold.set_by})`);
  lines.push(`Passive: ${d.passive.enabled ? `on${d.passive.because ? `, ${d.passive.because}` : ''}` : 'off'}`);
  const signals = Object.entries(d.context).map(([k, v]) => `${k}=${v}`).join(', ');
  if (signals) lines.push(`Context: ${signals}`);
  lines.push(d.player.connected ? `Player: ${d.player.count} open, audio ${d.player.audio || 'unknown'}` : 'Player: none open (nothing is sounding). Try "eddy desktop".');
  return lines.join('\n');
}

const number = (text, what) => {
  const value = Number(text);
  if (!Number.isFinite(value)) throw new Error(`${what} must be a number`);
  return value;
};

async function main() {
  const [command = 'help', ...args] = process.argv.slice(2);
  const { flags, rest } = parseFlags(args);
  if (typeof flags.home === 'string') process.env.EDDY_HOME = resolve(flags.home);
  const port = flags.port ? number(flags.port, '--port') : defaultPort();

  switch (command) {
    case 'help':
    case '--help':
    case '-h':
      print(HELP);
      return;

    case 'start': {
      const { startEddy } = await import('../src/server.js');
      let eddy;
      try {
        eddy = await startEddy({ port, sense: flags.sense === true ? true : undefined });
      } catch (error) {
        if (error.code === 'EADDRINUSE') {
          throw new Error(`Port ${port} is in use. ${await probe(port) ? 'Eddy is already running there.' : 'Pass --port to use another.'}`);
        }
        throw error;
      }
      console.error(`Eddy is playing at ${eddy.url}`);
      console.error(`  MCP (HTTP)   ${eddy.url}mcp`);
      console.error(`  MCP (stdio)  node ${process.argv[1]} mcp`);
      console.error(`  data         ${eddy.store.root}`);
      console.error('Open the player to hear it: the page above, or "eddy desktop". Ctrl+C stops.');
      if (flags.open) openInBrowser(eddy.url);
      if (flags.desktop) openDesktop(eddy.url, eddy.store.root);
      const stop = () => eddy.close().then(() => process.exit(0));
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      return;
    }

    case 'desktop': {
      const info = await ensureDaemon(port, flags.sense ? ['--sense'] : []);
      openDesktop(`${baseUrl(port)}/`, info.home);
      print(`Eddy is running in the background on port ${port}. "eddy quit" stops it.`);
      return;
    }

    case 'open':
      await ensureDaemon(port);
      openInBrowser(`${baseUrl(port)}/`);
      return;

    case 'mcp': {
      const { runStdio } = await import('../src/stdio.js');
      await runStdio({ port });
      return;
    }

    case 'quit': {
      if (!(await probe(port))) {
        print('Eddy is not running.');
        return;
      }
      await fetch(`${baseUrl(port)}/api/shutdown`, { method: 'POST' });
      print('Eddy stopped.');
      return;
    }

    case 'status':
      if (flags.json) print(await getJson('/api/describe', port));
      else print(describeState(await getJson('/api/describe', port)));
      return;

    case 'mode':
      if (!rest[0]) {
        const { modes, playing } = await getJson('/api/modes', port);
        print(modes.map((m) => `${m.id === playing ? '*' : ' '} ${m.id.padEnd(14)} ${m.feel}`).join('\n'));
        return;
      }
      print(await act('mode', { mode: rest.join(' '), when: flags.when }, port));
      return;

    case 'nudge':
      print(await act('nudge', { values: { [rest[0]]: number(rest[1], 'amount') } }, port));
      return;

    case 'set':
      print(await act('mood', { values: { [rest[0]]: number(rest[1], 'value') } }, port));
      return;

    case 'palette': {
      if (!rest[0]) {
        const [info, state] = await Promise.all([getJson('/api/info', port), getJson('/api/state', port)]);
        print(info.palettes.map((p) => `${p.id === state.mode.palette ? '*' : ' '} ${p.id.padEnd(12)} ${p.about}`).join('\n'));
        return;
      }
      print(await act('source', { type: 'synth', palette: rest[0].toLowerCase() }, port));
      return;
    }

    case 'save': {
      const name = rest.join(' ') || undefined;
      const saved = await act('save_mode', { name, feel: typeof flags.feel === 'string' ? flags.feel : undefined }, port);
      print(`${saved.created ? 'Created' : 'Updated'} the mode "${saved.name}" (${saved.saved}) from what is playing.`);
      if (saved.created) print(`Switch to it with: eddy mode ${saved.saved}`);
      return;
    }

    case 'presets': {
      const { PRESETS, findPreset, presetArguments } = await import('../src/presets.js');
      if (rest[0] !== 'add') {
        print(PRESETS.map((p) => `  ${p.id.padEnd(14)} ${p.group.padEnd(11)} ${p.feel}`).join('\n'));
        print('\nAdd one as a mode of yours with: eddy presets add <name>   (or: eddy presets add all)');
        return;
      }
      const wanted = rest.slice(1).join(' ');
      const chosen = wanted.toLowerCase() === 'all' ? PRESETS : [findPreset(wanted)].filter(Boolean);
      if (!chosen.length) throw new Error(`There is no starter mode called "${wanted}". Try "eddy presets".`);
      await withLibrary(port, async (eddy) => {
        for (const preset of chosen) {
          await eddy.saveMode(presetArguments(preset));
          print(`Added "${preset.name}". Switch to it with: eddy mode ${preset.id}`);
        }
      });
      return;
    }

    case 'moment':
      print(await act('moment', { type: rest[0], intensity: flags.intensity ? number(flags.intensity, '--intensity') : undefined }, port));
      return;

    case 'feedback':
      print(await act('feedback', { note: rest.join(' ') }, port));
      return;

    case 'hold':
      print(await act('hold', { minutes: number(rest[0], 'minutes'), reason: rest.slice(1).join(' ') || undefined }, port));
      return;

    case 'release':
      print(await act('release', {}, port));
      return;

    case 'passive':
      print(await act('passive', { enabled: rest[0] !== 'off' }, port));
      return;

    case 'context': {
      const signals = {};
      for (const pair of rest) {
        const [key, raw = ''] = pair.split('=');
        signals[key] = raw === '' || raw === 'null' ? null : raw === 'true' ? true : raw === 'false' ? false : Number.isFinite(Number(raw)) ? Number(raw) : raw;
      }
      print(await act('context', { signals }, port));
      return;
    }

    case 'duck':
      print(await act('duck', { seconds: rest[0] ? number(rest[0], 'seconds') : undefined }, port));
      return;

    case 'stop':
      print(await act('stop', {}, port));
      return;

    case 'play':
      print(await act('play', {}, port));
      return;

    case 'library':
      print(await withLibrary(port, (eddy) => eddy.list()));
      return;

    case 'ingest': {
      if (!rest[0]) throw new Error('Give a path: eddy ingest <folder or file>');
      const options = {
        kind: flags.kind, name: flags.name, key: flags.key,
        bpm: flags.bpm ? number(flags.bpm, '--bpm') : undefined,
        stretch: flags.stretch ? number(flags.stretch, '--stretch') : undefined,
      };
      const result = await withLibrary(port, (eddy) => eddy.ingest(resolve(rest[0]), options));
      print(`Ingested ${result.kind} "${result.id}".`);
      for (const note of result.notes) print(`  ${note}`);
      print(`Hear it: pick it in the player's library, or ask your agent to set_source { type: "${result.kind}", id: "${result.id}" }.`);
      return;
    }

    case 'demo': {
      const { installDemo } = await import('../src/demo.js');
      await withLibrary(port, async (eddy) => {
        const existing = await eddy.list();
        if (!flags.force && existing.scores.some((s) => s.id === 'harbor') && existing.beds.some((b) => b.id === 'glasshouse')) {
          print('The demo content is already in the library. Use --force to render it again.');
          return;
        }
        await installDemo({ folder: join(eddy.home, 'demo'), ingest: eddy.ingest, saveMode: eddy.saveMode, log: print });
        print('Done. In the player, pick Harbor, Glasshouse or Lantern.');
      });
      return;
    }

    default:
      throw new Error(`Unknown command "${command}". Try "eddy help".`);
  }
}

/**
 * Library work goes through the daemon when one is running (so it sees the change at
 * once), and straight to the data folder when not.
 */
async function withLibrary(port, work) {
  const info = await probe(port);
  if (info) {
    return work({
      home: info.home,
      list: () => getJson('/api/library', port),
      ingest: (path, options) => act('ingest', { path, ...options }, port),
      saveMode: (mode) => act('save_mode', mode, port),
    });
  }
  const { Store } = await import('../src/store.js');
  const { Library } = await import('../src/library.js');
  const { Modes } = await import('../src/modes.js');
  const store = new Store();
  const library = new Library(store);
  const modes = new Modes(store);
  return work({
    home: store.root,
    list: () => library.list(),
    ingest: (path, options) => library.ingest(path, options),
    saveMode: (mode) => modes.save(mode),
  });
}

main().catch((error) => {
  console.error(`eddy: ${error.message}`);
  process.exit(1);
});
