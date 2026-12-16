import { describe, expect, it } from 'vitest';
import {
  presetPressBody,
  actionRejection,
  answerRejection,
  lastErrorAfter,
  NO_PRESET_CHOSEN,
  toggleIgnoredByOldApp,
  OLD_APP_TOGGLE,
  presetChoicesOrNone,
  presetsChanged,
  KEEP_CURRENT_KEY,
  PRIVACY_SET_DEFAULT,
  updateStreamChoices,
  updateStreamFields,
  airVariables,
  apiHeaders,
  authErrorMessage,
  goBody,
  GO_WORKING,
  untilRead,
  goVariables,
  hasStudioLeftover,
  nothingWillAir,
  plainVariables,
  bearerHeaders,
  changedImageFeedbacks,
  changedImageVariables,
  imageFeedbackPng,
  categoryChoices,
  COMPANION_COLORS,
  companionCanDraw,
  presetLabelStyle,
  presetMissingStyle,
  NO_PRESET_STYLE,
  LIST_FEEDBACK_IDS,
  GO_IDLE,
  goAfterReconnect,
  formatLastError,
  healthColor,
  ingestionVariables,
  isLinkDown,
  joinUrl,
  linkVariables,
  mapVariables,
  offAirRefusal,
  nextApiEnabled,
  presetButtons,
  prepareBody,
  preparedVariables,
  presetChoices,
  resolveScheduledStart,
  streamChoices,
  targetVariables,
  toPng64,
  toPngDataUri,
  wsHandshakeOptions,
  wsUrl,
  prepareAnswer,
  frameOverdue,
  LINK_DOWN_HEALTH,
  WATCHDOG_TIMEOUT_MS,
  WS_HANDSHAKE_TIMEOUT_MS,
  listsLastError,
  pressVariables,
  PRESS_UNKNOWN,
  pressAnswer,
} from './transform.js';

const rgb = (r, g, b) => (r << 16) | (g << 8) | b;

describe('mapVariables', () => {
  it('maps the nested DashboardState onto variable values', () => {
    const vars = mapVariables(
      {
        status: {
          title: 'بث مباشر',
          privacyStatus: 'public',
          isLive: true,
          noTarget: false,
        },
        activePresetId: 'p1',
        displayLabel: 'أنوار الصحيح',
        health: 'ok',
        healthMessage: null,
        busy: false,
        apiEnabled: true,
        quota: { date: '2026-07-09', used: 1240, limit: 10000, remaining: 8760 },
        undo: { label: 'Prev title', capturedAt: '2026-07-09T00:00:00Z' },
      },
      [{ id: 'p1', title: 'Friday Khutbah', slug: 'khutbah' }],
    );
    expect(vars).toMatchObject({
      display_label: 'أنوار الصحيح',
      live_title: 'بث مباشر',
      active_preset_id: 'p1',
      active_preset_title: 'Friday Khutbah',
      is_live: true,
      no_target: false,
      privacy: 'public',
      health: 'ok',
      health_message: '',
      busy: false,
      api_enabled: true,
      quota_used: 1240,
      quota_limit: 10000,
      quota_remaining: 8760,
      undo_label: 'Prev title',
      undo_state: 'ready',
    });
  });

  it('leaves active_preset_title empty when the preset is not in the list', () => {
    const vars = mapVariables({ activePresetId: 'missing' }, [{ id: 'p1', title: 'X', slug: 's' }]);
    expect(vars.active_preset_title).toBe('');
  });

  it('fills safe defaults for a missing/partial payload', () => {
    const vars = mapVariables(undefined);
    expect(vars.display_label).toBe('');
    expect(vars.live_title).toBe('');
    expect(vars.is_live).toBe(false);
    expect(vars.quota_remaining).toBe(0);
    expect(vars.quota_used).toBe(0);
    expect(vars.api_enabled).toBe(true);
    expect(vars.undo_label).toBe('');
    expect(vars.undo_state).toBe('nothing');
  });
});

describe('toPng64', () => {
  it('passes raw base64 through unchanged', () => {
    expect(toPng64('iVBORw0KGgo=')).toBe('iVBORw0KGgo=');
  });

  it('strips a data-URI prefix', () => {
    expect(toPng64('data:image/png;base64,iVBORw0KGgo=')).toBe('iVBORw0KGgo=');
  });

  it('returns undefined for null/empty/non-string', () => {
    expect(toPng64(null)).toBeUndefined();
    expect(toPng64('')).toBeUndefined();
    expect(toPng64('   ')).toBeUndefined();
    expect(toPng64(42)).toBeUndefined();
  });
});

describe('changedImageFeedbacks', () => {
  const A = 'iVBORw0KGgoAAAA=';
  const B = 'iVBORw0KGgoBBBB=';

  it('names both image feedbacks on the first frame after a (re)start', () => {
    expect(changedImageFeedbacks({}, { slugPng: A, titlePng: B })).toEqual(['slug_image', 'title_image']);
  });

  it('names nothing when neither PNG changed', () => {
    // The usual frame: a busy flag or a quota count moved, the images did not. Re-sending two
    // 288px PNGs to Companion for it is the waste this exists to stop.
    const prev = { slugPng: A, titlePng: B, busy: false };
    expect(changedImageFeedbacks(prev, { slugPng: A, titlePng: B, busy: true })).toEqual([]);
  });

  it('names only the image whose PNG changed', () => {
    expect(changedImageFeedbacks({ slugPng: A, titlePng: B }, { slugPng: B, titlePng: B })).toEqual(['slug_image']);
    expect(changedImageFeedbacks({ slugPng: A, titlePng: A }, { slugPng: A, titlePng: B })).toEqual(['title_image']);
  });

  it('names an image that went away, so the key stops showing the old one', () => {
    expect(changedImageFeedbacks({ slugPng: A, titlePng: B }, { slugPng: A, titlePng: null })).toEqual(['title_image']);
  });

  it('does not count a data-URI prefix or stray whitespace as a change', () => {
    // Compared as Companion receives them (after toPng64), not as raw strings.
    expect(changedImageFeedbacks({ slugPng: A }, { slugPng: `data:image/png;base64,${A}` })).toEqual([]);
    expect(changedImageFeedbacks({ titlePng: null }, { titlePng: '' })).toEqual([]);
  });

  it('tolerates a missing previous state', () => {
    expect(changedImageFeedbacks(undefined, { slugPng: A })).toEqual(['slug_image']);
  });
});

