import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';

// Every variable, feedback, action and ready-made key the module defines has to be in the three
// reference docs: README.md, HELP.md (Companion's own help) and the guide's companion.html. The
// pre-release audit for v2.7.0 found dozens missing. The names come from the real definitions, read
// as presets.test.js reads them: the SDK is swapped for a recorder.
const captured = vi.hoisted(() => ({ /** @type {any} */ Instance: undefined }));
vi.mock('@companion-module/base', () => ({
  InstanceBase: class {
    /** @type {any} */ defs = {};
    setVariableDefinitions(/** @type {any} */ d) {
      this.defs.variables = d;
    }
    setFeedbackDefinitions(/** @type {any} */ d) {
      this.defs.feedbacks = d;
    }
    setActionDefinitions(/** @type {any} */ d) {
      this.defs.actions = d;
    }
    setPresetDefinitions(/** @type {any} */ d) {
      this.defs.presets = d;
    }
  },
  InstanceStatus: {},
  Regex: { SOMETHING: '' },
  combineRgb: () => 0,
  runEntrypoint: (/** @type {any} */ Instance) => {
    captured.Instance = Instance;
  },
}));
await import('../main.js');

const instance = new captured.Instance();
instance.defineVariables();
instance.defineFeedbacks();
instance.defineActions();
// No presets from the app, so only the fixed State & controls keys are defined.
instance.definePresets();
const { defs } = instance;
const namesOf = (/** @type {Record<string, any>} */ d) => Object.values(d).map((x) => String(x.name));

/** What the module defines, by kind. */
const defined = {
  variables: /** @type {string[]} */ (defs.variables.map((/** @type {any} */ v) => v.variableId)),
  feedbacks: namesOf(defs.feedbacks),
  actions: namesOf(defs.actions),
  presets: namesOf(defs.presets),
};
/** @typedef {keyof typeof defined} Kind */

const read = (/** @type {string} */ rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
/** One spelling for comparing: straight apostrophes, single spaces, lower case. */
const plain = (/** @type {string} */ s) => s.replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
/** "On air / Busy" names two. A slash inside brackets is part of a name. */
const split = (/** @type {string} */ s) => plain(s).split(/ \/ (?![^(]*\))/);

/**
 * The part of a Markdown file under the heading that starts with `heading`, to the next heading of
 * its level or above.
 * @param {string} text
 * @param {string} heading
 */
function section(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(heading));
  expect(start, `no "${heading}" heading`).toBeGreaterThan(-1);
  const level = heading.indexOf(' ');
  const end = lines.findIndex((l, i) => i > start && /^#+ /.test(l) && l.indexOf(' ') <= level);
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}
/** The first cell of each table row: what the row is about, not what it mentions. */
const firstCells = (/** @type {string} */ md) => [...md.matchAll(/^\|([^|]+)\|/gm)].map((m) => m[1] ?? '').join('\n');
const codes = (/** @type {string} */ md) => [...md.matchAll(/`([a-z_]+)`/g)].map((m) => m[1] ?? '');
/** The **bold** and *italic* names. */
const marked = (/** @type {string} */ md) =>
  [...md.matchAll(/\*\*([^*]+)\*\*|\*([^*\n][^*]*)\*/g)].flatMap((m) => split(m[1] ?? m[2] ?? ''));

const readme = read('../README.md');
const help = read('../companion/HELP.md');
const guide = new JSDOM(read('../../packages/server/public/guide/companion.html')).window.document;

/**
 * The first cell of each row of the guide table whose first column is headed `head`.
 * @param {string} id the page section
 * @param {string} head
 */
function guideCells(id, head) {
  const tables = [...guide.querySelectorAll(`#${id} table`)].filter((t) => t.querySelector('th')?.textContent === head);
  expect(tables, `no "${head}" table in #${id}`).toHaveLength(1);
  return [...(tables[0]?.querySelectorAll('tbody tr td:first-child') ?? [])];
}
const guideNames = (/** @type {string} */ id, /** @type {string} */ head) =>
  guideCells(id, head).flatMap((td) => split(td.textContent ?? ''));

/** What each doc lists, by kind. @type {Record<string, Record<Kind, string[]>>} */
const listed = {
  'README.md': {
    variables: codes(firstCells(section(readme, '### Variables'))),
    feedbacks: marked(firstCells(section(readme, '### Feedbacks'))),
    actions: marked(firstCells(section(readme, '### Actions'))),
    presets: marked(section(readme, '### Presets')),
  },
  'HELP.md': {
    variables: codes(section(help, '## Variables')),
    feedbacks: marked(section(help, '## Feedbacks')),
    actions: marked(section(help, '## Actions')),
    presets: marked(section(help, '## Presets')),
  },
  'companion.html': {
    variables: guideCells('companion-feedback', 'Variable').flatMap((td) =>
      [...td.querySelectorAll('code')].map((c) => c.textContent ?? ''),
    ),
    feedbacks: guideNames('companion-feedback', 'Feedback'),
    actions: guideNames('companion-actions', 'Action'),
    presets: guideNames('companion-presets', 'Preset button'),
  },
};

/**
 * Whether a doc names it: in full, or without the note in brackets at its end ("Busy" for "Busy
 * (action in progress)"). A different note counts as a different name, so a doc left behind by a
 * renamed note fails too.
 * @param {string[]} names
 * @param {string} name
 */
const names = (names, name) => [plain(name), plain(name.replace(/ \([^()]*\)$/, ''))].some((n) => names.includes(n));

describe('the reference docs list everything the module defines', () => {
  it('reads the real definitions', () => {
    expect(defined.variables).toContain('undo_state');
    expect(defined.feedbacks).toContain('On Air');
    expect(defined.actions).toContain('Apply preset');
    expect(defined.presets).toContain('Undo last change');
  });

  for (const [doc, kinds] of Object.entries(listed)) {
    it.each(/** @type {Kind[]} */ (Object.keys(defined)))(`${doc}: %s`, (kind) => {
      const missing = defined[kind].filter((name) => !names(kinds[kind], name));
      expect(missing, `${doc} does not list these ${kind}`).toEqual([]);
    });
  }
});
