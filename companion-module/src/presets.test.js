import { describe, expect, it, vi } from 'vitest';
import { COMPANION_COLORS, IMAGE_FEEDBACKS, LIST_FEEDBACK_IDS, PRESET_TEXT_SIZE, STATE_FEEDBACK_IDS } from './transform.js';

// The preset definitions live in main.js, next to the SDK calls that publish them. To read them
// without a running Companion, the SDK is swapped for a recorder: `runEntrypoint` hands back the
// instance class instead of starting the IPC loop, and the setters keep what they are given. The
// `ws` package is swapped for an EventEmitter the test drives by hand, so no socket and no HTTP.
const captured = vi.hoisted(() => ({ /** @type {any} */ Instance: undefined, /** @type {any[]} */ sockets: [] }));

vi.mock('@companion-module/base', () => {
  class InstanceBase {
    /** @type {Record<string, any>} */ presetDefinitions = {};
    /** @type {Record<string, any>} */ feedbackDefinitions = {};
    /** @param {Record<string, any>} defs */
    setPresetDefinitions(defs) {
      this.presetDefinitions = defs;
    }
    /** @param {Record<string, any>} defs */
    setFeedbackDefinitions(defs) {
      this.feedbackDefinitions = defs;
    }
    /** @type {string[][]} every checkFeedbacks call, in order */
    checks = [];
    /** @param {string[]} ids */
    checkFeedbacks(...ids) {
      this.checks.push(ids);
    }
    setActionDefinitions() {}
    setVariableDefinitions() {}
    setVariableValues() {}
    updateStatus() {}
    log() {}
  }
  return {
    InstanceBase,
    InstanceStatus: {},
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
      constructor() {
        super();
        captured.sockets.push(this);
      }
      send() {}
      close() {}
    },
  };
});

await import('../main.js');

/** A module instance with its presets and feedbacks defined, for one middleware preset. */
function definitions() {
  const instance = new captured.Instance();
  instance.presets = [{ id: 'p1', title: 'درس الفقه', slug: 'فقه' }];
  instance.defineFeedbacks();
  instance.definePresets();
  return {
    presets: /** @type {Record<string, any>} */ (instance.presetDefinitions),
    feedbacks: /** @type {Record<string, any>} */ (instance.feedbackDefinitions),
  };
}