describe('toPngDataUri', () => {
  it('wraps raw base64 in the data URI an Image element takes', () => {
    expect(toPngDataUri('iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');
  });

  it('does not double a prefix the server already sent', () => {
    expect(toPngDataUri('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');
  });

  it('is empty when there is no image, so an Image element bound to it draws nothing', () => {
    expect(toPngDataUri(null)).toBe('');
    expect(toPngDataUri('  ')).toBe('');
    expect(toPngDataUri(undefined)).toBe('');
  });
});

describe('changedImageVariables', () => {
  const A = 'iVBORw0KGgoAAAA=';
  const B = 'iVBORw0KGgoBBBB=';

  it('sets both variables on the first frame after a (re)start', () => {
    expect(changedImageVariables({}, { slugPng: A, titlePng: B })).toEqual({
      slug_png: `data:image/png;base64,${A}`,
      title_png: `data:image/png;base64,${B}`,
    });
  });

  it('sets nothing when neither PNG changed', () => {
    // Each value is a ~30 KB string: resending it on every busy/quota frame is the waste to avoid.
    expect(changedImageVariables({ slugPng: A, titlePng: B, busy: false }, { slugPng: A, titlePng: B, busy: true })).toEqual({});
  });

  it('sets only the variable whose PNG changed', () => {
    expect(changedImageVariables({ slugPng: A, titlePng: B }, { slugPng: B, titlePng: B })).toEqual({
      slug_png: `data:image/png;base64,${B}`,
    });
  });

  it('blanks a variable whose image went away', () => {
    expect(changedImageVariables({ slugPng: A, titlePng: B }, { slugPng: A, titlePng: null })).toEqual({ title_png: '' });
  });

  it('changes exactly when the matching image feedback is re-checked', () => {
    const frames = [{}, { slugPng: A }, { slugPng: A, titlePng: B }, { slugPng: B, titlePng: B }, { slugPng: B }];
    for (let i = 1; i < frames.length; i++) {
      const vars = Object.keys(changedImageVariables(frames[i - 1], frames[i]));
      const feedbacks = changedImageFeedbacks(frames[i - 1], frames[i]);
      expect(vars.map((v) => v.replace('_png', '_image'))).toEqual(feedbacks);
    }
  });

  it('passes through plainVariables untouched', () => {
    const vars = changedImageVariables({}, { slugPng: A, titlePng: B });
    expect(plainVariables(vars)).toEqual(vars);
  });
});

describe('imageFeedbackPng', () => {
  it('reads each image feedback from its own state field', () => {
    const state = { slugPng: 'iVBORslug=', titlePng: 'data:image/png;base64,iVBORtitle=' };
    expect(imageFeedbackPng('slug_image', state)).toBe('iVBORslug=');
    expect(imageFeedbackPng('title_image', state)).toBe('iVBORtitle=');
  });

  it('is undefined with no image, no state, or an unknown feedback', () => {
    expect(imageFeedbackPng('title_image', { titlePng: null })).toBeUndefined();
    expect(imageFeedbackPng('slug_image', undefined)).toBeUndefined();
    expect(imageFeedbackPng('on_air', { slugPng: 'iVBORslug=' })).toBeUndefined();
  });
});

describe('joinUrl', () => {
  it('joins without doubling or dropping the slash', () => {
    expect(joinUrl('http://h:8080', '/api/x')).toBe('http://h:8080/api/x');
    expect(joinUrl('http://h:8080/', '/api/x')).toBe('http://h:8080/api/x');
    expect(joinUrl('http://h:8080/', 'api/x')).toBe('http://h:8080/api/x');
  });
});

describe('wsUrl', () => {
  it('rewrites http → ws on the feedback ws endpoint', () => {
    expect(wsUrl('http://h:8080')).toBe('ws://h:8080/api/feedback/ws');
  });

  it('rewrites https → wss and tolerates a trailing slash on the base', () => {
    expect(wsUrl('https://h:8080/')).toBe('wss://h:8080/api/feedback/ws');
  });
});

describe('presetChoices', () => {
  it('labels with "slug · title" when the preset has a slug', () => {
    expect(presetChoices([{ id: 'p1', title: 'Friday Khutbah', slug: 'khutbah' }])).toEqual([
      { id: 'p1', label: 'khutbah · Friday Khutbah' },
    ]);
  });

  it('falls back to the title (then id) when there is no slug', () => {
    expect(presetChoices([{ id: 'p1', title: 'Friday Khutbah', slug: '  ' }])).toEqual([
      { id: 'p1', label: 'Friday Khutbah' },
    ]);
    expect(presetChoices([{ id: 'p2', slug: '' }])).toEqual([{ id: 'p2', label: 'p2' }]);
  });
});

describe('healthColor', () => {
  it('maps each health state to its distinct key color', () => {
    expect(healthColor('ok')).toBe(rgb(0, 140, 0)); // green
    expect(healthColor('degraded')).toBe(rgb(200, 120, 0)); // amber
    expect(healthColor('offline')).toBe(rgb(90, 98, 112)); // slate grey
    expect(healthColor('auth_error')).toBe(rgb(200, 0, 0)); // red
  });

  it('gives offline a colour distinct from degraded and auth_error', () => {
    expect(healthColor('offline')).not.toBe(healthColor('degraded'));
    expect(healthColor('offline')).not.toBe(healthColor('auth_error'));
  });

  it('falls back to a neutral colour for unknown/missing states', () => {
    const neutral = rgb(60, 66, 78);
    expect(healthColor(undefined)).toBe(neutral);
    expect(healthColor('bogus')).toBe(neutral);
  });
});

// A prepare press that landed (review of #114): `warning` means half made, which is the one an
// operator must not press through; `notice` is information about a whole broadcast (the latency
// YouTube would not take) and must never read as an error on a key.
describe('prepareAnswer', () => {
  it('clears last_error and logs the link when the preparation landed whole', () => {
    const out = prepareAnswer({ prepared: { title: 'Friday', watchUrl: 'https://youtu.be/x' }, warning: null });
    expect(out.lastError).toBe('');
    expect(out.logs).toEqual([{ level: 'info', text: 'Prepared \u201cFriday\u201d \u2014 https://youtu.be/x' }]);
  });

  it('reports a half-made preparation as PREPARE_INCOMPLETE', () => {
    const out = prepareAnswer({ prepared: { title: 'Friday', watchUrl: 'u' }, warning: 'The key could not be bound.' });
    expect(out.lastError).toBe('PREPARE_INCOMPLETE: The key could not be bound.');
    expect(out.logs.some((l) => l.level === 'warn' && l.text.includes('could not be bound'))).toBe(true);
  });

  it('logs a notice as information and leaves last_error clear', () => {
    const notice = "YouTube would not take the latency set in Settings (Low), so this broadcast uses YouTube's own.";
    const out = prepareAnswer({ prepared: { title: 'Friday', watchUrl: 'u' }, warning: null, notice });
    expect(out.lastError).toBe('');
    expect(out.logs).toContainEqual({ level: 'info', text: notice });
    expect(out.logs.some((l) => l.level !== 'info')).toBe(false);
  });

  it('keeps both when a half-made preparation also carries a notice', () => {
    const out = prepareAnswer({ prepared: { title: 'F', watchUrl: 'u' }, warning: 'Not bound.', notice: 'Latency note.' });
    expect(out.lastError).toBe('PREPARE_INCOMPLETE: Not bound.');
    expect(out.logs).toContainEqual({ level: 'info', text: 'Latency note.' });
  });

  it('tolerates an answer with no fields at all', () => {
    expect(prepareAnswer(undefined).lastError).toBe('');
  });
});

describe('formatLastError', () => {
  it('joins code and message as "CODE: message"', () => {
    expect(formatLastError({ code: 'INVALID_PRESET', message: 'no such preset' })).toBe(
      'INVALID_PRESET: no such preset',
    );
  });

  it('carries the public-off-air refusal as the server worded it', () => {
    const message =
      'Not made public: nothing is on air and no broadcast is chosen. Choose one on Broadcasts, or go live first.';
    expect(formatLastError({ code: 'PUBLIC_NEEDS_NAMED_TARGET', message })).toBe(
      `PUBLIC_NEEDS_NAMED_TARGET: ${message}`,
    );
  });

  it('falls back to whichever half is present', () => {
    expect(formatLastError({ code: 'MISSING_TEMPLATE_VARS' })).toBe('MISSING_TEMPLATE_VARS');
    expect(formatLastError({ message: 'request failed: timeout' })).toBe('request failed: timeout');
  });

  it('trims whitespace and tolerates missing/blank/non-string fields', () => {
    expect(formatLastError({ code: '  BAD  ', message: '  broke  ' })).toBe('BAD: broke');
    expect(formatLastError({ code: '', message: '' })).toBe('unknown error');
    expect(formatLastError(undefined)).toBe('unknown error');
    expect(formatLastError({ code: 500, message: null })).toBe('unknown error');
  });
});

describe('nextApiEnabled', () => {
  it('enables when currently disabled', () => {
    expect(nextApiEnabled({ apiEnabled: false })).toBe(true);
  });

  it('disables when currently enabled', () => {
    expect(nextApiEnabled({ apiEnabled: true })).toBe(false);
  });

  it('treats unknown/missing state as enabled, so a toggle disables it', () => {
    expect(nextApiEnabled(undefined)).toBe(false);
    expect(nextApiEnabled({})).toBe(false);
  });
});

describe('undo_state', () => {
  const status = { privacyStatus: 'private' };
  const point = (/** @type {any} */ privacy) => ({ label: 'x', capturedAt: 't', privacy });
  it('says whether Undo would do anything, and names a privacy it would change', () => {
    expect(mapVariables({ status, undo: null }).undo_state).toBe('nothing');
    expect(mapVariables({ status, undo: point(null) }).undo_state).toBe('ready');
    expect(mapVariables({ status, undo: point('private') }).undo_state).toBe('ready');
    expect(mapVariables({ status, undo: point('public') }).undo_state).toBe('to public');
  });
});

// Caveat rules, 2026-12-15: after a press on another broadcast, Undo still reverts the target's
// earlier change. The key says "earlier"; undo_label names both, as the dashboard does.
describe('Undo after a press on another broadcast', () => {
  const status = { privacyStatus: 'private' };
  const point = (/** @type {any} */ privacy) => ({
    label: 'Friday',
    capturedAt: 't',
    privacy,
    targetTitle: 'Main hall',
    elsewhere: { id: 'y', title: 'Women' },
  });
  it('reads "earlier" on the key, and keeps naming a privacy it would change', () => {
    expect(mapVariables({ status, undo: point(null) }).undo_state).toBe('earlier');
    expect(mapVariables({ status, undo: point('public') }).undo_state).toBe('earlier, to public');
  });
  it('names the change it reverts and the press it cannot undo in undo_label', () => {
    expect(mapVariables({ status, undo: point(null) }).undo_label).toBe(
      'Reverts the earlier change on \u201cMain hall\u201d, back to \u201cFriday\u201d. The last press, on \u201cWomen\u201d, can\u2019t be undone here.',
    );
  });
  it('leaves out the title it goes back to when the earlier change kept the title', () => {
    const undo = { ...point(null), label: 'Main hall' };
    expect(mapVariables({ status, undo }).undo_label).toBe(
      'Reverts the earlier change on \u201cMain hall\u201d. The last press, on \u201cWomen\u201d, can\u2019t be undone here.',
    );
  });
  // QA of #124, note 6: a privacy-only earlier change keeps the title, so the label says what
  // Undo puts back instead: the privacy.
  it('says the privacy Undo puts back when the earlier change was a privacy change', () => {
    const undo = { ...point('unlisted'), label: 'Main hall' };
    expect(mapVariables({ status: { privacyStatus: 'public' }, undo }).undo_label).toBe(
      'Reverts the earlier change on \u201cMain hall\u201d (privacy back to unlisted). The last press, on \u201cWomen\u201d, can\u2019t be undone here.',
    );
  });
  it('leaves undo_label as the label when the last press was on the target', () => {
    expect(mapVariables({ status, undo: { label: 'Friday', capturedAt: 't', privacy: null, elsewhere: null } }).undo_label).toBe('Friday');
  });
  it('says in last_press that a press off the target cannot be undone', () => {
    expect(pressAnswer({ success: true, press: { action: 'updated', id: 'y', title: 'Women', url: 'u', offTarget: true } })).toBe(
      'Updated \u201cWomen\u201d (not the target, so Undo can\u2019t undo it)',
    );
    expect(
      pressAnswer({ success: true, press: { action: 'created', id: 'n', title: 'Women', url: 'https://youtu.be/n', offTarget: true } }),
    ).toBe('Created \u201cWomen\u201d (not the target, so Undo can\u2019t undo it) \u2014 https://youtu.be/n');
  });
});

describe('companionCanDraw', () => {
  it('is false for Arabic, which Companion draws as boxes, and ignores a pasted BOM', () => {
    expect(companionCanDraw('JUMUAH')).toBe(true);
    expect(companionCanDraw('\uFEFFJUMUAH')).toBe(true);
    expect(companionCanDraw('الجمعة')).toBe(false);
    expect(companionCanDraw('Hz. جامع')).toBe(false);
  });
});

describe('presetLabelStyle', () => {
  const presets = [{ id: 'p1', title: 'Friday Khutbah', slug: 'خطبة' }];

  it("draws the preset's label image", () => {
    expect(presetLabelStyle({ p1: 'iVBORw0KGgoAAAA=' }, 'p1', presets)).toEqual({ png64: 'iVBORw0KGgoAAAA=' });
  });

  it('shows the preset label as text when an older server sent no image, never the raw id', () => {
    expect(presetLabelStyle(undefined, 'p1', [{ id: 'p1', title: 'Friday Khutbah', slug: '' }])).toEqual({ text: 'Friday Khutbah' });
    expect(presetLabelStyle({}, 'p1', [{ id: 'p1', title: 'x', slug: 'JUM' }])).toEqual({ text: 'JUM' });
  });

  it('leaves the key alone rather than draw an Arabic label as boxes (review of #109)', () => {
    expect(presetLabelStyle({}, 'p1', presets)).toEqual({});
    expect(presetLabelStyle({}, 'p1', [{ id: 'p1', title: 'درس الفقه', slug: '' }])).toEqual({});
  });

  it('says the preset is gone once the list no longer has it (QA PRE-04), never the raw id', () => {
    expect(presetLabelStyle({}, 'deletedXYZ', presets)).toEqual(NO_PRESET_STYLE);
    expect(JSON.stringify(presetLabelStyle({}, 'deletedXYZ', presets))).not.toContain('deletedXYZ');
  });

  it('changes nothing while the list could not be read', () => {
    expect(presetLabelStyle({}, 'p1', null)).toEqual({});
  });
});

describe('presetMissingStyle (QA PRE-04: a deleted preset kept its label on the key)', () => {
  const presets = [{ id: 'p1', title: 'Friday Khutbah', slug: 'khutbah' }];

  it('overrides the key with a clear "no preset" style when its preset is not in the list', () => {
    expect(presetMissingStyle(presets, 'gone')).toEqual(NO_PRESET_STYLE);
    expect(NO_PRESET_STYLE.text).toMatch(/no preset/i);
  });

  it('leaves the key alone while its preset exists, or while the list could not be read', () => {
    expect(presetMissingStyle(presets, 'p1')).toEqual({});
    expect(presetMissingStyle(null, 'gone')).toEqual({});
  });

  it('is re-checked with the preset list', () => {
    expect(LIST_FEEDBACK_IDS).toContain('preset_missing');
  });

  it('leaves a key alone until a preset is chosen in it (review of #109)', () => {
    expect(presetMissingStyle(presets, '')).toEqual({});
    expect(presetMissingStyle(presets, /** @type {any} */ (undefined))).toEqual({});
    expect(presetLabelStyle({}, '', presets)).toEqual({});
  });
});

describe('goAfterReconnect (QA CMP-11: the GO key stayed ready through app restarts)', () => {
  it('puts go_state back to idle when the link to the app comes up and no press is running', () => {
    expect(goAfterReconnect(false)).toEqual(GO_IDLE);
    expect(GO_IDLE).toEqual({ go_state: '', go_message: '' });
  });

  it('leaves a press that is still running alone', () => {
    expect(goAfterReconnect(true)).toBeNull();
  });
});

describe('presetButtons', () => {
  it('builds one drag-drop button per middleware preset, keyed apply_<id>', () => {
    const defs = presetButtons([{ id: 'p1', title: 'Friday Khutbah', slug: 'khutbah' }]);
    expect(Object.keys(defs)).toEqual(['apply_p1']);
    const b = defs.apply_p1;
    expect(b.type).toBe('button');
    expect(b.category).toBe('Apply preset');
    expect(b.name).toBe('Friday Khutbah');
  });

  it('labels the button with the slug, wires the apply action and the active-preset highlight', () => {
    const b = presetButtons([{ id: 'p1', title: 'Friday Khutbah', slug: 'khutbah' }]).apply_p1;
    expect(b.style.text).toBe('khutbah');
    expect(b.steps[0].down[0]).toMatchObject({ actionId: 'apply_preset', options: { presetId: 'p1' } });
    expect(b.feedbacks[0]).toMatchObject({ feedbackId: 'active_preset', options: { presetId: 'p1' } });
  });

  it('ends every key with the preset-missing feedback, so a deleted preset shows over its old label', () => {
    for (const p of [{ id: 'p1', slug: 'khutbah' }, { id: 'p2', slug: 'خطبة' }]) {
      const b = presetButtons([p])[`apply_${p.id}`];
      expect(b.feedbacks.at(-1)).toEqual({ feedbackId: 'preset_missing', options: { presetId: p.id } });
    }
  });

  it('labels a key with its slug, else its title, else its id', () => {
    expect(presetButtons([{ id: 'V1StGXR8_Z', title: 'Friday Khutbah', slug: '  ' }]).apply_V1StGXR8_Z.style.text).toBe(
      'Friday Khutbah',
    );
    expect(presetButtons([{ id: 'p2' }]).apply_p2.style.text).toBe('p2');
  });

  it("draws a label Companion can't (Arabic) as the preset's image, never as text or its id", () => {
    // Preset ids are random (nanoid), so an id is no label for an operator
    for (const p of [
      { id: 'V1StGXR8_Z', title: 'درس الفقه', slug: '' },
      { id: 'kX9_aQ2LmZ', title: 'Fiqh', slug: 'الصيام' },
    ]) {
      const b = presetButtons([p])[`apply_${p.id}`];
      expect(b.style.text).toBe('');
      expect(b.feedbacks[0]).toEqual({ feedbackId: 'preset_label_image', options: { presetId: p.id } });
    }
    const latin = presetButtons([{ id: 'p3', slug: 'JUMUAH 2' }]).apply_p3;
    expect(latin.style.text).toBe('JUMUAH 2');
    expect(latin.feedbacks.map((/** @type {any} */ f) => f.feedbackId)).not.toContain('preset_label_image');
  });

  it('returns an empty map for no presets', () => {
    expect(presetButtons()).toEqual({});
    expect(presetButtons([])).toEqual({});
  });
});

describe('categoryChoices / streamChoices', () => {
  it('prefixes an "inherit default" entry', () => {
    const cats = categoryChoices([{ id: 'c1', title: 'Sports' }]);
    expect(cats[0]).toEqual({ id: '', label: '— inherit default —' });
    expect(cats[1]).toEqual({ id: 'c1', label: 'Sports' });

    const streams = streamChoices([{ id: 's1', title: 'Main', streamName: 'main' }]);
    expect(streams[0]).toEqual({ id: '', label: '— inherit default —' });
    expect(streams[1]).toEqual({ id: 's1', label: 'Main' });
  });
});

// --- Device token (issue 048 / PRD-15 §4) -----------------------------------
// The hosted server reads `Authorization: Bearer <token>` through one seam for both the HTTP
// requests and the WebSocket upgrade, so these helpers are the module's whole credential path.

describe('bearerHeaders', () => {
  it('builds an Authorization header from a token', () => {
    expect(bearerHeaders('ytm_abc123')).toEqual({ Authorization: 'Bearer ytm_abc123' });
  });

  it('trims surrounding whitespace — a token is copied once and pasted, often with a stray space', () => {
    expect(bearerHeaders('  ytm_abc123\n')).toEqual({ Authorization: 'Bearer ytm_abc123' });
  });

  // An empty field is the normal state on a LAN install and during the server's grace window:
  // sending `Bearer ` would be a *presented and rejected* credential, which the server refuses
  // whatever grace mode says. Sending nothing is what grace mode admits.
  it('sends no header at all when the token is empty, blank or missing', () => {
    for (const value of ['', '   ', undefined, null, 42, {}]) {
      expect(bearerHeaders(/** @type {any} */ (value))).toEqual({});
    }
  });
});

describe('apiHeaders', () => {
  it('always carries the JSON content type', () => {
    expect(apiHeaders('')).toEqual({ 'Content-Type': 'application/json' });
  });

  it('adds the bearer credential when a token is configured', () => {
    expect(apiHeaders('ytm_abc123')).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer ytm_abc123',
    });
  });
});

