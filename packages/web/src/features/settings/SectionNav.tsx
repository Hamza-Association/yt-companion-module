import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SettingsSection } from "../../lib/settings.js";

/**
 * Brings a section into view and puts focus on its heading, so a keyboard or screen-reader user
 * lands where the link said. Returns false while the section is not on the page yet.
 */
export function focusSection(id: string): boolean {
  const section = document.getElementById(id);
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
export function useHashFocus(): void {
  const { hash } = useLocation();
  useEffect(() => {
    const id = decodeURIComponent(hash.replace(/^#/, ""));
    if (!id) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = () => {
      if (focusSection(id) || Date.now() - started > LOOK_FOR_MS) return;
      timer = setTimeout(attempt, 100);
    };
    attempt();
    return () => clearTimeout(timer);
  }, [hash]);
}

/** A link to another section of this page: it scrolls there and focuses the heading. */
export function SectionLink({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) {
  const navigate = useNavigate();
  return (
    <a
      href={`#${to}`}
      className={className ?? "text-primary underline-offset-4 hover:underline"}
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
 * The jump list at the top of Settings: one link per section this session can see. Plain links,
 * so they work with the keyboard and on a phone, wrap at 360 px, and leave the address bar
 * pointing at the section (replaced, not added to history).
 */
export function SectionNav({ sections }: { sections: SettingsSection[] }) {
  return (
    <nav aria-label="Settings sections" className="rounded-xl bg-card px-4 py-3 text-sm ring-1 ring-foreground/10">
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
  );
}
