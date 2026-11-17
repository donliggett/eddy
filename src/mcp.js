// Eddy's MCP surface: the tools, resources and prompt an agent sees, and the JSON-RPC
// that carries them. No SDK: the protocol is small, and this keeps Eddy free of
// dependencies. Two transports feed `handleMessage`: Streamable HTTP (src/server.js,
// POST /mcp) and stdio (src/stdio.js, which forwards to the same HTTP endpoint).
//
// Every tool is a thin wrapper over a Desk method called with actor 'agent', so a hold
// applies to agents here and nowhere else needs to remember it.

import { CONTROLS, CONTROL_INFO, NUDGE_SIZES } from '../web/shared/controls.js';
import { PALETTES, PALETTE_IDS } from '../web/shared/palettes.js';
import { SIGNALS } from './context.js';
import { DeskError, GESTURES, HeldError, MOMENTS, MOMENT_TYPES } from './desk.js';
import { FEEDBACK_TAG_NAMES } from './feedback.js';
import { BEHAVIOR_DEFAULTS } from './modes.js';

export const SERVER_INFO = { name: 'eddy', title: 'Eddy', version: '0.1.0' };

// Newest first. The server answers with the client's version when it knows it.
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = `Eddy plays a generative soundscape for the user and you steer it. You never compose notes: you set a mode and its mood controls (${CONTROLS.join(', ')}, each 0 to 1), and the engine eases toward them on bar lines, like a DJ riding faders.

How to use it well:
- Call get_state first. It tells you what is playing, whether a player is open, and whether a hold is on.
- Change things rarely: when the user's activity changes, or when they ask. A change every few minutes is plenty; the engine keeps playing on its own.
- Prefer set_mode for a change of activity and nudge for "a bit brighter". A nudge of ${NUDGE_SIZES.bit} is "a bit", ${NUDGE_SIZES.clear} is clear, ${NUDGE_SIZES.lot} is a lot.
- For a different character rather than a different amount (say, darker and industrial), change the palette with set_source, raise grit and lower brightness, then save_mode so the user can come back to it. list_modes shows the palettes.
- If a tool answers that a hold is on, stop. Do not retry or work around it. Only call hold or release_hold when the user asks.
- Send moments for real events (tests passed, task done). They are small gestures, not alerts; do not send them in bursts.
- When the user comments on the music ("too busy"), call log_feedback with their words so the mode learns.
- report_context takes signals only: categories, counts and yes/no. Never send what the user is typing, reading or saying, and never file names, window titles or calendar entries. Eddy refuses anything else.`;

const controlProperties = (min, max, describe) => Object.fromEntries(CONTROLS.map((name) => [name, {
  type: 'number',
  minimum: min,
  maximum: max,
  description: describe(name, CONTROL_INFO[name]),
}]));

const signalProperties = Object.fromEntries(Object.entries(SIGNALS).map(([name, spec]) => {
  if (spec.type === 'enum') return [name, { type: ['string', 'null'], enum: [...spec.values, null], description: spec.about }];
  if (spec.type === 'number') return [name, { type: ['number', 'null'], minimum: spec.min, maximum: spec.max, description: spec.about }];
  return [name, { type: ['boolean', 'null'], description: spec.about }];
}));

const sourceSchema = {
  type: 'object',
  description: 'What makes the sound: the built-in synth, an ingested score or an ingested bed.',
  properties: {
    type: { type: 'string', enum: ['synth', 'score', 'bed'] },
    id: { type: 'string', description: 'The score or bed id from list_library. Not needed for synth.' },
  },
  required: ['type'],
  additionalProperties: false,
};

const READ = { readOnlyHint: true, openWorldHint: false };
const STEER = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const ADD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

