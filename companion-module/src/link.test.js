import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINK_DOWN_HEALTH, WATCHDOG_CHECK_MS, WATCHDOG_TIMEOUT_MS, WS_HANDSHAKE_TIMEOUT_MS } from './transform.js';

/**
 * The state socket's life in the real `main.js` (tester report 4), against a stand-in for
 * `@companion-module/base` and for `ws`: an EventEmitter the test drives by hand, so no socket.
 * What is checked is the wiring the report found missing: a silent socket is noticed, a socket
 * closed mid-handshake does not take the module down, and `health` does not outlive the link.
 */
const captured = vi.hoisted(() => ({ /** @type {any} */ Instance: undefined, /** @type {any[]} */ sockets: [] }));

vi.mock('@companion-module/base', () => {
  class InstanceBase {
    constructor() {
      this.label = 'ytmeta';
      /** @type {Record<string, any>} */
      this.variables = {};
      /** @type {Array<[string, string | undefined]>} */
      this.statuses = [];
      /** @type {string[][]} */
      this.checks = [];
    }
    setVariableValues(/** @type {Record<string, any>} */ v) {
      Object.assign(this.variables, v);
    }
    setVariableDefinitions() {}
    setActionDefinitions() {}
    setFeedbackDefinitions(/** @type {Record<string, any>} */ d) {
      this.feedbackDefs = d;
    }
    setPresetDefinitions() {}
    checkFeedbacks(/** @type {string[]} */ ...ids) {
      this.checks.push(ids);
    }
    updateStatus(/** @type {string} */ status, /** @type {string | undefined} */ message) {
      this.statuses.push([status, message]);
    }
    log() {}
  }
  return {
    InstanceBase,
    InstanceStatus: {
      Ok: 'ok',
      Connecting: 'connecting',
      ConnectionFailure: 'connection_failure',
      AuthenticationFailure: 'auth',
    },
    Regex: { SOMETHING: '' },
    combineRgb: (/** @type {number} */ r, /** @type {number} */ g, /** @type {number} */ b) => (r << 16) | (g << 8) | b,
    runEntrypoint: (/** @type {any} */ Instance) => {
      captured.Instance = Instance;
    },
  };
});
vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    default: class extends EventEmitter {
      /** @param {string} url @param {any} options */
      constructor(url, options) {
        super();
        this.url = url;
        this.options = options;
        this.terminated = false;
        this.closed = false;
        captured.sockets.push(this);
      }
      send() {}
      close() {
        this.closed = true;
      }
      terminate() {
        this.terminated = true;
      }
    },
  };
});

await import('../main.js');

/** A module instance holding an open state socket, and that socket. */
function connected() {
  const m = new captured.Instance('test');
  m.config = { url: 'http://127.0.0.1:1', token: '' };
  m.connectWs();
  const ws = captured.sockets.at(-1);
  ws.emit('open');
  return { m, ws };
}

/** One state frame, as the server sends it. */
const frame = (/** @type {Record<string, any>} */ state) => Buffer.from(JSON.stringify({ event: 'state', state }));

beforeEach(() => {
  captured.sockets = [];
  // performance too: the watchdog reads the monotonic clock, and the fake one must move with time.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
});
afterEach(async () => {
  vi.useRealTimers();
});

describe('the no-frame watchdog', () => {
  it('opens the socket with a handshake timeout', () => {
    const { ws } = connected();
    expect(ws.options.handshakeTimeout).toBe(WS_HANDSHAKE_TIMEOUT_MS);
  });

  it('leaves a link alone while frames keep coming', async () => {
    const { m, ws } = connected();
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(25_000);
      ws.emit('message', frame({ health: 'ok' }));
    }
    expect(m.link).toBe('connected');
    expect(ws.terminated).toBe(false);
    await m.destroy();
  });

  // The tester's case: the old app process kept the socket open after a restart. The socket never
  // closed, so the module read "connected" and health ok over variables that never moved again.
  it('drops a socket that went silent, says so, and reconnects', async () => {
    const { m, ws } = connected();
    ws.emit('message', frame({ health: 'ok', healthMessage: 'fine' }));
    expect(m.variables.health).toBe('ok');

    // Not before the timeout, and within one check after it.
    await vi.advanceTimersByTimeAsync(WATCHDOG_TIMEOUT_MS - 1);
    expect(ws.terminated).toBe(false);
    for (let waited = 0; !ws.terminated && waited <= WATCHDOG_CHECK_MS; waited += 100) {
      await vi.advanceTimersByTimeAsync(100);
    }

    expect(ws.terminated).toBe(true);
    expect(m.link).toBe('disconnected');
    expect(m.variables.link_up).toBe(false);
    expect(m.statuses.at(-1)?.[0]).toBe('connection_failure');
    expect(m.statuses.at(-1)?.[1]).toMatch(/no word from the app/i);
    expect(m.variables.health).toBe(LINK_DOWN_HEALTH.health);

    // A reconnect follows, on the usual backoff.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(captured.sockets.length).toBe(2);
    await m.destroy();
  });

  // The wall clock can jump (an NTP step, a laptop waking from sleep) while frames keep coming.
  // Measured on it, one jump would read as a minute of silence and drop a healthy link.
  it('does not drop a live link when the wall clock jumps', async () => {
    const { m, ws } = connected();
    ws.emit('message', frame({ health: 'ok' }));
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await vi.advanceTimersByTimeAsync(2 * WATCHDOG_CHECK_MS);
    expect(ws.terminated).toBe(false);
    expect(m.link).toBe('connected');
    await m.destroy();
  });

  it('stops watching once the module is destroyed', async () => {
    const { m, ws } = connected();
    await m.destroy();
    await vi.advanceTimersByTimeAsync(5 * WATCHDOG_TIMEOUT_MS);
    expect(captured.sockets.length).toBe(1);
    expect(m.statuses.some(([, message]) => /no word from the app/i.test(message ?? ''))).toBe(false);
    expect(ws.terminated).toBe(false);
  });
});