describe('authErrorMessage', () => {
  // Grace mode covers the action bus and the socket, never the `/api/dashboard/*` list routes, so a
  // blank token on a seeded server is a refusal the operator has to be told about.
  it('names a missing token when the field is blank', () => {
    for (const value of ['', '   ', undefined]) {
      expect(authErrorMessage(401, /** @type {any} */ (value))).toMatch(/Device token required/);
    }
  });

  it('names a rejected token when one was configured', () => {
    expect(authErrorMessage(401, 'ytm_abc123')).toMatch(/Device token rejected/);
    expect(authErrorMessage(403, 'ytm_abc123')).toMatch(/HTTP 403/);
  });

  it('stays out of the way of every other failure — those are not credential problems', () => {
    for (const status of [200, 400, 404, 429, 500, 503]) {
      expect(authErrorMessage(status, 'ytm_abc123')).toBeUndefined();
    }
  });
});

describe('wsHandshakeOptions', () => {
  it('passes the credential as a handshake header', () => {
    expect(wsHandshakeOptions('ytm_abc123')).toEqual({
      handshakeTimeout: WS_HANDSHAKE_TIMEOUT_MS,
      headers: { Authorization: 'Bearer ytm_abc123' },
    });
  });

  // An empty `headers` object would be a lie about what the handshake carries.
  it('passes no headers when there is no token', () => {
    expect(wsHandshakeOptions('')).toEqual({ handshakeTimeout: WS_HANDSHAKE_TIMEOUT_MS });
    expect(wsHandshakeOptions(undefined)).toEqual({ handshakeTimeout: WS_HANDSHAKE_TIMEOUT_MS });
  });

  // A server that accepts the TCP connection and never answers the upgrade (a frozen process, a
  // stalled proxy) would otherwise hold the module on "connecting" for good, with no retry.
  it('gives up on a handshake that is never answered, well inside the watchdog', () => {
    expect(WS_HANDSHAKE_TIMEOUT_MS).toBeGreaterThan(0);
    expect(WS_HANDSHAKE_TIMEOUT_MS).toBeLessThan(WATCHDOG_TIMEOUT_MS);
  });
});

