// Feedback: "too busy" becomes a nudge now and a lasting lean in the mode.
//
// Each tag maps to control changes. A note in the user's words is matched to tags by
// keyword. Half of each change is kept in the mode's `learned` values, so the next
// time the mode starts it is already closer.

export const FEEDBACK_TAGS = {
  too_busy: { density: -0.12, melody: -0.08 },
  too_sparse: { density: 0.12, melody: 0.05 },
  too_bright: { brightness: -0.12 },
  too_dark: { brightness: 0.12 },
  too_loud: { volume: -0.1 },
  too_quiet: { volume: 0.1 },
  too_tense: { tension: -0.15 },
  too_bland: { tension: 0.08, melody: 0.08 },
  too_fast: { energy: -0.12 },
  too_slow: { energy: 0.12 },
  too_much_beat: { pulse: -0.15 },
  needs_beat: { pulse: 0.15 },
  distracting: { melody: -0.15, density: -0.05 },
  too_echoey: { space: -0.12 },
  too_dry: { space: 0.12 },
  too_abrasive: { grit: -0.15, brightness: -0.04 },
  too_clean: { grit: 0.15 },
  just_right: {},
};

export const FEEDBACK_TAG_NAMES = Object.keys(FEEDBACK_TAGS);

export const LEARN_RATE = 0.5;

const KEYWORDS = [
  [/just right|perfect|love|great|spot on|nice|keep (it|this)/, 'just_right'],
  [/busy|clutter|crowded|too much going|overwhelm/, 'too_busy'],
  [/sparse|empty|thin|bare|more going on/, 'too_sparse'],
  [/bright|harsh|shrill|piercing|tinny/, 'too_bright'],
  [/dark|muddy|dull|murky|muffled/, 'too_dark'],
  [/too loud|quieter|turn (it )?down|\bloud\b/, 'too_loud'],
  [/too quiet|louder|turn (it )?up|can'?t hear|barely hear/, 'too_quiet'],
  [/tense|anxious|uneasy|ominous|stress|creepy/, 'too_tense'],
  [/bland|flat|lifeless|boring|dull and/, 'too_bland'],
  [/too fast|rushed|hectic|frantic|slow (it )?down/, 'too_fast'],
  [/too slow|sluggish|sleepy|drag|speed (it )?up/, 'too_slow'],
  [/(too much|less|no) (beat|drum|kick|rhythm|thump)|thumpy|pounding/, 'too_much_beat'],
  [/(more|needs?|want) (a )?(beat|drum|rhythm|pulse)/, 'needs_beat'],
  [/distract|catchy|hooky|earworm|melod|tune keeps/, 'distracting'],
  [/echo|reverb|washy|distant|far away|swimmy/, 'too_echoey'],
  [/too dry|claustro|boxy|too close/, 'too_dry'],
  [/abrasive|grating|fuzzy|too (gritty|dirty|heavy|aggressive|rough|distorted)|too much distortion|less (grit|dirt|distortion)|cleaner/, 'too_abrasive'],
  [/too (clean|polite|pretty|tidy)|more (grit|dirt|edge|bite|distortion)|dirtier|grittier|heavier|rougher|more industrial/, 'too_clean'],
];

/** Tags a free-text note points to. */
export function tagsFromNote(note) {
  const text = String(note || '').toLowerCase();
  const tags = [];
  for (const [pattern, tag] of KEYWORDS) {
    if (pattern.test(text) && !tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

/** Sum the control changes for a set of tags. */
export function deltasFor(tags) {
  const deltas = {};
  for (const tag of tags) {
    for (const [control, change] of Object.entries(FEEDBACK_TAGS[tag] || {})) {
      deltas[control] = Math.round(((deltas[control] || 0) + change) * 1000) / 1000;
    }
  }
  return deltas;
}
