import { describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { JsonStore } from "../storage/jsonStore.js";
import { StateEvents, announceStoreWrites } from "./events.js";

describe("StateEvents", () => {
  it("delivers emitChange to a subscriber", () => {
    const events = new StateEvents();
    const listener = vi.fn();
    events.onChange(listener);
    events.emitChange();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("stops delivery after the returned unsubscribe is called", () => {
    const events = new StateEvents();
    const listener = vi.fn();
    const unsubscribe = events.onChange(listener);
    events.emitChange();
    unsubscribe();
    events.emitChange();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("fans a single change out to every subscriber", () => {
    const events = new StateEvents();
    const a = vi.fn();
    const b = vi.fn();
    events.onChange(a);
    events.onChange(b);
    events.emitChange();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });
});

describe("announceStoreWrites", () => {
  it("emits a change for each store write, and stops once unsubscribed", async () => {
    // The unsubscribe is what keeps a restarted server from announcing into the old boot's bus.
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "announce-"));
    try {
      const store = new JsonStore(path.join(dir, "store.json"));
      await store.init();
      const events = new StateEvents();
      const listener = vi.fn();
      events.onChange(listener);
      const stop = announceStoreWrites(store, events);
      await store.update((s) => {
        s.defaults.defaultCategory = "20";
      });
      expect(listener).toHaveBeenCalledTimes(1);
      await store.update((s) => s, { announce: false });
      expect(listener).toHaveBeenCalledTimes(1);
      stop();
      await store.update((s) => {
        s.defaults.defaultCategory = "22";
      });
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
