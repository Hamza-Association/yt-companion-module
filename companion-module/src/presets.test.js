import { describe, expect, it, vi } from 'vitest';
import { COMPANION_COLORS } from './transform.js';

// The preset definitions live in main.js, next to the SDK calls that publish them. To read them
// without a running Companion, the SDK is swapped for a recorder: `runEntrypoint` hands back the
// instance class instead of starting the IPC loop, and the definition setters keep what they are
// given. Nothing else in main.js runs (no init, so no socket and no HTTP).
const captured = vi.hoisted(() => ({ /** @type {any} */ Instance: undefined }));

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
    setActionDefinitions() {}
    setVariableDefinitions() {}
    setVariableValues() {}
    checkFeedbacks() {}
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
vi.mock('ws', () => ({ default: class {} }));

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

  it('puts the link-down look on both image keys', () => {
    for (const id of ['live_title_image', 'slug_label_image']) {
      expect(presets[id].feedbacks.map((/** @type {any} */ fb) => fb.feedbackId).at(-1)).toBe('link_down');
    }
  });
});
