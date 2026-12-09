import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { bumpVersions, nextVersion, readVersions, versionDrift } from './versions.mjs';

/**
 * The module's version lives in four places: package.json, companion/manifest.json, and the two
 * "version" lines of package-lock.json (the root, and its own entry under packages[""]). The bump
 * moves all four; the preflight refuses a build when any drifts from package.json.
 */
let dir;

async function moduleDir({ pkg = '2.9.0', manifest = '2.9.0', lockRoot = '2.9.0', lockSelf = '2.9.0' } = {}) {
  await fs.mkdir(path.join(dir, 'companion'), { recursive: true });
  await fs.writeFile(path.join(dir, 'package.json'), `${JSON.stringify({ name: 'm', version: pkg }, null, 2)}\n`);
  await fs.writeFile(
    path.join(dir, 'companion/manifest.json'),
    `${JSON.stringify({ id: 'm', version: manifest }, null, '\t')}\n`,
  );
  await fs.writeFile(
    path.join(dir, 'package-lock.json'),
    `${JSON.stringify(
      {
        name: 'm',
        version: lockRoot,
        lockfileVersion: 3,
        packages: { '': { name: 'm', version: lockSelf, dependencies: { ws: '^8' } }, 'node_modules/ws': { version: '8.18.0' } },
      },
      null,
      2,
    )}\n`,
  );
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'module-versions-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('nextVersion', () => {
  it('bumps by level or takes an explicit version', () => {
    expect(nextVersion('2.9.0', 'minor')).toBe('2.10.0');
    expect(nextVersion('2.9.0', 'patch')).toBe('2.9.1');
    expect(nextVersion('2.9.0', 'major')).toBe('3.0.0');
    expect(nextVersion('2.9.0', '4.0.0')).toBe('4.0.0');
  });
});

describe('bumpVersions', () => {
  it('moves package.json, the manifest and both lockfile version lines together', async () => {
    await moduleDir();
    expect(bumpVersions(dir, 'minor')).toEqual({ from: '2.9.0', to: '2.10.0' });
    expect(readVersions(dir)).toEqual({ pkg: '2.10.0', manifest: '2.10.0', lockRoot: '2.10.0', lockSelf: '2.10.0' });
    // Nothing else in the lockfile moves.
    const lock = JSON.parse(await fs.readFile(path.join(dir, 'package-lock.json'), 'utf8'));
    expect(lock.packages['node_modules/ws'].version).toBe('8.18.0');
  });

  it('brings a drifted lockfile back in line', async () => {
    await moduleDir({ lockRoot: '2.8.1', lockSelf: '2.8.1' });
    bumpVersions(dir, 'minor');
    expect(versionDrift(readVersions(dir))).toEqual([]);
  });
});

describe('versionDrift', () => {
  it('is empty when all four agree', async () => {
    await moduleDir();
    expect(versionDrift(readVersions(dir))).toEqual([]);
  });

  it('names the manifest when it drifts', async () => {
    await moduleDir({ manifest: '2.8.0' });
    expect(versionDrift(readVersions(dir))).toEqual([expect.stringContaining('manifest.json 2.8.0')]);
  });

  it('names each lockfile line that drifts', async () => {
    await moduleDir({ lockRoot: '2.8.1', lockSelf: '2.8.1' });
    const drift = versionDrift(readVersions(dir));
    expect(drift).toHaveLength(2);
    expect(drift.join('\n')).toMatch(/package-lock\.json.*2\.8\.1/);
  });
});

describe('a missing file', () => {
  it('reading names the missing lockfile and how to make it, instead of a raw ENOENT', async () => {
    await moduleDir();
    await fs.rm(path.join(dir, 'package-lock.json'));
    expect(() => readVersions(dir)).toThrow(/package-lock\.json is missing.*companion:install/);
  });

  it('bumping refuses before writing anything', async () => {
    await moduleDir();
    await fs.rm(path.join(dir, 'package-lock.json'));
    expect(() => bumpVersions(dir, 'minor')).toThrow(/package-lock\.json is missing/);
    expect(JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8')).version).toBe('2.9.0');
  });

  it('names a missing manifest too', async () => {
    await moduleDir();
    await fs.rm(path.join(dir, 'companion/manifest.json'));
    expect(() => readVersions(dir)).toThrow(/companion\/manifest\.json is missing/);
  });
});
