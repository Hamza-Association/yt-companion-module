import { TargetList, WhatWillAir } from "../features/broadcasts/BroadcastList.js";
import { AudienceView } from "../features/live/AudienceView.js";
import { OnAirActions } from "../features/live/OnAirActions.js";
import { SignalIn } from "../features/live/SignalIn.js";

/**
 * Live (spec 4.1): the page watched during the show, led by the show. What will air, then the
 * actions and the signal, so on a phone they are on the first screen; then where edits land, and
 * the audience's view. Managing broadcasts (Copy link, Edit, Delete) is on Broadcasts.
 */
export function LivePage() {
  return (
    <div className="flex flex-col gap-4">
      <WhatWillAir />
      <OnAirActions />
      <SignalIn />
      <TargetList />
      <AudienceView />
    </div>
  );
}
