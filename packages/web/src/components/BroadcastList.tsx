import { useEffect, useState } from "react";
import { AIRED_LIFECYCLE_STATES, type DeleteSubject } from "@app/shared";
import {
  api,
  type BroadcastListEntry,
  type BroadcastListing,
  type Category,
  type LiveEligibility,
  type StreamInfo,
  type TargetPin,
} from "../api.js";
import { watchUrl } from "../lib/watch.js";
import { useCopied } from "../lib/useCopied.js";
import { DeleteBroadcastDialog } from "./DeleteBroadcastDialog.js";
import { EditBroadcastModal } from "./EditBroadcastModal.js";
import { Skeleton } from "./Skeleton.js";

interface Props {
  /**
   * The YouTube API master switch, or null while the dashboard state has not loaded yet.
   *
   * Reading the list is three live calls, and the switch's whole promise is that a paused install
   * spends no quota — so while it is off, nothing is asked for. `null` is the same "do not ask"
   * as `false`: defaulting an unknown switch to "on" spent that quota on every page load of a
   * paused install, before the state that would have said so arrived.
   */
  apiEnabled: boolean | null;
  /**
   * The pinned edit target, straight from dashboard state. Held as a prop rather than as this
   * panel's own copy on purpose: the rail reads the same value, and a local copy is how two
   * surfaces start disagreeing (issue 058).
   */
  pin: TargetPin | null;
  /** Refetches dashboard state, so the rail and the pin follow a pin set from here. */
  onPinned: () => void;
  /**
   * Whether this surface may act on a broadcast, rather than only read and pin it (issue 069).
   *
   * The Live page and the Broadcasts page render the same list from the same fetch — the verdict,
   * the evidence and the disagreement warning are one piece of code, not two — and this is the
   * whole of the difference between them. Live is read at 22:58 with the show about to start, and
   * a Delete sitting a few pixels from the row being watched is not something to hand an operator
   * mid-count. Management lives on the page opened deliberately, in the afternoon.
   */
  manage?: boolean;
  /**
   * Riding mode, when the surface may act (issue 061, issue 070). YouTube is refusing this
   * channel's write calls, so an edit form would collect a form-full of changes and then be
   * turned down — the same reason Prepare stands itself down rather than offering a press.
   */
  eligibility?: LiveEligibility | null;
  /** The channel's keys and categories, for the edit form's two dropdowns. Already fetched by the shell. */
  streams?: StreamInfo[];
  categories?: Category[];
}

/**
 * The last listing read, held outside the component (issue 069).
 *
 * Live and Broadcasts render this same panel from two routes, so mounting is exactly what happens
 * when the operator moves between them — and a fetch on every mount would charge three quota units
 * per navigation, against a panel whose whole contract is "read on demand, never polled". The read
 * belongs to the session, not to the mount; "Refresh list" is how it is asked for again.
 */
let cached: BroadcastListing | null = null;

/** Drops the session's cached listing. For tests, and for a sign-out that changes whose channel this is. */
export function resetBroadcastCache() {
  cached = null;
}

/**
 * Answers the question that otherwise means opening Studio mid-show: **which broadcast will
 * actually air?** (PRD-16 §1, issue 057.)
 *
 * The verdict leads, in a full sentence. Every other panel in this rack leads with controls, and
 * that is right for them — this one exists to state an answer, and an answer conveyed only by
 * "one row looks bolder" is exactly the kind of thing an operator goes to Studio to double-check.
 * The rows underneath are the evidence for it: the key each broadcast is attached to, whether
 * auto-start is on, and — for the ones that are out — the single fact that puts them out.
 *
 * Read on demand, never polled: a list refreshed on an interval costs more quota than the single
 * target the background loop already tracks, so the cost is stated and the operator asks.
 *
 * Selecting a row sets the **edit-target pin** (issue 058), and since issue 072 this is the only
 * control that writes it: an Edit target panel used to offer the same radio group over the same
 * value, and one value with two controls is how two surfaces start disagreeing. The list won
 * because it carries the evidence the choice turns on — the bound key, auto-start, privacy, the
 * reason a broadcast is out. The pin stays the one answer to "which broadcast do my actions apply
 * to", and this panel says so out loud when the operator's choice and the airing marker point at
 * different broadcasts.
 */
