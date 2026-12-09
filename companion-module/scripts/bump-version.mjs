#!/usr/bin/env node
// @ts-check
// Bumps the Companion module version everywhere it is written — package.json,
// companion/manifest.json and both version lines of package-lock.json — in lockstep (versions.mjs).
// Companion identifies a module (and whether a re-import is "new") by the MANIFEST version, so they
// must never drift. Run this on every change that you want Companion to pick up as a new build.
//
// Usage (from repo root): npm run companion:bump [patch|minor|major|x.y.z]   (default: patch)
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { bumpVersions } from './versions.mjs'

const moduleDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** @type {{ from: string, to: string }} */
let bumped
try {
	bumped = bumpVersions(moduleDir, process.argv[2] ?? 'patch')
} catch (err) {
	console.error(`✗ ${err instanceof Error ? err.message : String(err)}`)
	process.exit(1)
}
const { from, to } = bumped

console.log(`companion module version ${from} → ${to}`)
console.log('next: npm run companion:package   then re-import the .tgz in Companion')
