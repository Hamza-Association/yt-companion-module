import { cn } from "@/lib/utils";

/**
 * Text whose direction comes from its content, isolated from what surrounds it (spec 1.2, 8).
 * Every broadcast title, preset title and key name goes through this: an Arabic title then reads
 * right to left without dragging the English label, quote marks or numbers beside it along.
 */
export function Bidi({ children, className, ...props }: React.ComponentProps<"bdi">) {
  return (
    <bdi dir="auto" className={className} {...props}>
      {children}
    </bdi>
  );
}

/** A quoted title inside an English sentence: “…”, the title isolated. */
export function Quoted({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={className}>
      “<Bidi>{children}</Bidi>”
    </span>
  );
}

/** Multi-line text that takes its direction per line, as descriptions do. */
export function BidiLines({ className, ...props }: React.ComponentProps<"p">) {
  return <p dir="auto" className={cn("bidi-lines", className)} {...props} />;
}
