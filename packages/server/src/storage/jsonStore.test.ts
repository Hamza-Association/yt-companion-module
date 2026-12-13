import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { JsonStore } from "./jsonStore.js";
import { emptyStore } from "./schema.js";

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "jsonstore-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("JsonStore", () => {
  it("seeds an empty store on first init and persists it", async () => {
    const file = path.join(dir, "store.json");
    const store = new JsonStore(file);
    await store.init();
    expect(store.get().presets).toEqual([]);
    // The file exists on disk after seeding.
    await expect(fs.access(file)).resolves.toBeUndefined();
  });

  // Quitting the app waits on this (startServer().close): a write a request queued just before the
  // quit must land, or the change the operator just made is gone on the next start.
  it("settled() resolves once every queued write has landed on disk", async () => {
    const file = path.join(dir, "store.json");
    const store = new JsonStore(file);
    await store.init();
    void store.update((s) => {
      s.defaults.defaultCategory = "20";
    });
    void store.update((s) => {
      s.defaults.defaultCategory = "22";
    });

    await store.settled();

    const onDisk = JSON.parse(await fs.readFile(file, "utf8"));
    expect(onDisk.defaults.defaultCategory).toBe("22");
  });

  it("settled() resolves after a write that failed, too", async () => {
    const store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    const failed = store.update(() => {
      throw new Error("bad mutator");
    });
    await expect(store.settled()).resolves.toBeUndefined();
    await expect(failed).rejects.toThrow("bad mutator");
  });

  it("persists updates and reloads them", async () => {
    const file = path.join(dir, "store.json");
    const a = new JsonStore(file);
    await a.init();
    await a.update((s) => {
      s.defaults.defaultCategory = "20";
    });

    const b = new JsonStore(file);
    await b.init();
    expect(b.get().defaults.defaultCategory).toBe("20");
  });

  it("loads a store saved before PRD-18, dropping the retired persistentTarget flag", async () => {
    // Issue 076 wrote `persistentTarget` into the cached status; issue 079 removed it. A store a
    // beta build left on disk must still boot rather than fail validation on the stale key.
    const file = path.join(dir, "store.json");
    const old = emptyStore();
    await fs.writeFile(
      file,
      JSON.stringify({
        ...old,
        cache: { ...old.cache, status: { ...old.cache.status, persistentTarget: true } },
      }),
    );
    const store = new JsonStore(file);
    await store.init();
    expect(store.get().cache.status).not.toHaveProperty("persistentTarget");
  });

  it("loads a store saved before the default privacy, the tie window and the reuse window with Public, 30 and 120 minutes", async () => {
    const file = path.join(dir, "store.json");
    const old = emptyStore();
    await fs.writeFile(
      file,
      JSON.stringify({ ...old, defaults: { defaultCategory: "22", defaultStreamBoundId: "s1" } }),
    );
    const store = new JsonStore(file);
    await store.init();
    expect(store.get().defaults).toEqual({
      defaultCategory: "22",
      defaultStreamBoundId: "s1",
      defaultPrivacy: "public",
      tieWindowMinutes: 30,
      sharedKeyPolicy: "soonest",
      latencyPreference: null,
      reuseWindowMinutes: 120,
    });
  });

  // The #110 reviews: an unreadable setting stopped the whole store loading (S2, S3), then, with a
  // schema fallback, became the less safe value. Now it is repaired on load, to the safer value,
  // and said; a missing one still takes the owner's default.
  it.each([
    [{ defaultPrivacy: "members" }, { defaultPrivacy: "private" }, "defaultPrivacy (\"members\")"],
    [{ defaultPrivacy: null }, { defaultPrivacy: "private" }, "defaultPrivacy (null)"],
    [{ tieWindowMinutes: 20 }, { tieWindowMinutes: 30 }, "tieWindowMinutes (20)"],
    [{ sharedKeyPolicy: "latest" }, { sharedKeyPolicy: "refuse" }, "sharedKeyPolicy (\"latest\")"],
    [{ latencyPreference: "fastest" }, { latencyPreference: null }, "latencyPreference (\"fastest\")"],
    [{ reuseWindowMinutes: 2000 }, { reuseWindowMinutes: 120 }, "reuseWindowMinutes (2000)"],
    [{ reuseWindowMinutes: "two hours" }, { reuseWindowMinutes: 120 }, "reuseWindowMinutes (\"two hours\")"],
  ])("loads a store holding %j as %j, and warns once", async (bad, repaired, named) => {
    const file = path.join(dir, "store.json");
    await fs.writeFile(file, JSON.stringify({ ...emptyStore(), defaults: { defaultCategory: "22", defaultStreamBoundId: "s1", ...bad } }));
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const store = new JsonStore(file);
      await store.init();
      expect(store.get().defaults).toEqual({
        defaultCategory: "22",
        defaultStreamBoundId: "s1",
        defaultPrivacy: "public",
        tieWindowMinutes: 30,
        sharedKeyPolicy: "soonest",
        latencyPreference: null,
        reuseWindowMinutes: 120,
        ...repaired,
      });
      expect(warned).toHaveBeenCalledTimes(1);
      expect(String(warned.mock.calls[0][0])).toContain(`[store] Settings: the saved ${named} could not be read`);
    } finally {
      warned.mockRestore();
    }
  });

  it("still refuses to write an unreadable setting", async () => {
    const store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    await expect(
      store.update((s) => {
        (s.defaults as Record<string, unknown>).defaultPrivacy = "members";
      }),
    ).rejects.toThrow();
    expect(store.get().defaults.defaultPrivacy).toBe("public");
  });

  it("serializes concurrent updates without losing writes", async () => {
    const store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.update((s) => {
          s.presets.push({
            id: `p${i}`,
            title: `t${i}`,
            slug: "",
            description: "",
            privacyStatus: "public",
            category: null,
            streamBoundId: null,
            keepStream: false,
            titleFallback: null,
            descriptionFallback: null,
          });
        }),
      ),
    );
    expect(store.get().presets).toHaveLength(20);
  });

  it("tells listeners after a write lands, with the new store already readable", async () => {
    const store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    const seen: (string | null)[] = [];
    const stop = store.onWrite(() => seen.push(store.get().defaults.defaultCategory));
    await store.update((s) => {
      s.defaults.defaultCategory = "20";
    });
    expect(seen).toEqual(["20"]);
    stop();
    await store.update((s) => {
      s.defaults.defaultCategory = "22";
    });
    expect(seen).toEqual(["20"]);
  });

  it("stays quiet when a write fails, and a throwing listener does not fail the write", async () => {
    const store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    let calls = 0;
    store.onWrite(() => {
      calls++;
      throw new Error("listener bug");
    });
    await expect(
      store.update((s) => {
        (s.presets as unknown) = "not an array";
      }),
    ).rejects.toThrow();
    expect(calls).toBe(0);
    await expect(
      store.update((s) => {
        s.defaults.defaultCategory = "20";
      }),
    ).resolves.toBeTruthy();
    expect(calls).toBe(1);
    expect(store.get().defaults.defaultCategory).toBe("20");
  });

  it("writes atomically (no leftover temp file after a successful write)", async () => {
    const file = path.join(dir, "store.json");
    const store = new JsonStore(file);
    await store.init();
    await store.update((s) => {
      s.defaults.defaultStreamBoundId = "abc";
    });
    await expect(fs.access(`${file}.tmp`)).rejects.toThrow();
  });
});

