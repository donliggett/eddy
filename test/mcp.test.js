import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSIONS, TOOLS, checkArguments, handleBody, handleMessage } from '../src/mcp.js';
import { startEddy } from '../src/server.js';
import { makeDesk, tempHome } from './helpers.js';

const call = (desk, name, args, id = 1) => handleMessage(desk, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }).result;

test('initialize negotiates a protocol version and explains itself', () => {
  const { desk } = makeDesk();
  for (const version of PROTOCOL_VERSIONS) {
    const reply = handleMessage(desk, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    assert.equal(reply.result.protocolVersion, version);
  }
  const future = handleMessage(desk, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } });
  assert.equal(future.result.protocolVersion, PROTOCOL_VERSIONS[0], 'an unknown version gets our newest');
  assert.equal(future.result.serverInfo.name, 'eddy');
  assert.ok(future.result.capabilities.tools);
  assert.match(future.result.instructions, /signals only/i);
  assert.match(future.result.instructions, /hold/);
});

test('notifications get no reply; unknown methods get an error', () => {
  const { desk } = makeDesk();
  assert.equal(handleMessage(desk, { jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal(handleMessage(desk, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } }), null);
  assert.deepEqual(handleMessage(desk, { jsonrpc: '2.0', id: 9, method: 'ping' }), { jsonrpc: '2.0', id: 9, result: {} });
  assert.equal(handleMessage(desk, { jsonrpc: '2.0', id: 4, method: 'sampling/createMessage' }).error.code, -32601);
  assert.equal(handleMessage(desk, { id: 4, method: 'ping' }).error.code, -32600);
  assert.equal(handleBody(desk, [{ jsonrpc: '2.0', method: 'notifications/initialized' }]), null);
  assert.equal(handleBody(desk, [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'ping' }]).length, 2);
});

test('the tool list covers the documented surface, with schemas', () => {
  const { desk } = makeDesk();
  const { tools } = handleMessage(desk, { jsonrpc: '2.0', id: 1, method: 'tools/list' }).result;
  const names = tools.map((t) => t.name);
  for (const expected of [
    'get_state',                                               // read
    'set_mode', 'set_mood', 'nudge', 'duck', 'stop',           // steer
    'send_moment',                                             // moments
    'hold', 'release_hold',                                    // respect the user
    'log_feedback',                                            // learn
    'list_modes', 'save_mode', 'list_library',                 // library
  ]) assert.ok(names.includes(expected), `${expected} is offered`);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool.description.length > 30, `${tool.name} is described`);
    assert.equal(tool.run, undefined, 'handlers are not sent over the wire');
    assert.equal(typeof tool.annotations.readOnlyHint, 'boolean');
  }
  assert.equal(tools.find((t) => t.name === 'get_state').annotations.readOnlyHint, true);
  assert.deepEqual(Object.keys(tools.find((t) => t.name === 'nudge').inputSchema.properties),
    ['energy', 'density', 'brightness', 'tension', 'pulse', 'space', 'melody', 'grit', 'volume']);
});

