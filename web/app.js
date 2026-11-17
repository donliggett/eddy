// The player page: it plays what the server says, shows what is sounding, and lets you
// steer by hand. Everything you do here goes to the server as "the user", so a hold
// never blocks you.

import { Engine } from './engine/engine.js';
import { CONTROLS, CONTROL_INFO } from './shared/controls.js';
import { startSwirl } from './viz.js';

const $ = (id) => document.getElementById(id);
const playerId = `p${Math.random().toString(36).slice(2, 10)}`;
const desktop = new URLSearchParams(location.search).has('desktop');

const fetchJson = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
};
const postJson = async (url, body) => {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw new Error(data.error || `${url} answered ${response.status}`);
  return data;
};
/** One of the server's actions, as the user. Problems are shown, not thrown. */
async function act(action, args = {}) {
  try {
    return (await postJson(`/api/do/${action}`, args)).result;
  } catch (error) {
    notice(error.message);
    return null;
  }
}

let desk = null;
let info = null;
let modes = [];
let library = { scores: [], beds: [] };
let connected = false;
const dragging = new Set();

const engine = new Engine({ fetchJson, postJson, onError: (message) => notice(message) });
// For poking at from the console, and for the listening checks.
window.eddy = { engine, get desk() { return desk; } };

// ---- small helpers -----------------------------------------------------------------------

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, '');
    else if (value !== false && value !== null && value !== undefined) node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child !== null && child !== undefined && child !== false) node.append(child);
  }
  return node;
}

let noticeTimer = null;
function notice(message, seconds = 7) {
  const box = $('notice');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    box.hidden = true;
  }, seconds * 1000);
}

const minutes = (ms) => Math.max(1, Math.round(ms / 60000));
const ago = (seconds) => (seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.round(seconds / 60)} min ago` : `${Math.round(seconds / 3600)} h ago`);
const pretty = (text) => String(text).replace(/_/g, ' ');

// ---- connection --------------------------------------------------------------------------

function connect() {
  const events = new EventSource(`/events?player=${playerId}`);
  events.addEventListener('state', (event) => {
    connected = true;
    onState(JSON.parse(event.data));
  });
  events.addEventListener('moment', (event) => {
    const moment = JSON.parse(event.data);
    engine.moment(moment);
    for (const button of document.querySelectorAll(`[data-moment="${moment.type}"]`)) {
      button.classList.add('flash');
      setTimeout(() => button.classList.remove('flash'), 900);
    }
  });
  events.addEventListener('library', loadLibrary);
  events.addEventListener('modes', loadModes);
  events.onerror = () => {
    connected = false;
    renderStatus();
  };
}

function onState(next) {
  desk = next;
  engine.apply(desk);
  render();
}

async function loadModes() {
  modes = (await fetchJson('/api/modes')).modes;
  renderModes();
  renderModeTools();
}

async function loadLibrary() {
  library = await fetchJson('/api/library');
  renderLibrary();
}

async function loadInfo() {
  info = await fetchJson('/api/info');
  renderMoments();
  renderFeedback();
  renderTell();
  renderSensors();
  renderAgent();
  renderPresets();
  if (desk) renderLibrary();
  $('foot').textContent = `Eddy ${info.version} · data in ${info.home}`;
}

function report() {
  if (!engine.started) return;
  const status = engine.status();
  postJson('/api/player', {
    id: playerId,
    status: {
      audio: status.audio,
      bar: status.bar,
      tempo: status.tempo,
      chord: status.chord,
      settled: status.settled,
      current: status.current,
      source: status.source,
    },
  }).catch(() => {});
}

// ---- rendering ---------------------------------------------------------------------------

function render() {
  renderStatus();
  $('mode-name').textContent = desk.mode.name;
  $('mode-feel').textContent = desk.mode.feel;
  renderModes();
  renderModeTools();
  syncFaders();
  renderHold();
  renderPassive();
  renderSignals();
  renderLibrary();
  renderButtons();
}

function renderStatus() {
  const status = $('status');
  status.classList.toggle('bad', !connected);
  if (!connected) {
    status.textContent = 'Lost the server. Reconnecting…';
    return;
  }
  const parts = [];
  if (!engine.started) parts.push('ready');
  else if (engine.audioState === 'running') parts.push('sounding');
  else parts.push(desk && !desk.playing ? 'stopped' : `audio ${engine.audioState}`);
  if (desk && desk.players > 1) parts.push(`${desk.players} players open (all of them sound)`);
  status.textContent = parts.join(' · ');
}

function renderButtons() {
  $('start').hidden = engine.started;
  $('playstop').hidden = !engine.started;
  $('duck').hidden = !engine.started || !desk.playing;
  $('playstop').textContent = desk.playing ? 'Stop' : 'Play';
  $('playstop').classList.toggle('primary', !desk.playing);
  $('duck').textContent = desk.duck ? 'Ducked · release' : 'Duck';
  if (desk.source.missing) notice(`This mode's ${desk.source.missing.type} "${desk.source.missing.id}" is not in the library, so the built-in synth is playing.`);
  else if (!desk.playing && desk.stopReason) $('transport-text').textContent = `Stopped: ${desk.stopReason}`;
}