// Issue 067: store.json is credential material — it holds the YouTube refresh token in plaintext,
// a decision taken in issue 042 on the condition that the file itself is locked down. These modes
// are that condition. POSIX only: Windows has no mode bits for chmod to set.
describe.skipIf(process.platform === "win32")("JsonStore file permissions", () => {
  it("creates the data directory 0700 and store.json 0600 on a fresh boot", async () => {
    const nested = path.join(dir, "fresh");
    const file = path.join(nested, "store.json");
    const store = new JsonStore(file);
    await store.init();

    const dirMode = (await fs.stat(nested)).mode & 0o777;
    const fileMode = (await fs.stat(file)).mode & 0o777;
    expect(dirMode.toString(8)).toBe("700");
    expect(fileMode.toString(8)).toBe("600");
  });

  it("tightens a data directory and store that a previous version left world-readable", async () => {
    // The upgrade path, and the reason this cannot be left to the create-time mode alone: mkdir
    // ignores its mode for a directory that already exists, and writeFile ignores its mode for a
    // file that already exists. Every deployment made before this change is sitting at 0755/0644.
    const nested = path.join(dir, "legacy");
    const file = path.join(nested, "store.json");
    await fs.mkdir(nested, { recursive: true, mode: 0o755 });
    await fs.writeFile(file, JSON.stringify(emptyStore()), { encoding: "utf8", mode: 0o644 });

    await new JsonStore(file).init();

    expect(((await fs.stat(nested)).mode & 0o777).toString(8)).toBe("700");
    expect(((await fs.stat(file)).mode & 0o777).toString(8)).toBe("600");
  });

  it("keeps the store 0600 when a loose temp file survived an earlier crash", async () => {
    // The atomic write renames the temp file *over* store.json, so the temp file's mode becomes
    // the store's mode. writeFile only applies its mode when it creates the file, so a .tmp left
    // behind by a crash — at whatever mode it then had — would silently re-open the store.
    const file = path.join(dir, "store.json");
    const store = new JsonStore(file);
    await store.init();
    await fs.writeFile(`${file}.tmp`, "{}", { encoding: "utf8", mode: 0o644 });

    await store.update((s) => {
      s.defaults.defaultStreamBoundId = "abc";
    });

    expect(((await fs.stat(file)).mode & 0o777).toString(8)).toBe("600");
  });
});

describe("JsonStore failed updates", () => {
  // A mutator works on the live cache object. If the update then fails — the document no longer
  // validates, or the disk refuses the write — the caller is told it failed, so memory must not
  // have changed either: otherwise the server acts on state that a restart will silently undo.
  it("leaves the in-memory store untouched when an update fails validation", async () => {
    const store = new JsonStore(path.join(dir, "store.json"));
    await store.init();
    await expect(
      store.update((s) => {
        s.defaults.defaultCategory = "20";
        (s.service as { apiEnabled: unknown }).apiEnabled = "not-a-boolean";
      }),
    ).rejects.toThrow();
    expect(store.get().defaults.defaultCategory).toBeNull();
    expect(store.get().service.apiEnabled).toBe(true);
  });

  it("leaves the in-memory store untouched when the write to disk fails", async () => {
    const file = path.join(dir, "store.json");
    const store = new JsonStore(file);
    await store.init();
    // A directory squatting on the temp path makes the write fail on every platform.
    await fs.mkdir(`${file}.tmp`);
    await expect(
      store.update((s) => {
        s.credentials = { clientId: "id", clientSecret: "secret", refreshToken: "token" };
      }),
    ).rejects.toThrow();
    expect(store.get().credentials.refreshToken).toBe("");
    // And the queue is still usable once the disk recovers.
    await fs.rmdir(`${file}.tmp`);
    await store.update((s) => {
      s.defaults.defaultCategory = "22";
    });
    expect(store.get().defaults.defaultCategory).toBe("22");
  });
});
