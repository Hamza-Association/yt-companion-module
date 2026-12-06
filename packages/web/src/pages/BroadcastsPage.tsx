import { BroadcastList } from "../features/broadcasts/BroadcastList.js";

/**
 * Broadcasts (spec 4.3): the channel's broadcasts, and the one place they are acted on. The same
 * list and verdict as Live, plus Copy link, Edit and Delete on each.
 */
export function BroadcastsPage() {
  return <BroadcastList manage />;
}
