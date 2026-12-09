// @ts-check
// The module's version, in every file that carries it: package.json, companion/manifest.json, and
// the two "version" lines of package-lock.json (the root, and the module's own entry under
// packages[""]). Companion identifies a module, and whether a re-import is a new build, by the
// MANIFEST version; npm rewrites the lockfile lines to package.json's on the next install, so a
// lockfile left behind shows up as an unrelated diff in whoever installs next. All four move
// together (bump-version.mjs) and a build refuses to run while any drifts (check-version.mjs).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** @param {string} dir */
const files = (dir) => ({
	pkg: resolve(dir, 'package.json'),
	manifest: resolve(dir, 'companion/manifest.json'),
	lock: resolve(dir, 'package-lock.json'),
})

/** What to do about each file when it is missing. */
const remedies = {
	'package.json': 'the module directory is incomplete',
	'companion/manifest.json': 'the module directory is incomplete',
	'package-lock.json': 'run "npm run companion:install" from the repo root to make it, then commit it',
}

/**
 * Reads one of the module's JSON files. A missing one is named, with what to do, rather than
 * surfacing as a raw ENOENT: the lockfile carries the version too, so without it the version
 * cannot be checked, and check-version refuses.
 * @param {string} file
 * @param {keyof typeof remedies} name
 */
const readJson = (file, name) => {
	if (!existsSync(file)) throw new Error(`${name} is missing (${file}): ${remedies[name]}.`)
	return JSON.parse(readFileSync(file, 'utf8'))
}

/**
 * Computes the next semver from the current one. `kind` is a bump level (patch/minor/major) or an
 * explicit `x.y.z` string, which is returned verbatim.
 * @param {string} current
 * @param {string} kind
 * @returns {string}
 */
export function nextVersion(current, kind) {
	if (/^\d+\.\d+\.\d+$/.test(kind)) return kind // explicit x.y.z
	const [maj, min, pat] = current.split('.').map((n) => Number.parseInt(n, 10))
	if ([maj, min, pat].some((n) => Number.isNaN(n))) throw new Error(`current version "${current}" is not x.y.z`)
	switch (kind) {
		case 'major':
			return `${maj + 1}.0.0`
		case 'minor':
			return `${maj}.${min + 1}.0`
		case 'patch':
			return `${maj}.${min}.${pat + 1}`
		default:
			throw new Error(`unknown bump "${kind}" — use patch | minor | major | x.y.z`)
	}
}

/**
 * Every version the module carries, as the files say it now.
 * @param {string} dir the module directory
 * @returns {{ pkg: string, manifest: string, lockRoot: string, lockSelf: string }}
 */
export function readVersions(dir) {
	const f = files(dir)
	const lock = readJson(f.lock, 'package-lock.json')
	return {
		pkg: readJson(f.pkg, 'package.json').version,
		manifest: readJson(f.manifest, 'companion/manifest.json').version,
		lockRoot: lock.version,
		lockSelf: lock.packages?.['']?.version,
	}
}

/**
 * What disagrees with package.json, one line each; empty when everything agrees.
 * @param {{ pkg: string, manifest: string, lockRoot: string, lockSelf: string }} v
 * @returns {string[]}
 */
export function versionDrift(v) {
	/** @type {string[]} */
	const out = []
	if (v.manifest !== v.pkg) out.push(`manifest.json ${v.manifest} != package.json ${v.pkg}`)
	if (v.lockRoot !== v.pkg) out.push(`package-lock.json "version" ${v.lockRoot} != package.json ${v.pkg}`)
	if (v.lockSelf !== v.pkg) out.push(`package-lock.json packages[""].version ${v.lockSelf} != package.json ${v.pkg}`)
	return out
}

/**
 * Moves every version line to the next version, from package.json's. Each file keeps its own
 * indentation: package.json and the lockfile 2 spaces, the manifest tabs.
 * @param {string} dir the module directory
 * @param {string} kind patch | minor | major | x.y.z
 * @returns {{ from: string, to: string }}
 */
export function bumpVersions(dir, kind) {
	const f = files(dir)
	// All three read before anything is written, so a missing one leaves the others as they were.
	const pkg = readJson(f.pkg, 'package.json')
	const manifest = readJson(f.manifest, 'companion/manifest.json')
	const lock = readJson(f.lock, 'package-lock.json')
	const from = pkg.version
	const to = nextVersion(from, kind)
	pkg.version = to
	manifest.version = to
	lock.version = to
	if (lock.packages?.['']) lock.packages[''].version = to
	writeFileSync(f.pkg, `${JSON.stringify(pkg, null, 2)}\n`)
	writeFileSync(f.manifest, `${JSON.stringify(manifest, null, '\t')}\n`)
	writeFileSync(f.lock, `${JSON.stringify(lock, null, 2)}\n`)
	return { from, to }
}
