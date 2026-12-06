import { BroadcastList } from "../features/broadcasts/BroadcastList.js";
import { AudienceView } from "../features/live/AudienceView.js";
import { OnAirActions } from "../features/live/OnAirActions.js";
import { SignalIn } from "../features/live/SignalIn.js";

/**
 * Live (spec 4.1): the page watched during the show. What will air, where edits land, whether
 * video is arriving, and what the audience sees — in that order.
 */
export function LivePage() {
  return (
    <div className="flex flex-col gap-4">
      <BroadcastList />
      <OnAirActions />
      <div className="grid items-start gap-4 2xl:grid-cols-2">
        <SignalIn />
        <AudienceView />
      </div>
    </div>
  );
}
