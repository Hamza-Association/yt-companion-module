import { describe, expect, it } from "vitest";
import { ApiError, UNREACHABLE_MESSAGE } from "../api.js";
import { updateErrorMessage } from "./updateErrors.js";

// Spec 5.9 [REDESIGN]: every update error reaches the operator as a human sentence.
describe("updateErrorMessage", () => {
  const err = (code: string | null, message = "x") => new ApiError(message, code);

  it("maps each refusal the server names to its sentence", () => {
    expect(updateErrorMessage(err("UPDATE_UNSUPPORTED"), "2.1.0", "install")).toBe(
      "This version of the app does not update itself.",
    );
    expect(updateErrorMessage(err("NO_UPDATE_STAGED"), "2.1.0", "install")).toBe(
      "There is no downloaded update to install. Check for updates first.",
    );
    expect(updateErrorMessage(err("UPDATE_CHECK_FAILED"), "2.1.0", "check")).toBe(
      "Could not check for updates. You are still on v2.1.0; try again later.",
    );
    expect(updateErrorMessage(err("FORBIDDEN"), "2.1.0", "install")).toBe("Only an admin can install updates.");
  });

  it("says nothing was installed when the app could not be reached", () => {
    expect(updateErrorMessage(err("NETWORK_UNREACHABLE", UNREACHABLE_MESSAGE), "2.1.0", "install")).toBe(
      "Could not reach the app to install the update. Nothing was installed.",
    );
  });

  it("never shows a bare status code", () => {
    const shown = updateErrorMessage(err(null, "Request failed (409)"), "2.1.0", "install");
    expect(shown).not.toMatch(/Request failed/);
    expect(shown).toBe("The update could not be installed. Nothing has changed; the app is still on v2.1.0.");
  });

  it("keeps the server's own words for anything else", () => {
    expect(updateErrorMessage(err("SERVER_ERROR", "Disk full."), "2.1.0", "install")).toBe("Disk full.");
  });
});
