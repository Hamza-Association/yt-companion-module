import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The action definitions and callbacks of the real `main.js`, run against a stand-in for
 * `@companion-module/base`. The SDK-free helpers are tested in transform.test.js; this checks what
 * they are wired to: the defaults a newly added action starts on, what a press sends, and that a
 * refused press fails the action instead of passing for a success.
 */
const captured = vi.hoisted(() => ({ Instance: /** @type {any} */ (null) }));

vi.mock('@companion-module/base', () => {
  class InstanceBase {
    constructor() {
      this.label = 'ytmeta';
      /** @type {Record<string, any>} what the module last set */
      this.variables = {};
      /** @type {Record<string, any>} what Companion's variable store holds, which a Logic: If reads */
      this.committed = {};
      /**
       * How late Companion commits a module's values. 0 commits at once; Companion 5.1.4 holds them
       * up to 20 ms (its VariableValueBatcher); Infinity never commits.
       */
      this.hostDelayMs = 0;
      /** @type {Array<[string, string]>} */
      this.logs = [];
      /** @type {Record<string, any>} */
      this.actions = {};
    }
    setVariableValues(/** @type {Record<string, any>} */ v) {
      Object.assign(this.variables, v);
      const values = { ...v };
      if (this.hostDelayMs === 0) Object.assign(this.committed, values);
      else if (Number.isFinite(this.hostDelayMs)) setTimeout(() => Object.assign(this.committed, values), this.hostDelayMs);
    }
    setVariableDefinitions() {}
    setActionDefinitions(/** @type {Record<string, any>} */ d) {
      this.actions = d;
      this.actionDefinitions = (this.actionDefinitions ?? 0) + 1;
    }
    setFeedbackDefinitions(/** @type {Record<string, any>} */ d) {
      this.feedbackDefs = d;
    }
    setPresetDefinitions() {}
    checkFeedbacks() {}
    updateStatus() {}
    log(/** @type {string} */ level, /** @type {string} */ message) {
      this.logs.push([level, message]);
    }
    async parseVariablesInString(/** @type {string} */ text) {
      // Companion answers from its store, so a value it has not committed yet reads as the old one.
      return text.replace(/\$\(([^:)]+):([^)]+)\)/g, (whole, label, id) =>
        label === this.label ? String(this.committed[id] ?? '$(NA)') : whole,
      );
    }
  }
  return {
    InstanceBase,
    InstanceStatus: { Ok: 'ok', ConnectionFailure: 'connection_failure', AuthenticationFailure: 'auth' },
    Regex: { URL: '' },
    combineRgb: (/** @type {number} */ r, /** @type {number} */ g, /** @type {number} */ b) => (r << 16) | (g << 8) | b,
    runEntrypoint: (/** @type {any} */ Instance) => {
      captured.Instance = Instance;
    },
  };
});

/** @type {Array<{ url: string, body: any }>} */
let sent;
/** @type {any} what the next POST answers */
let answer;
/** @type {Record<string, any>} what a GET of a list route answers, by path */
let lists;

/** A module instance with its actions defined over `presets`, and no socket. */
async function moduleWith(presets = [{ id: 'jumuah', title: 'Jumu’ah', slug: 'JUM' }]) {
  await import('../main.js');
  const m = new captured.Instance('test');
  m.config = { url: 'http://127.0.0.1:1', token: '' };
  m.presets = presets;
  m.defineActions();
  return m;
}

/** Runs an action's callback as Companion would, with each option at its default unless given. */
async function press(/** @type {any} */ m, /** @type {string} */ id, /** @type {Record<string, any>} */ options = {}) {
  const def = m.actions[id];
  const defaults = Object.fromEntries(def.options.filter((/** @type {any} */ o) => 'default' in o).map((/** @type {any} */ o) => [o.id, o.default]));
  return def.callback({ options: { ...defaults, ...options } }, {});
}

/** @param {any} m @param {string} action @param {string} option */
const defaultOf = (m, action, option) => m.actions[action].options.find((/** @type {any} */ o) => o.id === option).default;

