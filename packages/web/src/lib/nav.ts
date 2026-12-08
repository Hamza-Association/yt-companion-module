/**
 * The dashboard's pages, in the order the operator meets them (navbar + pages).
 *
 * One list feeds both the router and the navbar, so a page can never exist without a way in —
 * the failure that turns a route into dead code. The order is the shift itself: what is airing
 * now, the presets a Companion key fires, the broadcast being made for later, everything already
 * on the channel, what has happened, and the wiring that is set once.
 */
export interface NavPage {
  /** Route path. The Live page is the index route and owns "/". */
  path: string;
  /** Tab label. Sentence case, one word where one word will do. */
  label: string;
  /** What the page answers, shown as the tab's tooltip. */
  hint: string;
}

export const NAV_PAGES: NavPage[] = [
  { path: "/", label: "Live", hint: "What is on air now" },
  { path: "/presets", label: "Presets", hint: "One-press title updates" },
  { path: "/schedule", label: "Schedule", hint: "Prepare a broadcast" },
  { path: "/broadcasts", label: "Broadcasts", hint: "Every broadcast on the channel" },
  { path: "/activity", label: "Activity", hint: "What the app has done" },
  { path: "/settings", label: "Settings", hint: "Connection, people and defaults" },
];
