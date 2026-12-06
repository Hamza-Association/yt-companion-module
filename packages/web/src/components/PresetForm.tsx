import { useId, useMemo, useRef, useState } from "react";
import type { Category, Preset, PresetInput, PrivacyStatus, StreamInfo } from "../api.js";
import { CategorySelect } from "./CategorySelect.js";
import { StreamSelect } from "./StreamSelect.js";
import { detectVars, type VarRef } from "../lib/template.js";
import { isStaleBinding } from "../lib/streamBinding.js";
import { useDialogFocus } from "../lib/useDialogFocus.js";

const PRIVACY: PrivacyStatus[] = ["public", "unlisted", "private"];

interface Props {
  initial?: Preset;
  title: string;
  categories: Category[];
  streams: StreamInfo[];
  /** Human label of the app default category/stream, so "inherit default" shows its value. */
  defaultCategoryLabel: string | null;
  defaultStreamLabel: string | null;
  onCancel: () => void;
  onSubmit: (input: PresetInput) => Promise<void>;
}

export function PresetForm({
  initial,
  title,
  categories,
  streams,
  defaultCategoryLabel,
  defaultStreamLabel,
  onCancel,
  onSubmit,
}: Props) {
  const [form, setForm] = useState<PresetInput>({
    title: initial?.title ?? "",
    slug: initial?.slug ?? "",
    description: initial?.description ?? "",
    titleFallback: initial?.titleFallback ?? null,
    descriptionFallback: initial?.descriptionFallback ?? null,
    privacyStatus: initial?.privacyStatus ?? "public",
    category: initial?.category ?? null,
    streamBoundId: initial?.streamBoundId ?? null,
  });
  const [saving, setSaving] = useState(false);
  // A real dialog, not a box that looks like one: named for a screen reader, Escape closes it,
  // and Tab stays inside instead of wandering onto the page the overlay covers. The same hook
  // the edit and delete dialogs use (issue 070), so all of them keep one keyboard contract.
  const dialogRef = useRef<HTMLFormElement>(null);
  const titleId = useId();
  useDialogFocus(dialogRef, onCancel);

  const set = <K extends keyof PresetInput>(key: K, value: PresetInput[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  // Live variable detection: chips under a field confirm `{name}` is now a template variable
  // that the fill popup will prompt for, so the operator gets feedback the moment they type it.
  const titleVars = useMemo(() => detectVars(form.title), [form.title]);
  const descVars = useMemo(() => detectVars(form.description), [form.description]);

  // Warn (don't block) if the bound stream id isn't among the channel's live streams — a
  // stale/deleted key silently fails at trigger time otherwise. Empty = inherits default.
  const staleBinding = isStaleBinding(form.streamBoundId, streams);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) return;
    setSaving(true);
    try {
      await onSubmit(form);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="overlay" onMouseDown={onCancel}>
      <form
        className="modal"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={submit}
      >
        <div className="panel__head">
          <h2 id={titleId}>{title}</h2>
        </div>
        <div className="panel__body">
          <div className="field">
            <label htmlFor="pf-title">Title</label>
            <input
              id="pf-title"
              dir="auto"
              value={form.title}
              onChange={(e) => set("title", e.target.value)}
              required
              autoFocus
            />
            <VarChips vars={titleVars} />
          </div>
          <div className="field">
            <label htmlFor="pf-slug">
              Button label{" "}
              <span className="hint">
                — shown on the Companion button; blank uses the preset id. Avoids the Arabic title
                rendering as boxes.
              </span>
            </label>
            <input
              id="pf-slug"
              dir="auto"
              value={form.slug}
              placeholder="e.g. Anwar Al Sahih — blank = preset id"
              onChange={(e) => set("slug", e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="pf-title-fb">
              Title fallback{" "}
              <span className="hint">— used whole if any title variable is unresolved</span>
            </label>
            <input
              id="pf-title-fb"
              dir="auto"
              value={form.titleFallback ?? ""}
              placeholder="blank = variable is required"
              onChange={(e) => set("titleFallback", e.target.value || null)}
            />
          </div>
          <div className="field">
            <label htmlFor="pf-desc">Description</label>
            <textarea
              id="pf-desc"
              dir="auto"
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
            />
            <VarChips vars={descVars} />
          </div>
          <div className="field">
            <label htmlFor="pf-desc-fb">
              Description fallback{" "}
              <span className="hint">— used whole if any description variable is unresolved</span>
            </label>
            <textarea
              id="pf-desc-fb"
              dir="auto"
              value={form.descriptionFallback ?? ""}
              placeholder="blank = variable is required"
              onChange={(e) => set("descriptionFallback", e.target.value || null)}
            />
          </div>
          <div className="field">
            <label htmlFor="pf-privacy">Privacy status</label>
            <select
              id="pf-privacy"
              value={form.privacyStatus}
              onChange={(e) => set("privacyStatus", e.target.value as PrivacyStatus)}
            >
              {PRIVACY.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          <div className="field--row">
            <div className="field">
              <label htmlFor="pf-cat">
                Category{" "}
                <span className="hint">
                  — blank inherits default: {defaultCategoryLabel ?? "none"}
                </span>
              </label>
              <CategorySelect
                id="pf-cat"
                value={form.category}
                categories={categories}
                blankLabel={`— inherit default: ${defaultCategoryLabel ?? "none"} —`}
                onChange={(value) => set("category", value)}
              />
            </div>
            <div className="field">
              <label htmlFor="pf-stream">
                Stream binding{" "}
                <span className="hint">
                  — blank inherits default: {defaultStreamLabel ?? "none"}
                </span>
              </label>
              <StreamSelect
                id="pf-stream"
                value={form.streamBoundId}
                streams={streams}
                blankLabel={`— inherit default: ${defaultStreamLabel ?? "none"} —`}
                onChange={(value) => set("streamBoundId", value)}
              />
              {staleBinding ? (
                <p className="field-warn">
                  ⚠ No live stream on this channel has that ID — the binding will fail when
                  triggered. Pick one from the list or clear it.
                </p>
              ) : null}
            </div>
          </div>
        </div>
        <div className="modal__foot">
          <button type="button" className="btn btn--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={saving}>
            {saving ? "Saving…" : "Save preset"}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Feedback row: one chip per detected `{variable}`, shown live under a templated field. */
function VarChips({ vars }: { vars: VarRef[] }) {
  if (vars.length === 0) return null;
  return (
    <p className="var-detect">
      <span className="var-detect__lead">
        {vars.length === 1 ? "Variable" : "Variables"} — prompted for when applied:
      </span>
      {vars.map((v) => (
        <span className="vchip vchip--var" key={v.name} title={`Fill {${v.name}} in the popup`}>
          {v.name}
          {v.default !== null ? (
            <span className="vchip__default"> = {v.default || "empty"}</span>
          ) : null}
        </span>
      ))}
    </p>
  );
}