function renderModes() {
  if (!desk) return;
  const box = $('modes');
  box.replaceChildren(...modes.map((mode) => el('button', {
    'aria-pressed': String(mode.id === desk.mode.id),
    title: mode.feel,
    onclick: () => act('mode', { mode: mode.id }),
  }, mode.name, mode.core ? null : el('small', {}, 'yours'), mode.core && mode.tuned ? el('small', {}, 'tuned') : null)));
  renderPresets();
}

/** Starter modes that are not installed yet, one click each. */
function renderPresets() {
  if (!info) return;
  const missing = info.presets.filter((preset) => !modes.some((mode) => mode.id === preset.id));
  $('presets-hint').hidden = !missing.length;
  $('presets').replaceChildren(...missing.map((preset) => el('button', { title: preset.feel, onclick: async () => {
    const saved = await act('save_mode', preset.save);
    if (saved) act('mode', { mode: saved.saved });
  } }, `+ ${preset.name}`)));
}

function renderModeTools() {
  if (!desk) return;
  const mode = desk.mode;
  const tools = [
    el('button', { onclick: async () => {
      if (await act('save_mode', {})) notice(`${mode.name} now starts from these values.`, 4);
    } }, `Save to ${mode.name}`),
    el('button', { onclick: async () => {
      const name = prompt('Name for the new mode');
      if (!name) return;
      const feel = prompt('One line on how it should feel (optional)') || '';
      const saved = await act('save_mode', { name, feel });
      if (saved) act('mode', { mode: saved.saved });
    } }, 'Save as new…'),
  ];
  if (mode.core && mode.tuned) {
    tools.push(el('button', { onclick: () => confirm(`Put ${mode.name} back to how it shipped?`) && act('remove_mode', { mode: mode.id }) }, `Reset ${mode.name}`));
  }
  if (!mode.core) {
    tools.push(el('button', { onclick: () => confirm(`Remove the mode "${mode.name}"? It goes to Eddy's trash folder.`) && act('remove_mode', { mode: mode.id }) }, `Remove ${mode.name}`));
  }
  $('mode-tools').replaceChildren(...tools);
}

// ---- faders ------------------------------------------------------------------------------

const faders = {};
let volumeTimer = null;

function buildFaders() {
  $('faders').replaceChildren(...CONTROLS.map((name) => {
    const about = CONTROL_INFO[name];
    const input = el('input', { type: 'range', min: 0, max: 100, step: 1, id: `f-${name}`, 'aria-describedby': `e-${name}` });
    const output = el('output', { for: `f-${name}` }, '');
    const mark = el('span', { class: 'mark', title: 'Where reactive offsets (typing, idle, fade) are holding it' });
    input.addEventListener('input', () => {
      dragging.add(name);
      output.textContent = (input.value / 100).toFixed(2);
      if (name === 'volume') {
        // Volume answers straight away; everything else waits for the bar line.
        clearTimeout(volumeTimer);
        volumeTimer = setTimeout(() => act('mood', { values: { volume: input.value / 100 }, on: 'now', bars: 0.25 }), 60);
      }
    });
    input.addEventListener('change', () => {
      dragging.delete(name);
      if (name !== 'volume') act('mood', { values: { [name]: input.value / 100 }, bars: 2 });
    });
    faders[name] = { input, output, mark };
    return el('div', { class: 'fader', title: about.about },
      el('label', { for: `f-${name}` }, about.label),
      el('div', {},
        el('div', { class: 'rail' }, input, mark),
        el('div', { class: 'ends', id: `e-${name}` }, el('span', {}, about.low), el('span', {}, about.high))),
      output);
  }));
}

