import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SAVE_RULE, anchorTarget, type SettingsSection } from "../../lib/settings.js";

/**
 * Brings a section (or a block inside one) into view and puts focus on its heading, so a keyboard
 * or screen-reader user lands where the link said. An old anchor whose card became a section
 * under a new name (`#app-defaults`) lands on that section. Returns false while it is not on the
 * page yet.
 */
export function focusSection(id: string): boolean {
  const section = document.getElementById(anchorTarget(id));
  if (!section) return false;
  const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  section.scrollIntoView?.({ block: "start", behavior: reduce ? "auto" : "smooth" });
  const heading = section.querySelector<HTMLElement>("[data-section-heading]") ?? section;
  heading.focus({ preventScroll: true });
  return true;
}

/** How long to keep looking for a section that renders after its data arrives. */
const LOOK_FOR_MS = 5_000;

/**
 * Arriving at `/settings#cross-site` (from the fill page, a notice, or a jump link) scrolls that
 * card into view and focuses its heading. The page is lazy and some cards wait on a read, so it
 * keeps looking for a few seconds rather than giving up on the first render.
 */
export function useHashFocus(land: (hash: string) => string = (h) => h): void {
  const { hash } = useLocation();
  useEffect(() => {
    const id = land(decodeURIComponent(hash.replace(/^#/, "")));
    if (!id) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = () => {
      if (focusSection(id) || Date.now() - started > LOOK_FOR_MS) return;
      timer = setTimeout(attempt, 100);
    };
    attempt();
    return () => clearTimeout(timer);
    // Keyed on the hash alone: the session the landing reads does not change while a page is open.
  }, [hash]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** A link to another section of this page: it scrolls there and focuses the heading. */
export function SectionLink({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) {
  const navigate = useNavigate();
  return (
    <a
      href={`#${to}`}
      className={className ?? "text-primary underline underline-offset-4"}
      onClick={(e) => {
        e.preventDefault();
        navigate({ hash: `#${to}` }, { replace: true, preventScrollReset: true });
        // Also when the hash is already this one, so a second press still goes there.
        focusSection(to);
      }}
    >
      {children}
    </a>
  );
}

/**
 * The jump list at the top of Settings: one link per section this session can see, and the save
 * rule, said once for the page. Plain links, so they work with the keyboard and on a phone, wrap
 * at 360 px, and leave the address bar pointing at the section (replaced, not added to history).
 */
export function SectionNav({ sections, saveRule = true }: { sections: SettingsSection[]; saveRule?: boolean }) {
  return (
    <div className="rounded-xl bg-card px-4 py-3 text-sm ring-1 ring-foreground/10">
      <nav aria-label="Settings sections">
        <p aria-hidden className="mb-2 text-xs font-medium text-muted-foreground">
          Jump to
        </p>
        <ul className="flex flex-wrap gap-1.5">
          {sections.map((s) => (
            <li key={s.id}>
              <SectionLink to={s.id} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "font-normal")}>
                {s.label}
              </SectionLink>
            </li>
          ))}
        </ul>
      </nav>
      {/* The one save rule for the whole page, said here instead of on each card. Left out for
          someone who can change none of those fields. */}
      {saveRule && <p className="mt-3 text-xs text-muted-foreground">{SAVE_RULE}</p>}
    </div>
  );
}
