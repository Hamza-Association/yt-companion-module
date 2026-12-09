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
      /** @type {Record<string, any>} */
      this.variables = {};
      /** @type {Array<[string, string]>} */
      this.logs = [];
      /** @type {Record<string, any>} */
      this.actions = {};
    }
    setVariableValues(/** @type {Record<string, any>} */ v) {
      Object.assign(this.variables, v);
    }
    setVariableDefinitions() {}
    setActionDefinitions(/** @type {Record<string, any>} */ d) {
      this.actions = d;
    }
    setFeedbackDefinitions() {}
    setPresetDefinitions() {}
    checkFeedbacks() {}
    updateStatus() {}
    log(/** @type {string} */ level, /** @type {string} */ message) {
      this.logs.push([level, message]);
    }
    async parseVariablesInString(/** @type {string} */ text) {
      return text;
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
  vi.stubGlobal('fetch', async (/** @type {string} */ url, /** @type {any} */ init) => {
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
    await expect(press(m, 'prepare_broadcast', { presetId: '', title: '' })).rejects.toThrow();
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
  it('re-reads the lists when a state push says the preset list changed, and not otherwise', async () => {
    const m = await moduleWith();
    const refresh = vi.spyOn(m, 'refreshLists').mockResolvedValue(undefined);
    m.onState({ presetsVersion: 'a' });
    m.onState({ presetsVersion: 'a' });
    expect(refresh).not.toHaveBeenCalled();
    m.onState({ presetsVersion: 'b' });
    expect(refresh).toHaveBeenCalledOnce();
  });
});