function syncFaders() {
  for (const name of CONTROLS) {
    const fader = faders[name];
    if (!dragging.has(name)) {
      fader.input.value = Math.round(desk.mood[name] * 100);
      fader.output.textContent = desk.mood[name].toFixed(2);
    }
    const offset = Math.abs(desk.effective[name] - desk.mood[name]) > 0.012;
    fader.mark.classList.toggle('on', offset);
    fader.mark.style.left = `calc(8px + (100% - 16px) * ${desk.effective[name]})`;
  }
}

// ---- hold and passive --------------------------------------------------------------------

function renderHold() {
  const hold = desk.hold;
  const tools = $('hold-tools');
  if (hold) {
    const who = hold.by === 'user' ? 'you' : 'an agent, for you';
    $('hold-text').textContent = `Held for ${minutes(hold.until - desk.at)} more min (set by ${who}${hold.reason ? `: ${hold.reason}` : ''}). Agents and passive mode cannot change anything.`;
    tools.replaceChildren(el('button', { 'aria-pressed': 'true', onclick: () => act('release') }, 'Release'));
  } else {
    $('hold-text').textContent = 'Stops agents and passive mode from changing anything for a while. You still can.';
    tools.replaceChildren(...[[30, '30 min'], [60, '1 hour'], [120, '2 hours']].map(([length, label]) => el('button', { onclick: () => act('hold', { minutes: length }) }, label)));
  }
}

function renderPassive() {
  const passive = desk.passive;
  const button = $('passive');
  button.setAttribute('aria-checked', String(passive.enabled));
  button.textContent = passive.enabled ? 'On' : 'Off';
  if (!passive.enabled) {
    $('passive-text').textContent = 'Eddy picks the mode itself from context signals, with no agent involved.';
    return;
  }
  const suggested = modes.find((m) => m.id === passive.suggests);
  const parts = [passive.reason ? `Following: ${passive.reason}` : 'Following context'];
  if (suggested && suggested.id !== desk.mode.id) parts.push(`suggests ${suggested.name}${desk.hold ? ' (held)' : ' once it has lasted a little'}`);
  if (passive.level === 'hush') parts.push('stepping aside');
  if (passive.level === 'away') parts.push('quieter while you are away');
  if (passive.level === 'asleep') parts.push('silent until you are back');
  $('passive-text').textContent = `${parts.join(' · ')}.`;
}

// ---- moments, feedback, context ----------------------------------------------------------

function renderMoments() {
  const shown = ['tests_passed', 'tests_failed', 'task_done', 'message', 'saved', 'break'];
  $('moments').replaceChildren(...shown.map((type) => {
    const moment = info.moments.find((m) => m.type === type);
    return el('button', { 'data-moment': type, title: moment ? moment.about : '', onclick: async () => {
      const result = await act('moment', { type });
      if (result && !result.played) notice(`Not played: ${result.why}.`, 4);
    } }, pretty(type));
  }));
}

function renderFeedback() {
  const shown = ['too_busy', 'too_sparse', 'too_bright', 'too_dark', 'too_tense', 'too_abrasive', 'too_clean', 'distracting', 'just_right'];
  $('feedback').replaceChildren(...shown.map((tag) => el('button', { onclick: async () => {
    const result = await act('feedback', { tags: [tag] });
    if (result) notice(tag === 'just_right' ? `Noted. ${desk.mode.name} will lean toward this.` : `Adjusted, and ${desk.mode.name} will remember.`, 4);
  } }, pretty(tag))));
}

