import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The ubuntu-latest / Node 22 job runs `npm audit --audit-level=high`. In Dec 2026 that
// step started failing because cross-env pulled cross-spawn@7.0.6 (GHSA-ghv9-86vm-4v8m).
// The 7.0.0–7.0.6 range is the vulnerable one; 7.1.x is patched. This test reads the
// lockfile so a future install cannot put a vulnerable copy back without CI noticing,
// including on OS and Node jobs that do not run npm audit.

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

function inVulnerableRange(version: string): boolean {
  return cmp(version, '7.0.0') >= 0 && cmp(version, '7.0.6') <= 0;
}

const ROOT = process.cwd();
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  overrides?: Record<string, string>;
};
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as {
  packages?: Record<string, { version?: string; name?: string }>;
};

check('package.json overrides pins cross-spawn to a patched 7.1.x range', () => {
  const pin = pkg.overrides?.['cross-spawn'];
  if (typeof pin !== 'string' || !pin.includes('7.1')) {
    throw new Error(`expected overrides.cross-spawn to pin ^7.1.x, got ${JSON.stringify(pin)}`);
  }
});

check('package-lock.json has no cross-spawn in the vulnerable 7.0.0–7.0.6 range (GHSA-ghv9-86vm-4v8m)', () => {
  const hits: string[] = [];
  for (const [path, meta] of Object.entries(lock.packages ?? {})) {
    const name = path === 'node_modules/cross-spawn' || path.endsWith('/node_modules/cross-spawn')
      ? 'cross-spawn'
      : meta.name;
    if (name !== 'cross-spawn') continue;
    const version = meta.version;
    if (!version) throw new Error(`${path} has no version`);
    if (inVulnerableRange(version)) hits.push(`${path || '(root)'}@${version}`);
  }
  if (hits.length) throw new Error(`vulnerable cross-spawn still locked: ${hits.join(', ')}`);
  const present = Object.entries(lock.packages ?? {}).some(([path, meta]) =>
    path === 'node_modules/cross-spawn' || path.endsWith('/node_modules/cross-spawn') || meta.name === 'cross-spawn');
  if (!present) throw new Error('cross-spawn is not in the lockfile; the override may have been dropped');
});

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
