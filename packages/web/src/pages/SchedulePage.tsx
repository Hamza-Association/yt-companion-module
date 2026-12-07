import { useEffect, useState } from "react";
import { api, type Preset } from "../api.js";
import { messageOf } from "../lib/flash.js";
import { MadeHere, useMadeHere } from "../features/schedule/MadeHere.js";
import { PrepareForm, type PrepareOutcome } from "../features/schedule/PrepareForm.js";
import { ShareThis } from "../features/schedule/ShareThis.js";

/**
 * Schedule (spec 4.6, 4.7): the afternoon's job, done once at a keyboard. Prepare tonight's
 * broadcast, share its link the moment it exists, and see what this app has made.
 */
export function SchedulePage() {
  const presets = usePresets();
  const made = useMadeHere();
  const [outcome, setOutcome] = useState<PrepareOutcome | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <PrepareForm
        presets={presets.list}
        presetsError={presets.error}
        onCreated={setOutcome}
        onRecordChanged={() => void made.reread()}
      />
      {outcome && <ShareThis outcome={outcome} />}
      <MadeHere made={made} />
    </div>
  );
}

/** The presets, read once when the page opens. Free: they live in the app's own store. */
function usePresets(): { list: Preset[]; error: string | null } {
  const [list, setList] = useState<Preset[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.presets.list().then(
      (presets) => live && setList(presets),
      (err: unknown) => live && setError(messageOf(err)),
    );
    return () => {
      live = false;
    };
  }, []);
  return { list, error };
}
