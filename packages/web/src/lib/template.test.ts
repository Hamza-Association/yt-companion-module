import { describe, expect, it } from "vitest";
import type { Preset } from "../api.js";
import { extractVars, resolvePresetText, templateLabel, templateSegments } from "./template.js";

function preset(over: Partial<Preset>): Preset {
  return {
    id: "p1",
    title: "",
    slug: "",
    description: "",
    privacyStatus: "public",
    category: null,
    streamBoundId: null,
    keepStream: false,
    titleFallback: null,
    descriptionFallback: null,
    ...over,
  };
}

describe("extractVars", () => {
  it("returns nothing for a plain preset", () => {
    expect(extractVars(preset({ title: "Live now", description: "no vars" }))).toEqual([]);
  });

  it("detects vars across title and description, deduped, in order", () => {
    const vars = extractVars(
      preset({ title: "Lesson {lesson} — {teacher}", description: "with {teacher}" }),
    );
    expect(vars.map((v) => v.name)).toEqual(["lesson", "teacher"]);
  });

  it("captures inline defaults and marks defaulted vars as not required", () => {
    const [v] = extractVars(preset({ title: "Ep {ep|1}" }));
    expect(v).toMatchObject({ name: "ep", default: "1", required: false });
  });

  it("marks a var required when its field has no fallback and no default", () => {
    const [v] = extractVars(preset({ title: "Lesson {lesson}" }));
    expect(v.required).toBe(true);
  });

  it("marks a var not required when every field it appears in has a fallback", () => {
    const [v] = extractVars(
      preset({ title: "Lesson {lesson}", titleFallback: "Lesson" }),
    );
    expect(v.required).toBe(false);
  });

  it("stays required when it appears in one fallback-less field even if another has fallback", () => {
    const [v] = extractVars(
      preset({
        title: "{x}",
        description: "{x}",
        descriptionFallback: "desc fallback",
      }),
    );
    expect(v.required).toBe(true);
  });
});

describe("resolvePresetText (preview)", () => {
  it("substitutes provided values", () => {
    const r = resolvePresetText(preset({ title: "Lesson {lesson}" }), { lesson: "41" });
    expect(r.title).toBe("Lesson 41");
    expect(r.resolvedVars).toContainEqual({ name: "lesson", value: "41", source: "provided" });
  });

  it("uses the inline default when blank", () => {
    const r = resolvePresetText(preset({ title: "Ep {ep|1}" }), {});
    expect(r.title).toBe("Ep 1");
    expect(r.resolvedVars[0].source).toBe("default");
  });

  it("falls back to the whole-sentence fallback when a var is unresolved", () => {
    const r = resolvePresetText(
      preset({ title: "Lesson {lesson} — Anwar", titleFallback: "Anwar" }),
      {},
    );
    expect(r.title).toBe("Anwar");
    expect(r.resolvedVars[0].source).toBe("fallback");
    expect(r.missing).toEqual([]);
  });

  it("reports missing when a var is unresolved and there is no fallback", () => {
    const r = resolvePresetText(preset({ title: "Lesson {lesson}" }), {});
    expect(r.missing).toEqual(["lesson"]);
  });
});

describe("templateSegments (showing a template as written)", () => {
  it("splits literal text from variables, keeping each variable's default", () => {
    expect(templateSegments("خطبة: {topic} — {speaker|الشيخ}")).toEqual([
      { literal: "خطبة: " },
      { ref: { name: "topic", default: null } },
      { literal: " — " },
      { ref: { name: "speaker", default: "الشيخ" } },
    ]);
  });

  it("reads doubled braces as literal braces, as the engine does", () => {
    expect(templateSegments("{{x}} {y}")).toEqual([{ literal: "{x} " }, { ref: { name: "y", default: null } }]);
  });

  it("returns nothing for empty text", () => {
    expect(templateSegments("")).toEqual([]);
  });
});

describe("templateLabel", () => {
  it("names each variable without its default, isolated, so mixed scripts keep their order", () => {
    expect(templateLabel("خطبة: {topic} — {speaker|الشيخ عبد الرحمن}")).toBe("خطبة: ⁨{topic}⁩ — ⁨{speaker}⁩");
  });

  it("leaves a plain title as it is", () => {
    expect(templateLabel("Isha prayer")).toBe("Isha prayer");
  });
});
