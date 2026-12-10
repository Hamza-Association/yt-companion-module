import { describe, expect, it } from "vitest";
import { isolate } from "@app/shared";
import type { Preset } from "../api.js";
import { FILL_NOTE, FILL_NOTE_ALL_REQUIRED, fillStepView, missingWarning, templateParts } from "./fillStep.js";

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

const byName = (view: ReturnType<typeof fillStepView>, name: string) => view.vars.find((v) => v.name === name)!;

// Spec 4.12, the fill step.
describe("fillStepView", () => {
  it("offers the default, 'required' or 'leave blank for fallback' as example text", () => {
    const view = fillStepView(
      preset({
        title: "Lesson {ep|1}: {topic}",
        description: "With {speaker}",
        descriptionFallback: "A lesson at the mosque.",
      }),
      {},
    );
    expect(byName(view, "ep").placeholder).toBe("1");
    // A required box has no example text: its one hint, "Required", sits under it.
    expect(byName(view, "topic").placeholder).toBe("");
    expect(byName(view, "speaker").placeholder).toBe("leave blank for fallback");
  });

  it("makes a variable optional once its field has a whole-sentence fallback", () => {
    const required = fillStepView(preset({ title: "Lesson {topic}" }), {});
    expect(byName(required, "topic").required).toBe(true);
    const optional = fillStepView(preset({ title: "Lesson {topic}", titleFallback: "Lesson" }), {});
    expect(byName(optional, "topic").required).toBe(false);
  });

  it("marks a required variable left blank as invalid, and not once it has a value", () => {
    const p = preset({ title: "Lesson {topic}" });
    expect(byName(fillStepView(p, {}), "topic").invalid).toBe(true);
    expect(byName(fillStepView(p, { topic: "   " }), "topic").invalid).toBe(true);
    expect(byName(fillStepView(p, { topic: "Patience" }), "topic").invalid).toBe(false);
  });

  it("says where each value will come from: typed, default or fallback", () => {
    const p = preset({
      title: "{ep|1} · {topic}",
      description: "{speaker}",
      descriptionFallback: "At the mosque.",
    });
    const view = fillStepView(p, { topic: "Patience" });
    expect(byName(view, "topic").source).toBe("provided");
    expect(byName(view, "ep").source).toBe("default");
    expect(byName(view, "speaker").source).toBe("fallback");
    expect(byName(view, "topic").note).toMatch(/typed/i);
    expect(byName(view, "ep").note).toMatch(/default/i);
    expect(byName(view, "speaker").note).toMatch(/fallback/i);
  });

  it("keeps a default a default when another variable leaves the field without a value", () => {
    const view = fillStepView(preset({ title: "درس الفقه: {book|عمدة الفقه} — الدرس {lesson}" }), {});
    expect(byName(view, "book").source).toBe("default");
    expect(byName(view, "book").note).toBe(`Blank, so it uses the default “${isolate("عمدة الفقه")}”.`);
    expect(byName(view, "lesson").source).toBe("missing");
  });

  it("says which field still falls back as a whole, and that the value is used elsewhere", () => {
    const p = preset({
      title: "{topic} — {speaker|the imam}",
      titleFallback: "Weekly lesson",
      description: "With {speaker|the imam}",
    });
    const blank = fillStepView(p, {});
    expect(byName(blank, "speaker").source).toBe("default");
    expect(byName(blank, "speaker").note).toBe(
      `Blank, so it uses the default “${isolate("the imam")}”. The title uses the fallback text until every value is filled.`,
    );
    const typed = fillStepView(p, { speaker: "Yusuf" });
    expect(byName(typed, "speaker").note).toBe(
      "Uses what you typed. The title uses the fallback text until every value is filled.",
    );
    const complete = fillStepView(p, { speaker: "Yusuf", topic: "Patience" });
    expect(byName(complete, "speaker").note).toBe("Uses what you typed.");
  });

  it("counts a value needed when a field gives it no default, even if another field does", () => {
    // The server resolves each field on its own: {speaker} in the title is unresolved when blank.
    const view = fillStepView(preset({ title: "درس {topic} — {speaker}", description: "With {speaker|the imam}" }), {});
    expect(byName(view, "speaker").source).toBe("missing");
    expect(byName(view, "speaker").note).toBe("Required");
    expect(byName(view, "speaker").placeholder).toBe("");
    expect(byName(view, "speaker").invalid).toBe(true);
    expect(view.missing).toContain("speaker");
  });

  it("calls a required blank missing", () => {
    const view = fillStepView(preset({ title: "Lesson {topic}" }), {});
    expect(byName(view, "topic").source).toBe("missing");
    expect(byName(view, "topic").note).toBe("Required");
  });

  it("resolves the preview as the operator types, Arabic included", () => {
    const p = preset({ title: "درس {topic}", description: "مع {speaker}\nWith {speaker}" });
    const view = fillStepView(p, { topic: "الصبر", speaker: "الشيخ يوسف" });
    expect(view.title).toBe("درس الصبر");
    expect(view.description).toBe("مع الشيخ يوسف\nWith الشيخ يوسف");
    expect(view.missing).toEqual([]);
    expect(view.missingWarning).toBeNull();
  });

  it("warns about values that have no value and no fallback, and stops once answered", () => {
    const p = preset({ title: "{topic} with {speaker}" });
    expect(fillStepView(p, {}).missingWarning).toBe(missingWarning(["topic", "speaker"]));
    expect(fillStepView(p, {}).titleMissing).toBe(true);
    expect(fillStepView(p, {}).descriptionMissing).toBe(false);
    expect(fillStepView(p, { topic: "a", speaker: "b" }).missingWarning).toBeNull();
  });

  it("asks only for the title's missing values: a description that cannot be built is kept", () => {
    // The server applies the press with the description left as the broadcast has it, so a value
    // only the description needs is not required, and its absence stops nothing.
    const p = preset({ title: "Lesson {topic}", description: "With {speaker}" });
    const view = fillStepView(p, { topic: "Patience" });
    expect(byName(view, "speaker").required).toBe(false);
    expect(byName(view, "speaker").invalid).toBe(false);
    expect(byName(view, "speaker").source).toBe("kept");
    expect(byName(view, "speaker").note).toMatch(/description stays as it is/i);
    expect(view.missing).toEqual([]);
    expect(view.missingWarning).toBeNull();
    expect(view.descriptionMissing).toBe(true);
    // The title's own values are still required.
    expect(byName(fillStepView(p, {}), "topic").required).toBe(true);
    expect(fillStepView(p, {}).missingWarning).toBe(missingWarning(["topic"]));
  });

  it("still asks for a value the title needs when the description needs it too", () => {
    const view = fillStepView(preset({ title: "Lesson {n}", description: "Lesson {n} tonight" }), {});
    expect(byName(view, "n").required).toBe(true);
    expect(byName(view, "n").source).toBe("missing");
    expect(view.missingWarning).toBe(missingWarning(["n"]));
  });

  it("lists variables in the order they appear", () => {
    const view = fillStepView(preset({ title: "{b} {a}", description: "{c} {a}" }), {});
    expect(view.vars.map((v) => v.name)).toEqual(["b", "a", "c"]);
  });
});

