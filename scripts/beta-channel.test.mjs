// @ts-check
// The beta channel's wiring (RELEASING.md §Beta channel). electron-updater asks a beta install
// for `beta.yml`, and electron-builder only emits that file when the publish config carries
// `channel: beta` — so a beta build whose channel override silently went missing publishes
// `latest.yml`, every beta check 404s, and nobody notices until a tester reports no updates.
//
// It went missing for real. Nightly passed the override as `-c.publish.channel=beta` *alongside*
// `-c packages/desktop/electron-builder.yml`: both are the same yargs alias, so on Windows the
// path lost and electron-builder tried to read a config file literally named
// `.publish.channel=beta` (`ENOENT ... \.publish.channel=beta`). Nightly was red for six days.
// electron-builder's own test for that CLI syntax is marked `ifNotWindows`, so the collision is
// not something to lean on. The channel lives in a config file now, and one `-c` selects it.
//
// These assertions are about the wiring's shape — a build only proves itself on a real run, but
// every way this silently reverts (the override moving back onto the CLI, the child config
// forgetting to extend the base, nightly building the stable config) is readable from the files.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** @returns {any} */
const read = (/** @type {string} */ rel) => yaml.load(fs.readFileSync(path.join(root, rel), "utf8"));

const BASE = "packages/desktop/electron-builder.yml";
const BETA = "packages/desktop/electron-builder.beta.yml";

const base = read(BASE);
const beta = read(BETA);
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
/** @type {any} */
const nightly = yaml.load(fs.readFileSync(path.join(root, ".github/workflows/nightly.yml"), "utf8"));

/** Every `run:` line in a job, flattened. @returns {string[]} */
const runs = (/** @type {any} */ job) =>
  (job?.steps ?? []).flatMap((/** @type {any} */ s) => (s.run ? [String(s.run).trim()] : []));

const desktopJob = Object.values(nightly.jobs ?? {}).find((/** @type {any} */ j) =>
  runs(j).some((r) => r.includes("desktop:build")),
);

describe("the beta config", () => {
  it("names the beta channel, which is what makes electron-builder emit beta.yml", () => {
    expect(beta.publish.channel).toBe("beta");
  });

  // Deep-merged with the parent, so provider/owner/repo are inherited rather than copied — a
  // second copy of the publish block is a second place to update when the repo moves.
  it("inherits the rest of the build from the stable config instead of copying it", () => {
    expect(beta.extends).toBe(BASE);
    expect(Object.keys(beta)).toEqual(["extends", "publish"]);
    expect(beta.publish.provider).toBeUndefined();
  });

  it("leaves the stable config on the default channel, so a release still emits latest.yml", () => {
    expect(base.publish.channel).toBeUndefined();
  });
});

describe("the scripts that build each channel", () => {
  it("gives each channel exactly one -c, so the two can never collide on the CLI", () => {
    for (const script of [pkg.scripts["desktop:build"], pkg.scripts["desktop:build:beta"]]) {
      expect(script.match(/ -c[. ]/g)).toHaveLength(1);
      expect(script).not.toContain("-c.publish");
    }
  });

  it("points each script at its own config file", () => {
    expect(pkg.scripts["desktop:build"]).toContain(`-c ${BASE}`);
    expect(pkg.scripts["desktop:build:beta"]).toContain(`-c ${BETA}`);
  });

  // The two builds differ in one thing — the config — so everything before electron-builder is
  // shared. Duplicating the chain is how one channel quietly stops regenerating the changelog.
  it("shares every pre-build step between the two channels", () => {
    for (const script of [pkg.scripts["desktop:build"], pkg.scripts["desktop:build:beta"]]) {
      expect(script.startsWith("npm run desktop:prebuild && electron-builder")).toBe(true);
    }
  });
});

describe("nightly.yml", () => {
  it("builds the beta channel, not the stable one", () => {
    const build = runs(desktopJob).find((r) => r.includes("desktop:build"));
    expect(build).toContain("desktop:build:beta");
  });

  it("uploads the channel file a beta install actually asks for", () => {
    const upload = (desktopJob?.steps ?? []).find((/** @type {any} */ s) =>
      String(s.uses ?? "").startsWith("actions/upload-artifact"),
    );
    expect(String(upload.with.path)).toContain("release/beta.yml");
  });
});

// The feed is where installed apps fetch (unsigned) updates from. It pointed at the repo's old
// owner and name for months and worked only through GitHub's rename redirect — which ends the day
// anyone creates a repo under the old name, handing them the update channel. Pin it to the repo
// the releases are actually published in.
describe("the update feed", () => {
  it("points at the repo that publishes the releases, on both channels", () => {
    const base = /** @type {any} */ (read(BASE));
    expect(base.publish).toMatchObject({
      provider: "github",
      owner: "Hamza-Association",
      repo: "yt-companion-module",
    });
    // The beta config extends the base and must not carry a second copy that could drift.
    const beta = /** @type {any} */ (read(BETA));
    expect(beta.publish.owner).toBeUndefined();
    expect(beta.publish.repo).toBeUndefined();
  });
});

// Tester report 4: a manual (workflow_dispatch) Release run stamped no version, so its installer
// called itself 2.0.0 (the root package.json) and the updater offered v2.4.1 as newer. A run that
// is not a tag push now stamps a beta pre-release over the next patch, the identifier stable can
// still reach (an install of it follows newer betas and the next stable, never freezes).
describe("release.yml on a manual run", () => {
  /** @type {any} */
  const release = yaml.load(fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8"));
  const steps = /** @type {any[]} */ (release.jobs.desktop.steps);
  const dev = steps.find((s) => /not a tag|manual/i.test(String(s.name ?? "")) && String(s.run ?? "").includes("npm version"));

  it("stamps a version on a run that is not a tag push", () => {
    expect(dev, "a version step for manual runs").toBeTruthy();
    expect(String(dev.if)).toMatch(/!\s*startsWith\(github\.ref, 'refs\/tags\/'\)/);
  });

  it("stamps a beta pre-release over the next patch of the latest stable tag", () => {
    const run = String(dev.run);
    expect(run).toMatch(/--exclude "\*-\*"/);
    expect(run).toMatch(/patch \+ 1/);
    expect(run).toMatch(/-beta\./);
    expect(run).not.toMatch(/-(nightly|dev|manual)\./);
  });

  it("runs before the build, and the tag step still owns tag pushes", () => {
    const at = (/** @type {RegExp} */ re) => steps.findIndex((s) => re.test(String(s.run ?? "")));
    expect(steps.indexOf(dev)).toBeLessThan(at(/desktop:build/));
    const tag = steps.find((s) => String(s.name ?? "") === "Set version from tag");
    expect(String(tag.if)).toBe("startsWith(github.ref, 'refs/tags/')");
  });
});