// --- The no-frame watchdog (tester report 4) ----------------------------------
// The server sends a state frame at least every 25 s. A socket that stays open with nothing on it
// is a server that stopped (frozen, or an old process left behind) — the module must not go on
// reading "connected" while every variable is frozen.

describe('frameOverdue', () => {
  it('is false while frames keep coming', () => {
    expect(frameOverdue(1_000, 1_000 + 25_000)).toBe(false);
    expect(frameOverdue(1_000, 1_000 + WATCHDOG_TIMEOUT_MS - 1)).toBe(false);
  });

  it('is true once nothing has arrived for the timeout', () => {
    expect(frameOverdue(1_000, 1_000 + WATCHDOG_TIMEOUT_MS)).toBe(true);
    expect(frameOverdue(1_000, 1_000 + 5 * WATCHDOG_TIMEOUT_MS)).toBe(true);
  });

  it('allows two missed server frames before giving up', () => {
    // The server forces a frame every 25 s; one late frame is not an outage.
    expect(WATCHDOG_TIMEOUT_MS).toBeGreaterThan(2 * 25_000);
  });

  it('takes its own timeout', () => {
    expect(frameOverdue(0, 10, 10)).toBe(true);
    expect(frameOverdue(0, 9, 10)).toBe(false);
  });

  // A frame never seen has no age: overdue only once a socket came up and went quiet.
  it('is false when no frame time is known', () => {
    expect(frameOverdue(undefined, 1e12)).toBe(false);
  });
});

describe('health while the link is down (tester report 4)', () => {
  const frame = { health: 'ok', healthMessage: 'All good' };

  it('reads the frame while connected', () => {
    const vars = mapVariables(frame, [], 'connected');
    expect(vars.health).toBe('ok');
    expect(vars.health_message).toBe('All good');
  });

  // The last frame said ok, but it is as old as the outage: a key bound to health must not keep
  // reading green over a server nobody can hear.
  it('reads unknown, not the last frame, while the link is down', () => {
    for (const link of ['connecting', 'disconnected']) {
      const vars = mapVariables(frame, [], link);
      expect(vars.health).toBe(LINK_DOWN_HEALTH.health);
      expect(vars.health_message).toBe(LINK_DOWN_HEALTH.health_message);
    }
    expect(LINK_DOWN_HEALTH.health).toBe('unknown');
  });

  it('reads the frame when no link is given, as before', () => {
    expect(mapVariables(frame).health).toBe('ok');
  });
});

// --- Server link state (issue 048 / PRD-15 §4) ------------------------------
// Hosted, losing the socket no longer means "the laptop is off" — it means the internet blinked
// while the stream carries on fine. The key must say so, distinctly from "connected but idle".

describe('linkVariables', () => {
  it('reports a connected link', () => {
    expect(linkVariables('connected')).toEqual({ link: 'connected', link_up: true });
  });

  it('reports connecting and disconnected as link-down', () => {
    expect(linkVariables('connecting')).toEqual({ link: 'connecting', link_up: false });
    expect(linkVariables('disconnected')).toEqual({ link: 'disconnected', link_up: false });
  });

  // A key must never read as "fine" because the module forgot to say otherwise.
  it('treats an unknown or missing state as down', () => {
    expect(linkVariables(undefined)).toEqual({ link: 'disconnected', link_up: false });
    expect(linkVariables('nonsense')).toEqual({ link: 'disconnected', link_up: false });
  });
});

describe('isLinkDown', () => {
  it('is false only while connected', () => {
    expect(isLinkDown('connected')).toBe(false);
    expect(isLinkDown('connecting')).toBe(true);
    expect(isLinkDown('disconnected')).toBe(true);
    expect(isLinkDown(undefined)).toBe(true);
  });
});

describe('COMPANION_COLORS.linkDown', () => {
  // It has to be legible as "not the same thing" next to every other state the deck can show —
  // tally red means on air, amber means the kill switch, slate means health `offline`.
  it('is distinct from every other colour in the palette', () => {
    const others = Object.entries(COMPANION_COLORS).filter(([name]) => name !== 'linkDown');
    for (const [, value] of others) expect(value).not.toBe(COMPANION_COLORS.linkDown);
    expect(COMPANION_COLORS.linkDown).not.toBe(healthColor('offline'));
    expect(COMPANION_COLORS.linkDown).not.toBe(healthColor('auth_error'));
  });
});

describe('ingestionVariables (issue 059)', () => {
  it('carries the server-resolved state and copy, so the module never classifies twice', () => {
    expect(
      ingestionVariables({
        ingestion: {
          state: 'problems',
          label: 'Arriving with problems',
          streamTitle: 'OBS key',
          checkedAt: '2026-09-02T18:00:00.000Z',
        },
      }),
    ).toEqual({
      ingestion_state: 'problems',
      ingestion_label: 'Arriving with problems',
      ingestion_key: 'OBS key',
      ingestion_checked_at: '2026-09-02T18:00:00.000Z',
    })
  })

  it('blanks every field when nothing has been read, rather than showing a stale key name', () => {
    expect(ingestionVariables({ ingestion: null })).toEqual({
      ingestion_state: '',
      ingestion_label: '',
      ingestion_key: '',
      ingestion_checked_at: '',
    })
  })

  it('survives a state frame from a server too old to send the field at all', () => {
    expect(ingestionVariables({}).ingestion_state).toBe('')
    expect(ingestionVariables(undefined).ingestion_state).toBe('')
  })
})

describe('mapVariables ingestion fields', () => {
  it('folds the ingestion readout in, so one state frame drives the key', () => {
    const vars = mapVariables({
      status: {},
      ingestion: { state: 'receiving', label: 'Receiving video', streamTitle: 'OBS key' },
    })
    expect(vars.ingestion_state).toBe('receiving')
    expect(vars.ingestion_label).toBe('Receiving video')
  })
})

