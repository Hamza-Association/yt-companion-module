import { ApiError } from "../api.js";

/**
 * Every update refusal as a sentence the operator can act on (spec 5.9). A bare status code such as
 * "Request failed (409)" is never shown.
 */
export function updateErrorMessage(err: unknown, currentVersion: string, during: "install" | "check"): string {
  const v = `v${currentVersion.replace(/^v/, "")}`;
  const code = err instanceof ApiError ? err.code : null;
  switch (code) {
    case "UPDATE_UNSUPPORTED":
      return "This version of the app does not update itself.";
    case "NO_UPDATE_STAGED":
      return "There is no downloaded update to install. Check for updates first.";
    case "UPDATE_CHECK_FAILED":
      return `Could not check for updates. You are still on ${v}; try again later.`;
    case "FORBIDDEN":
      return "Only an admin can install updates.";
    case "NETWORK_UNREACHABLE":
      return during === "install"
        ? "Could not reach the app to install the update. Nothing was installed."
        : `Could not reach the app to check for updates. You are still on ${v}.`;
  }
  const message = err instanceof Error ? err.message : "";
  if (message && !/^Request failed \(\d+\)$/.test(message)) return message;
  return during === "install"
    ? `The update could not be installed. Nothing has changed; the app is still on ${v}.`
    : `Could not check for updates. You are still on ${v}; try again later.`;
}
