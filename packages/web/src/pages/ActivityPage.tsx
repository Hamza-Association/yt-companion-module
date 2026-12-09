import { ActivityFeed } from "../features/activity/ActivityFeed.js";

/** Activity (spec 4.15): a live feed of what this app did. Separate from the audit log in Settings. */
export function ActivityPage() {
  return (
    <div className="flex flex-col gap-4">
      <ActivityFeed />
    </div>
  );
}
