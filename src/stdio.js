// MCP over stdio, for clients that launch a server as a subprocess.
//
// This process is a pipe, not a server: each JSON-RPC line on stdin is posted to the
// daemon's /mcp endpoint and the reply is written to stdout. The daemon holds all the
// state, so a browser player, an HTTP agent and several stdio agents all see the same
// Eddy. If no daemon is running, one is started in the background.
//
// stdout carries protocol messages only. Anything for a human goes to stderr.

import { createInterface } from 'node:readline';
import { baseUrl, defaultPort, ensureDaemon } from './client.js';

export async function runStdio({ port = defaultPort() } = {}) {
  const endpoint = `${baseUrl(port)}/mcp`;
  let starting = ensureDaemon(port).catch((error) => {
    console.error(`[eddy] ${error.message}`);
    return null;
  });

  const post = (line) => fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: line });

  const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

  async function forward(line) {
    await starting;
    let response;
    try {
      response = await post(line);
    } catch {
      // The daemon may have been stopped since we started: bring it back once.
      starting = ensureDaemon(port).catch(() => null);
      await starting;
      try {
        response = await post(line);
      } catch (error) {
        let id = null;
        try {
          id = JSON.parse(line).id ?? null;
        } catch {
          // Unparseable input has no id to answer.
        }
        if (id !== null) write({ jsonrpc: '2.0', id, error: { code: -32000, message: `Eddy's daemon is not reachable: ${error.message}` } });
        return;
      }
    }
    if (response.status === 202) return;
    const text = await response.text();
    if (!text) return;
    try {
      write(JSON.parse(text));
    } catch {
      console.error(`[eddy] unexpected reply from the daemon (${response.status})`);
    }
  }

  const pending = new Set();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    const task = forward(line).finally(() => pending.delete(task));
    pending.add(task);
  });
  await new Promise((done) => lines.on('close', done));
  await Promise.allSettled([...pending]);
}
