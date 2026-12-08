import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The ubuntu-latest / Node 22 job runs `npm audit --audit-level=high`. It has gone red twice on a
// new advisory in a dependency of a dev tool, unrelated to the change under review:
// - 2 Dec 2026: cross-env pulled cross-spawn@7.0.6 (GHSA-ghv9-86vm-4v8m); 7.1.x is patched.
// - 5 Dec 2026: allure (report viewer) pulled dompurify@3.4.17 (GHSA-qm7q-q8h9-jg8q,
//   GHSA-hrxw-jjj6-2g2j); 3.5.0 is patched.
// Each fix is a pin in package.json `overrides`. This test reads the lockfile so a future install
// cannot put a vulnerable copy back without CI noticing, including on OS and Node jobs that do not
// run npm audit. Add a row to PINS for every new override made for an advisory.

type Pin = {
  name: string;
  vulnerableFrom: string; // lowest vulnerable version, inclusive
  vulnerableTo: string; // highest vulnerable version, inclusive
  patchedMin: string; // the override range must not allow anything below this
  advisories: string[];
};

const PINS: Pin[] = [
  { name: 'cross-spawn', vulnerableFrom: '7.0.0', vulnerableTo: '7.0.6', patchedMin: '7.1.0', advisories: ['GHSA-ghv9-86vm-4v8m'] },
  { name: 'dompurify', vulnerableFrom: '0.0.0', vulnerableTo: '3.4.18', patchedMin: '3.5.0', advisories: ['GHSA-qm7q-q8h9-jg8q', 'GHSA-hrxw-jjj6-2g2j'] },
];

let failed = 0;
let passed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String((err as Error)?.message ?? err).split('\n').join('\n      ')}`);
  }
}

function parseVersion(v: string): number[] {
  const core = v.trim().split('-')[0];
  const parts = core.split('.').map((p) => Number(p));
  if (parts.length < 3 || parts.some((n) => !Number.isInteger(n))) throw new Error(`not a plain version: ${v}`);
  return parts;
}

function cmp(a: string, b: string): number {
  const av = parseVersion(a);
  const bv = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (av[i] !== bv[i]) return av[i] - bv[i];
  }
  return 0;
}

// The lowest version an override range like "^3.5.1", "~7.1.2", ">=3.5.0" or "3.5.1" allows.
function rangeFloor(range: string): string {
  const m = range.trim().match(/^(?:\^|~|>=)?\s*(\d+\.\d+\.\d+)$/);
  if (!m) throw new Error(`override range not understood: ${JSON.stringify(range)} (use ^x.y.z, ~x.y.z, >=x.y.z or x.y.z)`);
  return m[1];
}

const ROOT = process.cwd();
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  overrides?: Record<string, string>;
};
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as {
  packages?: Record<string, { version?: string; name?: string }>;
};

function lockedCopies(name: string): { path: string; version?: string }[] {
  return Object.entries(lock.packages ?? {})
    .filter(([path, meta]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`) || meta.name === name)
    .map(([path, meta]) => ({ path: path || '(root)', version: meta.version }));
}

for (const pin of PINS) {
  check(`package.json overrides pins ${pin.name} to ${pin.patchedMin} or later`, () => {
    const range = pkg.overrides?.[pin.name];
    if (typeof range !== 'string') throw new Error(`expected overrides.${pin.name}, got ${JSON.stringify(range)}`);
    const floor = rangeFloor(range);
    if (cmp(floor, pin.patchedMin) < 0) {
      throw new Error(`overrides.${pin.name} is ${range}, which allows ${floor}; the patched minimum is ${pin.patchedMin}`);
    }
  });

  check(`package-lock.json has no ${pin.name} in ${pin.vulnerableFrom}–${pin.vulnerableTo} (${pin.advisories.join(', ')})`, () => {
    const copies = lockedCopies(pin.name);
    if (!copies.length) throw new Error(`${pin.name} is not in the lockfile; the override may have been dropped`);
    const hits: string[] = [];
    for (const { path, version } of copies) {
      if (!version) throw new Error(`${path} has no version`);
      if (cmp(version, pin.vulnerableFrom) >= 0 && cmp(version, pin.vulnerableTo) <= 0) hits.push(`${path}@${version}`);
    }
    if (hits.length) throw new Error(`vulnerable ${pin.name} still locked: ${hits.join(', ')}`);
  });
}

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