export function BroadcastList({
  apiEnabled,
  pin,
  onPinned,
  manage = false,
  eligibility = null,
  streams = [],
  categories = [],
}: Props) {
  // Read once, at the top: `false` and `null` differ in what the panel says, but not in whether
  // it may spend quota.
  const paused = apiEnabled === false;
  // YouTube is refusing this channel's writes, so an edit would be collected and then turned
  // down. Said in the same words Prepare uses, rather than a second explanation for one fact.
  const riding = eligibility?.mode === "riding";
  const known = apiEnabled !== null;
  const [listing, setListing] = useState<BroadcastListing | null>(cached);
  const [error, setError] = useState<string | null>(null);
  /**
   * Whether a read has ever finished here, however it finished. The skeleton's condition, and
   * deliberately not derived from `error`: a failed first read leaves the panel with no listing,
   * and clearing that error later — picking a target, closing a dialog — would otherwise take the
   * whole panel back to a skeleton that animates forever with no read in flight.
   */
  const [settled, setSettled] = useState(cached !== null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  // The link last copied, so exactly one row says "Copied" — two rows claiming it is a lie about
  // what is actually on the clipboard. It expires (see `useCopied`): a row that says "Copied"
  // for the rest of the session is no longer describing anything that just happened.
  const [copiedUrl, setCopiedUrl] = useCopied();
  // The row the delete question is up for, and the one currently being deleted (issue 071).
  // Held as the entry rather than as a flag: the dialog names the broadcast, and a dialog that
  // says "this one" is not a confirmation of anything.
  const [asking, setAsking] = useState<BroadcastListEntry | null>(null);
  /** The row whose edit form is open. The id, not the entry: the form reads its own copy. */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  /** What the last deletion did beyond removing the row — currently, whether it cleared the pin. */
  const [aftermath, setAftermath] = useState<string | null>(null);
  // The link a copy failed on. Held as the URL rather than as a sentence, because the sentence
  // asks the operator to select the link and the row never shows one — only the id and a button.
  const [uncopiedUrl, setUncopiedUrl] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      cached = await api.broadcasts.list();
      setListing(cached);
    } catch (err) {
      // Left as-is, not emptied: an empty list means "this channel has no broadcasts", which
      // reads as a real answer. A failed read is not evidence of anything.
      setError(
        err instanceof Error ? err.message : "Could not read the broadcast list.",
      );
    } finally {
      setLoading(false);
      setSettled(true);
    }
  }

  /**
   * Selecting a row **sets the pin** — it does not open a second notion of "the chosen
   * broadcast" (issue 058, PRD-16 §8). The listing is deliberately not re-read afterwards: the
   * channel has not changed, only where this app writes, and a re-read would spend the panel's
   * three quota units on every pick.
   */
  async function choose(entry: BroadcastListEntry | null) {
    setSaving(true);
    setError(null);
    try {
      await api.target.pin(entry?.id ?? null, entry?.title ?? null);
      onPinned();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the target.");
    } finally {
      setSaving(false);
    }
  }

  /**
   * Takes a broadcast off the channel, on a press the operator has already answered a question
   * about (issue 071). Any row, whatever created it: the automatic sweep is what may only touch
   * app-created broadcasts, and this is not the sweep.
   */
  async function remove(entry: BroadcastListEntry) {
    setAsking(null);
    setDeletingId(entry.id);
    setError(null);
    setAftermath(null);
    try {
      const result = await api.broadcasts.remove(entry.id);
      // Said out loud rather than left to be noticed: the pin was the answer to "where do my
      // actions land", and it has just been cleared. Falling back to choosing automatically in
      // silence is the app quietly picking a different broadcast to write to.
      if (result.pinCleared) {
        setAftermath(
          `“${entry.title}” was the target, so actions now choose automatically. Pick another row if that is not what you want.`,
        );
        onPinned();
      }
      // Re-read, because the row is the evidence and it is no longer true — and because removing
      // a broadcast can change which of the rest will air.
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the broadcast.");
    } finally {
      setDeletingId(null);
    }
  }

  /** Puts the audience's link on the clipboard, or shows the link so it can be taken by hand. */
  function copy(url: string) {
    // Read the API out before using it: this app is normally reached over plain HTTP on the LAN,
    // and there `navigator.clipboard` is not merely a failing promise but absent entirely. An
    // optional call on it short-circuits the whole chain, so the button would do nothing at all
    // and the fallback below — the one thing that leaves the operator a link — would never be
    // shown.
    const clipboard = navigator.clipboard;
    // Telling someone to copy the link by hand only helps if there is a link on the screen: the
    // row shows the broadcast's id and a button, never the URL. So the failure renders the URL
    // itself, which is also the whole of the recovery.
    const failed = () => setUncopiedUrl(url);
    if (!clipboard) {
      failed();
      return;
    }
    void clipboard.writeText(url).then(() => {
      setUncopiedUrl(null);
      setCopiedUrl(url);
    }, failed);
  }

  useEffect(() => {
    if (apiEnabled !== true) return;
    // Already read this session: the listing outlives the component on purpose (see `cached`).
    if (listing) return;
    void load();
  }, [apiEnabled, listing]);

  const warning = listing ? disagreement(listing, pin) : null;
  /**
   * Nothing has ever arrived in this panel and no read has come back yet — the one state a
   * skeleton belongs in. Not `loading`: a Refresh is also loading, and it keeps its rows.
   */
  const firstPaint = !listing && !settled;

  return (
    <section className="panel">
      <div className="panel__head">
        {/* Two questions, two names. Live asks which broadcast wins tonight; this page holds
            the channel's collection and is where one is acted on. */}
        <h2>{manage ? "Broadcasts" : "What will air"}</h2>
        <div className="panel__head-actions">
          {listing ? (
            <span className="rundown__cost mono" title="What this read cost against today's YouTube budget">
              {listing.quotaUnits} quota units
            </span>
          ) : null}
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => void load()}
            disabled={loading || apiEnabled !== true}
            title={paused ? "YouTube API is paused" : undefined}
          >
            {loading ? "Reading…" : "Refresh list"}
          </button>
        </div>
      </div>
      <div className="panel__body">
        {paused ? (
          <p className="patch__lede">
            The YouTube API is paused, so the broadcast list is not being read. Resume it to
            see {manage ? "the channel's broadcasts" : "which broadcast will air"}.{" "}
            {/* The one sentence the retired Edit target panel said that this list did not
                (issue 072). A paused install still has a pin, and the question it answers —
                "where do my actions land when I switch this back on" — is unanswerable from a
                list that is not being read. */}
            {pin
              ? `Actions will target “${pin.label ?? pin.id}” once you resume.`
              : "Nothing is pinned, so actions will choose automatically once you resume."}
          </p>
        ) : !known ? (
          <p className="patch__empty">Waiting for the connection…</p>
        ) : (
          <>
            {error ? <p className="patch__error">{error}</p> : null}

            {aftermath ? (
              <p className="patch__lede" role="status">
                {aftermath}
              </p>
            ) : null}

            {uncopiedUrl ? (
              <p className="patch__error rundown__uncopied" role="status">
                Could not reach the clipboard — here is the link, copy it by hand:{" "}
                <code className="mono prep__link-url">{uncopiedUrl}</code>
              </p>
            ) : null}

            {listing ? (
              <p className={`rundown__verdict rundown__verdict--${verdictTone(listing)}`}>
                {listing.verdict}
              </p>
            ) : null}

            {/* Exactly one sentence about where actions land: the specific warning when the
                pin and the airing marker disagree, the general on-air lede otherwise. Two at
                once is how an operator learns to skip both (issue 072). */}
            {listing ? (
              warning ? (
                <p className="rundown__disagree" role="status">
                  {warning}
                </p>
              ) : listing.entries.some((e) => e.isLive) ? (
                <p className="patch__lede">
                  You are on air. Edits go to the live broadcast until it ends, whatever is
                  targeted here.
                </p>
              ) : null
            ) : null}

            {manage && riding ? (
              <p className="patch__lede">
                YouTube will not let this channel change broadcasts, so editing is off. Make the
                change in YouTube Studio and this app will follow it.
              </p>
            ) : null}

            {listing && listing.encoderSource === "only-key" ? (
              <p className="patch__lede">
                Read against “{listing.encoderStreamTitle}”, the channel's only ingestion key.
              </p>
            ) : null}

            {/* The list has never been read: grey bars in the shape of the rows, and the
                verdict line above them, rather than a sentence where the answer will be. The
                radio group waits with them — a "choose automatically" row on its own, above
                nothing, reads as the whole answer (issue 073). */}
            {firstPaint ? (
              <Skeleton variant="rundown" label="Reading the channel…" rows={3} />
            ) : (
            <>
            {/* Rendered whether or not the listing could be read: when the read fails, the pin
                is still in force and clearing it is the only way out, so the group must not
                depend on the API answering (issue 072). */}
            <div role="radiogroup" aria-label="Broadcast to target">
              <ul className="rundown">
                {/* Letting the app choose is a row in the same group, not a button off to the
                    side: it is one of the answers to "which broadcast do actions write to", and
                    as an outside control it left the group with nothing checked whenever no pin
                    was set — the state most installs sit in. Listed even when the channel has
                    no broadcasts, because a pin on a deleted one still needs a way back. */}
                <AutomaticRow
                  selected={pin === null}
                  disabled={saving}
                  onSelect={() => void choose(null)}
                />
                {listing?.entries.map((e) => (
                  <Row
                    key={e.id}
                    entry={e}
                    contested={listing.contested}
                    pinned={pin?.id === e.id}
                    disabled={saving}
                    onSelect={() => void choose(e)}
                    manage={manage}
                    copied={copiedUrl === watchUrl(e.id)}
                    onCopy={() => copy(watchUrl(e.id))}
                    deleting={deletingId === e.id}
                    onDelete={() => setAsking(e)}
                    editable={!riding}
                    onEdit={() => setEditingId(e.id)}
                  />
                ))}
              </ul>
            </div>

            {editingId ? (
              <EditBroadcastModal
                broadcastId={editingId}
                streams={streams}
                categories={categories}
                onClose={() => setEditingId(null)}
                // Re-read, because a retimed broadcast can hand the automatic choice to a
                // different row — and that consequence is what the operator came here to see.
                onSaved={() => void load()}
              />
            ) : null}

            <DeleteBroadcastDialog
              subject={asking ? subjectFor(asking) : null}
              onCancel={() => setAsking(null)}
              onConfirm={() => void remove(asking!)}
            />

            {listing && listing.entries.length === 0 ? (
              <p className="patch__empty">
                No upcoming or live broadcasts on the channel.{" "}
                {manage ? "Prepare one on the Schedule page, or go live." : "Schedule one in YouTube Studio, or go live."}
              </p>
            ) : null}
            </>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** The "let the app decide" answer, sitting in the same group as the broadcasts it competes with. */
function AutomaticRow({
  selected,
  disabled,
  onSelect,
}: {
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <li className={`rundown__row${selected ? " rundown__row--pinned" : ""}`}>
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        className="rundown__pick"
        disabled={disabled}
        onClick={onSelect}
        title="Let the app rank the waiting broadcasts and edit the one closest to going live"
      >
        <span className="lamp lamp--idle" aria-hidden="true" />
        <span className="rundown__meta">
          <span className="rundown__head">
            <span className="rundown__title">Choose automatically</span>
            {selected ? (
              <span className="rundown__flag rundown__flag--pinned">Target</span>
            ) : null}
          </span>
          <span className="rundown__facts">
            <span>Edits whichever broadcast is closest to going live.</span>
          </span>
        </span>
      </button>
    </li>
  );
}

interface RowProps {
  entry: BroadcastListEntry;
  contested: boolean;
  /** True when this is the broadcast actions write to — the pin, not the airing marker. */
  pinned: boolean;
  disabled: boolean;
  onSelect: () => void;
  /** Whether this row carries the actions, or only the evidence (issue 069). */
  manage: boolean;
  copied: boolean;
  onCopy: () => void;
  /** True while this row's deletion is in flight. */
  deleting: boolean;
  /** Opens the question. The press itself is never the deletion (issue 071). */
  onDelete: () => void;
  /** False in riding mode, where YouTube refuses the write this form would make (issue 070). */
  editable: boolean;
  onEdit: () => void;
}

function Row({
  entry,
  contested,
  pinned,
  disabled,
  onSelect,
  manage,
  copied,
  onCopy,
  deleting,
  onDelete,
  editable,
  onEdit,
}: RowProps) {
  const marked = entry.willAir;
  // Never offered for a broadcast that has been on air: it is a recording people may still be
  // watching, and deleting it takes that away rather than tidying up. The guard is about the
  // artifact, not about who created it, so it applies to every row alike (issue 071). The server
  // refuses it too — this only keeps the button off a press that would be refused.
  const aired = entry.isLive || AIRED_LIFECYCLE_STATES.has(entry.lifeCycleStatus ?? "");
  return (
    <li
      className={`rundown__row${marked ? ` rundown__row--${contested && !entry.isLive ? "contested" : "airs"}` : ""}${pinned ? " rundown__row--pinned" : ""}`}
      aria-label={entry.title}
    >
      <button
        type="button"
        role="radio"
        aria-checked={pinned}
        className="rundown__pick"
        disabled={disabled || entry.isLive}
        onClick={onSelect}
        title={
          entry.isLive
            ? "On air — actions edit the live broadcast whatever is targeted"
            : "Send this app's actions to this broadcast"
        }
      >
        <span
          className={`lamp ${entry.isLive ? "lamp--live" : marked ? (contested ? "lamp--warn" : "lamp--ready") : "lamp--idle"}`}
          aria-hidden="true"
        />
        <span className="rundown__meta">
          <span className="rundown__head">
            <span className="rundown__title">{entry.title}</span>
            {pinned ? (
              <span className="rundown__flag rundown__flag--pinned">Target</span>
            ) : null}
            {entry.isLive ? (
              <span className="rundown__flag rundown__flag--live">On air</span>
            ) : marked ? (
              <span className={`rundown__flag rundown__flag--${contested ? "contested" : "airs"}`}>
                {contested ? "Competing" : "Will air"}
              </span>
            ) : null}
            {/* PRD-18: on the encoder's key, and this app did not make it — usually Studio's, made
                when its Stream tab was opened. Flagged so the operator can delete it here; the
                app never deletes it on its own. */}
            {entry.leftover ? (
              <span
                className="rundown__flag rundown__flag--leftover"
                title="On the key OBS pushes to, and this app did not make it. Usually YouTube Studio made it when its Stream tab was opened. If it starts on its own it can air instead of yours. Delete it here if it is not tonight's show."
              >
                Not made here
              </span>
            ) : null}
          </span>
          <span className="rundown__facts">
            <span>{when(entry.scheduledStartTime)}</span>
            <span>{entry.boundStreamTitle ?? "No ingestion key"}</span>
            <span>{entry.autoStart ? "Auto-start on" : "Auto-start off"}</span>
            <span>{PRIVACY[entry.privacyStatus ?? ""] ?? "Privacy unknown"}</span>
          </span>
          {entry.reason ? <span className="rundown__reason">{entry.reason}</span> : null}
        </span>
      </button>
      {/* The id and the actions share the right edge: the id is what a row is identified by in
          Studio and in the activity log, and the actions are what is done to the thing it
          names. On the read-only list the column is the id alone, exactly as it was. */}
      <span className="rundown__aside">
        <span className="patch__id mono">{entry.id}</span>
        {manage ? (
          <span className="rundown__actions">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onCopy}
              title="Copy the audience's link to this broadcast"
            >
              {copied ? "Copied" : "Copy link"}
            </button>
            {/* Offered on every row, a live one included: title, description, the times,
                privacy and category are editable in every lifecycle state, and correcting a
                title that is already on air is the edit this app exists for. What the row's
                state closes is the setup half, and the form says so itself (issue 070). */}
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onEdit}
              disabled={disabled || !editable}
              title={
                editable
                  ? "Change this broadcast's title, times, privacy or setup"
                  : "YouTube will not let this channel change broadcasts right now"
              }
            >
              Edit
            </button>
            {/* Offered whatever created the broadcast (issue 071). What the app did not make it
                cannot vouch for, and the question says so — but a human choosing a row is not
                the unattended sweep, which still only ever touches what this app created. */}
            {aired ? null : (
              <button
                type="button"
                className="btn btn--ghost btn--sm rundown__del"
                onClick={onDelete}
                disabled={disabled || deleting}
                title="Delete this broadcast from YouTube"
              >
                {deleting ? "Deleting…" : "Delete"}
              </button>
            )}
          </span>
        ) : null}
      </span>
    </li>
  );
}

/**
 * The one thing a list and a pin can say at the same time that is worse than either alone:
 * **your actions are going somewhere other than what is about to air** (issue 058). Said out
 * loud, because both halves look correct on their own — the marker is right, the pin is right,
 * and only the pair is wrong.
 *
 * Silent when they agree, when nothing is pinned, and when nothing qualifies to air: the verdict
 * above already carries the last case, and repeating it here would train the operator to skip
 * this line on the night it matters.
 *
 * A message rather than an element, so the caller can tell whether it has anything to say and
 * stand the general on-air lede down in its favour (issue 072).
 */
function disagreement(listing: BroadcastListing, pin: TargetPin | null): string | null {
  if (!pin) return null;
  const name = pin.label ?? pin.id;
  if (!listing.entries.some((e) => e.id === pin.id)) {
    return `Actions target “${name}”, which is no longer on the channel. Pick a row below, or choose automatically.`;
  }
  const airing = listing.entries.filter((e) => e.willAir);
  if (airing.length === 0 || airing.some((e) => e.id === pin.id)) return null;
  const others = airing.map((e) => `“${e.title}”`).join(" and ");
  // A live broadcast is not merely "what will air" — it is where the server sends every action,
  // pin or no pin (`resolveTarget` returns the active broadcast before it ever reads the pin).
  // So the warning has to be the opposite one: the edit lands on the broadcast on air, not on
  // the one the operator picked.
  const live = airing.filter((e) => e.isLive);
  if (live.length > 0) {
    const onAir = live.map((e) => `“${e.title}”`).join(" and ");
    return `Actions target “${name}”, but ${onAir} ${live.length > 1 ? "are" : "is"} on air — edits go to the live broadcast until it ends, not to “${name}”.`;
  }
  return `Actions target “${name}”, but ${others} ${airing.length > 1 ? "are" : "is"} what will air. Editing “${name}” will not change what viewers see.`;
}

/** Which lamp colour the verdict itself carries — the answer's shape, not its severity. */
function verdictTone(listing: BroadcastListing): "airs" | "warn" {
  // Already airing settles it — unless two broadcasts are, which is exactly what `contested`
  // carries for a live channel. Same order the server states the verdict in.
  if (listing.contested) return "warn";
  if (listing.entries.some((e) => e.isLive)) return "airs";
  if (listing.encoderSource === "unknown" || listing.encoderSource === "dangling")
    return "warn";
  return listing.entries.some((e) => e.willAir) ? "airs" : "warn";
}

/**
 * A listing row, read as something to be deleted (issue 071).
 *
 * The watch link is built from the id rather than carried on the row, because the listing has
 * never carried one — `watchUrl` is the single place this app spells that address.
 */
function subjectFor(entry: BroadcastListEntry): DeleteSubject {
  return {
    title: entry.title,
    watchUrl: watchUrl(entry.id),
    privacyStatus: entry.privacyStatus,
    appCreated: entry.appCreated,
  };
}

/** YouTube's privacy values, said the way an operator would say them. */
const PRIVACY: Record<string, string> = {
  public: "Public",
  unlisted: "Unlisted",
  private: "Private",
};

function when(iso: string | null): string {
  if (!iso) return "No start time";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "No start time";
  const mins = Math.round((at.getTime() - Date.now()) / 60000);
  const stamp = at.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  if (mins >= -1 && mins <= 1) return `Starts about now · ${stamp}`;
  const rel =
    Math.abs(mins) < 90 ? `${Math.abs(mins)} min` : `${Math.round(Math.abs(mins) / 60)} h`;
  return mins > 0 ? `In ${rel} · ${stamp}` : `Due ${rel} ago · ${stamp}`;
}
