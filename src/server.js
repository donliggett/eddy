// The Eddy daemon: one local HTTP server that is everything at once.
//
//   /            the player (static files from web/)
//   /events      server-sent events: state snapshots and moments, pushed to players
//   /api/...     what the player's own buttons and the command line use
//   /media/...   ingested audio, for players to fetch and decode
//   /mcp         MCP over Streamable HTTP, for agents
//
// It binds to 127.0.0.1 unless told otherwise, and refuses requests whose Host or
// Origin is not local, so a web page cannot reach it by DNS rebinding.

import { createReadStream, createWriteStream, existsSync, rmSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTROLS, CONTROL_INFO, NUDGE_SIZES } from '../web/shared/controls.js';
import { PALETTES } from '../web/shared/palettes.js';
import { MEDIA_TYPES } from './audioinfo.js';
import { CalendarWatcher } from './calendar.js';
import { SIGNALS } from './context.js';
import { Desk, DeskError, GESTURES, HeldError, MOMENTS } from './desk.js';
import { FEEDBACK_TAG_NAMES } from './feedback.js';
import { Library } from './library.js';
import { handleBody, SERVER_INFO, TOOLS } from './mcp.js';
import { Modes } from './modes.js';
import { PRESETS, presetArguments } from './presets.js';
import { DesktopSensor } from './sensors/desktop.js';
import { Store, slug } from './store.js';

export const DEFAULT_PORT = 3339;

const WEB_ROOT = fileURLToPath(new URL('../web/', import.meta.url));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  ...MEDIA_TYPES,
};

const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const hostnameOf = (hostHeader) => String(hostHeader || '').replace(/:\d+$/, '').toLowerCase();

function isLoopbackAddress(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(request, limit = 1024 * 1024) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, 'Request body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolvePromise(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

async function readJson(request) {
  const body = await readBody(request);
  if (!body.length) return {};
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw new HttpError(400, 'Body is not valid JSON');
  }
}

/**
 * Build and start Eddy.
 * @param {{ port?: number, host?: string, home?: string, sense?: boolean, quiet?: boolean, token?: string }} options
 * @returns {Promise<{ port, url, desk, library, modes, store, close: () => Promise<void> }>}
 */