describe('preset feedbacks', () => {
  const { presets, feedbacks } = definitions();
  const entries = Object.entries(presets);

  it('defines some presets to check', () => {
    expect(entries.length).toBeGreaterThan(5);
    expect(presets.apply_p1).toBeDefined();
  });

  // Companion 5 turns each feedback on a module preset into style overrides when the preset is
  // dropped on a key, and it decides how by the `style` alone (ConvertLegacyStyleToElements.ts at
  // v5.1.4): a feedback with a style is treated as boolean and overrides exactly what that style
  // sets; one without is treated as advanced and may override everything. So a boolean feedback
  // with no style lights nothing, and an advanced one given a style would lose its image.
  it.each(entries)('%s: every boolean feedback carries a style, every advanced one none', (_id, preset) => {
    for (const fb of preset.feedbacks ?? []) {
      const def = feedbacks[fb.feedbackId];
      expect(def, `${fb.feedbackId} is not a defined feedback`).toBeDefined();
      if (def.type === 'boolean') {
        expect(fb.style, `${fb.feedbackId} has no style`).toBeTypeOf('object');
        expect(Object.keys(fb.style).length, `${fb.feedbackId} has an empty style`).toBeGreaterThan(0);
      } else {
        expect(fb.style, `${fb.feedbackId} is advanced and must not carry a style`).toBeUndefined();
      }
    }
  });

  // Companion 5 applies feedbacks top down and a later one wins (EntityListPoolButton.ts,
  // getFeedbackStyleOverrides, at v5.1.4). The link-down look must therefore come last, or an "ON
  // AIR" red listed after it would hide that the reading is stale.
  it.each(entries)('%s: the link-down look, when present, is the last feedback', (_id, preset) => {
    const ids = (preset.feedbacks ?? []).map((/** @type {any} */ fb) => fb.feedbackId);
    if (!ids.includes('link_down')) return;
    expect(ids.indexOf('link_down')).toBe(ids.length - 1);
    expect(ids.filter((/** @type {string} */ id) => id === 'link_down')).toHaveLength(1);
    expect(preset.feedbacks.at(-1).style.bgcolor).toBe(COMPANION_COLORS.linkDown);
  });

  // While the module can't reach the server every key turns magenta, whatever else it shows, so
  // nothing on the deck keeps showing a stale reading
  it.each(entries)('%s: ends with the link-down look', (_id, preset) => {
    expect(preset.feedbacks.at(-1)?.feedbackId).toBe('link_down');
  });

  // Every key reads as one set with the other modules on the deck: one fixed text size in every
  // state (a number never shrinks, 'auto' sizes each key on its own) and one surface at rest
  // Review of #124, item 3: the toggle now makes an unlisted broadcast public, so it is no panic
  // key. A ready-made Go private key is: Privacy: set → private, whatever the broadcast was.
  it('offers a Go private key that sets private, and names the toggle by what it does', () => {
    const key = presets.go_private_btn;
    expect(key).toBeDefined();
    expect(key.category).toBe('State & controls');
    expect(key.steps[0].down).toEqual([{ actionId: 'privacy_set', options: { status: 'private', onAirOnly: false } }]);
    expect(key.style.text).toMatch(/PRIVATE/);
    expect(presets.privacy_toggle_btn.name).toMatch(/unlisted/i);
  });

  it('uses one fixed text size and one surface at rest on every key', () => {
    const sizes = new Set();
    const surfaces = new Set();
    for (const preset of Object.values(presets)) {
      sizes.add(preset.style.size);
      surfaces.add(preset.style.bgcolor);
      for (const fb of preset.feedbacks ?? []) if (fb.style?.size !== undefined) sizes.add(fb.style.size);
    }
    expect([...sizes]).toEqual([PRESET_TEXT_SIZE]);
    expect([...surfaces]).toEqual([COMPANION_COLORS.presetIdle]);
  });

  // Companion's fonts have no Arabic, so Arabic in a key's text draws as boxes. An Arabic label
  // goes on a key only as the server's PNG of it
  it('never puts Arabic on a key as text', () => {
    const instance = new captured.Instance();
    instance.presets = [{ id: 'V1StGXR8_Z', title: 'درس الفقه', slug: '' }];
    instance.defineFeedbacks();
    instance.definePresets();
    const apply = instance.presetDefinitions.apply_V1StGXR8_Z;
    expect(apply.style.text).toBe('');
    expect(apply.feedbacks[0]).toEqual({ feedbackId: 'preset_label_image', options: { presetId: 'V1StGXR8_Z' } });
    for (const preset of Object.values(instance.presetDefinitions)) {
      expect(/** @type {any} */ (preset).style.text ?? '').not.toMatch(/[\u0600-\u06FF]|live_title\)|display_label\)|undo_label/);
    }
  });

  // The prepared key lit nothing for "Prepared, on another key": its feedback was offered, but the
  // preset never used it, so a bind that landed on the wrong key read as plain idle grey.
  // Tester report 4, item 3: yellow for a broadcast the encoder does not reach (not on its key, or
  // another airs first).
  it('lights the prepared key yellow for every state that needs a look', () => {
    const lit = presets.prepared_indicator.feedbacks
      .filter((/** @type {any} */ fb) => fb.feedbackId === 'prepared_state')
      .map((/** @type {any} */ fb) => [fb.options.which, fb.style.bgcolor]);
    expect(lit).toEqual([
      ['prepared', expect.any(Number)],
      ['otherKey', COMPANION_COLORS.apiOff],
      ['notEncoderKey', COMPANION_COLORS.apiOff],
      ['airsFirst', COMPANION_COLORS.apiOff],
      ['unbound', COMPANION_COLORS.apiOff],
    ]);
  });

  it('offers every prepared state in the feedback', () => {
    const choices = feedbacks.prepared_state.options[0].choices.map((/** @type {any} */ c) => c.id);
    // No separate green "next after another": the 10:00 behind the 9:00 lecture stays `prepared`, so
    // buttons placed before 2.14.0 and older modules keep lighting green (review of #118).
    expect(choices).toEqual(['prepared', 'otherKey', 'notEncoderKey', 'airsFirst', 'unbound', 'none']);
  });

  it('puts the link-down look on both image keys', () => {
    for (const id of ['live_title_image', 'slug_label_image']) {
      expect(presets[id].feedbacks.map((/** @type {any} */ fb) => fb.feedbackId).at(-1)).toBe('link_down');
    }
  });
});

