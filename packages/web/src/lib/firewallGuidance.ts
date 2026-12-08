// Copy + OS-specific fix steps for the `offline` firewall-guidance panel (PRD-06 §2, issue 019).
// Kept as data (not JSX) so the wording is unit-tested rather than buried in markup. This copy is
// web-only: the operator guide explains `offline` from the shared HEALTH_GLOSSARY meaning (see
// guide/api.html, "Feedback endpoints" → GET /api/feedback/health), a distinct canonical string —
// it does not reuse OFFLINE_EXPLANATION, so no cross-surface parity is claimed here.

export interface GuidanceStep {
  readonly text: string;
  /** A terminal command the operator can copy, rendered in mono when present. */
  readonly command?: string;
}

export interface OsGuidance {
  readonly os: "Windows" | "Linux";
  readonly steps: readonly GuidanceStep[];
}

/** Panel heading. Deliberately about reach, never about sign-in — this is not the reauth flow. */
export const OFFLINE_TITLE = "Can't reach YouTube";

/** One-line plain explanation shown in the panel. Web-only (see module header). */
export const OFFLINE_EXPLANATION =
  "Usually a firewall or network problem, not a sign-in problem. No need to reconnect.";

export const FIREWALL_GUIDANCE: readonly OsGuidance[] = [
  {
    os: "Windows",
    steps: [
      {
        text: "Allow this app (or node) out on HTTPS port 443 to *.googleapis.com.",
      },
      {
        text: "Windows Defender Firewall → Allow an app through firewall → add this app, for Private and Public networks.",
      },
      {
        text: "On a proxy or VPN? Check it allows *.googleapis.com on 443.",
      },
    ],
  },
  {
    os: "Linux",
    steps: [
      {
        text: "Allow this app (or node) out on HTTPS port 443 to *.googleapis.com.",
      },
      {
        text: "ufw — allow outbound 443:",
        command: "sudo ufw allow out 443/tcp",
      },
      {
        text: "firewalld — allow outbound HTTPS, then reload:",
        command:
          "sudo firewall-cmd --permanent --add-service=https && sudo firewall-cmd --reload",
      },
    ],
  },
];