function renderTell() {
  const options = [['coding', 'Coding'], ['writing', 'Writing'], ['reading', 'Reading'], ['meeting', 'In a meeting'], ['driving', 'Driving'], ['winding_down', 'Winding down']];
  $('tell').replaceChildren(
    ...options.map(([value, label]) => el('button', { onclick: () => act('context', { signals: { activity: value } }) }, label)),
    el('button', { title: 'Counts as typing for twenty seconds', onclick: () => act('context', { signals: { typing: 'steady' } }) }, 'Typing now'),
    el('button', { onclick: () => act('clear_context') }, 'Forget everything'),
  );
}

function renderSignals() {
  const rows = Object.entries(desk.context).map(([name, entry]) => el('tr', {},
    el('td', {}, pretty(name)),
    el('td', {}, pretty(entry.value)),
    el('td', {}, `${entry.source} · ${ago(entry.age_seconds)}`)));
  if (!rows.length) rows.push(el('tr', { class: 'empty' }, el('td', { colspan: 3 }, 'Nothing. No signals have been reported.')));
  $('signals').tBodies[0].replaceChildren(...rows);
}

function renderSensors(settings = info.settings) {
  const { desktop: sensor, calendar } = settings.sensors;
  const apply = async (change) => {
    const result = await act('settings', change);
    if (result) renderSensors(result);
  };
  const calendarInput = el('input', { type: 'text', placeholder: 'Path or URL of an .ics calendar', 'aria-label': 'Calendar .ics path or URL', value: '' });
  $('sensors').replaceChildren(
    el('div', { class: 'sensor' },
      el('div', {},
        el('strong', {}, 'Desktop sensor'),
        el('p', {}, sensor.available
          ? 'Reports the kind of app in focus (never its name or title), idle time, and typing pace as a count. No keyboard hook; no key is ever read.'
          : 'Only built for Windows so far.'),
        sensor.error ? el('p', {}, `Problem: ${sensor.error}`) : null),
      el('button', { role: 'switch', 'aria-checked': String(sensor.enabled), disabled: !sensor.available, onclick: () => apply({ sensors: { desktop: !sensor.enabled } }) }, sensor.enabled ? 'On' : 'Off')),
    el('div', { class: 'sensor' },
      el('div', {},
        el('strong', {}, 'Calendar'),
        el('p', {}, calendar.source
          ? `Watching a calendar${calendar.lastRead ? ` (read ${new Date(calendar.lastRead).toLocaleTimeString()})` : ''}. Only start and end times are read: busy or free.`
          : 'Point Eddy at an .ics file or URL. Only start and end times are read: busy or free, never what an event is.'),
        calendar.error ? el('p', {}, `Problem: ${calendar.error}`) : null,
        calendar.source ? null : calendarInput),
      calendar.source
        ? el('button', { onclick: () => apply({ calendar: { ics: null } }) }, 'Stop')
        : el('button', { onclick: () => calendarInput.value.trim() && apply({ calendar: { ics: calendarInput.value.trim() } }) }, 'Watch')),
  );
}

function renderAgent() {
  const stdio = JSON.stringify({ mcpServers: { eddy: info.mcp.stdio } }, null, 2);
  $('agent').replaceChildren(
    el('p', {}, 'Over HTTP (Streamable HTTP):'),
    el('pre', {}, info.mcp.http),
    el('p', {}, 'For a client that launches a command (stdio):'),
    el('pre', {}, stdio),
    el('p', { class: 'hint' }, `${info.tools.length} tools: ${info.tools.map((tool) => tool.name).join(', ')}.`),
  );
}

// ---- library -----------------------------------------------------------------------------