beforeEach(() => {
  sent = [];
  answer = { success: true };
  lists = {};
  vi.stubGlobal('fetch', async (/** @type {string} */ url, /** @type {any} */ init) => {
    if (!init?.method) {
      // A list read (refreshLists): the list a test set, else an empty one.
      const list = Object.entries(lists).find(([path]) => url.endsWith(path));
      const empty = url.endsWith('/preset-labels') ? {} : [];
      return { ok: true, status: 200, json: async () => (list ? list[1] : empty) };
    }
    sent.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
    const body = typeof answer === 'function' ? answer() : answer;
    return { ok: body.httpOk ?? true, status: body.httpStatus ?? 200, json: async () => body };
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Privacy: set', () => {
  it('starts a newly added action on private', async () => {
    const m = await moduleWith();
    expect(defaultOf(m, 'privacy_set', 'status')).toBe('private');
    await press(m, 'privacy_set');
    expect(sent[0].body).toEqual({ status: 'private' });
  });
});

// What a press does that an operator would not assume, said in the action picker where the key is
// built (caveats audit, 2026-12-15). Not a rule: these are the server's, worded where they bite.
describe('the surprises, said where the action is chosen', () => {
  // Caveat rules, 2026-12-15: the toggle now does what the dashboard's does, so an unlisted
  // broadcast goes public: the operator's "go public once live" key.
  it('Privacy: toggle says unlisted becomes public, as on the dashboard, and that off air it needs a pinned or prepared broadcast', async () => {
    const m = await moduleWith();
    const text = m.actions.privacy_toggle.description;
    expect(text).toMatch(/unlisted.*public/i);
    expect(text).not.toMatch(/unlisted become private/i);
    expect(text).toMatch(/pinned or prepared/i);
    // Not a hide key (review of #124, item 3).
    expect(text).toMatch(/Go private/);
  });

  // QA of #124, notes 1 and 2: this module asks for unlisted -> public (an app answering a key
  // that does not ask keeps unlisted -> private), and the name says what happens to unlisted.
  it('Privacy: toggle asks the app for unlisted -> public, and its name says so', async () => {
    const m = await moduleWith();
    // Companion keeps the link state out of a unit test: the off-air check reads it as up and live.
    m.refusedOffAir = () => false;
    await press(m, 'privacy_toggle');
    expect(sent.at(-1)).toMatchObject({ body: { unlistedTo: 'public' } });
    expect(sent.at(-1).url).toMatch(/\/api\/action\/privacy$/);
    expect(m.actions.privacy_toggle.name).toMatch(/unlisted/i);
  });

  // Second review of #124, item 2: a 2.16.0 module on an app that ignores unlistedTo.
  it('Privacy: toggle says the app is older when unlisted came back private', async () => {
    const m = await moduleWith();
    m.refusedOffAir = () => false;
    m.latest = { status: { privacyStatus: 'unlisted' } };
    const values = {};
    const lines = [];
    m.setVariableValues = (/** @type {any} */ v) => Object.assign(values, v);
    m.log = (/** @type {string} */ level, /** @type {string} */ msg) => lines.push(`${level} ${msg}`);
    answer = { success: true, status: { privacyStatus: 'private' } };
    await press(m, 'privacy_toggle');
    expect(values.last_error).toMatch(/older than this module/);
    expect(lines.some((l) => l.startsWith('warn') && /older than this module/.test(l))).toBe(true);
  });

  it('Privacy: toggle leaves last_error blank when a newer app took unlisted to public', async () => {
    const m = await moduleWith();
    m.refusedOffAir = () => false;
    m.latest = { status: { privacyStatus: 'unlisted' } };
    const values = {};
    m.setVariableValues = (/** @type {any} */ v) => Object.assign(values, v);
    answer = { success: true, unlistedTo: 'public', status: { privacyStatus: 'public' } };
    await press(m, 'privacy_toggle');
    expect(values.last_error).toBe('');
  });

  it('Request fill says it is refused when nothing would show it', async () => {
    const m = await moduleWith();
    const text = m.actions.request_fill.description;
    expect(text).toMatch(/no dashboard/i);
    expect(text).toMatch(/last_error/);
  });

  it('Apply preset says a public preset off air needs a pinned or prepared broadcast', async () => {
    const m = await moduleWith();
    const text = m.actions.apply_preset.description;
    expect(text).toMatch(/public/i);
    expect(text).toMatch(/pinned/i);
    expect(text).toMatch(/refused/i);
  });
});

describe('Update live metadata: the stream key', () => {
  it('starts a newly added action on keeping the current key, and sends keepStream', async () => {
    const m = await moduleWith();
    await press(m, 'update', { title: 'Tonight' });
    expect(sent[0].body).toEqual({ title: 'Tonight', keepStream: true });
  });

  it('sends no key for a button saved with the old blank choice, so the default key is still bound', async () => {
    const m = await moduleWith();
    await press(m, 'update', { title: 'Tonight', streamBoundId: '' });
    expect(sent[0].body).toEqual({ title: 'Tonight' });
  });

  it('sends a chosen key', async () => {
    const m = await moduleWith();
    await press(m, 'update', { title: 'Tonight', streamBoundId: 's1' });
    expect(sent[0].body).toEqual({ title: 'Tonight', streamBoundId: 's1' });
  });
});

describe('a press the app refused fails the action', () => {
  it('throws, with the reason on last_error', async () => {
    const m = await moduleWith();
    answer = { success: false, error: { code: 'MISSING_TEMPLATE_VARS', message: 'needs lessonNum' } };
    await expect(press(m, 'apply_preset', { presetId: 'jumuah' })).rejects.toThrow('MISSING_TEMPLATE_VARS: needs lessonNum');
    expect(m.variables.last_error).toBe('MISSING_TEMPLATE_VARS: needs lessonNum');
  });

  it('throws on an HTTP error that carries no refusal (a proxy 502, a 404), rather than clearing last_error', async () => {
    const m = await moduleWith();
    m.setVariableValues({ last_error: 'OLD: stale' });
    answer = { httpOk: false, httpStatus: 502 };
    await expect(press(m, 'undo')).rejects.toThrow('/api/action/undo failed: HTTP 502');
    expect(m.variables.last_error).toBe('/api/action/undo failed: HTTP 502');
  });

  it('throws when the app cannot be reached', async () => {
    const m = await moduleWith();
    answer = () => {
      throw new Error('ECONNREFUSED');
    };
    await expect(press(m, 'undo')).rejects.toThrow(/ECONNREFUSED/);
    expect(m.variables.last_error).toMatch(/ECONNREFUSED/);
  });

  it('clears last_error once a press succeeds, and shows a warning there instead when the answer carries one', async () => {
    const m = await moduleWith();
    answer = { success: false, error: { code: 'X', message: 'no' } };
    await expect(press(m, 'undo')).rejects.toThrow();
    answer = { success: true };
    await press(m, 'undo');
    expect(m.variables.last_error).toBe('');
    answer = { success: true, warning: 'The description was kept as it was.' };
    await press(m, 'apply_preset', { presetId: 'jumuah' });
    expect(m.variables.last_error).toBe('The description was kept as it was.');
  });
});

describe('Apply preset and Request fill start on no preset', () => {
  for (const action of ['apply_preset', 'request_fill']) {
    it(`${action}: a newly added action names no preset, and pressing it unconfigured refuses without a request`, async () => {
      const m = await moduleWith();
      expect(defaultOf(m, action, 'presetId')).toBe('');
      expect(m.actions[action].options.find((/** @type {any} */ o) => o.id === 'presetId').choices[0].id).toBe('');
      await expect(press(m, action)).rejects.toThrow(/choose a preset/i);
      expect(sent).toEqual([]);
      expect(m.variables.last_error).toMatch(/choose a preset/i);
    });
  }
});

describe('Prepare tonight’s broadcast: a refusal fails the action', () => {
  it('throws when there is nothing to prepare, before any request', async () => {
    const m = await moduleWith();
    await expect(press(m, 'prepare_broadcast', { presetId: '', title: '' })).rejects.toThrow(
      'INVALID_REQUEST: Nothing to prepare from \u2014 choose a preset, or type a title on the button.',
    );
    expect(sent).toEqual([]);
  });

  it('throws when the app refuses it', async () => {
    const m = await moduleWith();
    answer = { httpOk: false, httpStatus: 400, error: { code: 'MISSING_TEMPLATE_VARS', message: 'needs lessonNum' } };
    await expect(press(m, 'prepare_broadcast', { presetId: 'jumuah' })).rejects.toThrow(/MISSING_TEMPLATE_VARS/);
  });

  it('clears last_error when it lands', async () => {
    const m = await moduleWith();
    m.setVariableValues({ last_error: 'OLD: stale' });
    answer = { prepared: { title: 'Tonight', watchUrl: 'https://youtu.be/x' } };
    await press(m, 'prepare_broadcast', { presetId: 'jumuah' });
    expect(m.variables.last_error).toBe('');
  });
});

describe('the preset dropdowns follow the app', () => {
  /** The ids an action's preset dropdown offers, as last defined. */
  const offered = (/** @type {any} */ m) =>
    m.actions.apply_preset.options.find((/** @type {any} */ o) => o.id === 'presetId').choices.map((/** @type {any} */ c) => c.id);

  it('re-reads the lists when a state push says the preset list changed, and the dropdowns then offer the new preset', async () => {
    const m = await moduleWith([{ id: 'jumuah', title: 'Jumu\u2019ah', slug: 'JUM' }]);
    m.onState({ presetsVersion: 'a' });
    lists = { '/api/dashboard/presets': [{ id: 'jumuah', title: 'Jumu\u2019ah', slug: 'JUM' }, { id: 'tafsir', title: 'Tafsir', slug: 'TAF' }] };
    const defined = m.actionDefinitions;

    m.onState({ presetsVersion: 'a' });
    expect(m.actionDefinitions).toBe(defined);

    m.onState({ presetsVersion: 'b' });
    await vi.waitFor(() => expect(offered(m)).toEqual(['', 'jumuah', 'tafsir']));
  });

  it('updates active_preset_title once the renamed preset list is in, not a frame later', async () => {
    const m = await moduleWith([{ id: 'jumuah', title: 'Jumu\u2019ah', slug: 'JUM' }]);
    m.onState({ presetsVersion: 'a', activePresetId: 'jumuah' });
    expect(m.variables.active_preset_title).toBe('Jumu\u2019ah');
    lists = { '/api/dashboard/presets': [{ id: 'jumuah', title: 'Friday sermon', slug: 'JUM' }] };

    m.onState({ presetsVersion: 'b', activePresetId: 'jumuah' });

    await vi.waitFor(() => expect(m.variables.active_preset_title).toBe('Friday sermon'));
  });
});

describe('Prepare and go: Companion holds the answer before the group’s next step reads it', () => {
  const READY = { go: { state: 'ready', message: 'Going live on “Tonight”.' } };
  const REFUSED = {
    httpOk: false,
    httpStatus: 409,
    go: { state: 'refused', message: 'Not going live: no ingestion key.' },
    error: { code: 'INVALID_REQUEST', message: 'No ingestion key to go live on.' },
  };

  it('a refused press after a ready one: when the action returns, Companion reads refused, never the old ready', async () => {
    const m = await moduleWith();
    m.hostDelayMs = 20;
    answer = READY;
    await press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    expect(m.committed.go_state).toBe('ready');

    answer = REFUSED;
    await press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    expect(m.committed.go_state).toBe('refused');
  });

  it('a ready press after a refused one: when the action returns, Companion reads ready', async () => {
    const m = await moduleWith();
    m.hostDelayMs = 20;
    answer = REFUSED;
    await press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    expect(m.committed.go_state).toBe('refused');

    answer = READY;
    await press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    expect(m.committed.go_state).toBe('ready');
  });

  it('a press the app never answers reads failed when the action returns', async () => {
    const m = await moduleWith();
    m.hostDelayMs = 20;
    answer = READY;
    await press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    answer = () => {
      throw new Error('ECONNREFUSED');
    };
    await press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    expect(m.committed.go_state).toBe('failed');
  });

  it('the old ready is gone from Companion before the request is sent', async () => {
    const m = await moduleWith();
    m.hostDelayMs = 20;
    answer = READY;
    await press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    /** @type {string[]} */
    const atRequest = [];
    answer = () => {
      atRequest.push(m.committed.go_state);
      return REFUSED;
    };
    await press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    expect(atRequest).toEqual(['working']);
  });

  it('when Companion never shows working, sends nothing and fails the action', async () => {
    const m = await moduleWith();
    m.goCommitTimeoutMs = 50;
    m.hostDelayMs = Infinity;
    await expect(press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' })).rejects.toThrow(/working/);
    expect(sent).toEqual([]);
  });

  it('overlapping presses run one after the other: each one returns with its own answer in Companion (review of #108)', async () => {
    const m = await moduleWith();
    m.hostDelayMs = 20;
    /** @type {Array<() => void>} */
    const release = [];
    const answers = [READY, REFUSED];
    let inFlight = 0;
    let most = 0;
    vi.stubGlobal('fetch', async (/** @type {string} */ url, /** @type {any} */ init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      inFlight++;
      most = Math.max(most, inFlight);
      const body = /** @type {any} */ (answers.shift());
      await new Promise((resolve) => release.push(() => resolve(undefined)));
      inFlight--;
      return { ok: body.httpOk ?? true, status: body.httpStatus ?? 200, json: async () => body };
    });
    /** @type {string[]} */
    const seen = [];
    const first = press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' }).then(() => seen.push(m.committed.go_state));
    const second = press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' }).then(() => seen.push(m.committed.go_state));
    await vi.waitFor(() => expect(release.length).toBe(1));
    await new Promise((r) => setTimeout(r, 60));
    // The second press has not been sent while the first is in flight.
    expect(sent.length).toBe(1);
    release.shift()?.();
    await vi.waitFor(() => expect(release.length).toBe(1));
    release.shift()?.();
    await Promise.all([first, second]);
    expect(most).toBe(1);
    expect(seen).toEqual(['ready', 'refused']);
  });

  it('a throw after working is shown ends on failed, never stuck on working (review of #108)', async () => {
    const m = await moduleWith();
    const parse = m.parseVariablesInString.bind(m);
    m.parseVariablesInString = async (/** @type {string} */ text) => {
      if (text.includes('internal:')) throw new Error('variable parser crashed');
      return parse(text);
    };
    await expect(press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private', start: '$(internal:time_hms) x' })).rejects.toThrow(/crashed/);
    expect(m.committed.go_state).toBe('failed');
    expect(sent).toEqual([]);
  });

  it('stops waiting for its answer once another one has replaced it, and says so (review of #108)', async () => {
    const m = await moduleWith();
    m.hostDelayMs = Infinity;
    m.goCommitTimeoutMs = 5000;
    const started = Date.now();
    const waiting = m.commitGo({ go_state: 'ready', go_message: 'x' });
    m.setGo({ go_state: '', go_message: '' });
    expect(await waiting).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(m.logs.some(([, msg]) => /replaced/.test(msg))).toBe(true);
  });
});

describe('Prepare and go: last_error and the GO key after it (QA CMP-09, CMP-11)', () => {
  it('clears an old last_error when the press answers ready', async () => {
    const m = await moduleWith();
    m.setVariableValues({ last_error: 'INVALID_REQUEST: No ingestion key to go live on.' });
    answer = { go: { state: 'ready', message: 'Going live.' } };
    await press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    expect(m.variables.last_error).toBe('');
  });

  it('puts the GO key back to idle when the link to the app comes up again', async () => {
    const m = await moduleWith();
    answer = { go: { state: 'ready', message: 'Going live.' } };
    await press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    expect(m.variables.go_state).toBe('ready');
    m.onLinkUp();
    expect(m.variables.go_state).toBe('');
    expect(m.goState).toBe('');
  });

  it('clears a working left by no running press, and leaves one that is still running (review of #109)', async () => {
    const m = await moduleWith();
    // Stuck: nothing is running, yet the key reads working.
    m.setGo({ go_state: 'working', go_message: 'Preparing the broadcast…' });
    m.onLinkUp();
    expect(m.variables.go_state).toBe('');

    /** @type {(v?: unknown) => void} */
    let finish = () => {};
    vi.stubGlobal('fetch', async () => {
      await new Promise((resolve) => (finish = resolve));
      return { ok: true, status: 200, json: async () => ({ go: { state: 'ready', message: 'Going live.' } }) };
    });
    const running = press(m, 'prepare_and_go', { presetId: 'jumuah', privacyStatus: 'private' });
    await vi.waitFor(() => expect(m.variables.go_state).toBe('working'));
    m.onLinkUp();
    expect(m.variables.go_state).toBe('working');
    finish();
    await running;
    expect(m.variables.go_state).toBe('ready');
  });
});

describe('a deleted preset’s key (QA PRE-04)', () => {
  it('shows no preset, not its old label, once the list no longer has it', async () => {
    const m = await moduleWith();
    m.presetsKnown = true;
    m.defineFeedbacks();
    const fb = m.feedbackDefs.preset_missing;
    expect(fb.callback({ options: { presetId: 'jumuah' } })).toEqual({});
    m.presets = [];
    expect(fb.callback({ options: { presetId: 'jumuah' } }).text).toMatch(/no preset/i);
  });
});

describe('the kill switch and Refresh lists set last_error (tester report 4, item 14)', () => {
  it('API switch: clears an old last_error once the switch lands', async () => {
    const m = await moduleWith();
    m.variables.last_error = 'NO_TARGET_FOUND: nothing to edit';
    answer = { apiEnabled: false };
    await press(m, 'api_switch_set', { enabled: 'false' });
    expect(sent[0]).toEqual({ url: 'http://127.0.0.1:1/api/dashboard/service', body: { apiEnabled: false } });
    expect(m.variables.last_error).toBe('');
  });

  it('API switch: a refusal fails the action, with the reason on last_error', async () => {
    const m = await moduleWith();
    answer = { httpOk: false, httpStatus: 400, error: { code: 'INVALID_REQUEST', message: 'apiEnabled must be true or false.' } };
    await expect(press(m, 'api_switch_toggle')).rejects.toThrow('INVALID_REQUEST');
    expect(m.variables.last_error).toBe('INVALID_REQUEST: apiEnabled must be true or false.');
  });

  it('API switch: an app that cannot be reached fails the action, and says so on last_error', async () => {
    const m = await moduleWith();
    vi.stubGlobal('fetch', async () => {
      throw new Error('fetch failed');
    });
    await expect(press(m, 'api_switch_set', { enabled: 'true' })).rejects.toThrow('fetch failed');
    expect(m.variables.last_error).toBe('/api/dashboard/service failed: fetch failed');
  });

  it('Refresh lists: clears an old last_error when every list is read', async () => {
    const m = await moduleWith();
    m.variables.last_error = 'NO_TARGET_FOUND: nothing to edit';
    await press(m, 'refresh_lists');
    expect(m.variables.last_error).toBe('');
  });

  it('Refresh lists: a list that cannot be read fails the action, and says which', async () => {
    const m = await moduleWith();
    vi.stubGlobal('fetch', async (/** @type {string} */ url) =>
      url.endsWith('/api/dashboard/streams')
        ? { ok: false, status: 500, json: async () => ({}) }
        : { ok: true, status: 200, json: async () => (url.endsWith('/preset-labels') ? {} : []) },
    );
    await expect(press(m, 'refresh_lists')).rejects.toThrow('/api/dashboard/streams');
    expect(m.variables.last_error).toBe('Could not read /api/dashboard/streams (HTTP 500)');
  });
});

describe('Apply preset says what the press did (one-click press)', () => {
  it('puts a created broadcast and its link on last_press', async () => {
    const m = await moduleWith();
    answer = { success: true, press: { action: 'created', id: 'abc', title: 'Tonight', url: 'https://www.youtube.com/watch?v=abc' } };
    await press(m, 'apply_preset', { presetId: 'jumuah' });
    expect(m.variables.last_press).toBe('Created “Tonight” — https://www.youtube.com/watch?v=abc');
  });

  it('puts an update on last_press, and blanks it when the next press is refused', async () => {
    const m = await moduleWith();
    answer = { success: true, press: { action: 'updated', id: 'abc', title: 'Tonight', url: 'u' } };
    await press(m, 'apply_preset', { presetId: 'jumuah' });
    expect(m.variables.last_press).toBe('Updated “Tonight”');
    answer = { success: false, error: { code: 'NO_KEY_TO_CREATE', message: 'no key' } };
    await expect(press(m, 'apply_preset', { presetId: 'jumuah' })).rejects.toThrow();
    expect(m.variables.last_press).toBe('');
  });

  // Fifteenth review of #121, item 1: a press the module refuses itself (no preset chosen, or
  // "Only when on air" off air) blanked nothing, so an earlier "Created …" read as its answer.
  it('blanks last_press when the module itself refuses the next press', async () => {
    const m = await moduleWith();
    answer = { success: true, press: { action: 'created', id: 'abc', title: 'Tonight', url: 'u' } };
    await press(m, 'apply_preset', { presetId: 'jumuah' });
    expect(m.variables.last_press).not.toBe('');
    await expect(press(m, 'apply_preset', { presetId: '' })).rejects.toThrow();
    expect(m.variables.last_press).toBe('');
    await press(m, 'apply_preset', { presetId: 'jumuah' });
    expect(m.variables.last_press).not.toBe('');
    m.latest = null;
    await press(m, 'apply_preset', { presetId: 'jumuah', onAirOnly: true });
    expect(m.variables.last_error).toMatch(/NOT_ON_AIR/);
    expect(m.variables.last_press).toBe('');
  });
});
