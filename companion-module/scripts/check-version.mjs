#!/usr/bin/env node
// @ts-check
// Preflight guard: package.json, companion/manifest.json and both version lines of
// package-lock.json MUST declare the same version. Runs in `companion:check` and before
// `npm run package` (as prepackage), so a drifted build can never ship — a manifest mismatch is
// what makes Companion re-import inconsistently, and a stale lockfile is an unrelated diff in the
// next install.
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { readVersions, versionDrift } from './versions.mjs'

/** @type {ReturnType<typeof readVersions>} */
let versions
try {
	versions = readVersions(resolve(dirname(fileURLToPath(import.meta.url)), '..'))
} catch (err) {
	// A missing file is a failed check: without the lockfile its version lines cannot be compared.
	console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
	process.exit(1)
}
const drift = versionDrift(versions)

if (drift.length > 0) {
	console.error(
		`✗ version mismatch:\n${drift.map((d) => `  ${d}`).join('\n')}\n` +
			'  run "npm run companion:bump" so they all move together.',
	)
	process.exit(1)
}
console.log(`✓ companion module version ${versions.pkg} (package.json, manifest.json and package-lock.json in sync)`)