describe("templateParts", () => {
  it("splits a raw title into text and named variables", () => {
    expect(templateParts("درس {topic} — {speaker|الشيخ يوسف}")).toEqual([
      { text: "درس " },
      { variable: "topic" },
      { text: " — " },
      { variable: "speaker" },
    ]);
  });

  it("reads escaped braces and empty braces as text, as the template engine does", () => {
    expect(templateParts("{{literal}} {} {x")).toEqual([{ text: "{literal} {} {x" }]);
  });

  it("returns plain text whole", () => {
    expect(templateParts("Isha prayer")).toEqual([{ text: "Isha prayer" }]);
  });
});

describe("missingWarning", () => {
  it("is singular for one name and plural for several, each name isolated", () => {
    expect(missingWarning(["topic"])).toBe(`${isolate("topic")} needs a value. Nothing was applied.`);
    expect(missingWarning(["topic", "speaker"])).toBe(
      `${isolate("topic")} and ${isolate("speaker")} need a value. Nothing was applied.`,
    );
    expect(missingWarning(["a", "b", "c"])).toBe(
      `${isolate("a")}, ${isolate("b")} and ${isolate("c")} need a value. Nothing was applied.`,
    );
  });
});

describe("the note", () => {
  const p = (title: string) => ({ title, description: "", titleFallback: null, descriptionFallback: null });

  // Tester report 4, item 25: "A blank box uses the example shown in it" over a required box with
  // no example in it.
  it("speaks of the example only when a box shows one", () => {
    expect(fillStepView(p("Lesson {topic|fiqh}"), {}).note).toBe(FILL_NOTE);
    expect(fillStepView(p("Lesson {topic}"), {}).note).toBe(FILL_NOTE_ALL_REQUIRED);
    expect(fillStepView(p("Lesson {topic} with {speaker|the imam}"), {}).note).toBe(FILL_NOTE);
  });

  it("no longer speaks of a greyed default", () => {
    expect(FILL_NOTE).not.toMatch(/grey/i);
    expect(FILL_NOTE).toMatch(/^A blank box uses the example shown in it\./);
  });
});