export async function startEddy(options = {}) {
  const store = new Store(options.home);
  const config = { port: DEFAULT_PORT, host: '127.0.0.1', sensors: { desktop: false }, calendar: { ics: null }, passive: {}, ...store.readJson('config.json', {}) };
  const host = options.host || config.host || '127.0.0.1';
  const wantedPort = options.port ?? (Number(process.env.EDDY_PORT) || config.port);
  const token = options.token || process.env.EDDY_TOKEN || null;
  const log = options.quiet ? () => {} : (...args) => console.error('[eddy]', ...args);

  if (!LOCAL_NAMES.has(host) && !token) {
    throw new Error('Refusing to listen beyond this machine without a token. Set EDDY_TOKEN to a secret and pass it as "Authorization: Bearer <token>".');
  }

  const modes = new Modes(store);
  const library = new Library(store);
  const desk = new Desk({ store, modes, library, settings: config.passive });
  const clients = new Set();

  // ---- sensors ------------------------------------------------------------------------
  const desktopSensor = new DesktopSensor((signals) => desk.reportContext(signals, { source: 'sensor' }), log);
  const calendar = new CalendarWatcher((signals) => desk.reportContext(signals, { source: 'calendar' }), log);
  const applySensors = () => {
    const wantDesktop = options.sense === true || Boolean(config.sensors && config.sensors.desktop);
    if (wantDesktop) desktopSensor.start();
    else desktopSensor.stop();
    calendar.watch(config.calendar && config.calendar.ics);
  };
  const settingsView = () => ({
    sensors: {
      desktop: { enabled: desktopSensor.running, available: DesktopSensor.available(), error: desktopSensor.error },
      calendar: { source: config.calendar && config.calendar.ics ? 'set' : null, error: calendar.error, lastRead: calendar.lastRead },
    },
  });

  // ---- pushing to players -------------------------------------------------------------
  const send = (client, event, data) => client.response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const broadcast = (event, data) => {
    for (const client of clients) send(client, event, data);
  };
  desk.on('state', (snapshot) => broadcast('state', snapshot));
  desk.on('moment', (moment) => broadcast('moment', moment));
  desk.on('library', () => broadcast('library', {}));
  desk.on('modes', () => broadcast('modes', {}));

  // ---- what the player's buttons can do -----------------------------------------------
  const user = { actor: 'user' };
  const ACTIONS = {
    mode: (a) => desk.setMode(a.mode, { ...user, on: a.when || 'phrase' }),
    mood: (a) => desk.setMood(a.values, { ...user, bars: a.bars ?? 2, on: a.on || 'bar' }),
    nudge: (a) => desk.nudge(a.values, user),
    source: (a) => desk.setSource(a, user),
    duck: (a) => desk.duck({ ...a, ...user }),
    stop: (a) => desk.stop({ fadeSeconds: a.fade_seconds ?? 3, ...user, reason: 'stopped by you' }),
    play: () => desk.play(user),
    hold: (a) => desk.setHold({ minutes: a.minutes, reason: a.reason, moments: a.moments !== false, ...user }),
    release: () => desk.releaseHold(user),
    moment: (a) => desk.moment({ type: a.type, intensity: a.intensity, ...user }),
    feedback: (a) => desk.feedback({ note: a.note, tags: a.tags, ...user }),
    passive: (a) => desk.setPassive(Boolean(a.enabled), user),
    context: (a) => desk.reportContext(a.signals || {}, { source: a.source === 'sensor' ? 'sensor' : 'user' }),
    clear_context: () => {
      desk.context.clear();
      desk.evaluate();
      desk.publish(null, 'user');
      return { cleared: true };
    },
    save_mode: (a) => desk.saveMode(a),
    remove_mode: (a) => desk.removeMode(a.mode),
    ingest: (a) => {
      const { path, ...rest } = a;
      const result = library.ingest(path, rest);
      desk.emit('library');
      return result;
    },
    remove_item: (a) => {
      const moved = library.remove(a.kind, a.id);
      if (!moved) throw new DeskError(`There is no ${a.kind} "${a.id}".`);
      desk.emit('library');
      desk.publish(null, 'user');
      return { removed: a.id, moved_to: moved };
    },
    settings: (a) => {
      if (a.sensors && typeof a.sensors.desktop === 'boolean') config.sensors = { ...config.sensors, desktop: a.sensors.desktop };
      if (a.calendar && 'ics' in a.calendar) config.calendar = { ics: a.calendar.ics ? String(a.calendar.ics).slice(0, 2000) : null };
      store.writeJson('config.json', { ...store.readJson('config.json', {}), sensors: config.sensors, calendar: config.calendar });
      applySensors();
      return settingsView();
    },
  };

  // ---- request handling ---------------------------------------------------------------
  const json = (response, status, value) => {
    const body = JSON.stringify(value);
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
    response.end(body);
  };

  function authorise(request, url) {
    const remoteLocal = isLoopbackAddress(request.socket.remoteAddress);
    if (remoteLocal) {
      // A browser on this machine could still be pointed here by a hostile page under
      // another name. Local callers must address us by a local name.
      if (!LOCAL_NAMES.has(hostnameOf(request.headers.host))) throw new HttpError(403, 'Forbidden: unexpected Host header');
    } else {
      const given = (request.headers.authorization || '').replace(/^Bearer\s+/i, '') || url.searchParams.get('token');
      if (!token || given !== token) throw new HttpError(401, 'A token is required from other machines');
    }
    const origin = request.headers.origin;
    if (origin && origin !== 'null') {
      let originHost;
      try {
        originHost = new URL(origin).host;
      } catch {
        throw new HttpError(403, 'Forbidden: unreadable Origin');
      }
      if (originHost !== request.headers.host && !LOCAL_NAMES.has(hostnameOf(originHost))) {
        throw new HttpError(403, 'Forbidden: cross-origin request');
      }
    }
  }

  async function serveFile(response, path, cache = 'no-store') {
    const info = await stat(path);
    if (info.isDirectory()) throw new HttpError(404, 'Not found');
    response.writeHead(200, {
      'Content-Type': TYPES[extname(path).toLowerCase()] || 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': cache,
    });
    createReadStream(path).pipe(response);
  }

  async function handle(request, response) {
    const url = new URL(request.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname);
    const method = request.method;
    authorise(request, url);

    // ---- MCP ----
    if (path === '/mcp') {
      if (method === 'POST') {
        let body;
        try {
          body = JSON.parse((await readBody(request)).toString('utf8'));
        } catch (error) {
          if (error instanceof HttpError) throw error;
          return json(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        }
        const reply = handleBody(desk, body);
        if (reply === null) {
          response.writeHead(202).end();
          return undefined;
        }
        return json(response, 200, reply);
      }
      // No server-initiated stream and no sessions: the spec allows 405 for both.
      response.writeHead(405, { Allow: 'POST' }).end();
      return undefined;
    }

    // ---- events ----
    if (path === '/events' && method === 'GET') {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const client = { response, player: url.searchParams.get('player') };
      clients.add(client);
      send(client, 'state', desk.snapshot());
      request.on('close', () => {
        clients.delete(client);
        if (client.player) desk.dropPlayer(client.player);
      });
      return undefined;
    }

    // ---- API ----
    if (path === '/api/state' && method === 'GET') return json(response, 200, desk.snapshot());
    if (path === '/api/describe' && method === 'GET') return json(response, 200, desk.describe());
    if (path === '/api/modes' && method === 'GET') return json(response, 200, { modes: modes.all(), playing: desk.modeId });
    if (path === '/api/library' && method === 'GET') return json(response, 200, library.list());
    if (path === '/api/info' && method === 'GET') {
      return json(response, 200, {
        ...SERVER_INFO,
        home: store.root,
        port: actualPort,
        mcp: {
          http: `http://127.0.0.1:${actualPort}/mcp`,
          stdio: {
            command: 'node',
            // The bridge looks on the default port unless told where this daemon is.
            args: [fileURLToPath(new URL('../bin/eddy.js', import.meta.url)), 'mcp', ...(actualPort === DEFAULT_PORT ? [] : ['--port', String(actualPort)])],
          },
        },
        tools: TOOLS.map((tool) => ({ name: tool.name, title: tool.title })),
        controls: CONTROLS.map((name) => ({ name, ...CONTROL_INFO[name] })),
        nudge: NUDGE_SIZES,
        palettes: Object.values(PALETTES).map((p) => ({ id: p.id, name: p.name, about: p.about })),
        presets: PRESETS.map((preset) => ({ id: preset.id, name: preset.name, group: preset.group, feel: preset.feel, save: presetArguments(preset) })),
        moments: Object.entries(MOMENTS).map(([type, m]) => ({ type, ...m })),
        gestures: GESTURES,
        feedbackTags: FEEDBACK_TAG_NAMES,
        signals: Object.entries(SIGNALS).map(([name, s]) => ({ name, type: s.type, values: s.values, about: s.about })),
        settings: settingsView(),
      });
    }

    let match;
    if ((match = /^\/api\/library\/(score|bed)\/([a-z0-9-]+)$/.exec(path)) && method === 'GET') {
      const manifest = library.get(match[1], match[2]);
      if (!manifest) throw new HttpError(404, `No ${match[1]} "${match[2]}"`);
      return json(response, 200, manifest);
    }
    if ((match = /^\/api\/library\/bed\/([a-z0-9-]+)\/analysis$/.exec(path)) && method === 'POST') {
      const body = await readJson(request);
      const scenes = library.saveBedAnalysis(match[1], body.scenes);
      desk.emit('library');
      return json(response, 200, { scenes });
    }
    if (path === '/api/library/upload' && method === 'POST') {
      const batch = slug(url.searchParams.get('batch'));
      const name = String(url.searchParams.get('filename') || '');
      const parts = name.split(/[\\/]/).map((part) => part.replace(/[^\w .()\-]+/g, '_')).filter((part) => part && part !== '.' && part !== '..').slice(-2);
      if (!batch || !parts.length) throw new HttpError(400, 'upload needs batch and filename');
      const folder = store.ensure('uploads', batch, ...parts.slice(0, -1));
      const target = join(folder, parts[parts.length - 1]);
      await new Promise((done, fail) => {
        let size = 0;
        const out = createWriteStream(target);
        request.on('data', (chunk) => {
          size += chunk.length;
          if (size > 1024 * 1024 * 1024) {
            request.destroy();
            out.destroy();
            fail(new HttpError(413, 'File is larger than 1 GB'));
          }
        });
        request.pipe(out);
        out.on('finish', done);
        out.on('error', fail);
        request.on('error', fail);
      });
      return json(response, 200, { stored: parts.join('/') });
    }
    if (path === '/api/library/finish' && method === 'POST') {
      const body = await readJson(request);
      const batch = slug(body.batch);
      const folder = store.path('uploads', batch);
      if (!batch || !existsSync(folder)) throw new HttpError(400, 'no such upload batch');
      try {
        const entries = store.list(`uploads/${batch}`);
        const only = entries.length === 1 && entries[0].isFile() ? join(folder, entries[0].name) : null;
        const result = library.ingest(only || folder, {
          kind: body.kind || undefined,
          name: body.name || undefined,
          bpm: body.bpm || undefined,
          key: body.key || undefined,
        });
        desk.emit('library');
        return json(response, 200, result);
      } catch (error) {
        throw new HttpError(400, error.message);
      } finally {
        // The staging copy is ours and has been ingested (or rejected); clear it.
        rmSync(folder, { recursive: true, force: true });
      }
    }
    if (path === '/api/player' && method === 'POST') {
      const body = await readJson(request);
      if (typeof body.id !== 'string' || !body.id) throw new HttpError(400, 'player status needs an id');
      desk.reportPlayer(body.id.slice(0, 40), body.status || {});
      return json(response, 200, { ok: true });
    }
    if ((match = /^\/api\/do\/([a-z_]+)$/.exec(path)) && method === 'POST') {
      const action = ACTIONS[match[1]];
      if (!action) throw new HttpError(404, `Unknown action "${match[1]}"`);
      const args = await readJson(request);
      try {
        return json(response, 200, { ok: true, result: action(args) });
      } catch (error) {
        if (error instanceof HeldError) return json(response, 409, { ok: false, held: true, error: error.message });
        if (error instanceof DeskError) return json(response, 400, { ok: false, error: error.message });
        if (match[1] === 'ingest') return json(response, 400, { ok: false, error: error.message });
        throw error;
      }
    }
    if (path === '/api/shutdown' && method === 'POST') {
      json(response, 200, { ok: true });
      setTimeout(() => close().then(() => process.exit(0)), 50);
      return undefined;
    }
    if (path.startsWith('/api/')) throw new HttpError(404, 'Not found');

    // ---- media ----
    if ((match = /^\/media\/(score|bed)\/([a-z0-9-]+)\/(.+)$/.exec(path)) && method === 'GET') {
      const file = library.mediaPath(match[1], match[2], match[3]);
      if (!file) throw new HttpError(404, 'Not found');
      return serveFile(response, file, 'private, max-age=3600');
    }

    // ---- the player ----
    if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    let file = normalize(join(WEB_ROOT, path));
    if (!file.startsWith(WEB_ROOT.replace(/[\\/]$/, ''))) throw new HttpError(403, 'Forbidden');
    if (path.endsWith('/')) file = join(file, 'index.html');
    return serveFile(response, file);
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
      if (status === 500) log('request failed:', request.method, request.url, error);
      if (response.headersSent) {
        response.end();
        return;
      }
      json(response, status, { ok: false, error: status === 500 ? 'Server error' : status === 404 && !error.status ? 'Not found' : error.message });
    });
  });

  let actualPort = wantedPort;
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(wantedPort, host, () => {
      actualPort = server.address().port;
      done();
    });
  });

  applySensors();
  const housekeeping = setInterval(() => {
    try {
      desk.evaluate();
    } catch (error) {
      log('housekeeping failed:', error);
    }
  }, 2000);
  const keepAlive = setInterval(() => {
    for (const client of clients) client.response.write(': keep-alive\n\n');
  }, 20000);

  async function close() {
    clearInterval(housekeeping);
    clearInterval(keepAlive);
    desktopSensor.stop();
    calendar.watch(null);
    for (const client of clients) client.response.end();
    clients.clear();
    await new Promise((done) => {
      server.close(done);
      server.closeAllConnections();
    });
  }

  const url = `http://${LOCAL_NAMES.has(host) ? '127.0.0.1' : host}:${actualPort}/`;
  return { port: actualPort, url, desk, library, modes, store, close };
}