describe('preparedVariables (issue 063)', () => {
  it('maps the prepared readout onto variables the key can print', () => {
    const vars = preparedVariables({
      prepared: {
        state: 'prepared',
        label: 'Prepared and bound',
        id: 'b1',
        title: 'Friday night',
        watchUrl: 'https://www.youtube.com/watch?v=b1',
        scheduledStartTime: '2026-09-03T19:00:00.000Z',
        streamId: 'stream-9',
      },
    });
    expect(vars).toEqual({
      prepared_state: 'prepared',
      prepared_label: 'Prepared and bound',
      prepared_id: 'b1',
      prepared_title: 'Friday night',
      prepared_url: 'https://www.youtube.com/watch?v=b1',
      prepared_start: '2026-09-03T19:00:00.000Z',
    });
  });

  // An old server that pushes no readout, or an early frame before the first push: the key must
  // read blank rather than "prepared".
  it('blanks every field when the frame carries no readout', () => {
    const vars = preparedVariables({});
    expect(vars.prepared_state).toBe('');
    expect(vars.prepared_url).toBe('');
    expect(vars.prepared_label).toBe('');
  });

  it('rides along on mapVariables, like the ingestion readout does', () => {
    const vars = mapVariables({ prepared: { state: 'none', label: 'Nothing prepared' } });
    expect(vars.prepared_state).toBe('none');
    expect(vars.prepared_label).toBe('Nothing prepared');
  });
});

describe('resolveScheduledStart (issue 063)', () => {
  // Deliberately mid-evening, so "19:00" is still ahead and "17:00" is behind.
  const NOW = Date.parse('2026-09-03T18:00:00.000Z');

  it('reads a clock time as tonight, in the time zone of the machine running Companion', () => {
    const at = new Date(NOW);
    const wanted = new Date(at);
    wanted.setHours(23, 30, 0, 0);
    const { iso, error } = resolveScheduledStart('23:30', NOW);
    expect(error).toBeUndefined();
    expect(iso).toBe(wanted.toISOString());
  });

  // The show is at 19:30 every week; the operator presses at 19:33 because they forgot. Rolling
  // that to tomorrow would schedule the broadcast for a day nobody asked for.
  it('keeps a clock time that has only just passed on today', () => {
    const at = new Date(NOW);
    at.setHours(at.getHours(), at.getMinutes() - 10, 0, 0);
    const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
    const { iso } = resolveScheduledStart(hhmm, NOW);
    expect(Date.parse(iso)).toBeLessThan(NOW);
    expect(NOW - Date.parse(iso)).toBeLessThan(60 * 60 * 1000);
  });

  it('rolls a clock time long past to tomorrow', () => {
    const at = new Date(NOW);
    at.setHours(at.getHours() - 5, 0, 0, 0);
    const hhmm = `${String(at.getHours()).padStart(2, '0')}:00`;
    const { iso } = resolveScheduledStart(hhmm, NOW);
    expect(Date.parse(iso) - NOW).toBeGreaterThan(0);
    expect(Date.parse(iso) - NOW).toBeLessThan(24 * 60 * 60 * 1000);
  });

  it('takes a relative offset in minutes or hours', () => {
    expect(Date.parse(resolveScheduledStart('+30', NOW).iso)).toBe(NOW + 30 * 60_000);
    expect(Date.parse(resolveScheduledStart('+30m', NOW).iso)).toBe(NOW + 30 * 60_000);
    expect(Date.parse(resolveScheduledStart('+2h', NOW).iso)).toBe(NOW + 2 * 60 * 60_000);
  });

  it('takes "now" for a broadcast that starts as soon as the encoder does', () => {
    expect(Date.parse(resolveScheduledStart('now', NOW).iso)).toBe(NOW);
    expect(Date.parse(resolveScheduledStart('  NOW  ', NOW).iso)).toBe(NOW);
  });

  it('takes a full ISO timestamp unchanged', () => {
    expect(resolveScheduledStart('2026-12-24T21:00:00.000Z', NOW).iso).toBe('2026-12-24T21:00:00.000Z');
  });

  // A key press cannot ask a follow-up question, so the refusal has to name the forms that work.
  it('refuses a blank or unreadable time, and says what it accepts', () => {
    expect(resolveScheduledStart('', NOW).error).toMatch(/start time/i);
    expect(resolveScheduledStart('   ', NOW).error).toMatch(/start time/i);
    const bad = resolveScheduledStart('half seven', NOW);
    expect(bad.iso).toBeUndefined();
    expect(bad.error).toMatch(/19:30/);
  });

  it('refuses an out-of-range clock time rather than wrapping it', () => {
    expect(resolveScheduledStart('25:00', NOW).error).toBeTruthy();
    expect(resolveScheduledStart('19:75', NOW).error).toBeTruthy();
  });

  // `Date.parse('1930')` is a valid date — the first of January, 1930 — so the dropped colon in
  // `19:30` would sail through as a real start time and put a broadcast on the channel most of a
  // century ago. Bare digits are refused so the typo comes back as a message instead.
  it('refuses bare digits rather than reading them as a year', () => {
    for (const typo of ['1930', '730', '2026']) {
      const { iso, error } = resolveScheduledStart(typo, NOW);
      expect(iso).toBeUndefined();
      expect(error).toMatch(/19:30/);
    }
  });
});

describe('prepareBody (issue 063)', () => {
  const NOW = Date.parse('2026-09-03T18:00:00.000Z');

  it('sends the preset, its vars and the resolved start', () => {
    const { body, error } = prepareBody(
      { presetId: 'friday', vars: { name: 'Anwar' }, start: '2026-09-03T19:00:00.000Z' },
      NOW,
    );
    expect(error).toBeUndefined();
    expect(body).toEqual({
      presetId: 'friday',
      vars: { name: 'Anwar' },
      scheduledStartTime: '2026-09-03T19:00:00.000Z',
    });
  });

  // Every optional field is omitted rather than sent empty: the server's own fallback chain is
  // preset → app default, and a blank string would win over both and create an untitled broadcast.
  it('omits the fields the operator left alone', () => {
    const { body } = prepareBody(
      { presetId: 'friday', title: '', description: '  ', privacyStatus: '', category: '', streamId: '', start: 'now' },
      NOW,
    );
    expect(Object.keys(body).sort()).toEqual(['presetId', 'scheduledStartTime']);
  });

  it('carries the overrides that were filled in', () => {
    const { body } = prepareBody(
      {
        presetId: '',
        title: 'Ad-hoc evening',
        description: 'Doors at 7',
        privacyStatus: 'public',
        category: '24',
        streamId: 'stream-9',
        start: 'now',
      },
      NOW,
    );
    expect(body.title).toBe('Ad-hoc evening');
    expect(body.description).toBe('Doors at 7');
    expect(body.privacyStatus).toBe('public');
    expect(body.category).toBe('24');
    expect(body.streamId).toBe('stream-9');
    expect(body.presetId).toBeUndefined();
  });

  it('refuses a press with neither a preset nor a title, before it costs a write', () => {
    const { body, error } = prepareBody({ presetId: '', title: '', start: 'now' }, NOW);
    expect(body).toBeUndefined();
    expect(error).toMatch(/preset|title/i);
  });

  it('passes the start-time refusal straight through', () => {
    const { error } = prepareBody({ presetId: 'friday', start: 'half seven' }, NOW);
    expect(error).toMatch(/19:30/);
  });

  it('ignores unreadable vars JSON rather than dropping the press', () => {
    const { body, warning } = prepareBody({ presetId: 'friday', vars: 'not json', start: 'now' }, NOW);
    expect(body.presetId).toBe('friday');
    expect(body.vars).toBeUndefined();
    expect(warning).toMatch(/vars/i);
  });

  it('parses vars given as a JSON string, the way a key option carries them', () => {
    const { body } = prepareBody({ presetId: 'friday', vars: '{"name":"Anwar"}', start: 'now' }, NOW);
    expect(body.vars).toEqual({ name: 'Anwar' });
  });
});

describe('targetVariables', () => {
  it('takes the resolved state and title from the frame as-is', () => {
    const vars = targetVariables({
      target: { state: 'guessed', label: 'The app’s best guess', title: 'Tonight' },
    });
    expect(vars).toEqual({ target_state: 'guessed', target_title: 'Tonight', target_label: 'The app’s best guess' });
  });

  it('is blank when the frame carries no target readout', () => {
    expect(targetVariables(undefined)).toEqual({ target_state: '', target_title: '', target_label: '' });
  });

  it('rides mapVariables, for each of the four states', () => {
    for (const state of ['live', 'pinned', 'guessed', 'none']) {
      expect(mapVariables({ target: { state, title: null } }).target_state).toBe(state);
    }
  });
});

