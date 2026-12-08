import { describe, expect, it } from "vitest";
import { failurePersists, initialHealth, onFailure, onSuccess } from "./health.js";

describe("health escalation (PRD-06 §1)", () => {
  const threshold = 3;

  it("first transient failure -> degraded, not auth_error", () => {
    const s = onFailure(initialHealth(), { kind: "transient", threshold });
    expect(s.status).toBe("degraded");
    expect(s.consecutiveFailures).toBe(1);
  });

  it("an unclassified transient never escalates past degraded", () => {
    let s = initialHealth();
    for (let i = 0; i < threshold + 2; i++) {
      s = onFailure(s, { kind: "transient", threshold });
    }
    expect(s.status).toBe("degraded");
  });

  it("a network failure starts degraded, then reaches offline at threshold — never auth_error", () => {
    let s = initialHealth();
    s = onFailure(s, { kind: "network", threshold });
    expect(s.status).toBe("degraded");
    s = onFailure(s, { kind: "network", threshold });
    expect(s.status).toBe("degraded");
    s = onFailure(s, { kind: "network", threshold });
    expect(s.status).toBe("offline");
  });

  it("an auth failure jumps straight to auth_error", () => {
    const s = onFailure(initialHealth(), { kind: "auth", threshold, message: "revoked" });
    expect(s.status).toBe("auth_error");
    expect(s.message).toBe("revoked");
  });

  it("success clears back to ok and resets the counter", () => {
    let s = onFailure(initialHealth(), { kind: "network", threshold });
    s = onSuccess(s);
    expect(s.status).toBe("ok");
    expect(s.consecutiveFailures).toBe(0);
  });
});

// PRD-18 final review: a reading taken before the failures began is still worth showing through a
// blip, and not once they have gone on. Same line as the buttons: one failure never flips anything.
describe("failurePersists", () => {
  const threshold = 3;
  const after = (n: number, kind: "transient" | "network" | "auth") => {
    let s = initialHealth();
    for (let i = 0; i < n; i++) s = onFailure(s, { kind, threshold });
    return s;
  };

  it("is false while healthy, and through a single blip", () => {
    expect(failurePersists(initialHealth(), threshold)).toBe(false);
    expect(failurePersists(after(1, "transient"), threshold)).toBe(false);
    expect(failurePersists(after(2, "network"), threshold)).toBe(false);
  });

  it("is true once offline, on an auth failure, or past the threshold of failures of any kind", () => {
    expect(failurePersists(after(3, "network"), threshold)).toBe(true);
    expect(failurePersists(after(1, "auth"), threshold)).toBe(true);
    // A run of 5xx stays `degraded` forever; it still stops being a blip at the threshold.
    expect(after(3, "transient").status).toBe("degraded");
    expect(failurePersists(after(3, "transient"), threshold)).toBe(true);
  });
});