test('an agent can ask for a darker, industrial sound and keep it', () => {
  const { desk } = makeDesk();
  const tools = handleMessage(desk, { jsonrpc: '2.0', id: 1, method: 'tools/list' }).result.tools;
  const source = tools.find((t) => t.name === 'set_source');
  assert.ok(source.inputSchema.properties.palette.enum.includes('foundry'));
  assert.match(source.description, /foundry \(Industrial/);
  const palettes = call(desk, 'list_modes', {}).structuredContent.palettes.map((p) => p.id);
  assert.ok(palettes.includes('foundry') && palettes.includes('substation'));

  call(desk, 'set_mode', { mode: 'debug' });
  const swapped = call(desk, 'set_source', { type: 'synth', palette: 'foundry' });
  assert.equal(swapped.isError, false);
  assert.equal(swapped.structuredContent.palette, 'foundry');
  assert.equal(call(desk, 'nudge', { grit: 0.3, brightness: -0.15 }).structuredContent.mood.grit, 0.3);
  assert.equal(call(desk, 'get_state', {}).structuredContent.mode.palette, 'foundry');
  const saved = call(desk, 'save_mode', { name: 'Dark debug', feel: 'Debug, darker and dirtier' }).structuredContent;
  assert.equal(saved.palette, 'foundry');
  assert.equal(saved.controls.grit, 0.3);

  assert.match(call(desk, 'set_source', { type: 'synth', palette: 'kazoo' }).content[0].text, /palette must be one of: motorik/);
  assert.match(call(desk, 'set_source', { type: 'score', id: 'x', palette: 'foundry' }).content[0].text, /no score with id "x"|only applies to the built-in synth/);
  assert.deepEqual(call(desk, 'log_feedback', { note: 'still too clean' }).structuredContent.understood, ['too_clean']);
});

test('an agent session: read, switch, nudge, moment, feedback, save', () => {
  const t = makeDesk();
  const { desk } = t;
  t.openPlayer();

  const state = call(desk, 'get_state', {});
  assert.equal(state.isError, false);
  assert.equal(state.structuredContent.mode.id, 'focus');
  assert.deepEqual(JSON.parse(state.content[0].text), state.structuredContent, 'text and structured content agree');

  const switched = call(desk, 'set_mode', { mode: 'debug' }).structuredContent;
  assert.equal(switched.mode, 'debug');
  assert.match(switched.lands, /next phrase line/);

  const nudged = call(desk, 'nudge', { brightness: 0.08, density: -0.08 }).structuredContent;
  assert.deepEqual(Object.keys(nudged.changed).sort(), ['brightness', 'density']);
  assert.match(nudged.lands, /next bar line, easing over 2 bars/);

  assert.equal(call(desk, 'set_mood', { space: 0.9, over_bars: 8 }).structuredContent.mood.space, 0.9);
  t.advance(5);
  assert.equal(call(desk, 'send_moment', { type: 'tests_passed' }).structuredContent.played, true);
  assert.deepEqual(call(desk, 'log_feedback', { note: 'a bit too dark' }).structuredContent.understood, ['too_dark']);

  const saved = call(desk, 'save_mode', { name: 'Late debugging', feel: 'Debug, but softer' }).structuredContent;
  assert.equal(saved.saved, 'late-debugging');
  const modes = call(desk, 'list_modes', {}).structuredContent;
  assert.ok(modes.modes.some((m) => m.id === 'late-debugging'));
  assert.equal(modes.modes.filter((m) => m.core).length, 5);
  assert.ok(modes.palettes.length >= 5);
  assert.deepEqual(call(desk, 'list_library', {}).structuredContent, { scores: [], beds: [] });
});

test('a hold answers agents with a clear refusal, not a protocol error', () => {
  const { desk } = makeDesk();
  call(desk, 'set_mode', { mode: 'write' });
  assert.equal(call(desk, 'hold', { minutes: 45, reason: 'deep in a draft' }).structuredContent.held, true);
  const refused = call(desk, 'set_mode', { mode: 'drive' });
  assert.equal(refused.isError, true);
  assert.equal(refused.structuredContent.held, true);
  assert.match(refused.content[0].text, /Held: the user asked for no changes for another 45 minutes \(deep in a draft\)/);
  assert.equal(call(desk, 'get_state', {}).structuredContent.hold.minutes_left, 45);
  assert.equal(call(desk, 'nudge', { energy: 0.1 }).isError, true);
  assert.equal(call(desk, 'duck', { seconds: 3 }).isError, false, 'ducking still works');
  assert.equal(call(desk, 'release_hold', {}).structuredContent.held, false);
  assert.equal(call(desk, 'set_mode', { mode: 'drive' }).isError, false);
});

test('bad arguments are explained in words an agent can act on', () => {
  const { desk } = makeDesk();
  assert.match(call(desk, 'set_mode', {}).content[0].text, /mode is required/);
  assert.match(call(desk, 'set_mood', { energy: 1.5 }).content[0].text, /energy must be at most 1/);
  assert.match(call(desk, 'nudge', { loudness: 0.1 }).content[0].text, /loudness is not an argument here \(arguments: energy, density/);
  assert.match(call(desk, 'set_mode', { mode: 'disco' }).content[0].text, /no mode called "disco"\. Modes: drive, debug/);
  assert.match(call(desk, 'send_moment', { type: 'confetti' }).content[0].text, /type must be one of: tests_passed/);
  assert.match(call(desk, 'set_source', { type: 'bed', id: 'nope' }).content[0].text, /no bed with id "nope"/);
  assert.match(call(desk, 'ingest', { path: 'Z:/does/not/exist' }).content[0].text, /Could not ingest/);
  const unknown = handleMessage(desk, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'self_destruct' } });
  assert.equal(unknown.error.code, -32602);
});