describe('feedback re-check wiring', () => {
  const PNG_A = 'iVBORw0KGgoAAAA=';
  const PNG_B = 'iVBORw0KGgoBBBB=';
  const IMAGE_IDS = IMAGE_FEEDBACKS.map((f) => f.feedbackId);

  it('puts every feedback in exactly one re-check group', () => {
    // A feedback outside every group would never update from a state frame. go_state is the one
    // deliberate exception: it follows the module's own prepare-and-go answer (setGo).
    const { feedbacks } = definitions();
    for (const id of Object.keys(feedbacks)) {
      const groups = [STATE_FEEDBACK_IDS.includes(id), IMAGE_IDS.includes(id), LIST_FEEDBACK_IDS.includes(id), id === 'go_state'];
      expect(groups.filter(Boolean), `${id} is in ${groups.filter(Boolean).length} re-check groups`).toHaveLength(1);
    }
    for (const id of [...STATE_FEEDBACK_IDS, ...IMAGE_IDS, ...LIST_FEEDBACK_IDS]) {
      expect(feedbacks[id], `${id} is not defined`).toBeDefined();
    }
  });

  it("reads each preset's label image with the lists, and re-checks the apply keys", async () => {
    const instance = new captured.Instance();
    instance.defineFeedbacks();
    /** @type {Record<string, any>} */
    const replies = {
      '/api/dashboard/presets': [{ id: 'V1StGXR8_Z', title: 'درس الفقه', slug: '' }],
      '/api/feedback/preset-labels': { V1StGXR8_Z: PNG_A },
    };
    instance.getJson = async (/** @type {string} */ path, /** @type {any} */ fallback) => replies[path] ?? fallback;
    await instance.refreshLists();
    expect(instance.checks).toContainEqual(['preset_label_image', 'preset_missing']);
    const draw = instance.feedbackDefinitions.preset_label_image.callback;
    expect(draw({ options: { presetId: 'V1StGXR8_Z' } })).toEqual({ png64: PNG_A });
    // A deleted preset says so, never its raw id (QA PRE-04).
    expect(draw({ options: { presetId: 'gone' } }).text).toBe('NO PRESET');
  });

  it('draws each image feedback from the field IMAGE_FEEDBACKS names', () => {
    const instance = new captured.Instance();
    instance.defineFeedbacks();
    instance.latest = { slugPng: PNG_A, titlePng: PNG_B };
    expect(instance.feedbackDefinitions.slug_image.callback()).toEqual({ png64: PNG_A });
    expect(instance.feedbackDefinitions.title_image.callback()).toEqual({ png64: PNG_B });
    instance.latest = {};
    expect(instance.feedbackDefinitions.slug_image.callback()).toEqual({});
  });

  it('re-checks the image feedbacks on the first frame, then only when a PNG changes', () => {
    const instance = new captured.Instance();
    instance.config = { url: 'http://127.0.0.1:1', token: '' };
    instance.connectWs();
    const socket = captured.sockets.at(-1);
    /** @param {Record<string, any>} state */
    const frame = (state) => {
      instance.checks = [];
      socket.emit('message', Buffer.from(JSON.stringify({ event: 'state', state })));
      expect(instance.checks).toHaveLength(1);
      const ids = instance.checks[0];
      // Every state feedback, every frame.
      for (const id of STATE_FEEDBACK_IDS) expect(ids).toContain(id);
      return ids.filter((/** @type {string} */ id) => IMAGE_IDS.includes(id));
    };

    expect(frame({ slugPng: PNG_A, titlePng: PNG_B, busy: false })).toEqual(['slug_image', 'title_image']);
    expect(frame({ slugPng: PNG_A, titlePng: PNG_B, busy: true })).toEqual([]);
    expect(frame({ slugPng: PNG_B, titlePng: PNG_B, busy: true })).toEqual(['slug_image']);
    expect(frame({ slugPng: PNG_B, titlePng: null, busy: true })).toEqual(['title_image']);
    instance.destroy();
  });
});

describe('the preset-press readout key', () => {
  it('shows what a press would do, amber when it would do nothing, magenta while the link is down', () => {
    const { presets, feedbacks } = definitions();
    const key = presets.press_indicator;
    expect(key.style.text).toContain('$(ytmeta:press_text)');
    expect(key.feedbacks.map((/** @type {any} */ fb) => fb.feedbackId)).toEqual(['press_action', 'link_down']);
    expect(key.feedbacks[0].options.which).toBe('none');
    expect(feedbacks.press_action).toBeDefined();
  });

  // Fifteenth review, item 4: the readout key shows a short fixed word; the title an update lands
  // on is drawn Arabic-safe on its own key, as the live title is.
  it('draws the title a press updates on its own image key, Arabic-safe', () => {
    const { presets } = definitions();
    expect(IMAGE_FEEDBACKS).toContainEqual({ feedbackId: 'press_title_image', field: 'pressTitlePng', variableId: 'press_title_png' });
    expect(presets.press_title_image.style.text).toBe('');
    expect(presets.press_title_image.feedbacks.map((/** @type {any} */ fb) => fb.feedbackId)).toEqual(['press_title_image', 'link_down']);
    const instance = new captured.Instance();
    instance.defineFeedbacks();
    instance.latest = { pressTitlePng: 'iVBORw0KGgoCCCC=' };
    expect(instance.feedbackDefinitions.press_title_image.callback()).toEqual({ png64: 'iVBORw0KGgoCCCC=' });
    instance.latest = { pressTitlePng: null };
    expect(instance.feedbackDefinitions.press_title_image.callback()).toEqual({});
  });

  it('reads the press as not known while the link is down, whatever the last frame said', () => {
    const instance = new captured.Instance();
    instance.defineFeedbacks();
    instance.latest = { nextPress: { action: 'create', id: null, title: null, why: null, reason: null } };
    const would = (/** @type {string} */ which) => instance.feedbackDefinitions.press_action.callback({ options: { which } });
    instance.link = 'connected';
    expect(would('create')).toBe(true);
    instance.link = 'disconnected';
    expect(would('create')).toBe(false);
    expect(would('unknown')).toBe(true);
  });
});
