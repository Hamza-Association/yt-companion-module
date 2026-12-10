import fs from "node:fs/promises";
import path from "node:path";
import { emptyStore, repairUnreadableSettings, storeSchema, type Store } from "./schema.js";
import { SECRET_DIR_MODE, SECRET_FILE_MODE, tighten, writeSecretFile } from "./secretFiles.js";

/**
 * A JSON-file store with atomic writes and in-process write serialization.
 *
 * Atomic write (PRD §6): serialize to a temp file, then `fs.rename` over the real
 * file. rename is atomic on the same filesystem, so a crash mid-write leaves the
 * previous store.json intact rather than a truncated file.
 */
export class JsonStore {
  private readonly filePath: string;
  private readonly tmpPath: string;
  private cache: Store | null = null;
  /** Serializes writes so concurrent saves never interleave. */
  private writeChain: Promise<unknown> = Promise.resolve();
  private readonly writeListeners = new Set<() => void>();

  constructor(filePath: string) {
    this.filePath = filePath;
    this.tmpPath = `${filePath}.tmp`;
  }

  /** Load from disk (seeding an empty store on first boot) and cache in memory. */
  async init(): Promise<Store> {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true, mode: SECRET_DIR_MODE });
    // Also tightens a directory and store left loose by a version that predates issue 067.
    await tighten(dir, SECRET_DIR_MODE);
    await tighten(this.filePath, SECRET_FILE_MODE);
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      // One unreadable newer setting is repaired, to its safer value, rather than stop the store
      // loading; said on the console, since the operator chose something else.
      const { value, repaired } = repairUnreadableSettings(JSON.parse(raw));
      for (const line of repaired) console.warn(`[store] ${line}`);
      this.cache = storeSchema.parse(value);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.cache = emptyStore();
        await this.persist(this.cache);
      } else {
        throw err;
      }
    }
    return this.cache;
  }

  /** Current in-memory store. Call init() first. */
  get(): Store {
    if (!this.cache) throw new Error("JsonStore not initialized — call init() first");
    return this.cache;
  }

  /**
   * Apply a mutation and atomically persist. Mutations are queued so they run one
   * at a time. The mutator receives a copy of the current store and may mutate it in
   * place and/or return a replacement; nothing is visible through get() until the
   * write has landed. `announce: false` skips the {@link onWrite} listeners, for a write whose
   * caller has a fuller state announced a moment later and must not show the half in between.
   */
  async update(
    mutator: (store: Store) => Store | void,
    opts: { announce?: boolean } = {},
  ): Promise<Store> {
    const run = async (): Promise<Store> => {
      // The mutator gets a copy, not the live cache. Mutators edit in place, and an update can
      // still fail after that — validation, or the write itself on a full or read-only disk. On
      // the live object that left memory holding a change the caller was told had failed, and
      // which the next restart silently undid.
      const draft = structuredClone(this.get());
      const result = mutator(draft) ?? draft;
      const validated = storeSchema.parse(result);
      await this.persist(validated);
      this.cache = validated;
      if (opts.announce === false) return validated;
      for (const listener of this.writeListeners) {
        // A listener's bug is not the write's: the store has already landed, and the caller is
        // owed its success.
        try {
          listener();
        } catch (err) {
          console.error("[store] write listener failed:", err);
        }
      }
      return validated;
    };
    const next = this.writeChain.then(run, run);
    // Keep the chain alive regardless of individual failures.
    this.writeChain = next.catch(() => undefined);
    return next;
  }

  /**
   * Resolves once every write queued so far has landed (or failed), including any queued while it
   * waited. Shutdown waits on this, so a change made just before quitting is on disk when the
   * process exits.
   */
  async settled(): Promise<void> {
    let seen: Promise<unknown>;
    do {
      seen = this.writeChain;
      await seen;
    } while (seen !== this.writeChain);
  }

  /**
   * Called after every write that lands, once `get()` already returns the new store. Not called
   * for a write that fails, or one made with `{ announce: false }`. Listeners run synchronously
   * inside the write chain, before the caller's `update()` resolves: they must be cheap and must
   * not write the store. Returns an unsubscribe function.
   */
  onWrite(listener: () => void): () => void {
    this.writeListeners.add(listener);
    return () => {
      this.writeListeners.delete(listener);
    };
  }

  private async persist(store: Store): Promise<void> {
    const json = JSON.stringify(store, null, 2);
    await writeSecretFile(this.tmpPath, json);
    await fs.rename(this.tmpPath, this.filePath);
  }
}