function renderLibrary() {
  if (!desk) return;
  const current = desk.source;
  const isCurrent = (type, id) => current.type === type && (type === 'synth' || current.id === id);
  const palette = info ? info.palettes.find((p) => p.id === desk.mode.palette) : null;
  const row = (type, id, title, detail) => el('div', { class: 'source' },
    el('button', { class: 'pick', 'aria-pressed': String(isCurrent(type, id)), onclick: () => act('source', { type, id }) }, title, el('small', {}, detail)),
    type === 'synth' ? null : el('button', { class: 'remove', title: 'Move to Eddy\'s trash folder', onclick: () => confirm(`Remove "${title}" from the library? It goes to Eddy's trash folder.`) && act('remove_item', { kind: type, id }) }, 'Remove'));
  // The synth's palette: its instruments and harmony. Any mode can be played through any of them.
  const palettes = el('div', { class: 'chips small palettes', role: 'group', 'aria-label': 'Palette for live synthesis' },
    (info ? info.palettes : []).map((p) => el('button', {
      'aria-pressed': String(current.type === 'synth' && desk.mode.palette === p.id),
      title: p.about,
      onclick: () => act('source', { type: 'synth', palette: p.id }),
    }, p.name)));
  $('library').replaceChildren(
    row('synth', null, 'Live synthesis', palette ? `${palette.name}: ${palette.about}` : 'The built-in generator'),
    palettes,
    ...library.scores.map((score) => row('score', score.id, score.name,
      `Adaptive score from ${score.from} · ${score.tempo} BPM · ${score.states.length} state${score.states.length === 1 ? '' : 's'} (${score.states.join(', ')}) · ${score.layers} layers`)),
    ...library.beds.map((bed) => row('bed', bed.id, bed.name,
      `Long-form bed from ${bed.from} · ${Math.round(bed.source_seconds)} s stretched ${bed.stretch}× (about ${bed.plays_for_minutes} min) · ${bed.scenes} scene${bed.scenes === 1 ? '' : 's'}${bed.analysed ? '' : ', not yet measured'}`)),
  );
}

async function filesFromDrop(dataTransfer) {
  const found = [];
  const walk = async (entry, path) => {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      found.push({ file, path: path + file.name });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await walk(child, `${path}${entry.name}/`);
      }
    }
  };
  const entries = [...dataTransfer.items].map((item) => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : null)).filter(Boolean);
  if (!entries.length) return [...dataTransfer.files].map((file) => ({ file, path: file.name }));
  let folderName = null;
  for (const entry of entries) {
    if (entry.isDirectory && entries.length === 1) {
      folderName = entry.name;
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await walk(child, '');
      }
    } else {
      await walk(entry, '');
    }
  }
  found.folderName = folderName;
  return found;
}

async function ingest(files) {
  const accepted = files.filter(({ path }) => /\.(wav|flac|mp3|mid|midi)$/i.test(path) || /(^|\/)score\.json$/i.test(path));
  const status = $('drop-status');
  if (!accepted.length) {
    status.textContent = 'Nothing there Eddy can use. It accepts WAV, FLAC, MP3 and MIDI.';
    return;
  }
  const batch = `b${Date.now().toString(36)}`;
  try {
    for (let i = 0; i < accepted.length; i++) {
      status.textContent = `Sending ${i + 1} of ${accepted.length}: ${accepted[i].path}`;
      const response = await fetch(`/api/library/upload?batch=${batch}&filename=${encodeURIComponent(accepted[i].path)}`, { method: 'POST', body: accepted[i].file });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `upload answered ${response.status}`);
    }
    status.textContent = 'Reading…';
    const name = files.folderName || (accepted.length === 1 ? accepted[0].file.name.replace(/\.[^.]+$/, '') : prompt('Name for this score', 'My score') || 'My score');
    const result = await postJson('/api/library/finish', { batch, name });
    status.textContent = `Added ${result.kind} "${result.name}". ${result.notes.join('. ')}.`;
    await loadLibrary();
    act('source', { type: result.kind, id: result.id });
  } catch (error) {
    status.textContent = `Could not add that: ${error.message}`;
  }
}

