/**
 * What a non-admin is shown of the two settings that work as secrets (owner's decision,
 * 2026-12-10). The **ntfy topic** is the whole of ntfy's access control: anyone who subscribes to
 * it receives every fill link. A **webhook URL** often carries its token in the path. Both are
 * read by any session — the dashboard shows the Settings cards to everyone — so the read answers
 * a non-admin and a device token with enough to tell that one is set, and which, and no more.
 *
 * Masked on the way out only; the store keeps the real values, and only an admin can write.
 */

const DOTS = "•••";

/** `masjid-fill-8k2j` → `ma•••`. Empty stays empty, so "phone push is off" still reads as off. */
export function maskTopic(topic: string): string {
  const t = topic.trim();
  if (!t) return "";
  return t.length > 2 ? `${t.slice(0, 2)}${DOTS}` : DOTS;
}

/**
 * `https://hooks.example.test/services/T00/secret` → `https://hooks.example.test/•••`. The origin
 * says where state changes go; the path, query and any user:password are what a token hides in.
 */
export function maskWebhookUrl(url: string | null): string | null {
  if (url === null) return null;
  try {
    return `${new URL(url).origin}/${DOTS}`;
  } catch {
    return DOTS;
  }
}
