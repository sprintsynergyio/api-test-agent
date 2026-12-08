import { RobotError, robotRequests, robotRequestsFromPath, type RobotRequest } from '../robot';
import { buildInput, ImportError, type ImportResult, type RawRequest } from './core';

// A Robot Framework suite (RequestsLibrary, or the basics of RESTinstance): every request its tests,
// keywords and Suite Setup send becomes an endpoint. The suite is never run: it is read by agent/robot.ts.
// Pasted or piped text (importRobot) is the one file only, so keywords from resource files are not
// expanded; a path on disk (importRobotPath, npm run -s import robot -- <file or folder>) reads the
// resource and variable files too. Credentials are dropped like in every importer.

// A path with a value segment (/products/999999) and one with a placeholder in the same place
// (/products/{id}, from an id read out of a response) are the same route: both get the placeholder.
function unifyRoutes(paths: string[]): Map<string, string> {
  const split = paths.map((p) => p.split('?')[0].split('/'));
  const out = new Map<string, string>();
  const isValue = (seg: string) => /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24})$/i.test(seg);
  split.forEach((segs, i) => {
    const fixed = segs.map((seg, j) => {
      if (!isValue(seg)) return seg;
      const twin = split.find((o) => o.length === segs.length && /^\{[^}]+\}$/.test(o[j]) && o.every((x, k) => k === j || x === segs[k] || (/^\{[^}]+\}$/.test(x) && isValue(segs[k]))));
      return twin ? twin[j] : seg;
    });
    out.set(paths[i], fixed.join('/'));
  });
  return out;
}

export function importRobot(content: string): ImportResult {
  let found;
  try {
    found = robotRequests(content);
  } catch (err) {
    if (err instanceof RobotError) throw new ImportError(err.message);
    throw err;
  }
  if (!found.requests.length) throw new ImportError('No requests found in the Robot suite: the importer reads RequestsLibrary keywords (GET On Session, POST On Session, Get Request, ...) and RESTinstance GET / POST. Keywords from resource files are not read from pasted text; run npm run -s import robot -- <suite file or folder> to read them.');
  return robotImportResult(found);
}

export function importRobotPath(path: string): ImportResult {
  let found;
  try {
    found = robotRequestsFromPath(path);
  } catch (err) {
    if (err instanceof RobotError) throw new ImportError(err.message);
    throw err;
  }
  if (!found.requests.length) throw new ImportError(`No requests found in ${path}: the importer reads RequestsLibrary keywords (GET On Session, POST On Session, Get Request, ...) and RESTinstance GET / POST, in the suites and the resource files they import.`);
  return robotImportResult(found);
}

function robotImportResult(found: { requests: RobotRequest[]; warnings: string[] }): ImportResult {
  const warnings = [...found.warnings];
  const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+/i, '') || '/';
  const unified = unifyRoutes(found.requests.map((r) => pathOf(r.url)));
  const unresolved = new Set<string>();
  // One endpoint per method and route. The sample body comes from a request the test expects to
  // succeed (not the one that sends a text price to get a 400). An endpoint needs auth when any of its
  // requests sends credentials, or a request without them expects 401 or 403.
  const groups = new Map<string, typeof found.requests>();
  // The placeholder name does not make a route: /products/{id} and /products/{productId} (two keywords
  // naming the same response value differently) are one endpoint, and every request of it uses the name
  // the first one used.
  const routeOf = (r: RobotRequest) => (unified.get(pathOf(r.url)) ?? pathOf(r.url)).split('?')[0];
  const firstName = new Map<string, string>();
  for (const r of found.requests) {
    const route = routeOf(r);
    const shape = route.replace(/\{[^}]+\}/g, '{}');
    if (!firstName.has(shape)) firstName.set(shape, route);
    if (firstName.get(shape) !== route) unified.set(pathOf(r.url), firstName.get(shape)!);
    const key = `${r.method} ${shape}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const chosen = [...groups.values()].map((list) => {
    const pick = list.find((r) => r.success && r.body) ?? list.find((r) => r.success) ?? list[0];
    const auth = list.some((r) => r.auth || r.statuses.some((s) => s === 401 || s === 403));
    return { ...pick, auth };
  });
  const merged = found.requests.length - chosen.length;
  if (merged) warnings.push(`${merged} request(s) to a route already imported were merged into it; the sample body is the one from a test that expects success.`);
  const requests: RawRequest[] = chosen.map((r) => {
    const origin = /^https?:\/\/[^/]+/i.exec(r.url)?.[0] ?? '';
    const path = unified.get(pathOf(r.url)) ?? pathOf(r.url);
    const query = new URLSearchParams(r.query).toString();
    r.unresolved.forEach((u) => unresolved.add(u));
    return {
      item: `${r.test} (line ${r.line})`,
      method: r.method,
      url: `${origin}${path}${query ? `${path.includes('?') ? '&' : '?'}${query}` : ''}`,
      headers: r.headers,
      ...(r.body ? { body: r.body } : {}),
      ...(r.auth ? { requiresAuth: true } : {}),
    };
  });
  if (unresolved.size) warnings.push(`Values that come from Robot variables with no value in this file stay as [NAME] in bodies and as {name} in paths: ${[...unresolved].slice(0, 12).join(', ')}. Fill them in before running.`);
  return buildInput(requests, {
    name: 'robot-suite',
    warnings,
    noBaseUrlWarning: 'The base URL comes from a Robot variable with no value in this file (for example ${BASE_URL} in Create Session). Set baseUrl to the API address before running.',
    noEndpointsMessage: 'No importable requests in the Robot suite',
  });
}
