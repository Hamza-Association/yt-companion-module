import { describe, expect, it } from "vitest";
import { layoutText, measureLine, renderTextPng, startsRtl, type Measure } from "./titleImage.js";

/** A base64 string whose bytes start with the PNG magic number. */
function isPng(base64: string): boolean {
  return Buffer.from(base64, "base64").subarray(0, 4).toString("hex") === "89504e47";
}

describe("renderTextPng", () => {
  it("renders Latin text to a PNG", () => {
    const png = renderTextPng("Custom", "slug");
    expect(png).not.toBeNull();
    expect(isPng(png!)).toBe(true);
  });

  it("renders Arabic text to a PNG (shaped, not tofu)", () => {
    const png = renderTextPng("أنوار الصحيح", "title");
    expect(png).not.toBeNull();
    expect(isPng(png!)).toBe(true);
  });

  it("returns null for empty or whitespace text", () => {
    expect(renderTextPng("", "slug")).toBeNull();
    expect(renderTextPng("   ", "title")).toBeNull();
  });

  it("memoizes: same text+kind returns the identical string", () => {
    const a = renderTextPng("عنوان البث المباشر", "title");
    const b = renderTextPng("عنوان البث المباشر", "title");
    expect(a).toBe(b);
  });

  it("draws text that needs three lines differently per variant", () => {
    // Both start at the deck's text size; only the title may take more than two lines.
    const text = "درس الفقه: أحكام الصيام";
    expect(renderTextPng(text, "slug")).not.toBe(renderTextPng(text, "title"));
  });

  it("handles a very long title without throwing (ellipsized)", () => {
    const long = "كلمة ".repeat(80);
    const png = renderTextPng(long, "title");
    expect(png).not.toBeNull();
    expect(isPng(png!)).toBe(true);
  });
});

// A stand-in font: every character is 0.6 of the size wide, so the layout rules can be checked
// without depending on a real font's widths.
const mono: Measure = (text, size) => [...text.replace(/[\u200E\u200F]/g, "")].length * size * 0.6;
const INNER = 68; // the 72 px key less its padding

describe("layoutText", () => {
  it("keeps one size and cuts a word too wide for the key short, never splitting it", () => {
    // 9 letters at 15 px is 81 px wide. The old code drew it split ("الصيا" / "م"), breaking the
    // joined letter forms, and the font size changed from key to key.
    const { lines, size } = layoutText("المجاهدين", "slug", mono);
    expect(size).toBe(15);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe("المجاه…");
    expect(mono(lines[0], size)).toBeLessThanOrEqual(INNER);
  });

  it("keeps every line inside the key, ending text that doesn't fit in an ellipsis", () => {
    // The old code checked line count and width only: four 22 px lines (101 px) spilled off a 60 px box.
    for (const [text, kind] of [
      ["درس الفقه: أحكام الصيام", "title"],
      ["خطبة الجمعة: الصبر عند البلاء", "title"],
      ["صلاة العشاء - الشيخ سعد الشهوبي", "title"],
      ["Hz. Hamza Cami | جامع حمزة is live", "title"],
      ["خطبة الجمعة", "slug"],
    ] as const) {
      for (const measure of [mono, measureLine]) {
        const { lines, size } = layoutText(text, kind, measure);
        expect(size).toBe(startsRtl(text) ? 15 : 13);
        expect(lines.length * size * 1.2, text).toBeLessThanOrEqual(INNER);
        for (const line of lines) expect(measure(line, size), line).toBeLessThanOrEqual(INNER);
        const shown = lines.join(" ");
        // (the … may carry a direction mark after it: see the next tests)
        if (shown !== text) expect(shown, text).toMatch(/…[\u200E\u200F]?$/);
      }
    }
  });

  it("never cuts a word that fits the key on its own", () => {
    // "KHUTBAH" fits a line, "KHUTBAH…" doesn't: it goes whole rather than as "KHUTBA…"
    expect(layoutText("FRIDAY KHUTBAH LIVE", "slug", measureLine).lines).toEqual(["FRIDAY…"]);
    for (const [text, kind] of [
      ["FRIDAY KHUTBAH LIVE", "slug"],
      ["الشيخ المستغفرين بالأسحار", "slug"],
      ["صلاة العشاء - الشيخ سعد الشهوبي — الليلة الثانية عشرة من رمضان المبارك", "title"],
      ["Hz. Hamza Cami | جامع حمزة is live tonight with the whole community", "title"],
    ] as const) {
      const words = new Set(text.split(" "));
      const shown = layoutText(text, kind, measureLine).lines.join(" ").replace(/[…\u200E\u200F]/g, "");
      for (const word of shown.split(" ")) expect(words, `${text}: "${word}"`).toContain(word);
    }
  });

  it("puts the … at the cut end of a word written the other way from the line", () => {
    // In an English line an Arabic word ends on its left, so a right-to-left mark keeps the … there
    expect(layoutText("Live جامع حمزة الكبير جدا", "slug", mono).lines).toEqual(["Live", "جامع…\u200F"]);
    expect(layoutText("جامع Hamza Cami tonight", "slug", mono).lines.at(-1)).toMatch(/[A-Za-z]…\u200E$/);
    expect(layoutText("aaa bbbb ccc dddd eee", "slug", mono).lines.at(-1)).toBe("ccc…");
  });

  it("cuts text short at a word, not inside one", () => {
    // 8 letters fit a line at 13 px: the slug's second line can't take "ccc dddd…", so "dddd" goes whole.
    expect(layoutText("aaa bbbb ccc dddd eee", "slug", mono).lines).toEqual(["aaa bbbb", "ccc…"]);
  });

  it("gives a title more lines than a slug", () => {
    const text = "one two three four five six seven";
    const title = layoutText(text, "title", mono).lines;
    const slug = layoutText(text, "slug", mono).lines;
    expect(slug).toHaveLength(2);
    expect(title.length).toBeGreaterThan(slug.length);
    expect(slug.at(-1)).toMatch(/…$/);
  });

  it("shows a short label whole, Latin at 13 and Arabic at 15, to look the size of the deck's text", () => {
    expect(layoutText("Custom", "slug", measureLine)).toEqual({ size: 13, lines: ["Custom"], rtl: false });
    expect(layoutText("خطبة الجمعة", "slug", measureLine)).toMatchObject({ size: 15, rtl: true });
    expect(layoutText("خطبة الجمعة", "slug", measureLine).lines.join(" ")).toBe("خطبة الجمعة");
  });
});

describe("startsRtl", () => {
  it("follows the first letter, as dir=auto does", () => {
    expect(startsRtl("درس الفقه")).toBe(true);
    expect(startsRtl("12 درس")).toBe(true);
    expect(startsRtl("Hz. Hamza Cami | جامع حمزة is live")).toBe(false);
    expect(startsRtl("Custom")).toBe(false);
  });
});
