// Talking to a running Eddy daemon from another process (the CLI and the stdio bridge).

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT } from './server.js';

export const BIN = fileURLToPath(new URL('../bin/eddy.js', import.meta.url));

export function defaultPort() {
  return Number(process.env.EDDY_PORT) || DEFAULT_PORT;
}

export const baseUrl = (port = defaultPort()) => `http://127.0.0.1:${port}`;

/** The daemon's /api/info, or null if nothing is listening. */
export async function probe(port = defaultPort(), timeout = 1500) {
  try {
    const response = await fetch(`${baseUrl(port)}/api/info`, { signal: AbortSignal.timeout(timeout) });
    if (!response.ok) return null;
    const info = await response.json();
    return info && info.name === 'eddy' ? info : null;
  } catch {
    return null;
  }
}

/**
 * Make sure a daemon is running: start one in the background if not.
 * The daemon is detached on purpose, so the music does not stop when an agent session ends.
 */
export async function ensureDaemon(port = defaultPort(), extraArgs = []) {
  let info = await probe(port);
  if (info) return info;
  const child = spawn(process.execPath, [BIN, 'start', '--port', String(port), ...extraArgs], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: process.env,
  });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((done) => setTimeout(done, 200));
    info = await probe(port, 500);
    if (info) return info;
  }
  throw new Error(`Eddy did not start on port ${port}. Try "node ${BIN} start" to see why.`);
}

/** Call one of the daemon's actions as the user. Throws with the daemon's message on refusal. */
export async function act(action, args = {}, port = defaultPort()) {
  let response;
  try {
    response = await fetch(`${baseUrl(port)}/api/do/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
  } catch {
    throw new Error('Eddy is not running. Start it with "eddy start" (or "eddy desktop").');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok === false) throw new Error(body.error || `Eddy answered ${response.status}`);
  return body.result;
}

export async function getJson(path, port = defaultPort()) {
  let response;
  try {
    response = await fetch(`${baseUrl(port)}${path}`);
  } catch {
    throw new Error('Eddy is not running. Start it with "eddy start" (or "eddy desktop").');
  }
  if (!response.ok) throw new Error(`Eddy answered ${response.status}`);
  return response.json();
}