describe('closing a socket that is still connecting', () => {
  // ws emits 'error' ("WebSocket was closed before the connection was established") when a
  // CONNECTING socket is closed. With every listener removed first, nothing handled it and the
  // module crashed — on a config save or a disable mid-handshake.
  it('handles the error a mid-handshake close emits', () => {
    const m = new captured.Instance('test');
    m.config = { url: 'http://127.0.0.1:1', token: '' };
    m.connectWs();
    const ws = captured.sockets.at(-1);

    m.closeWs();

    expect(ws.closed).toBe(true);
    expect(() => ws.emit('error', new Error('WebSocket was closed before the connection was established'))).not.toThrow();
  });
});

describe('health while the link is down', () => {
  it('stops reading the last frame once the socket closes, and reads it again on the next frame', async () => {
    const { m, ws } = connected();
    ws.emit('message', frame({ health: 'ok', healthMessage: 'fine' }));
    expect(m.variables.health).toBe('ok');

    ws.emit('close');
    expect(m.variables.health).toBe('unknown');
    // The boolean and colour feedbacks read the same thing, so they are re-checked with the link.
    expect(m.checks.at(-1)).toEqual(expect.arrayContaining(['link_down', 'health_state', 'health_color']));

    await vi.advanceTimersByTimeAsync(1_000);
    const next = captured.sockets.at(-1);
    next.emit('open');
    next.emit('message', frame({ health: 'degraded', healthMessage: 'retrying' }));
    expect(m.variables.health).toBe('degraded');
    await m.destroy();
  });

  it('keeps the health feedbacks off the last frame while the link is down', () => {
    const { m, ws } = connected();
    m.defineFeedbacks();
    ws.emit('message', frame({ health: 'ok' }));
    const state = m.feedbackDefs.health_state;
    const color = m.feedbackDefs.health_color;
    expect(state.callback({ options: { which: 'ok' } })).toBe(true);
    expect(color.callback({ options: {} })).not.toEqual({});

    ws.emit('close');

    expect(state.callback({ options: { which: 'ok' } })).toBe(false);
    expect(color.callback({ options: {} })).toEqual({});
    m.destroy();
  });
});

describe('the feedback preset dropdowns follow the preset list (tester report 4, item 12)', () => {
  // Feedbacks were defined once, in init, before the list was read — so "Active preset is…",
  // "Preset deleted…" and the preset label image offered no presets, and a chosen one showed as
  // "?? (id)". No manual defineFeedbacks() here: init and refreshLists have to do it themselves.
  /** @type {Array<{ id: string, title: string, slug: string }>} */
  let presets;
  beforeEach(() => {
    presets = [{ id: 'jumuah', title: 'Jumu’ah', slug: 'JUM' }];
    vi.stubGlobal('fetch', async (/** @type {string} */ url) => ({
      ok: true,
      status: 200,
      json: async () => (url.endsWith('/api/dashboard/presets') ? presets : url.endsWith('/preset-labels') ? {} : []),
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The ids a feedback's preset dropdown offers, as last defined. */
  const offered = (/** @type {any} */ m, /** @type {string} */ id) =>
    m.feedbackDefs[id].options.find((/** @type {any} */ o) => o.id === 'presetId').choices.map((/** @type {any} */ c) => c.id);

  it('offers the app presets once init has read them, and a new one after refreshLists', async () => {
    const m = new captured.Instance('test');
    await m.init({ url: 'http://127.0.0.1:1', token: '' });
    for (const id of ['active_preset', 'preset_missing', 'preset_label_image']) {
      expect(offered(m, id), id).toContain('jumuah');
    }

    presets = [...presets, { id: 'tafsir', title: 'Tafsir', slug: 'TAF' }];
    await m.refreshLists();

    for (const id of ['active_preset', 'preset_missing', 'preset_label_image']) {
      expect(offered(m, id), id).toContain('tafsir');
    }
    await m.destroy();
  });
});
