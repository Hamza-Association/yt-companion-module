import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type Preset } from "../api.js";
import {
  ensurePresets,
  getPresets,
  readPresets,
  removePreset,
  resetPresets,
  setPresets,
  upsertPreset,
} from "./presetStore.js";

const p = (id: string, title = id): Preset => ({
  id,
  title,
  slug: "",
  description: "",
  privacyStatus: "public",
  category: null,
  streamBoundId: null,
  keepStream: false,
  titleFallback: null,
  descriptionFallback: null,
});

beforeEach(() => resetPresets());
afterEach(() => vi.restoreAllMocks());

describe("the preset library store", () => {
  it("reads once on load, however many places ask", async () => {
    const list = vi.spyOn(api.presets, "list").mockResolvedValue([p("a")]);
    ensurePresets();
    ensurePresets();
    await readPresets();
    ensurePresets();
    expect(list).toHaveBeenCalledTimes(1);
    expect(getPresets().presets).toEqual([p("a")]);
    expect(getPresets().reading).toBe(false);
  });

  it("joins a read already in flight rather than asking twice", async () => {
    let resolve!: (v: Preset[]) => void;
    const list = vi.spyOn(api.presets, "list").mockReturnValue(new Promise((r) => (resolve = r)));
    const first = readPresets();
    const second = readPresets();
    resolve([p("a")]);
    expect(await first).toEqual([p("a")]);
    expect(await second).toEqual([p("a")]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("re-reads on request, and answers with the fresh list", async () => {
    vi.spyOn(api.presets, "list").mockResolvedValueOnce([p("a")]).mockResolvedValueOnce([p("a"), p("b")]);
    await readPresets();
    expect(await readPresets()).toEqual([p("a"), p("b")]);
  });

  it("keeps what it had when a re-read fails, and says why", async () => {
    vi.spyOn(api.presets, "list")
      .mockResolvedValueOnce([p("a")])
      .mockRejectedValueOnce(new Error("Could not reach the app."));
    await readPresets();
    expect(await readPresets()).toBeNull();
    expect(getPresets().presets).toEqual([p("a")]);
    expect(getPresets().error).toBe("Could not reach the app.");
  });

  it("takes the server's answers after a change, in place", () => {
    setPresets([p("a"), p("b")]);
    upsertPreset(p("b", "B2"));
    upsertPreset(p("c"));
    expect(getPresets().presets?.map((x) => x.title)).toEqual(["a", "B2", "c"]);
    removePreset("a");
    expect(getPresets().presets?.map((x) => x.id)).toEqual(["b", "c"]);
  });
});