test('report_context takes signals and refuses content', () => {
  const { desk } = makeDesk();
  const good = call(desk, 'report_context', { activity: 'writing', typing: 'steady' });
  assert.equal(good.isError, false);
  assert.deepEqual(good.structuredContent.accepted, { activity: 'writing', typing: 'steady' });
  const bad = call(desk, 'report_context', { activity: 'writing', what_they_typed: 'my password is hunter2' });
  assert.equal(bad.isError, true, 'the schema has no such field, so the whole call is turned away');
  assert.ok(!JSON.stringify(desk.snapshot()).includes('hunter2'));
  assert.equal(call(desk, 'report_context', { activity: null }).structuredContent.accepted.activity, null);
});

test('resources and the prompt', () => {
  const { desk } = makeDesk();
  const list = handleMessage(desk, { jsonrpc: '2.0', id: 1, method: 'resources/list' }).result.resources;
  assert.deepEqual(list.map((r) => r.uri), ['eddy://state', 'eddy://modes', 'eddy://library', 'eddy://guide']);
  const state = handleMessage(desk, { jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'eddy://state' } }).result;
  assert.equal(JSON.parse(state.contents[0].text).mode.id, 'focus');
  const guide = handleMessage(desk, { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'eddy://guide' } }).result;
  assert.match(guide.contents[0].text, /Scoring a session with Eddy/);
  assert.equal(handleMessage(desk, { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'eddy://nope' } }).error.code, -32002);
  const prompt = handleMessage(desk, { jsonrpc: '2.0', id: 5, method: 'prompts/get', params: { name: 'score_my_session', arguments: { doing: 'writing a talk' } } }).result;
  assert.match(prompt.messages[0].content.text, /writing a talk/);
});

test('checkArguments', () => {
  const schema = TOOLS.find((t) => t.name === 'hold').inputSchema;
  assert.equal(checkArguments(schema, { minutes: 30 }), null);
  assert.match(checkArguments(schema, { minutes: '30' }), /minutes must be number/);
  assert.match(checkArguments(schema, { minutes: 0 }), /at least 1/);
  assert.match(checkArguments(schema, {}), /minutes is required/);
  assert.match(checkArguments(schema, { minutes: 5, reason: 'x'.repeat(100) }), /at most 80 characters/);
  assert.match(checkArguments(schema, []), /arguments must be object/);
});

// ---- over the wire ---------------------------------------------------------------------

const eddy = await startEddy({ port: 0, home: tempHome(), quiet: true });
const mcpUrl = `${eddy.url}mcp`;

async function rpc(body, headers = {}) {
  const response = await fetch(mcpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
  return { status: response.status, type: response.headers.get('content-type'), body: response.status === 200 ? await response.json() : null };
}

test('Streamable HTTP: a client can connect, read state, switch modes and nudge', async () => {
  const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } });
  assert.equal(init.status, 200);
  assert.match(init.type, /application\/json/);
  assert.equal(init.body.result.protocolVersion, '2025-06-18');
  assert.equal((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);

  const tools = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(tools.body.result.tools.length, TOOLS.length);
  const state = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_state', arguments: {} } });
  assert.equal(state.body.result.structuredContent.mode.id, 'focus');
  const mode = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'set_mode', arguments: { mode: 'write' } } });
  assert.equal(mode.body.result.structuredContent.mode, 'write');
  const nudge = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nudge', arguments: { brightness: 0.1 } } });
  assert.equal(nudge.body.result.isError, false);
  assert.equal(eddy.desk.modeId, 'write');
});