describe('offAirRefusal', () => {
  const onAir = { status: { isLive: true }, target: { state: 'live', title: 'On air now' } };
  const idle = { status: { isLive: false }, target: { state: 'guessed', title: 'Tonight' } };

  it('lets every press through when the option is off', () => {
    expect(offAirRefusal({}, idle, 'connected')).toBeUndefined();
    expect(offAirRefusal({ onAirOnly: false }, idle, 'connected')).toBeUndefined();
    expect(offAirRefusal({ onAirOnly: false }, onAir, 'disconnected')).toBeUndefined();
  });

  it('lets a press through while on air', () => {
    expect(offAirRefusal({ onAirOnly: true }, onAir, 'connected')).toBeUndefined();
  });

  it('refuses off air, naming the broadcast the write would have guessed', () => {
    const message = offAirRefusal({ onAirOnly: true }, idle, 'connected');
    expect(message).toContain('Tonight');
    expect(message).toMatch(/on air/i);
  });

  it('refuses off air when there is nothing to edit at all', () => {
    const message = offAirRefusal(
      { onAirOnly: true },
      { status: { isLive: false }, target: { state: 'none' } },
      'connected',
    );
    expect(message).toMatch(/nothing/i);
  });

  // A pinned target is the operator's own choice, not one "the app chose for you", and settling the
  // target on the dashboard is not what is missing: the broadcast is simply not live yet.
  it('names a pinned target as the one pinned, not as one the app chose', () => {
    const message = offAirRefusal(
      { onAirOnly: true },
      { status: { isLive: false }, target: { state: 'pinned', title: 'Friday khutbah' } },
      'connected',
    );
    expect(message).toContain('Friday khutbah');
    expect(message).toMatch(/pinned/i);
    expect(message).not.toMatch(/chose for you/);
    expect(message).not.toMatch(/Settle the target/);
    expect(message).toMatch(/not live yet|not on air yet/i);
  });

  it('says the target is not known yet, rather than that the app will pick one', () => {
    const message = offAirRefusal(
      { onAirOnly: true },
      { status: { isLive: false }, target: { state: 'unknown', title: null } },
      'connected',
    );
    expect(message).toMatch(/not read the channel yet|not known yet/i);
    expect(message).not.toMatch(/whichever broadcast the app picks/);
  });

  it('keeps naming a guessed target as one the app chose', () => {
    const message = offAirRefusal({ onAirOnly: true }, idle, 'connected');
    expect(message).toMatch(/chose for you/);
    expect(message).toMatch(/Settle the target/);
  });

  it('refuses when no state has arrived — an unknown target is not "on air"', () => {
    expect(offAirRefusal({ onAirOnly: true }, undefined, 'connected')).toBeTruthy();
  });

  it('refuses on a stale on-air frame once the link is down', () => {
    // The last frame is kept when the socket drops, so isLive still reads true for a show that
    // may have ended; a strict key must not press on it.
    for (const link of ['disconnected', 'connecting', undefined]) {
      const message = offAirRefusal({ onAirOnly: true }, onAir, link);
      expect(message).toMatch(/link/i);
    }
  });
});

// PRD-18: "will anything air?" on a key, and the Studio leftovers on the encoder's key.
describe('airVariables (PRD-18)', () => {
  const studio = { id: 'aEFaAs2qXvM', title: 'صلاة العشاء', privacyStatus: 'public', autoStart: true };

  it('carries the state, its words, the broadcast and the leftovers from the frame as-is', () => {
    const vars = airVariables({
      air: { state: 'contested', label: 'Two could air', title: null, id: null, leftovers: [studio] },
    });
    expect(vars).toEqual({
      air_state: 'contested',
      air_label: 'Two could air',
      air_title: '',
      studio_leftovers: 1,
      studio_leftover_title: 'صلاة العشاء',
    });
  });

  it('says "Not known", with no leftovers, before the server has said anything', () => {
    // An empty label left the AIR key with a blank value line (the API off, or no read yet)
    expect(airVariables(undefined)).toEqual({
      air_state: '',
      air_label: 'Not known',
      air_title: '',
      studio_leftovers: 0,
      studio_leftover_title: '',
    });
  });

  it('counts unread leftovers (null, while on air) as none', () => {
    expect(airVariables({ air: { state: 'on-air', label: 'On air', title: 'Tonight', leftovers: null } }).studio_leftovers).toBe(0);
  });

  it('rides mapVariables', () => {
    expect(mapVariables({ air: { state: 'nothing', label: 'Nothing will air', leftovers: [] } }).air_state).toBe('nothing');
  });
});

describe('nothingWillAir / hasStudioLeftover (PRD-18)', () => {
  it('lights the red key only on an explicit "nothing", never on an unknown', () => {
    // Unknown is not nothing: a key that turns red whenever the app has not read the channel yet
    // teaches the operator to ignore it.
    expect(nothingWillAir({ air: { state: 'nothing' } })).toBe(true);
    for (const state of ['unknown', 'will-air', 'on-air', 'contested']) {
      expect(nothingWillAir({ air: { state } })).toBe(false);
    }
    expect(nothingWillAir(undefined)).toBe(false);
  });

  it('flags a leftover whenever one is on the key', () => {
    expect(hasStudioLeftover({ air: { leftovers: [{ id: 'x', title: 'x' }] } })).toBe(true);
    expect(hasStudioLeftover({ air: { leftovers: [] } })).toBe(false);
    expect(hasStudioLeftover({ air: { leftovers: null } })).toBe(false);
  });
});

