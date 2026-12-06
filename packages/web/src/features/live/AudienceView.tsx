import { useEffect, useState } from "react";
import { ExternalLink, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useDashboard } from "../../app/dashboard.js";
import { describeWatch } from "../../lib/watch.js";

/** Spec 4.9, exact; "above" reworded, because Signal in sits beside this card on a wide screen. */
export const AUDIENCE_CAVEATS = [
  "This is the audience's view, seconds to a minute behind. It answers whether the show is out and looks right — not whether the audio just cut. Signal in answers that.",
  "Not on the encoder machine. Playing here costs the machine running OBS bandwidth and CPU, and the show's audio plays over itself.",
];

/**
 * Audience view (spec 4.9): check the show is out and looks right, as viewers see it. The player
 * loads only on the press, and is dropped when the broadcast ends.
 */
export function AudienceView() {
  const { state } = useDashboard();
  const [playing, setPlaying] = useState(false);
  const watch = state ? describeWatch(state.status) : null;
  const embedUrl = watch?.kind === "player" ? watch.embedUrl : null;

  // A new broadcast, or the end of this one, drops the player.
  useEffect(() => setPlaying(false), [embedUrl]);

  if (!state || !watch) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">Audience view</h2>
        </CardTitle>
        <CardDescription>What viewers see on YouTube right now.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {watch.kind === "waiting" && <p className="text-muted-foreground">{watch.why}</p>}
        {watch.kind === "studio" && (
          <>
            <p>{watch.why}</p>
            <div>
              <Button size="sm" variant="outline" asChild>
                <a href={watch.studioUrl} target="_blank" rel="noreferrer">
                  Open in YouTube Studio <ExternalLink data-icon="inline-end" aria-hidden />
                </a>
              </Button>
            </div>
          </>
        )}
        {watch.kind === "player" && (
          <>
            {playing ? (
              <>
                <div className="aspect-video overflow-hidden rounded-lg border bg-black">
                  <iframe
                    src={watch.embedUrl}
                    title="Audience view of the broadcast on air"
                    className="size-full"
                    allow="autoplay; encrypted-media; picture-in-picture"
                    allowFullScreen
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" asChild>
                    <a href={watch.watchUrl} target="_blank" rel="noreferrer">
                      Open on YouTube <ExternalLink data-icon="inline-end" aria-hidden />
                    </a>
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setPlaying(false)}>
                    <Square data-icon="inline-start" aria-hidden />
                    Stop playing
                  </Button>
                </div>
              </>
            ) : (
              <div>
                <Button size="sm" onClick={() => setPlaying(true)}>
                  <Play data-icon="inline-start" aria-hidden />
                  Play the audience's view
                </Button>
              </div>
            )}
            <ul className="grid gap-1 text-xs text-muted-foreground">
              {AUDIENCE_CAVEATS.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