test('Streamable HTTP: no stream on GET, parse errors, and no cross-origin callers', async () => {
  assert.equal((await fetch(mcpUrl)).status, 405);
  const garbage = await fetch(mcpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' });
  assert.equal(garbage.status, 400);
  assert.equal((await garbage.json()).error.code, -32700);
  const foreign = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'https://evil.example' });
  assert.equal(foreign.status, 403, 'a web page elsewhere cannot steer Eddy');
  const local = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: `http://localhost:${eddy.port}` });
  assert.equal(local.status, 200);
});

test('players are pushed each change over server-sent events', async () => {
  const controller = new AbortController();
  const response = await fetch(`${eddy.url}events?player=p1`, { signal: controller.signal });
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const nextEvent = async () => {
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (block.startsWith(':')) continue;
        const event = /^event: (.*)$/m.exec(block)[1];
        return { event, data: JSON.parse(/^data: (.*)$/m.exec(block)[1]) };
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('stream ended');
      buffer += decoder.decode(value, { stream: true });
    }
  };
  const first = await nextEvent();
  assert.equal(first.event, 'state');
  const revBefore = first.data.rev;

  await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_mode', arguments: { mode: 'drive', when: 'bar' } } });
  const pushed = await nextEvent();
  assert.equal(pushed.event, 'state');
  assert.equal(pushed.data.mode.id, 'drive');
  assert.equal(pushed.data.mode.palette, 'motorik');
  assert.equal(pushed.data.transition.on, 'bar');
  assert.ok(pushed.data.rev > revBefore);

  // A player reports in, then a moment reaches it.
  await fetch(`${eddy.url}api/player`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'p1', status: { audio: 'running', bar: 3, tempo: 111, current: pushed.data.effective } }) });
  assert.equal((await nextEvent()).data.players, 1);
  await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'send_moment', arguments: { type: 'task_done' } } });
  const moment = await nextEvent();
  assert.equal(moment.event, 'moment');
  assert.equal(moment.data.gesture, 'lift');
  controller.abort();
});

test('the player\'s own API acts as the user, so a hold does not block it', async () => {
  const post = async (action, args) => (await fetch(`${eddy.url}api/do/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) })).json();
  assert.equal((await post('hold', { minutes: 10 })).ok, true);
  const agent = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_mode', arguments: { mode: 'focus' } } });
  assert.equal(agent.body.result.isError, true);
  assert.equal((await post('mode', { mode: 'focus' })).ok, true);
  const release = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'release_hold', arguments: {} } });
  assert.equal(release.body.result.isError, true, 'a hold set in the player is the user\'s to release');
  assert.equal((await post('release', {})).ok, true);
  assert.equal((await post('mode', { mode: 'nope' })).ok, false);
  const info = await (await fetch(`${eddy.url}api/info`)).json();
  assert.equal(info.name, 'eddy');
  assert.equal(info.mcp.http, `http://127.0.0.1:${eddy.port}/mcp`);
});

test('static files are served, and nothing outside web/', async () => {
  const page = await fetch(eddy.url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal((await fetch(`${eddy.url}shared/controls.js`)).status, 200);
  assert.equal((await fetch(`${eddy.url}..%2Fpackage.json`)).status, 403);
  assert.equal((await fetch(`${eddy.url}nope.js`)).status, 404);
});

test('stdio: an agent that launches a command sees the same Eddy', async () => {
  const bin = fileURLToPath(new URL('../bin/eddy.js', import.meta.url));
  const child = spawn(process.execPath, [bin, 'mcp', '--port', String(eddy.port)], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  const replies = [];
  const waiters = [];
  lines.on('line', (line) => {
    const message = JSON.parse(line);          // every stdout line must be a protocol message
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else replies.push(message);
  });
  const next = () => (replies.length ? Promise.resolve(replies.shift()) : new Promise((resolve) => waiters.push(resolve)));
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);

  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'stdio-test', version: '0' } } });
  const init = await next();
  assert.equal(init.id, 1);
  assert.equal(init.result.protocolVersion, '2024-11-05');
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'set_mode', arguments: { mode: 'wind-down' } } });
  const reply = await next();
  assert.equal(reply.id, 2);
  assert.equal(reply.result.structuredContent.mode, 'wind-down');
  assert.equal(eddy.desk.modeId, 'wind-down', 'the stdio agent steered the one shared desk');

  child.stdin.end();
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
});

test.after(() => eddy.close());