describe('goVariables (PRD-18)', () => {
  it('is ready only when the server says ready', () => {
    expect(goVariables(200, { go: { state: 'ready', message: 'Going live on “Tonight”.' } })).toEqual({
      go_state: 'ready',
      go_message: 'Going live on “Tonight”.',
    });
  });

  it('carries a refusal and a failure through, so OBS is not started', () => {
    expect(goVariables(409, { go: { state: 'refused', message: 'Not going live: public.' } }).go_state).toBe('refused');
    expect(goVariables(502, { go: { state: 'failed', message: 'Not going live: bind.' } }).go_state).toBe('failed');
  });

  it('calls an answer without a go readout failed, even a 200 — never ready by default', () => {
    // An older server, a proxy page, anything unexpected: the next step is starting OBS, so the
    // only safe reading of "I do not know" is "do not".
    expect(goVariables(200, {}).go_state).toBe('failed');
    expect(goVariables(401, { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue' } })).toEqual({
      go_state: 'failed',
      go_message: 'Sign in to continue',
    });
    expect(goVariables(200, { go: { state: 'maybe' } }).go_state).toBe('failed');
  });

  it('starts every press at working, so a stale ready can never carry over', () => {
    expect(GO_WORKING.go_state).toBe('working');
  });
});

describe('untilRead: wait until Companion holds a value the module set', () => {
  /** A clock that only moves when the helper sleeps, so the timeout is exact and the test instant. */
  function fakeClock() {
    let t = 0;
    return { now: () => t, sleep: async (/** @type {number} */ ms) => void (t += ms) };
  }

  it('answers true at once when the value is already there', async () => {
    const clock = fakeClock();
    let reads = 0;
    const read = async () => (reads++, 'refused');
    expect(await untilRead(read, 'refused', { timeoutMs: 1000, intervalMs: 10, ...clock })).toBe(true);
    expect(reads).toBe(1);
  });

  it('keeps reading until the host has it (Companion 5.1.4 commits a module value up to 20 ms late)', async () => {
    const clock = fakeClock();
    const read = async () => (clock.now() >= 20 ? 'refused' : 'ready');
    expect(await untilRead(read, 'refused', { timeoutMs: 1000, intervalMs: 5, ...clock })).toBe(true);
    expect(clock.now()).toBe(20);
  });

  it('gives up, answering false, when the host never shows it', async () => {
    const clock = fakeClock();
    const read = async () => 'ready';
    expect(await untilRead(read, 'working', { timeoutMs: 100, intervalMs: 10, ...clock })).toBe(false);
    expect(clock.now()).toBeGreaterThanOrEqual(100);
  });

  it('treats a read that fails like one that has not caught up yet', async () => {
    const clock = fakeClock();
    const read = async () => {
      if (clock.now() < 10) throw new Error('IPC busy');
      return 'working';
    };
    expect(await untilRead(read, 'working', { timeoutMs: 100, intervalMs: 10, ...clock })).toBe(true);
  });

  it('never runs past its deadline on a read that stalls (review of #108)', async () => {
    const read = () => new Promise(() => {});
    const started = Date.now();
    expect(await untilRead(read, 'working', { timeoutMs: 60, intervalMs: 5 })).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('stops, answering false, once told to (another answer replaced the one it waits for)', async () => {
    const clock = fakeClock();
    let reads = 0;
    const read = async () => (reads++, 'ready');
    const stop = () => reads >= 2;
    expect(await untilRead(read, 'working', { timeoutMs: 1000, intervalMs: 10, stop, ...clock })).toBe(false);
    expect(reads).toBe(2);
  });
});

describe('goBody (PRD-18)', () => {
  const NOW = Date.parse('2026-12-06T19:00:00Z');

  it('needs neither preset nor title: an existing prepared broadcast is reused without one', () => {
    const { body, error } = goBody({ start: 'now' }, NOW);
    expect(error).toBeUndefined();
    expect(body).toEqual({});
  });

  it('builds the same body as prepare when a preset is chosen', () => {
    const { body } = goBody({ presetId: 'friday', start: 'now', privacyStatus: 'unlisted' }, NOW);
    expect(body).toMatchObject({ presetId: 'friday', privacyStatus: 'unlisted' });
  });

  it('sends no start time for "now", so the app uses its own now and a double press is one press', () => {
    // Resolved here, "now" differs by milliseconds between two presses, and the app could not
    // tell a double press from two different requests.
    for (const start of ['now', ' NOW ']) {
      expect(goBody({ presetId: 'friday', start }, NOW).body).not.toHaveProperty('scheduledStartTime');
      expect(goBody({ start }, NOW).body).not.toHaveProperty('scheduledStartTime');
    }
  });

  it('keeps an explicit start time, which is part of what the press asks for', () => {
    expect(goBody({ presetId: 'friday', start: '+45m' }, NOW).body?.scheduledStartTime).toBe(
      new Date(NOW + 45 * 60_000).toISOString(),
    );
  });

  it('refuses an unreadable start time before anything is sent', () => {
    expect(goBody({ start: 'whenever' }, NOW).error).toBeTruthy();
  });
});

describe('plainVariables (PRD-18 review)', () => {
  it('strips the bidi isolates the server wraps titles in, which a key would draw as boxes', () => {
    const vars = plainVariables({
      go_message: 'Going live on “⁨صلاة العشاء⁩”, prepared earlier.',
      last_error: 'GO_REFUSED: “⁨Last week⁩” is public',
    });
    expect(vars).toEqual({
      go_message: 'Going live on “صلاة العشاء”, prepared earlier.',
      last_error: 'GO_REFUSED: “Last week” is public',
    });
  });

  it('strips every isolate (LRI, RLI, FSI, PDI) from the server-worded messages', () => {
    for (const key of ['go_message', 'last_error', 'health_message', 'target_conflict_message']) {
      expect(plainVariables({ [key]: '⁦a⁩ ⁧b⁩ ⁨c⁩' })[key]).toBe('a b c');
    }
  });

  it('leaves titles and every other variable exactly as they came: an operator may type an isolate on purpose', () => {
    const titles = {
      live_title: '⁧صلاة العشاء⁩ — Friday',
      prepared_title: '⁨Eid⁩',
      air_title: '⁦x⁩',
      studio_leftover_title: '⁨Last week⁩',
      target_title: '⁧t⁩',
      active_preset_title: '⁨p⁩',
    };
    expect(plainVariables(titles)).toEqual(titles);
    expect(plainVariables({ n: 3, b: true, s: 'plain', u: undefined })).toEqual({ n: 3, b: true, s: 'plain', u: undefined });
  });
});

describe('Privacy: set — what a newly added action starts on', () => {
  it('starts on private, never public', () => {
    // A key added and pressed before anyone looked at its options must not make a show public.
    expect(PRIVACY_SET_DEFAULT).toBe('private');
  });
});

describe('Update: which key the broadcast ends up on', () => {
  const streams = [{ id: 's1', title: 'OBS Laptop' }];

  it('offers keeping the current key first, then the Settings default said plainly, then each key', () => {
    const choices = updateStreamChoices(streams);
    expect(choices[0]).toEqual({ id: KEEP_CURRENT_KEY, label: expect.stringMatching(/keep/i) });
    // The choice existing buttons hold: '' still means the default key, and its label says it moves.
    expect(choices[1].id).toBe('');
    expect(choices[1].label).toMatch(/default key from settings/i);
    expect(choices[1].label).toMatch(/move|re-?bind/i);
    expect(choices.slice(2)).toEqual([{ id: 's1', label: 'OBS Laptop' }]);
  });

  it('keeps the current key with keepStream, which the server honours', () => {
    expect(updateStreamFields(KEEP_CURRENT_KEY)).toEqual({ keepStream: true });
  });

  it('sends nothing for the default choice, so a button saved before this keeps binding the default key', () => {
    expect(updateStreamFields('')).toEqual({});
    expect(updateStreamFields(undefined)).toEqual({});
  });

  it('sends a chosen key as streamBoundId', () => {
    expect(updateStreamFields('s1')).toEqual({ streamBoundId: 's1' });
  });
});

describe('actionRejection — a press the server refused is a failed action', () => {
  it('is the last_error text when the body says success:false', () => {
    expect(actionRejection({ success: false, error: { code: 'MISSING_TEMPLATE_VARS', message: 'needs lessonNum' } })).toBe(
      'MISSING_TEMPLATE_VARS: needs lessonNum',
    );
  });

  it('is null for a success, or a body that is not the action envelope', () => {
    expect(actionRejection({ success: true })).toBeNull();
    expect(actionRejection({})).toBeNull();
    expect(actionRejection(null)).toBeNull();
  });
});

describe('lastErrorAfter — what last_error reads once an answer is in', () => {
  it('is the refusal for a refused press', () => {
    expect(lastErrorAfter({ success: false, error: { code: 'X', message: 'no' } })).toBe('X: no');
  });
  it('is the warning for a press that landed with one', () => {
    expect(lastErrorAfter({ success: true, warning: '  The description was kept.  ' })).toBe('The description was kept.');
  });
  it('is blank for a press that landed cleanly, so an old failure stops showing', () => {
    expect(lastErrorAfter({ success: true })).toBe('');
    expect(lastErrorAfter({ success: true, warning: '' })).toBe('');
  });
});

describe('presetsChanged — when the preset dropdowns need reading again', () => {
  it('is true only when a known version moves', () => {
    expect(presetsChanged({ presetsVersion: 'a' }, { presetsVersion: 'b' })).toBe(true);
    expect(presetsChanged({ presetsVersion: 'a' }, { presetsVersion: 'a' })).toBe(false);
  });
  it('is false for the first frame, which follows a list read anyway, and for an app that sends none', () => {
    expect(presetsChanged({}, { presetsVersion: 'a' })).toBe(false);
    expect(presetsChanged(undefined, { presetsVersion: 'a' })).toBe(false);
    expect(presetsChanged({ presetsVersion: 'a' }, {})).toBe(false);
  });
});

describe('presetChoicesOrNone — a preset dropdown that starts on none', () => {
  it('leads with a blank choice that asks for a preset, then the presets', () => {
    const choices = presetChoicesOrNone([{ id: 'p1', title: 'Jumu\u2019ah', slug: 'JUM' }]);
    expect(choices[0]).toEqual({ id: '', label: expect.stringMatching(/choose a preset/i) });
    expect(choices.slice(1)).toEqual([{ id: 'p1', label: 'JUM \u00b7 Jumu\u2019ah' }]);
  });
  it('says what to do when pressed unconfigured', () => {
    expect(NO_PRESET_CHOSEN).toMatch(/choose a preset/i);
  });
});

describe('answerRejection — the failure an HTTP answer carries', () => {
  const ok = { ok: true, status: 200, path: '/api/action/undo' };
  it('is the body\'s refusal, whatever the status', () => {
    expect(answerRejection({ success: false, error: { code: 'X', message: 'no' } }, ok)).toBe('X: no');
    expect(answerRejection({ error: { code: 'INVALID_REQUEST', message: 'bad' } }, { ...ok, ok: false, status: 400 })).toBe('INVALID_REQUEST: bad');
  });
  it('is the HTTP status when an error answer says nothing (a proxy 502, a 404)', () => {
    expect(answerRejection({}, { ...ok, ok: false, status: 502 })).toBe('/api/action/undo failed: HTTP 502');
    expect(answerRejection(undefined, { ...ok, ok: false, status: 404 })).toBe('/api/action/undo failed: HTTP 404');
  });
  it('is the HTTP status when the error is not an object it can read (a bare string)', () => {
    expect(answerRejection({ error: 'boom' }, { ...ok, ok: false, status: 500 })).toBe('/api/action/undo failed: HTTP 500');
    expect(answerRejection({ error: null }, { ...ok, ok: false, status: 500 })).toBe('/api/action/undo failed: HTTP 500');
  });
  it('is null for a 2xx answer that is not a refusal', () => {
    expect(answerRejection({ success: true }, ok)).toBeNull();
    expect(answerRejection({}, ok)).toBeNull();
  });
});

describe('lastErrorAfter — with the HTTP answer', () => {
  it('reads the HTTP failure, not blank, for an error answer without a body', () => {
    expect(lastErrorAfter({}, { ok: false, status: 502, path: '/api/action/undo' })).toBe('/api/action/undo failed: HTTP 502');
  });
});

// --- Refresh lists and last_error (tester report 4, item 14) --------------------
describe('listsLastError', () => {
  it('is blank when every list was read', () => {
    expect(listsLastError([], undefined)).toBe('');
  });

  it('names the lists that could not be read', () => {
    expect(listsLastError(['/api/dashboard/presets (HTTP 500)', '/api/dashboard/streams (fetch failed)'], undefined)).toBe(
      'Could not read /api/dashboard/presets (HTTP 500), /api/dashboard/streams (fetch failed)',
    );
  });

  // The refusal says what to do (paste a token); "HTTP 401" alone does not.
  it('prefers the authentication failure, which says what to do', () => {
    expect(listsLastError(['/api/dashboard/presets (HTTP 401)'], 'Device token required (HTTP 401) — paste one.')).toBe(
      'UNAUTHENTICATED: Device token required (HTTP 401) — paste one.',
    );
  });
});

describe('pressVariables (what the next preset press does)', () => {
  // Fifteenth review, item 4: press_text is a short fixed vocabulary with no titles. A raw title on
  // a key comes out unshaped when Arabic and overflows when long; the title stays in press_title.
  it('says briefly why it creates beside a waiting broadcast, with no title (QA of #121, UX 1)', () => {
    const state = { nextPress: { action: 'create', id: null, title: null, why: null, reason: null, short: 'next in 3d' } };
    expect(pressVariables(state, 'connected').press_text).toBe('Creates new (next in 3d)');
  });
  const frame = (nextPress) => ({ nextPress });
  const REASONS = {
    paused: 'The YouTube API is paused, so a preset press sends nothing.',
    unknown: 'Not known: the channel has not been read yet, or YouTube is not answering.',
    cannot:
      'Nothing to update, and YouTube will not let this channel create broadcasts from here, so a press is refused.',
    noKey:
      'Nothing to update, and no default stream key to create a broadcast with: set the key OBS uses in Settings (a preset with its own key still creates).',
  };

  it('says the broadcast an update lands on', () => {
    expect(
      pressVariables(frame({ action: 'update', id: 'x', title: 'Tonight', why: 'waiting', reason: null }), 'connected'),
    ).toEqual({ press_action: 'update', press_title: 'Tonight', press_text: 'Updates' });
    const arabic = 'صلاة التراويح — الليلة السابعة عشرة';
    expect(pressVariables(frame({ action: 'update', id: 'x', title: arabic, why: 'live', reason: null }), 'connected')).toEqual({
      press_action: 'update',
      press_title: arabic,
      press_text: 'Updates',
    });
  });

  it('says an update with no title the same way', () => {
    expect(pressVariables(frame({ action: 'update', id: 'x', title: null, why: 'live', reason: null }), 'connected')).toEqual({
      press_action: 'update',
      press_title: '',
      press_text: 'Updates',
    });
  });

  it('says create', () => {
    expect(pressVariables(frame({ action: 'create', id: null, title: null, why: null, reason: null }), 'connected')).toEqual({
      press_action: 'create',
      press_title: '',
      press_text: 'Creates new',
    });
  });

  it.each([
    [REASONS.paused, 'Paused'],
    [REASONS.unknown, 'Not known'],
    [REASONS.cannot, "Can't create"],
    [REASONS.noKey, 'No key set'],
    ['Something the module has not heard of.', 'No press'],
    [null, 'No press'],
  ])('shortens a none of %j to %j', (reason, text) => {
    expect(pressVariables(frame({ action: 'none', id: null, title: null, why: null, reason }), 'connected')).toEqual({
      press_action: 'none',
      press_title: '',
      press_text: text,
    });
  });

  it('is unknown while the link is down, whatever the last frame said', () => {
    const f = frame({ action: 'update', id: 'x', title: 'Tonight', why: 'waiting', reason: null });
    expect(pressVariables(f, 'disconnected')).toEqual(PRESS_UNKNOWN);
    expect(pressVariables(f, 'connecting')).toEqual(PRESS_UNKNOWN);
    expect(PRESS_UNKNOWN).toEqual({ press_action: 'unknown', press_title: '', press_text: 'Not known' });
  });

  it('is unknown with no frame, or a frame from a server that does not say', () => {
    expect(pressVariables(undefined, 'connected')).toEqual(PRESS_UNKNOWN);
    expect(pressVariables({}, 'connected')).toEqual(PRESS_UNKNOWN);
    expect(pressVariables(frame({ action: 'bogus' }), 'connected')).toEqual(PRESS_UNKNOWN);
  });

  it('rides mapVariables, with the link', () => {
    const f = frame({ action: 'create', id: null, title: null, why: null, reason: null });
    expect(mapVariables(f, [], 'connected')).toMatchObject({ press_action: 'create', press_text: 'Creates new' });
    expect(mapVariables(f, [], 'disconnected')).toMatchObject(PRESS_UNKNOWN);
    // No link given (an early caller): read the frame as it is.
    expect(mapVariables(f)).toMatchObject({ press_action: 'create' });
  });
});

describe('pressAnswer (what a preset press did)', () => {
  it('says a created broadcast with its link', () => {
    expect(
      pressAnswer({ success: true, press: { action: 'created', id: 'abc', title: 'Tonight', url: 'https://www.youtube.com/watch?v=abc' } }),
    ).toBe('Created \u201cTonight\u201d \u2014 https://www.youtube.com/watch?v=abc');
  });

  it('says an updated broadcast', () => {
    expect(pressAnswer({ success: true, press: { action: 'updated', id: 'abc', title: 'Tonight', url: 'u' } })).toBe(
      'Updated \u201cTonight\u201d',
    );
    expect(pressAnswer({ success: true, press: { action: 'updated', id: 'abc', title: null, url: 'u' } })).toBe('Updated the broadcast');
  });

  // The dashboard says it; a key showing last_press now says it too, since a show that starts
  // "now" instead of at its time surprises whoever shared the time (caveats audit, 2026-12-15).
  it('says when an update moved the start to now', () => {
    expect(
      pressAnswer({ success: true, press: { action: 'updated', id: 'abc', title: 'Tonight', url: 'u', movedStart: true } }),
    ).toBe('Updated \u201cTonight\u201d, its start moved to now');
    expect(
      pressAnswer({ success: true, press: { action: 'updated', id: 'abc', title: 'Tonight', url: 'u', movedStart: false } }),
    ).toBe('Updated \u201cTonight\u201d');
  });

  it('is null for a refusal, or an answer from a server that does not say', () => {
    expect(pressAnswer({ success: false, error: { code: 'X', message: 'no' } })).toBeNull();
    expect(pressAnswer({ success: true })).toBeNull();
    expect(pressAnswer(undefined)).toBeNull();
  });
});

describe('presetPressBody (eighth review of #121)', () => {
  it('sends the preset and its values, and nothing about air when the key does not ask', () => {
    expect(presetPressBody({ presetId: 'p1' }, undefined)).toEqual({ presetId: 'p1' });
    expect(presetPressBody({ presetId: 'p1', onAirOnly: false }, { name: 'x' })).toEqual({ presetId: 'p1', vars: { name: 'x' } });
  });
  it('carries "Only when on air" to the server, which alone knows where the press lands', () => {
    expect(presetPressBody({ presetId: 'p1', onAirOnly: true }, undefined)).toEqual({ presetId: 'p1', onAirOnly: true });
  });
});

describe('a press that landed but is not on the OBS key (tenth review of #121)', () => {
  const W = '\u201cTonight\u201d was created, but it isn\u2019t on the OBS key yet, so it won\u2019t air when OBS starts. Press the preset again to retry the bind.';
  const json = {
    success: true,
    press: { action: 'created', id: 'n1', title: 'Tonight', url: 'https://www.youtube.com/watch?v=n1' },
    warning: W,
  };
  it('says so on last_press, not just "Created"', () => {
    expect(pressAnswer(json)).toBe(`Created \u201cTonight\u201d. ${W} \u2014 https://www.youtube.com/watch?v=n1`);
    expect(pressAnswer({ ...json, press: { ...json.press, action: 'updated' } })).toBe(`Updated \u201cTonight\u201d. ${W}`);
  });
  it('and on last_error, so a key can show it', () => {
    expect(lastErrorAfter(json)).toBe(W);
  });
});

// Second review of #124, item 2: an app from before 2.16.0 drops `unlistedTo` and toggles unlisted
// to private, the opposite of what this module's toggle key now says it does.
describe('toggleIgnoredByOldApp', () => {
  it('says so when unlisted came back private and the answer does not echo the flag', () => {
    expect(toggleIgnoredByOldApp('unlisted', { success: true, status: { privacyStatus: 'private' } })).toBe(OLD_APP_TOGGLE);
    expect(OLD_APP_TOGGLE).toMatch(/older than this module/);
    expect(OLD_APP_TOGGLE).toMatch(/Update the app/);
  });

  it('is quiet when the app went public, or echoed the flag it honoured', () => {
    expect(toggleIgnoredByOldApp('unlisted', { success: true, status: { privacyStatus: 'public' } })).toBeNull();
    // A newer app echoes the flag: a private result then means the read was stale, not an old app.
    expect(toggleIgnoredByOldApp('unlisted', { success: true, unlistedTo: 'public', status: { privacyStatus: 'private' } })).toBeNull();
  });

  it('is quiet from public or private, on a refusal, or with no privacy in the answer', () => {
    expect(toggleIgnoredByOldApp('public', { success: true, status: { privacyStatus: 'private' } })).toBeNull();
    expect(toggleIgnoredByOldApp('private', { success: true, status: { privacyStatus: 'public' } })).toBeNull();
    expect(toggleIgnoredByOldApp('unlisted', { success: false, error: { code: 'X' } })).toBeNull();
    expect(toggleIgnoredByOldApp('unlisted', { success: true })).toBeNull();
    expect(toggleIgnoredByOldApp(undefined, { success: true, status: { privacyStatus: 'private' } })).toBeNull();
  });
});