function wireDrop() {
  const drop = $('drop');
  const input = $('file-input');
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      input.click();
    }
  });
  input.addEventListener('change', () => {
    ingest([...input.files].map((file) => ({ file, path: file.name })));
    input.value = '';
  });
  for (const type of ['dragenter', 'dragover']) {
    drop.addEventListener(type, (event) => {
      event.preventDefault();
      drop.classList.add('over');
    });
  }
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async (event) => {
    event.preventDefault();
    drop.classList.remove('over');
    ingest(await filesFromDrop(event.dataTransfer));
  });
}

// ---- the moving parts --------------------------------------------------------------------

function frame() {
  if (desk) {
    const status = engine.status();
    const live = status.started && status.current;
    const current = live ? status.current : desk.effective;
    for (const name of CONTROLS) faders[name].input.style.setProperty('--cur', `${(current[name] * 100).toFixed(1)}%`);

    const dots = $('beats').children;
    for (let i = 0; i < 4; i++) dots[i].classList.toggle('on', Boolean(live) && !status.halted && status.audio === 'running' && status.beat === i + 1);

    if (live && desk.playing) {
      $('transport-text').textContent = `bar ${status.bar} · ${Math.round(status.tempo)} BPM · ${status.source.name}${status.source.detail ? ` · ${status.source.detail}` : ''}`;
      const notes = [];
      if (status.moving) {
        const start = Math.ceil(status.moving.from) + 1;
        const end = Math.ceil(status.moving.to) + 1;
        notes.push(status.position < status.moving.from ? `Change starts on bar ${start}, lands on bar ${end}` : `Easing, lands on bar ${end}`);
      }
      if (status.swap) notes.push(status.swap.ready ? `Sound changes on bar ${status.swap.bar + 1}` : 'Loading the next sound…');
      $('landing').textContent = notes.join(' · ');
    } else if (!engine.started) {
      $('transport-text').textContent = 'Press Start listening to hear it';
      $('landing').textContent = '';
    } else if (desk.playing) {
      $('transport-text').textContent = status.audio === 'suspended' ? 'The browser has paused audio. Click anywhere.' : 'Starting…';
    } else {
      $('landing').textContent = '';
    }
  }
  requestAnimationFrame(frame);
}

function swirlState() {
  const fallback = { energy: 0.3, density: 0.3, brightness: 0.4, tension: 0.1, pulse: 0.2, space: 0.5, melody: 0.1, volume: 0.5 };
  if (!desk) return { controls: fallback, level: 0, beat: 1, playing: false };
  const status = engine.status();
  const sounding = status.started && status.audio === 'running' && !status.halted;
  let beat = 1;
  if (sounding) {
    const bar = engine.currentBar();
    beat = (((engine.ctx.currentTime - bar.time) / bar.dur) * 4) % 1;
  }
  return {
    controls: status.current || desk.effective,
    level: sounding ? engine.levels().level : 0,
    beat,
    playing: sounding && desk.playing,
  };
}

async function start() {
  $('start').disabled = true;
  try {
    await engine.start();
  } catch (error) {
    notice(`Audio could not start: ${error.message}`);
  }
  $('start').disabled = false;
  if (desk) {
    renderButtons();
    renderStatus();
  }
  report();
}

// ---- go ----------------------------------------------------------------------------------

buildFaders();
wireDrop();
$('start').addEventListener('click', start);
$('playstop').addEventListener('click', () => act(desk.playing ? 'stop' : 'play'));
$('duck').addEventListener('click', () => act('duck', desk.duck ? { release: true } : { seconds: 8 }));
$('passive').addEventListener('click', () => act('passive', { enabled: !desk.passive.enabled }));
// A browser that paused audio (a background tab policy) lets it resume on any click.
document.addEventListener('pointerdown', () => {
  if (engine.started && engine.audioState === 'suspended' && desk && desk.playing) engine.ctx.resume();
});

startSwirl($('swirl'), swirlState);
requestAnimationFrame(frame);
setInterval(report, 1500);
setInterval(() => desk && renderStatus(), 1000);

await Promise.all([loadInfo(), loadModes(), loadLibrary()]).catch((error) => notice(`Could not reach Eddy: ${error.message}`));
connect();
// The desktop window is allowed to start audio by itself; a browser tab needs a click.
if (desktop) start();