/** The tools, in the order an agent should think about them. */
export const TOOLS = [
  // ---- Read ---------------------------------------------------------------------------
  {
    name: 'get_state',
    title: 'Read what is playing',
    description: 'The current mode, mood values (the target, the target with reactive offsets applied, and what is sounding right now), the sound source, tempo and bar, any hold, passive mode and the context signals Eddy has. Call this before steering.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
    run: (desk) => desk.describe(),
  },

  // ---- Steer --------------------------------------------------------------------------
  {
    name: 'set_mode',
    title: 'Switch mode',
    description: 'Switch to a mode by id or name (core modes: drive, debug, write, focus, wind-down; list_modes shows all). The mood eases to the mode\'s values and the palette changes on the next phrase line.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', description: 'Mode id or name, e.g. "debug" or "Wind down".' },
        when: { type: 'string', enum: ['phrase', 'bar'], description: 'Where the switch lands. Default phrase (smoothest). bar is sooner.' },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    annotations: STEER,
    run: (desk, args) => desk.setMode(args.mode, { actor: 'agent', on: args.when || 'phrase' }),
  },
  {
    name: 'set_mood',
    title: 'Set mood controls',
    description: 'Set one or more mood controls to exact values from 0 to 1. Controls you leave out stay as they are. The change starts on the next bar line and eases over over_bars bars. For relative changes ("a bit brighter") use nudge instead.',
    inputSchema: {
      type: 'object',
      properties: {
        ...controlProperties(0, 1, (name, info) => `${info.about} 0 = ${info.low}, 1 = ${info.high}.`),
        over_bars: { type: 'integer', minimum: 1, maximum: 32, description: 'How many bars the change takes. Default 4.' },
      },
      additionalProperties: false,
    },
    annotations: STEER,
    run: (desk, args) => {
      const { over_bars: bars, ...values } = args;
      return desk.setMood(values, { actor: 'agent', bars: bars || 4 });
    },
  },
  {
    name: 'nudge',
    title: 'Nudge mood controls',
    description: `Move one or more mood controls up or down from where they are. Positive raises, negative lowers. ${NUDGE_SIZES.bit} is "a bit", ${NUDGE_SIZES.clear} is a clear change, ${NUDGE_SIZES.lot} is a lot. Example: "a bit brighter and less busy" is { "brightness": ${NUDGE_SIZES.bit}, "density": -${NUDGE_SIZES.bit} }. Lands on the next bar line and eases over two bars.`,
    inputSchema: {
      type: 'object',
      properties: controlProperties(-0.5, 0.5, (name, info) => `Change in ${name} (${info.low} to ${info.high}).`),
      additionalProperties: false,
    },
    annotations: { ...STEER, idempotentHint: false },
    run: (desk, args) => desk.nudge(args, { actor: 'agent' }),
  },
  {
    name: 'set_source',
    title: 'Choose the sound source',
    description: `Play the current mode through a different source: the built-in synth, an ingested adaptive score (stems or MIDI) or an ingested long-form bed. With the synth you can also choose its palette, which is the instruments and harmony it plays with: ${PALETTE_IDS.map((id) => `${id} (${PALETTES[id].about})`).join(' ')} It crossfades on the next phrase line and lasts until the mode changes. Use save_mode to make it stick.`,
    inputSchema: {
      ...sourceSchema,
      properties: {
        ...sourceSchema.properties,
        palette: { type: 'string', enum: PALETTE_IDS, description: 'Palette for the built-in synth. Only with type "synth".' },
      },
    },
    annotations: STEER,
    run: (desk, args) => desk.setSource(args, { actor: 'agent' }),
  },
  {
    name: 'duck',
    title: 'Duck the music',
    description: 'Drop the level quickly for a short while, then bring it back: for a spoken prompt, a quick conversation, a notification that needs to be heard. Works during a hold. Pass release: true to end a duck early.',
    inputSchema: {
      type: 'object',
      properties: {
        seconds: { type: 'number', minimum: 1, maximum: 600, description: 'How long to stay ducked. Default 8.' },
        depth: { type: 'number', minimum: 0, maximum: 1, description: 'How far to drop: 1 is silent, 0.8 (default) leaves a trace.' },
        release: { type: 'boolean', description: 'End the current duck now.' },
      },
      additionalProperties: false,
    },
    annotations: STEER,
    run: (desk, args) => desk.duck({ ...args, actor: 'agent' }),
  },
  {
    name: 'stop',
    title: 'Stop the music',
    description: 'Fade out and stop. Works during a hold. Use play to start again.',
    inputSchema: {
      type: 'object',
      properties: { fade_seconds: { type: 'number', minimum: 0, maximum: 60, description: 'Length of the fade. Default 4.' } },
      additionalProperties: false,
    },
    annotations: STEER,
    run: (desk, args) => desk.stop({ fadeSeconds: args.fade_seconds ?? 4, actor: 'agent', reason: 'stopped by an agent' }),
  },
  {
    name: 'play',
    title: 'Start the music',
    description: 'Start playing again after a stop, in the mode that was playing.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: STEER,
    run: (desk) => desk.play({ actor: 'agent' }),
  },
  {
    name: 'set_passive',
    title: 'Turn passive mode on or off',
    description: 'Passive mode lets Eddy choose modes by itself from context signals (app category in focus, typing pace, idle time, calendar, time of day), with no agent involved. Picking a mode by hand while it is on holds until the context changes.',
    inputSchema: {
      type: 'object',
      properties: { enabled: { type: 'boolean' } },
      required: ['enabled'],
      additionalProperties: false,
    },
    annotations: STEER,
    run: (desk, args) => desk.setPassive(args.enabled, { actor: 'agent' }),
  },

  // ---- Moments ------------------------------------------------------------------------
  {
    name: 'send_moment',
    title: 'Mark a moment',
    description: `Tell Eddy something just happened; it answers with a small musical gesture in key, on the next beat. ${MOMENT_TYPES.map((type) => `${type}: ${MOMENTS[type].about}`).join(' ')} You can also name a gesture directly (${GESTURES.join(', ')}). Each mode decides how audible moments are; Focus barely reacts.`,
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: [...MOMENT_TYPES, ...GESTURES], description: 'What happened.' },
        intensity: { type: 'number', minimum: 0, maximum: 1, description: 'How much to make of it. Default 0.6.' },
      },
      required: ['type'],
      additionalProperties: false,
    },
    annotations: ADD,
    run: (desk, args) => desk.moment({ ...args, actor: 'agent' }),
  },

  // ---- Respect the user ---------------------------------------------------------------
  {
    name: 'hold',
    title: 'Hold: no changes for a while',
    description: 'Call this when the user asks to be left alone with what is playing ("leave it like this for an hour"). Until it ends, agents and passive mode cannot change the mode, mood or source. duck and stop still work. Only call it at the user\'s request.',
    inputSchema: {
      type: 'object',
      properties: {
        minutes: { type: 'number', minimum: 1, maximum: 1440, description: 'How long to hold.' },
        reason: { type: 'string', maxLength: 80, description: 'A few words on why, shown in the player. Optional.' },
        include_moments: { type: 'boolean', description: 'true to silence moments as well. Default false: moments still play.' },
      },
      required: ['minutes'],
      additionalProperties: false,
    },
    annotations: STEER,
    run: (desk, args) => desk.setHold({ minutes: args.minutes, reason: args.reason, moments: !args.include_moments, actor: 'agent' }),
  },
  {
    name: 'release_hold',
    title: 'Release a hold',
    description: 'End a hold early. Only call this when the user asks for changes again. A hold the user set in the player itself can only be released there.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: STEER,
    run: (desk) => desk.releaseHold({ actor: 'agent' }),
  },

  // ---- Learn --------------------------------------------------------------------------
  {
    name: 'log_feedback',
    title: 'Log feedback on the music',
    description: 'Record what the user said about the music, in their words ("too busy", "love this", "a bit harsh"). Eddy adjusts now and leans the current mode that way for next time. Add tags if you are sure what they meant.',
    inputSchema: {
      type: 'object',
      properties: {
        note: { type: 'string', maxLength: 200, description: 'The user\'s comment about the music. About the sound only.' },
        tags: { type: 'array', items: { type: 'string', enum: FEEDBACK_TAG_NAMES }, description: 'What the comment means, if clear.' },
      },
      additionalProperties: false,
    },
    annotations: ADD,
    run: (desk, args) => desk.feedback({ ...args, actor: 'agent' }),
  },

  // ---- Library ------------------------------------------------------------------------
  {
    name: 'list_modes',
    title: 'List modes',
    description: 'Every mode: the five core ones (possibly tuned by the user) and any custom ones, with their mood values, palette and source. Also lists the palettes a mode can use.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
    run: (desk) => ({
      playing: desk.modeId,
      modes: desk.modes.all().map((m) => ({
        id: m.id, name: m.name, feel: m.feel, core: m.core, tuned: Boolean(m.tuned),
        controls: m.controls, palette: m.palette, source: m.source,
        ...(Object.keys(m.learned).length ? { learned_from_feedback: m.learned } : {}),
      })),
      palettes: PALETTE_IDS.map((id) => ({ id, about: PALETTES[id].about })),
    }),
  },
  {
    name: 'save_mode',
    title: 'Save a mode',
    description: 'Save the sound as a mode. With no arguments it tunes the mode that is playing to the current mood. With a new name it creates a custom mode from what is playing; with an existing name it updates that mode. Any of controls, palette, source and behavior can be given to override what is playing.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', maxLength: 40, description: 'Name of the mode to create or update. Omit to tune the playing mode.' },
        feel: { type: 'string', maxLength: 200, description: 'One line on how it should feel.' },
        controls: { type: 'object', properties: controlProperties(0, 1, (name, info) => info.about), additionalProperties: false },
        palette: { type: 'string', enum: PALETTE_IDS, description: 'Sound palette for the built-in synth.' },
        source: sourceSchema,
        behavior: {
          type: 'object',
          description: 'drift (0-0.2, how far it wanders on its own), driftMinutes, fadeMinutes (above 0: fades out over this long), typingPullback (0-1), moments (0-1, how audible gestures are), voiceClear (keep the speech band clear), silence (0-1, how readily bars are left empty), hooks (false = never repeat a melodic figure), even (flatten dynamics).',
          properties: Object.fromEntries(Object.entries(BEHAVIOR_DEFAULTS).map(([key, value]) => [key, { type: typeof value === 'boolean' ? 'boolean' : 'number' }])),
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    annotations: ADD,
    run: (desk, args) => {
      const { mode, ...rest } = desk.saveMode(args);
      return { ...rest, controls: mode.controls, palette: mode.palette, source: mode.source };
    },
  },
  {
    name: 'list_library',
    title: 'Browse ingested scores and beds',
    description: 'The adaptive scores (layered stems or MIDI, with their states) and long-form beds (stretched audio, with their scenes) the user has ingested. Use an id with set_source or save_mode.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ,
    run: (desk) => desk.library.list(),
  },
  {
    name: 'ingest',
    title: 'Ingest audio or MIDI',
    description: 'Add content from a path on the user\'s machine. A folder of stems (WAV, FLAC, MP3) becomes an adaptive score: file names carry the tags, e.g. calm_pad_i1.wav, drive_drums_i3.wav (state, role, intensity 1-5), or subfolders name the states. A MIDI file becomes a score whose tracks are layers. A single audio file becomes a long-form bed. Returns the new id and what Eddy understood.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to a folder or file.' },
        kind: { type: 'string', enum: ['score', 'bed'], description: 'Override the default (folder or MIDI = score, audio file = bed).' },
        name: { type: 'string', maxLength: 60 },
        bpm: { type: 'number', minimum: 20, maximum: 300, description: 'Tempo of the stems, if Eddy guesses wrong from the loop length.' },
        key: { type: 'string', description: 'Key, so gestures are in tune: "D", "F#:minor", "Bb dorian".' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: ADD,
    run: (desk, args) => {
      const { path, ...options } = args;
      let result;
      try {
        result = desk.library.ingest(path, options);
      } catch (error) {
        throw new DeskError(`Could not ingest: ${error.message}`);
      }
      desk.emit('library');
      return { ...result, next: `set_source { "type": "${result.kind}", "id": "${result.id}" } to hear it.` };
    },
  },

  // ---- Context ------------------------------------------------------------------------
  {
    name: 'report_context',
    title: 'Report context signals',
    description: 'Tell Eddy about the moment so passive mode and the reactive touches (receding while the user types) can work. Signals only: every field is a category, a count or yes/no. Never content. Pass null to clear a signal. Unknown fields are refused, not stored.',
    inputSchema: { type: 'object', properties: signalProperties, additionalProperties: false },
    annotations: ADD,
    run: (desk, args) => {
      const result = desk.reportContext(args, { source: 'agent' });
      return { ...result, passive: { enabled: desk.passive.enabled, suggests: desk.passive.suggests, because: desk.passive.reason } };
    },
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

const GUIDE = `# Scoring a session with Eddy

${INSTRUCTIONS}

## Modes

| Mode | Feel |
| --- | --- |
| drive | Steady, forward motion; stays clear of navigation prompts |
| debug | Low-key and even; nothing hooky that pulls attention |
| write | Sparse and roomy; silence is allowed |
| focus | Close to static, very slow drift |
| wind-down | Warm, gradually fading |

## Mood controls

${CONTROLS.map((name) => `- **${name}**: ${CONTROL_INFO[name].about} (0 = ${CONTROL_INFO[name].low}, 1 = ${CONTROL_INFO[name].high})`).join('\n')}

## A good session

1. get_state. If no player is connected, tell the user to open the player.
2. set_mode for what they are doing. Then leave it alone.
3. send_moment when something real happens.
4. If they comment on the sound, log_feedback with their words, then nudge only if they ask for more.
5. If they say "leave it", call hold with a duration and stop steering.
`;

const RESOURCES = [
  { uri: 'eddy://state', name: 'state', title: 'What is playing', description: 'The same reading as get_state.', mimeType: 'application/json' },
  { uri: 'eddy://modes', name: 'modes', title: 'Modes', description: 'Every mode with its mood values, palette and source.', mimeType: 'application/json' },
  { uri: 'eddy://library', name: 'library', title: 'Library', description: 'Ingested scores and beds.', mimeType: 'application/json' },
  { uri: 'eddy://guide', name: 'guide', title: 'How to score a session', description: 'How an agent should use Eddy.', mimeType: 'text/markdown' },
];

const PROMPTS = [
  {
    name: 'score_my_session',
    title: 'Score my session',
    description: 'Have the agent pick a mode for what you are about to do and keep an eye on it.',
    arguments: [{ name: 'doing', description: 'What you are about to do, in a few words.', required: false }],
  },
];

// ---- argument checking ----------------------------------------------------------------

/** A small JSON Schema check: enough for the tool schemas above, with readable errors. */
export function checkArguments(schema, value, path = '') {
  const here = path || 'arguments';
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  const typeOf = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
  if (types.length && !types.includes(typeOf) && !(typeOf === 'integer' && types.includes('number'))) {
    return `${here} must be ${types.join(' or ')}`;
  }
  if (schema.enum && !schema.enum.includes(value)) return `${here} must be one of: ${schema.enum.filter((v) => v !== null).join(', ')}`;
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${here} must be at least ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${here} must be at most ${schema.maximum}`;
  }
  if (typeof value === 'string' && schema.maxLength !== undefined && value.length > schema.maxLength) {
    return `${here} must be at most ${schema.maxLength} characters`;
  }
  if (typeOf === 'array' && schema.items) {
    for (let i = 0; i < value.length; i++) {
      const problem = checkArguments(schema.items, value[i], `${here}[${i}]`);
      if (problem) return problem;
    }
  }
  if (typeOf === 'object') {
    for (const name of schema.required || []) {
      if (value[name] === undefined) return `${path ? `${path}.` : ''}${name} is required`;
    }
    for (const [name, item] of Object.entries(value)) {
      const property = schema.properties && schema.properties[name];
      if (!property) {
        if (schema.additionalProperties === false) {
          const known = Object.keys(schema.properties || {});
          return `${path ? `${path}.` : ''}${name} is not an argument here${known.length ? ` (arguments: ${known.join(', ')})` : ''}`;
        }
        continue;
      }
      const problem = checkArguments(property, item, path ? `${path}.${name}` : name);
      if (problem) return problem;
    }
  }
  return null;
}

// ---- JSON-RPC ---------------------------------------------------------------------------

const rpcError = (id, code, message, data) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });

function toolResult(value) {
  // Round-trip through JSON so the text and the structured form are the same data.
  const text = JSON.stringify(value, null, 2);
  return {
    content: [{ type: 'text', text }],
    structuredContent: JSON.parse(text),
    isError: false,
  };
}

function toolError(message, extra = {}) {
  return { content: [{ type: 'text', text: message }], structuredContent: { error: message, ...extra }, isError: true };
}

export function callTool(desk, name, args) {
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) return null;
  const input = args === undefined || args === null ? {} : args;
  const problem = checkArguments(tool.inputSchema, input);
  if (problem) return toolError(`Invalid arguments for ${name}: ${problem}.`);
  try {
    return toolResult(tool.run(desk, input));
  } catch (error) {
    if (error instanceof HeldError) {
      return toolError(error.message, { held: true, until: new Date(error.held.until).toISOString() });
    }
    if (error instanceof DeskError) return toolError(error.message);
    console.error(`[eddy] ${name} failed:`, error);
    return toolError(`Eddy hit an internal error running ${name}: ${error.message}`);
  }
}

function readResource(desk, uri) {
  const json = (value) => ({ contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(value, null, 2) }] });
  if (uri === 'eddy://state') return json(desk.describe());
  if (uri === 'eddy://modes') return json(TOOL_BY_NAME.get('list_modes').run(desk));
  if (uri === 'eddy://library') return json(desk.library.list());
  if (uri === 'eddy://guide') return { contents: [{ uri, mimeType: 'text/markdown', text: GUIDE }] };
  return null;
}

/**
 * Handle one JSON-RPC message. Returns the response object, or null when the message
 * needs no reply (a notification, or a response from the client).
 */
export function handleMessage(desk, message) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
    return rpcError(message && message.id, -32600, 'Invalid request: expected a JSON-RPC 2.0 message');
  }
  const { id, method, params = {} } = message;
  if (typeof method !== 'string') return null;            // a response to something we sent; nothing to do
  const isNotification = id === undefined || id === null;
  if (isNotification) return null;                         // initialized, cancelled, roots changed: no reply

  switch (method) {
    case 'initialize': {
      const wanted = params.protocolVersion;
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(wanted) ? wanted : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: TOOLS.map(({ run, ...tool }) => tool) });
    case 'tools/call': {
      if (!params || typeof params.name !== 'string') return rpcError(id, -32602, 'tools/call needs a tool name');
      const result = callTool(desk, params.name, params.arguments);
      if (!result) return rpcError(id, -32602, `Unknown tool: ${params.name}`);
      return rpcResult(id, result);
    }
    case 'resources/list':
      return rpcResult(id, { resources: RESOURCES });
    case 'resources/templates/list':
      return rpcResult(id, { resourceTemplates: [] });
    case 'resources/read': {
      const result = readResource(desk, params && params.uri);
      if (!result) return rpcError(id, -32002, 'Resource not found', { uri: params && params.uri });
      return rpcResult(id, result);
    }
    case 'prompts/list':
      return rpcResult(id, { prompts: PROMPTS });
    case 'prompts/get': {
      if (!params || params.name !== 'score_my_session') return rpcError(id, -32602, `Unknown prompt: ${params && params.name}`);
      const doing = params.arguments && params.arguments.doing ? String(params.arguments.doing).slice(0, 200) : null;
      return rpcResult(id, {
        description: PROMPTS[0].description,
        messages: [{
          role: 'user',
          content: {
            type: 'text',
            text: `Use Eddy to score my session.${doing ? ` I am about to: ${doing}.` : ''} Read the state, pick the mode that fits, and then leave it alone unless what I am doing changes or I ask. Mark real moments (tests passing, a task finished) as they happen. If I comment on the music, log it as feedback.`,
          },
        }],
      });
    }
    case 'logging/setLevel':
      return rpcResult(id, {});
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

/** Handle a parsed POST body: one message, or a batch. Returns what to send back, or null for "accepted". */
export function handleBody(desk, body) {
  if (Array.isArray(body)) {
    if (!body.length) return rpcError(null, -32600, 'Invalid request: empty batch');
    const replies = body.map((message) => handleMessage(desk, message)).filter(Boolean);
    return replies.length ? replies : null;
  }
  return handleMessage(desk, body);
}
