import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import YAML from 'yaml';
import { isCredentialHeader, looksLikeSecretName } from './importers/core';
import { readPythonVariables } from './robot-pyvars';
import type { CaseField, ParsedSheet, SheetCase, SheetWarning } from './test-cases';

// Robot Framework API suites (RequestsLibrary, and the basics of RESTinstance) as a test case source.
// Each Robot test (each data row of a templated test) becomes one sheet case, so everything after loading
// is the sheet path: matching, planning, the gate, statuses and traceability per Robot test. Nothing here
// runs Robot, Python or a request: the suite is read and walked symbolically. What the walk cannot
// understand is kept as text for the model and listed as a warning, never dropped.
//
// Secrets: credential headers are reported by name only, variables named like a secret and %{ENV}
// values never reach the case text, and every literal credential value seen is scrubbed from the output.

export const ROBOT_EXTENSIONS = ['.robot'];
const RESOURCE_EXTENSIONS = ['.robot', '.resource'];
// .py variable files are read as text (agent/robot-pyvars.ts), never run.
const VARIABLE_FILE_EXTENSIONS = ['.yaml', '.yml', '.py'];
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES = 200;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const MAX_CASES = 1000;
const MAX_DEPTH = 12;
const MAX_STEPS_PER_TEST = 2000;
const MAX_TEXT = 4000;
const REMOVED = '<removed>';

export class RobotError extends Error {}

// ---------------------------------------------------------------------------------------------------
// Reading the file format: sections, rows, cells.

type Step = { cells: string[]; line: number; file: string };
type Item = { name: string; line: number; file: string; steps: Step[] };
type Suite = { file: string; settings: Step[]; variables: Step[]; tests: Item[]; keywords: Item[] };

const SECTION = /^\*+\s*(settings?|variables?|test cases?|tasks?|keywords?|comments?|metadata)\s*\**$/i;

// Cells are separated by two or more spaces or a tab, or by " | " in the pipe format. A cell starting
// with # starts a comment. A line that starts with whitespace is indented (its first cell is empty).
export function splitRow(raw: string): string[] {
  const line = raw.replace(/\s+$/, '');
  if (!line.trim()) return [];
  let cells: string[];
  if (/^\|(\s|$)/.test(line)) {
    cells = line
      .replace(/^\|\s?/, '')
      .replace(/\s\|$/, '')
      .split(/\s+\|(?:\s+|$)/)
      .map((c) => c.trim());
  } else {
    const indented = /^\s/.test(line);
    cells = line.trim().split(/(?: {2,}|\t| \t)[ \t]*/);
    if (indented) cells.unshift('');
  }
  const out: string[] = [];
  for (const c of cells) {
    if (c.startsWith('#')) break;
    out.push(c);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

export function parseSuiteText(text: string, file: string): Suite {
  const suite: Suite = { file, settings: [], variables: [], tests: [], keywords: [] };
  let section: string | null = null;
  let item: Item | null = null;
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/);
  // RF2 ":FOR" bodies use rows that start with "\"; they stay in the item as normal steps.
  for (let i = 0; i < lines.length; i++) {
    const cells = splitRow(lines[i]);
    if (!cells.length) continue;
    const head = SECTION.exec(cells[0]);
    if (head) {
      const s = head[1].toLowerCase();
      section = s.startsWith('setting') || s === 'metadata' ? 'settings' : s.startsWith('variable') ? 'variables' : s.startsWith('test') || s.startsWith('task') ? 'tests' : s.startsWith('keyword') ? 'keywords' : 'comments';
      item = null;
      continue;
    }
    const line = i + 1;
    if (section === 'settings' || section === 'variables') {
      const list = section === 'settings' ? suite.settings : suite.variables;
      const rest = cells[0] === '' ? cells.slice(1) : cells;
      if (rest[0] === '...' && list.length) list[list.length - 1].cells.push(...rest.slice(1));
      else if (cells[0] !== '') list.push({ cells, line, file });
      continue;
    }
    if (section === 'tests' || section === 'keywords') {
      if (cells[0] !== '' && cells[0] !== '...') {
        item = { name: cells[0], line, file, steps: [] };
        (section === 'tests' ? suite.tests : suite.keywords).push(item);
        if (cells.length > 1) item.steps.push({ cells: cells.slice(1), line, file });
        continue;
      }
      if (!item) continue;
      if (cells[0] === '...') {
        if (item.steps.length) item.steps[item.steps.length - 1].cells.push(...cells.slice(1));
        continue;
      }
      const rest = cells.slice(1);
      if (!rest.length) continue;
      if (rest[0] === '...' && item.steps.length) item.steps[item.steps.length - 1].cells.push(...rest.slice(1));
      else item.steps.push({ cells: rest, line, file });
    }
  }
  return suite;
}

// ---------------------------------------------------------------------------------------------------
// Values. A Sym stands for something only known when Robot runs: a response, a value read from one, a
// random value, a variable with no value in the files, a secret.

type SymKind = 'response' | 'unresolved' | 'secret' | 'random' | 'computed';
type Access = { attr: string } | { call: string } | { key: string | number };
class Sym {
  constructor(
    public kind: SymKind,
    public req: number | null,
    public path: Access[],
    public label: string,
  ) {}
  with(more: Access[], label?: string): Sym {
    return new Sym(this.kind, this.req, [...this.path, ...more], label ?? this.label);
  }
}
type Value = string | number | boolean | null | Sym | Value[] | { [k: string]: Value };

const isObj = (v: Value): v is { [k: string]: Value } => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Sym);

function clone(v: Value): Value {
  if (Array.isArray(v)) return v.map(clone);
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]));
  return v;
}

// Robot ignores case, spaces and underscores in variable and keyword names.
const norm = (name: string) => name.toLowerCase().replace(/[\s_]+/g, '');

// Strings may carry markers for Syms (<n>), registered per walk, so a path or body built by
// concatenation still knows which part came from a response.
const MARK = /(\d+)/g;

// ---------------------------------------------------------------------------------------------------
// What a walk records.

type Session = { base: Value; headers: { [k: string]: Value }; auth: boolean };
type Phase = 'suite-setup' | 'setup' | 'body' | 'teardown';
type Req = {
  index: number;
  method: string;
  url: Value;
  session: string | null;
  sessionKnown: boolean;
  base: Value;
  headers: { [k: string]: Value };
  auth: boolean;
  params: Value | undefined;
  json: Value | undefined;
  data: Value | undefined;
  files: boolean;
  expected: number[] | 'any' | null;
  defaultSuccess: boolean;
  phase: Phase;
  line: number;
  file: string;
};
type Check = { req: number | null; text: string; status?: number[] | '2xx'; phase: Phase; line: number };
type Note = { text: string; phase: Phase; line: number; warn?: string };

class Trace {
  syms: Sym[] = [];
  reqs: Req[] = [];
  checks: Check[] = [];
  notes: Note[] = [];
  secrets = new Set<string>();
  steps = 0;
  mark(s: Sym): string {
    let i = this.syms.indexOf(s);
    if (i < 0) i = this.syms.push(s) - 1;
    return `${i}`;
  }
}

type Scope = Map<string, Value>;
type Frame = { local: Scope; test: Scope; suite: Scope; trace: Trace; phase: Phase; file: string; depth: number; sessions: Map<string, Session> };

type Keyword = { name: string; file: string; line: number; args: string[]; body: Step[]; returns: string[]; embedded: RegExp | null; embeddedNames: string[] };

// ---------------------------------------------------------------------------------------------------
// Loading suites and the files they import.

export type RobotIO = {
  // Reads a file an import names, or returns null when it is missing or not allowed (with the reason).
  read(path: string): { text: string } | { error: string };
};

function fsIO(): RobotIO {
  let total = 0;
  let count = 0;
  return {
    read(path) {
      const ext = extname(path).toLowerCase();
      if (![...RESOURCE_EXTENSIONS, ...VARIABLE_FILE_EXTENSIONS].includes(ext)) return { error: `only ${[...RESOURCE_EXTENSIONS, ...VARIABLE_FILE_EXTENSIONS].join(', ')} files are read` };
      let size: number;
      try {
        const st = statSync(path);
        if (!st.isFile()) return { error: 'not a file' };
        size = st.size;
      } catch {
        return { error: 'file not found' };
      }
      if (size > MAX_FILE_BYTES) return { error: `larger than ${MAX_FILE_BYTES / 1024 / 1024} MB` };
      if (++count > MAX_FILES || (total += size) > MAX_TOTAL_BYTES) return { error: 'too many imported files' };
      return { text: readFileSync(path, 'utf8') };
    },
  };
}

const NO_IO: RobotIO = { read: () => ({ error: 'only the uploaded file is read; run the agent with --test-cases <folder> to read resource files' }) };

type World = {
  missingResources: string[];
  keywords: Keyword[];
  variables: Scope;
  sessions: Map<string, Session>;
  restBase: Value | null;
  restLibrary: boolean;
  suiteSetup: string[] | null;
  testSetup: string[] | null;
  testTeardown: string[] | null;
  template: string | null;
  forceTags: string[];
  defaultTags: string[];
  warnings: string[];
  trace: Trace;
};

function settingName(cell: string): string {
  return norm(cell.replace(/:$/, ''));
}

// Resolves an import path the way Robot does: ${CURDIR} and relative to the importing file.
function importPath(raw: string, from: string): string {
  const cur = dirname(from);
  const p = raw.replace(/\$\{CURDIR\}/gi, cur).replace(/\\/g, '/');
  return resolve(cur, p);
}

function keywordFrom(it: Item): Keyword {
  const args: string[] = [];
  const returns: string[] = [];
  const body: Step[] = [];
  for (const s of it.steps) {
    const c0 = s.cells[0];
    if (/^\[arguments\]$/i.test(c0)) args.push(...s.cells.slice(1));
    else if (/^\[return\]$/i.test(c0)) returns.push(...s.cells.slice(1));
    else if (/^\[(documentation|tags|timeout|teardown|setup)\]$/i.test(c0)) continue;
    else body.push(s);
  }
  const names: string[] = [];
  let embedded: RegExp | null = null;
  if (/\$\{[^}]+\}/.test(it.name)) {
    const src = it.name.replace(/\$\{([^}:]+)(?::([^}]+))?\}|([.*+?^${}()|[\]\\])/g, (_m, n: string | undefined, re: string | undefined, ch: string | undefined) => {
      if (ch) return `\\${ch}`;
      names.push(n!);
      return re ? `(${re})` : '(.*?)';
    });
    embedded = new RegExp(`^${src.replace(/\s+/g, '\\s+')}$`, 'i');
  }
  return { name: it.name, file: it.file, line: it.line, args, body, returns, embedded, embeddedNames: names };
}

function loadImports(suite: Suite, io: RobotIO, world: World, seen: Set<string>, ctx: Frame, own: boolean): void {
  for (const s of suite.settings) {
    const name = settingName(s.cells[0]);
    const args = s.cells.slice(1);
    if (name === 'resource' && args[0]) {
      const p = importPath(args[0], suite.file);
      if (seen.has(p)) continue;
      seen.add(p);
      const got = io.read(p);
      if ('error' in got) {
        world.missingResources.push(`${shortPath(suite.file)}: Resource ${args[0]} not read (${got.error}); keywords from it stay as text in the cases`);
        continue;
      }
      const res = parseSuiteText(got.text, p);
      loadImports(res, io, world, seen, ctx, false);
      defineVariables(res.variables, world, ctx);
      world.keywords.push(...res.keywords.map(keywordFrom));
    } else if (name === 'variables' && args[0]) {
      const p = importPath(args[0], suite.file);
      const ext = extname(p).toLowerCase();
      const got = io.read(p);
      if ('error' in got) {
        world.warnings.push(`${shortPath(suite.file)}: Variables ${args[0]} not read (${got.error})${ext === '.py' ? '; its values become [NAME] placeholders for the test data file' : ''}`);
        continue;
      }
      if (ext === '.py') {
        // Read as text, never run: plain values only (agent/robot-pyvars.ts).
        const py = readPythonVariables(got.text);
        for (const [k, v] of Object.entries(py.values)) {
          world.variables.set(norm(k.replace(/^(LIST|DICT)__/, '')), looksLikeSecretName(k) ? new Sym('secret', null, [], k) : fromYaml(v, ctx));
        }
        if (py.notRead.length) world.warnings.push(`${shortPath(suite.file)}: Variables ${args[0]}: ${py.notRead.length} value(s) are not plain values and were not read (the file is never run): ${py.notRead.slice(0, 12).join(', ')}${py.notRead.length > 12 ? ', ...' : ''}; where they are used they become [NAME] placeholders for the test data file`);
        if (py.hasGetVariables) world.warnings.push(`${shortPath(suite.file)}: Variables ${args[0]} defines get_variables(), which is never run; only its top-level values were read`);
        continue;
      }
      try {
        const data = YAML.parse(got.text) as unknown;
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
            world.variables.set(norm(k.replace(/^(LIST|DICT)__/, '')), looksLikeSecretName(k) ? new Sym('secret', null, [], k) : fromYaml(v, ctx));
          }
        }
      } catch {
        world.warnings.push(`${shortPath(suite.file)}: Variables ${args[0]} is not valid YAML`);
      }
    } else if (name === 'library' && args[0]) {
      const lib = args[0].toLowerCase();
      if (lib === 'rest' || lib === 'restinstance') {
        world.restLibrary = true;
        const url = args.slice(1).find((a) => !/^\w+=/.test(a)) ?? args.slice(1).find((a) => /^url=/i.test(a))?.slice(4);
        if (url) world.restBase = substitute(url, ctx);
      }
    } else if (own) {
      if (name === 'suitesetup') world.suiteSetup = args.length && !/^none$/i.test(args[0]) ? args : null;
      else if (name === 'testsetup') world.testSetup = args.length && !/^none$/i.test(args[0]) ? args : null;
      else if (name === 'testteardown') world.testTeardown = args.length && !/^none$/i.test(args[0]) ? args : null;
      else if (name === 'testtemplate' || name === 'tasktemplate') world.template = args[0] && !/^none$/i.test(args[0]) ? args[0] : null;
      else if (name === 'forcetags' || name === 'testtags' || name === 'tasktags') world.forceTags.push(...args);
      else if (name === 'defaulttags') world.defaultTags.push(...args);
    }
  }
}

function fromYaml(v: unknown, ctx: Frame): Value {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return substitute(v, ctx);
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.map((x) => fromYaml(x, ctx));
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, looksLikeSecretName(k) ? new Sym('secret', null, [], k) : fromYaml(x, ctx)]));
  return String(v);
}

function defineVariables(rows: Step[], world: World, ctx: Frame): void {
  for (const r of rows) {
    const m = /^([$@&])\{([^}]+)\}\s*=?$/.exec(r.cells[0]);
    if (!m) continue;
    const name = m[2];
    const raw = r.cells.slice(1);
    let value: Value;
    if (looksLikeSecretName(name)) value = new Sym('secret', null, [], name);
    else if (m[1] === '@') value = raw.flatMap((c) => spreadArg(c, ctx));
    else if (m[1] === '&') value = Object.fromEntries(raw.map((c) => splitDictItem(c) ?? [c, '']).map(([k, v]) => [k, looksLikeSecretName(k) ? new Sym('secret', null, [], k) : substitute(v, ctx)]));
    else value = raw.length === 1 ? substitute(raw[0], ctx) : raw.map((c) => toText(substitute(c, ctx), ctx.trace, 'raw')).join(' ');
    world.variables.set(norm(name), value);
  }
}

function shortPath(file: string): string {
  const rel = relative(process.cwd(), file);
  return (rel && !rel.startsWith('..') ? rel : basename(file)).split(sep).join('/');
}

// ---------------------------------------------------------------------------------------------------
// Variables: lookup, extended syntax, substitution.

const BUILTIN_VARS: Record<string, Value> = { empty: '', space: ' ', true: true, false: false, none: null, null: null, '\\n': '\n' };

function lookup(name: string, f: Frame): Value | undefined {
  const k = norm(name);
  if (f.local.has(k)) return f.local.get(k);
  if (f.test.has(k)) return f.test.get(k);
  if (f.suite.has(k)) return f.suite.get(k);
  if (k in BUILTIN_VARS) return BUILTIN_VARS[k];
  if (/^-?\d+(\.\d+)?$/.test(name.trim())) return Number(name.trim());
  if (/^0x[0-9a-f]+$/i.test(name.trim())) return parseInt(name.trim(), 16);
  return undefined;
}

// "resp.json()['data'][0]" into base "resp" and the accesses after it.
function parseExtended(expr: string): { base: string; path: Access[] } | null {
  const m = /^([^.[]+)(.*)$/.exec(expr.trim());
  if (!m) return null;
  const path: Access[] = [];
  let rest = m[2];
  while (rest) {
    let x: RegExpExecArray | null;
    if ((x = /^\.(\w+)\(\)/.exec(rest))) path.push({ call: x[1] });
    else if ((x = /^\.(\w+)/.exec(rest))) path.push({ attr: x[1] });
    else if ((x = /^\[\s*'([^']*)'\s*\]/.exec(rest)) || (x = /^\[\s*"([^"]*)"\s*\]/.exec(rest))) path.push({ key: x[1] });
    else if ((x = /^\[\s*(-?\d+)\s*\]/.exec(rest))) path.push({ key: Number(x[1]) });
    else if ((x = /^\[([^\]'"]+)\]/.exec(rest))) path.push({ key: x[1].trim() });
    else return null;
    rest = rest.slice(x[0].length);
  }
  return { base: m[1].trim(), path };
}

function access(v: Value, path: Access[], label: string): Value {
  let cur: Value = v;
  for (let i = 0; i < path.length; i++) {
    const a = path[i];
    if (cur instanceof Sym) return cur.with(path.slice(i), label);
    if ('key' in a) {
      if (Array.isArray(cur) && typeof a.key === 'number') cur = cur.at(a.key) ?? null;
      else if (isObj(cur) && String(a.key) in cur) cur = cur[String(a.key)];
      else return new Sym('computed', null, [], label);
    } else return new Sym('computed', null, [], label);
  }
  return cur;
}

// The value of ${...} with the inner text given ("resp.json()['id']", "BASE_URL", "user}[name" is not
// used: item access after the brace is handled by the caller).
function variableValue(inner: string, f: Frame, sigil = '$'): Value {
  const direct = lookup(inner, f);
  if (direct !== undefined) return direct;
  const ext = parseExtended(inner);
  if (ext && ext.path.length) {
    const base = lookup(ext.base, f);
    if (base !== undefined) return access(base, ext.path, `${sigil}{${inner}}`);
  }
  const name = (ext?.base ?? inner).trim();
  if (looksLikeSecretName(name)) return new Sym('secret', null, [], name);
  return new Sym('unresolved', null, [], name);
}

// One cell to a value. A cell that is exactly one variable keeps its type (a dict stays a dict); any
// other cell is a string, with markers where a Sym was put in.
export function substitute(cell: string, f: Frame): Value {
  const whole = /^([$@&])\{((?:[^{}]|\{[^{}]*\})+)\}((?:\[[^\]]+\])*)$/.exec(cell);
  if (whole) {
    let v = variableValue(whole[2], f, whole[1]);
    if (whole[3]) {
      const keys = [...whole[3].matchAll(/\[([^\]]+)\]/g)].map((k) => k[1].trim().replace(/^['"]|['"]$/g, ''));
      const target = v;
      v = access(v, keys.map((k) => ({ key: /^-?\d+$/.test(k) && !isObj(target) ? Number(k) : k })), cell);
    }
    return v;
  }
  const env = /^%\{([^}=]+)(?:=([^}]*))?\}$/.exec(cell);
  if (env) return envValue(env[1], env[2]);
  if (!/[$@&%]\{/.test(cell)) return unescape(cell);
  let out = '';
  let i = 0;
  while (i < cell.length) {
    if (cell[i] === '\\' && i + 1 < cell.length) {
      out += cell[i + 1] === 'n' ? '\n' : cell[i + 1] === 't' ? '\t' : cell[i + 1];
      i += 2;
      continue;
    }
    const m = /^([$@&%])\{((?:[^{}]|\{[^{}]*\})+)\}((?:\[[^\]]+\])*)/.exec(cell.slice(i));
    if (m) {
      const v = m[1] === '%' ? envValue(m[2].split('=')[0], m[2].includes('=') ? m[2].slice(m[2].indexOf('=') + 1) : undefined) : (substitute(`${m[1]}{${m[2]}}${m[3]}`, f) as Value);
      out += toText(v, f.trace, 'raw');
      i += m[0].length;
      continue;
    }
    out += cell[i++];
  }
  return out;
}

function envValue(name: string, fallback?: string): Value {
  // The environment of this machine is never read: it may hold real credentials.
  if (looksLikeSecretName(name)) return new Sym('secret', null, [], name);
  if (fallback !== undefined && fallback !== '') return fallback;
  return new Sym('unresolved', null, [], name);
}

function unescape(cell: string): string {
  return cell.replace(/\\(.)/g, (_m, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
}

// name=value, when name is a plain argument name (and = is not escaped).
function splitNamed(cell: string): [string, string] | null {
  const m = /^([A-Za-z_][\w ]*?)=(.*)$/s.exec(cell);
  if (!m || /\\$/.test(m[1])) return null;
  return [m[1], m[2]];
}

// key=value in a dictionary (Create Dictionary, &{dict}, headers): any key, = not escaped.
function splitDictItem(cell: string): [string, string] | null {
  const m = /^((?:[^=\\]|\\.)+?)=(.*)$/s.exec(cell);
  return m ? [unescape(m[1]), m[2]] : null;
}

function spreadArg(cell: string, f: Frame): Value[] {
  const m = /^@\{([^}]+)\}$/.exec(cell);
  if (m) {
    const v = variableValue(m[1], f, '@');
    if (Array.isArray(v)) return v;
  }
  return [substitute(cell, f)];
}

// ---------------------------------------------------------------------------------------------------
// Rendering values back to text.

const STATUS_NAMES: Record<string, number> = {
  ok: 200, created: 201, accepted: 202, nocontent: 204, movedpermanently: 301, found: 302, notmodified: 304,
  badrequest: 400, unauthorized: 401, forbidden: 403, notfound: 404, methodnotallowed: 405, notacceptable: 406,
  conflict: 409, gone: 410, unsupportedmediatype: 415, unprocessableentity: 422, unprocessablecontent: 422,
  toomanyrequests: 429, internalservererror: 500, badgateway: 502, serviceunavailable: 503, gatewaytimeout: 504,
};

function placeholderName(s: Sym): string {
  for (let i = s.path.length - 1; i >= 0; i--) {
    const a = s.path[i];
    if ('key' in a && typeof a.key === 'string' && /^[A-Za-z_][\w-]*$/.test(a.key)) return a.key.replace(/-(\w)/g, (_m, c: string) => c.toUpperCase());
  }
  return 'id';
}

// The subject a check talks about: "the status code", "body.items[0].name", "the Content-Type header".
function subjectOf(s: Sym): string {
  if (s.kind !== 'response') return s.kind === 'unresolved' ? `[${s.label}]` : s.label;
  const p = s.path;
  const first = p[0];
  if (!first) return 'the response';
  const name = 'attr' in first ? first.attr : 'call' in first ? first.call : '';
  if (name === 'status_code' || name === 'status') return 'the status code';
  if (name === 'text' || name === 'content') return 'the response body text';
  if (name === 'reason') return 'the status reason';
  if (name === 'headers') {
    const h = p[1];
    return h && 'key' in h ? `the ${h.key} header` : 'the response headers';
  }
  if (name === 'json' || name === 'body') {
    let out = 'body';
    for (const a of p.slice(1)) {
      if ('key' in a) out += typeof a.key === 'number' ? `[${a.key}]` : /^[A-Za-z_]\w*$/.test(a.key) ? `.${a.key}` : `["${a.key}"]`;
      else if ('attr' in a) out += `.${a.attr}`;
      else out += `.${a.call}()`;
    }
    return out === 'body' ? 'the response body' : out;
  }
  if (name === 'url') return 'the response URL';
  return `response.${p.map((a) => ('attr' in a ? a.attr : 'call' in a ? `${a.call}()` : `[${a.key}]`)).join('.')}`;
}

function symText(s: Sym, trace: Trace, mode: Mode): string {
  if (s.kind === 'secret') return REMOVED;
  if (s.kind === 'unresolved') return `[${s.label}]`;
  if (mode === 'path') return `{${s.kind === 'response' ? placeholderName(s) : 'value'}}`;
  if (s.kind === 'random') return '<a random value, new on every run>';
  if (s.kind === 'response' && s.req !== null) {
    const r = trace.reqs[s.req];
    return `<${subjectOf(s)} from the ${r ? `${r.method} ${pathText(r, trace)}` : 'earlier'} response>`;
  }
  return `<${s.label}>`;
}

type Mode = 'text' | 'path' | 'raw';

// raw: keeps markers in strings (for building more strings); text and path render them.
function toText(v: Value, trace: Trace, mode: Mode): string {
  if (v instanceof Sym) return mode === 'raw' ? trace.mark(v) : symText(v, trace, mode);
  if (typeof v === 'string') return mode === 'raw' ? v : v.replace(MARK, (_m, n: string) => symText(trace.syms[Number(n)], trace, mode));
  if (v === null) return mode === 'raw' ? 'None' : 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(toJson(v, trace));
}

function toJson(v: Value, trace: Trace): unknown {
  if (v instanceof Sym || typeof v === 'string') return toText(v, trace, 'text');
  if (Array.isArray(v)) return v.map((x) => toJson(x, trace));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, looksLikeSecretName(k) && !(typeof x === 'boolean') ? REMOVED : toJson(x, trace)]));
  return v;
}

// A string cell holding a JSON object or array ('{"name": "Mug"}') is a JSON body, not a string.
function asJsonish(v: Value): Value {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (!/^[[{]/.test(t)) return v;
  try {
    return fromPlainJson(JSON.parse(t));
  } catch {
    try {
      return fromPlainJson(JSON.parse(t.replace(/'/g, '"').replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/\bNone\b/g, 'null')));
    } catch {
      return v;
    }
  }
}

function fromPlainJson(x: unknown): Value {
  if (x === null || typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') return x;
  if (Array.isArray(x)) return x.map(fromPlainJson);
  return Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([k, v]) => [k, fromPlainJson(v)]));
}

// "/products/{id}?q=1": the request path, with markers turned into {placeholders} and the origin cut off.
function pathText(r: Req, trace: Trace): string {
  let url = toText(r.url, trace, 'path');
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/]+(.*)$/i.exec(url);
  if (m) url = m[1] || '/';
  if (!url.startsWith('/')) url = `/${url}`;
  return url.replace(/\/{2,}/g, '/');
}

// ---------------------------------------------------------------------------------------------------
// The walk.

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
// Positional parameters after alias and url (or after url for the sessionless keywords).
const ON_SESSION_PARAMS: Record<string, string[]> = {
  GET: ['params', 'expected_status', 'msg'],
  HEAD: ['expected_status', 'msg'],
  OPTIONS: ['expected_status', 'msg'],
  DELETE: ['expected_status', 'msg'],
  POST: ['data', 'json', 'expected_status', 'msg'],
  PUT: ['data', 'json', 'expected_status', 'msg'],
  PATCH: ['data', 'json', 'expected_status', 'msg'],
};
const OLD_REQUEST_PARAMS: Record<string, string[]> = {
  GET: ['headers', 'data', 'json', 'params'],
  HEAD: ['headers'],
  OPTIONS: ['headers'],
  DELETE: ['data', 'json', 'params', 'headers'],
  POST: ['data', 'json', 'params', 'headers', 'files'],
  PUT: ['data', 'json', 'params', 'files', 'headers'],
  PATCH: ['data', 'json', 'params', 'headers', 'files'],
};
const IGNORED = new Set(['log', 'logtoconsole', 'logmany', 'comment', 'nooperation', 'setloglevel', 'importlibrary', 'importresource', 'importvariables', 'settags', 'removetags', 'deleteallsessions', 'sessionexists', 'output', 'logvariables', 'setsuitemetadata', 'settestdocumentation', 'setsuitedocumentation', 'settestmessage']);
const BDD = /^(given|when|then|and|but)\s+/i;
const SECRET_KEYWORD = /log ?in|sign ?in|auth|token|passw|credential|secret|api ?key/i;

type Args = { pos: Value[]; named: Record<string, Value>; rawPos: string[] };

function evalArgs(cells: string[], f: Frame, allowNamed: (n: string) => boolean): Args {
  const pos: Value[] = [];
  const named: Record<string, Value> = {};
  const rawPos: string[] = [];
  for (const c of cells) {
    const kv = splitNamed(c);
    if (kv && allowNamed(kv[0])) {
      named[kv[0]] = substitute(kv[1], f);
      continue;
    }
    const dict = /^&\{([^}]+)\}$/.exec(c);
    if (dict) {
      const v = variableValue(dict[1], f, '&');
      if (isObj(v)) {
        for (const [k, x] of Object.entries(v)) named[k] = x;
        continue;
      }
    }
    for (const v of spreadArg(c, f)) {
      pos.push(v);
      rawPos.push(c);
    }
  }
  return { pos, named, rawPos };
}

function dictOf(v: Value | undefined): { [k: string]: Value } {
  const j = v === undefined ? undefined : asJsonish(v);
  return j !== undefined && isObj(j) ? j : {};
}

function statusList(v: Value | undefined): number[] | 'any' | null {
  if (v === undefined || v === null) return null;
  const t = typeof v === 'string' ? v.trim() : v instanceof Sym ? '' : String(v);
  if (!t) return null;
  if (/^any(thing)?$/i.test(t)) return 'any';
  if (STATUS_NAMES[norm(t)]) return [STATUS_NAMES[norm(t)]];
  const codes = t.split(/[\s,]+/).map((x) => (/^\d{3}$/.test(x) ? Number(x) : STATUS_NAMES[norm(x)])).filter((n): n is number => typeof n === 'number');
  if (codes.length) return codes;
  const named = STATUS_NAMES[norm(t)];
  return named ? [named] : null;
}

function lastResponse(f: Frame): Sym | null {
  const r = f.trace.reqs[f.trace.reqs.length - 1];
  return r ? new Sym('response', r.index, [], 'the last response') : null;
}

function asResponse(v: Value | undefined, f: Frame): Sym | null {
  if (v instanceof Sym && v.kind === 'response') return v;
  if (v === undefined) return lastResponse(f);
  return null;
}

function addCheck(f: Frame, line: number, req: number | null, text: string, status?: number[] | '2xx') {
  f.trace.checks.push({ req, text, ...(status ? { status } : {}), phase: f.phase, line });
}

function addNote(f: Frame, line: number, text: string, warn?: string) {
  f.trace.notes.push({ text, phase: f.phase, line, ...(warn ? { warn } : {}) });
}

function isStatusSubject(v: Value): v is Sym {
  if (!(v instanceof Sym) || v.kind !== 'response') return false;
  const a = v.path[0];
  return v.path.length === 1 && !!a && 'attr' in a && (a.attr === 'status_code' || a.attr === 'status');
}

function shown(v: Value, f: Frame): string {
  if (v instanceof Sym && v.kind === 'response') return subjectOf(v);
  if (typeof v === 'string') return `"${toText(v, f.trace, 'text')}"`;
  return toText(v, f.trace, 'text');
}

// A comparison check. Either side may be the response.
function compare(f: Frame, line: number, a: Value, b: Value, how: string, not = false, numeric = false) {
  const [subj, other] = a instanceof Sym && a.kind === 'response' ? [a, b] : b instanceof Sym && b.kind === 'response' ? [b, a] : [a, b];
  if (isStatusSubject(subj) && !not) {
    const codes = statusList(other instanceof Sym ? undefined : (other as Value));
    if (Array.isArray(codes)) return addCheck(f, line, subj.req, `Status ${codes.join(' or ')}`, codes);
  }
  const req = subj instanceof Sym && subj.kind === 'response' ? subj.req : null;
  const value = numeric && typeof other === 'string' && /^-?\d+(\.\d+)?$/.test(other.trim()) ? other.trim() : shown(other, f);
  addCheck(f, line, req, `${shown(subj, f)} ${not ? 'is not' : 'is'} ${how}${how ? ' ' : ''}${value}`.replace(/\s+/g, ' '));
}

function blockEnd(steps: Step[], from: number): number {
  let depth = 0;
  for (let i = from; i < steps.length; i++) {
    const k = steps[i].cells[0]?.toUpperCase();
    if (['FOR', 'IF', 'WHILE', 'TRY'].includes(k)) depth++;
    else if (k === 'END') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return steps.length - 1;
}

function runSteps(steps: Step[], f: Frame, world: World): Value | undefined {
  let returned: Value | undefined;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (++f.trace.steps > MAX_STEPS_PER_TEST) {
      addNote(f, s.line, 'the walk stopped: too many steps', 'the Robot test has more steps than the converter walks (2000); check the converted test');
      return returned;
    }
    const k0 = s.cells[0] ?? '';
    const head = k0.toUpperCase();
    if (/^\[.*\]$/.test(k0)) continue;
    if (head === 'FOR' || head === 'WHILE' || head === ':FOR') {
      const next = steps.slice(i + 1).findIndex((x) => x.cells[0] !== '\\');
      const end = head === ':FOR' ? (next < 0 ? steps.length - 1 : i + next) : blockEnd(steps, i);
      const body = head === ':FOR' ? steps.slice(i + 1, end + 1).map((x) => ({ ...x, cells: x.cells.slice(1) })) : steps.slice(i + 1, end);
      addNote(f, s.line, `${head.replace(':', '')} ${s.cells.slice(1).join('  ')} (loop)`, `the Robot test has a ${head.replace(':', '')} loop; the converter read its body once, so check that the Playwright test covers every value`);
      const inAt = s.cells.findIndex((c) => /^IN( RANGE| ENUMERATE| ZIP)?$/i.test(c));
      const loopVars = s.cells.slice(1, inAt < 0 ? undefined : inAt).filter((c) => /^\$\{[^}]+\}$/.test(c));
      for (const v of loopVars) f.local.set(norm(v.slice(2, -1)), new Sym('computed', null, [], `loop value ${v}`));
      const r = runSteps(body, f, world);
      if (r !== undefined) return r;
      i = end;
      continue;
    }
    if (head === 'IF' || head === 'TRY') {
      const end = blockEnd(steps, i);
      const inner = steps.slice(i + 1, end);
      const stop = inner.findIndex((x) => ['ELSE', 'ELSE IF', 'EXCEPT', 'FINALLY'].includes((x.cells[0] ?? '').toUpperCase()));
      addNote(f, s.line, `${head} ${s.cells.slice(1).join('  ')}`, `the Robot test has an ${head} block; only its first branch was converted`);
      const r = runSteps(stop < 0 ? inner : inner.slice(0, stop), f, world);
      if (r !== undefined) return r;
      i = end;
      continue;
    }
    if (head === 'RETURN') return evalReturn(s.cells.slice(1), f);
    if (['END', 'ELSE', 'ELSE IF', 'EXCEPT', 'FINALLY', 'BREAK', 'CONTINUE'].includes(head)) continue;
    if (head === 'VAR') {
      const target = s.cells[1] ?? '';
      const vals = s.cells.slice(2).filter((c) => !/^(scope|separator)=/i.test(c));
      const m = /^([$@&])\{([^}]+)\}$/.exec(target);
      if (m) {
        const v: Value = m[1] === '@' ? vals.flatMap((c) => spreadArg(c, f)) : m[1] === '&' ? Object.fromEntries(vals.map((c) => splitDictItem(c) ?? [c, '']).map(([k, x]) => [k, substitute(x, f)])) : vals.length === 1 ? substitute(vals[0], f) : vals.map((c) => toText(substitute(c, f), f.trace, 'raw')).join(' ');
        const scope = s.cells.find((c) => /^scope=/i.test(c))?.slice(6).toLowerCase();
        (scope === 'test' || scope === 'task' ? f.test : scope === 'suite' || scope === 'global' ? f.suite : f.local).set(norm(m[2]), looksLikeSecretName(m[2]) ? new Sym('secret', null, [], m[2]) : v);
      }
      continue;
    }
    const targets: string[] = [];
    let c = 0;
    while (c < s.cells.length && /^[$@&]\{[^}]+\}\s*=?$/.test(s.cells[c]) && c < s.cells.length - 1) targets.push(s.cells[c++]);
    if (c >= s.cells.length) continue;
    const name = s.cells[c];
    const cells = s.cells.slice(c + 1);
    if (/^return from keyword$/i.test(name.replace(BDD, ''))) return evalReturn(cells, f);
    const value = callKeyword(name, cells, f, world, s.line);
    assign(targets, value, f, name);
  }
  return returned;
}

function evalReturn(cells: string[], f: Frame): Value {
  const vals = cells.flatMap((c) => spreadArg(c, f));
  return vals.length === 1 ? vals[0] : vals;
}

function assign(targets: string[], value: Value | undefined, f: Frame, keyword: string) {
  if (!targets.length) return;
  const label = `the result of ${keyword}`;
  const names = targets.map((t) => /^([$@&])\{([^}]+)\}/.exec(t)!);
  if (names.length === 1) {
    const [, , n] = names[0];
    f.local.set(norm(n), looksLikeSecretName(n) ? new Sym('secret', null, [], n) : value === undefined ? new Sym('computed', null, [], label) : value);
    return;
  }
  names.forEach(([, , n], i) => {
    const v = Array.isArray(value) ? value[i] : value instanceof Sym ? value.with([{ key: i }]) : undefined;
    f.local.set(norm(n), looksLikeSecretName(n) ? new Sym('secret', null, [], n) : v ?? new Sym('computed', null, [], label));
  });
}

function findKeyword(name: string, world: World): { kw: Keyword; embedded?: string[] } | null {
  const tries = [name, name.replace(BDD, ''), name.replace(/^[\w ]+\./, ''), name.replace(BDD, '').replace(/^[\w ]+\./, '')];
  for (const t of tries) {
    const k = norm(t);
    // The last definition wins, like a suite's own keyword over a resource's.
    const exact = [...world.keywords].reverse().find((kw) => !kw.embedded && norm(kw.name) === k);
    if (exact) return { kw: exact };
    for (const kw of [...world.keywords].reverse()) {
      if (!kw.embedded) continue;
      const m = kw.embedded.exec(t.trim());
      if (m) return { kw, embedded: m.slice(1) };
    }
  }
  return null;
}

function callUser(found: { kw: Keyword; embedded?: string[] }, cells: string[], f: Frame, world: World, line: number): Value | undefined {
  const { kw } = found;
  if (f.depth >= MAX_DEPTH) {
    addNote(f, line, `${kw.name} (not expanded: keywords call each other more than ${MAX_DEPTH} deep)`, 'keywords nest too deep to convert; check the converted test');
    return new Sym('computed', null, [], `the result of ${kw.name}`);
  }
  const local: Scope = new Map();
  const frame: Frame = { ...f, local, depth: f.depth + 1, file: kw.file };
  if (found.embedded) {
    found.embedded.forEach((raw, i) => local.set(norm(kw.embeddedNames[i]), substitute(raw, f)));
  }
  type Decl = { sigil: string; name: string; def: string | undefined };
  const declared: Decl[] = [];
  for (const a of kw.args) {
    const m = /^([$@&])\{([^}]+)\}(?:=(.*))?$/s.exec(a);
    if (m) declared.push({ sigil: m[1], name: m[2], def: m[3] });
  }
  const names = new Set(declared.filter((d) => d.sigil === '$').map((d) => norm(d.name)));
  const hasKwargs = declared.some((d) => d.sigil === '&');
  const args = evalArgs(cells, f, (n) => names.has(norm(n)) || hasKwargs);
  let p = 0;
  for (const d of declared) {
    const key = norm(d.name);
    const secret = looksLikeSecretName(d.name);
    if (d.sigil === '$') {
      const named = Object.entries(args.named).find(([k]) => norm(k) === key);
      const v = named ? named[1] : p < args.pos.length ? args.pos[p++] : d.def !== undefined ? substitute(d.def, frame) : new Sym('unresolved', null, [], d.name);
      if (named) delete args.named[named[0]];
      if (secret) collectSecrets(v, f);
      local.set(key, secret && !(v instanceof Sym) ? new Sym('secret', null, [], d.name) : v);
    } else if (d.sigil === '@') {
      local.set(key, args.pos.slice(p));
      p = args.pos.length;
    } else local.set(key, { ...args.named });
  }
  const r = runSteps(kw.body, frame, world);
  if (r !== undefined) return r;
  if (kw.returns.length) return evalReturn(kw.returns, frame);
  return undefined;
}

function callKeyword(rawName: string, cells: string[], f: Frame, world: World, line: number): Value | undefined {
  // A keyword with embedded arguments is matched on the name as written ("Get Product "${id}""),
  // so the argument keeps its value (a response id stays a {placeholder}); a keyword name built from a
  // variable is matched after substitution.
  const name = substituteName(rawName, f);
  const user = findKeyword(rawName, world) ?? (name !== rawName ? findKeyword(name, world) : null);
  if (user) return callUser(user, cells, f, world, line);
  let k = norm(name.replace(BDD, ''));
  if (k.includes('.')) k = k.slice(k.lastIndexOf('.') + 1);
  if (IGNORED.has(k)) return undefined;
  return builtin(k, name, cells, f, world, line);
}

function substituteName(name: string, f: Frame): string {
  if (!/\$\{/.test(name)) return name;
  return toText(substitute(name, f), f.trace, 'text');
}

function noteUnknown(name: string, cells: string[], f: Frame, line: number) {
  const masked = SECRET_KEYWORD.test(name);
  const args = cells.map((c) => (masked ? REMOVED : toText(substitute(c, f), f.trace, 'text')));
  addNote(f, line, [name, ...args].join('  '), `keyword "${name}" is not a RequestsLibrary or BuiltIn keyword and was not found in the suite or its resources; it is passed to the model as text`);
}

function request(method: string, kind: 'session' | 'old' | 'sessionless', cells: string[], f: Frame, world: World, line: number): Sym {
  const known = new Set(['params', 'data', 'json', 'headers', 'files', 'expected_status', 'msg', 'cookies', 'auth', 'timeout', 'allow_redirects', 'verify', 'proxies', 'stream', 'cert', 'query', 'body']);
  const args = evalArgs(cells, f, (n) => known.has(n.toLowerCase()));
  const order = kind === 'old' ? OLD_REQUEST_PARAMS[method] : ON_SESSION_PARAMS[method];
  const lead = kind === 'sessionless' ? 1 : 2;
  const pos = args.pos.slice(lead);
  const named: Record<string, Value> = {};
  for (const [k, v] of Object.entries(args.named)) named[k.toLowerCase()] = v;
  pos.forEach((v, i) => {
    const key = order[i];
    if (key && !(key in named)) named[key] = v;
  });
  let alias: string | null = null;
  let session: Session | undefined;
  let url: Value;
  if (kind === 'sessionless') {
    url = args.pos[0] ?? '/';
    if (world.restLibrary) session = f.sessions.get('__rest__') ?? { base: world.restBase ?? '', headers: {}, auth: false };
  } else {
    alias = toText(args.pos[0] ?? '', f.trace, 'text');
    session = f.sessions.get(norm(alias));
    url = args.pos[1] ?? '/';
  }
  const headers: { [k: string]: Value } = { ...(session?.headers ?? {}), ...dictOf(named.headers) };
  for (const [h, v] of Object.entries(headers)) if (isCredentialHeader(h) && typeof v === 'string') secretValuesOf(v).forEach((x) => f.trace.secrets.add(x));
  const auth = (session?.auth ?? false) || Object.entries(headers).some(([h, v]) => isCredentialHeader(h) && !/^(content-type|accept)$/i.test(h) && v !== '' && v !== null) || named.auth !== undefined;
  if (named.auth !== undefined) collectSecrets(named.auth, f);
  const index = f.trace.reqs.length;
  f.trace.reqs.push({
    index,
    method,
    url,
    session: alias,
    sessionKnown: kind === 'sessionless' || !!session,
    base: session?.base ?? '',
    headers,
    auth,
    params: named.params ?? named.query,
    json: named.json !== undefined ? asJsonish(named.json) : named.body !== undefined ? asJsonish(named.body) : undefined,
    data: named.data !== undefined ? asJsonish(named.data) : undefined,
    files: named.files !== undefined,
    expected: statusList(named.expected_status),
    defaultSuccess: kind === 'session' || (kind === 'sessionless' && !world.restLibrary),
    phase: f.phase,
    line,
    file: f.file,
  });
  if (kind !== 'sessionless' && !session) addNote(f, line, `session "${alias}" was created where the converter cannot see it`, `session "${alias}" is not created in the files read, so its headers (and auth) are unknown`);
  return new Sym('response', index, [], `the ${method} response`);
}

function collectSecrets(v: Value, f: Frame) {
  if (typeof v === 'string') secretValuesOf(v).forEach((x) => f.trace.secrets.add(x));
  else if (Array.isArray(v)) v.forEach((x) => collectSecrets(x, f));
  else if (isObj(v)) Object.values(v).forEach((x) => collectSecrets(x, f));
}

// The literal parts of a credential value that are secret: "Bearer abc123" gives abc123 and the whole
// value. Parts that came from a variable (markers) are Syms already and never rendered.
function secretValuesOf(value: string): string[] {
  const out: string[] = [];
  for (const part of value.replace(MARK, '\u0000').split('\u0000')) {
    const p = part.trim();
    const rest = p.replace(/^(bearer|basic|token|digest|apikey)\b\s*/i, '').trim();
    if (rest.length >= 6) out.push(rest);
    if (p.length >= 6 && p !== rest && rest.length >= 6) out.push(p);
  }
  return out;
}

// key=value items and plain key, value pairs, as Create Dictionary takes them. A key named like a
// credential keeps its name; its value becomes a secret.
function dictItems(cells: string[], f: Frame): { [k: string]: Value } {
  const out: { [k: string]: Value } = {};
  const loose: Value[] = [];
  for (const c of cells) {
    const dict = /^&\{([^}]+)\}$/.exec(c);
    if (dict) {
      const v = variableValue(dict[1], f, '&');
      if (isObj(v)) {
        Object.assign(out, v);
        continue;
      }
    }
    const kv = splitDictItem(c);
    if (kv) {
      const v = substitute(kv[1], f);
      if (looksLikeSecretName(kv[0])) collectSecrets(v, f);
      out[kv[0]] = looksLikeSecretName(kv[0]) && !(v instanceof Sym) && typeof v !== 'boolean' ? new Sym('secret', null, [], kv[0]) : v;
    } else loose.push(...spreadArg(c, f));
  }
  for (let i = 0; i + 1 < loose.length; i += 2) out[toText(loose[i], f.trace, 'text')] = loose[i + 1];
  return out;
}

function builtin(k: string, name: string, cells: string[], f: Frame, world: World, line: number): Value | undefined {
  // RequestsLibrary sessions.
  if (/^create(clientcert|digest|ntlm|custom)?session$/.test(k)) {
    const args = evalArgs(cells, f, (n) => ['headers', 'cookies', 'auth', 'timeout', 'proxies', 'verify', 'debug', 'max_retries', 'backoff_factor', 'disable_warnings', 'retry_status_list', 'retry_method_list', 'client_certs', 'url', 'alias'].includes(n.toLowerCase()));
    const alias = toText(args.named.alias ?? args.pos[0] ?? '', f.trace, 'text');
    const headers = dictOf(args.named.headers);
    for (const [h, v] of Object.entries(headers)) if (isCredentialHeader(h)) collectSecrets(v, f);
    if (args.named.auth !== undefined || k === 'createdigestsession' || k === 'createntlmsession') collectSecrets(args.named.auth ?? args.pos[2] ?? null, f);
    const auth = args.named.auth !== undefined || k === 'createdigestsession' || k === 'createntlmsession' || k === 'createclientcertsession' || Object.keys(headers).some((h) => isCredentialHeader(h) && !/^(content-type|accept)$/i.test(h));
    f.sessions.set(norm(alias), { base: args.named.url ?? args.pos[1] ?? '', headers, auth });
    return undefined;
  }
  if (k === 'updatesession') {
    const args = evalArgs(cells, f, (n) => ['headers', 'cookies'].includes(n.toLowerCase()));
    const s = f.sessions.get(norm(toText(args.pos[0] ?? '', f.trace, 'text')));
    if (s) {
      const headers = dictOf(args.named.headers ?? args.pos[1]);
      for (const [h, v] of Object.entries(headers)) if (isCredentialHeader(h)) collectSecrets(v, f);
      Object.assign(s.headers, headers);
      if (Object.keys(headers).some((h) => isCredentialHeader(h))) s.auth = true;
    }
    return undefined;
  }
  // RequestsLibrary requests.
  const onSession = /^(get|post|put|patch|delete|head|options)onsession$/.exec(k);
  if (onSession) return request(onSession[1].toUpperCase(), 'session', cells, f, world, line);
  const old = /^(get|post|put|patch|delete|head|options)request$/.exec(k);
  if (old) return request(old[1].toUpperCase(), 'old', cells, f, world, line);
  if (METHODS.includes(k.toUpperCase())) return request(k.toUpperCase(), 'sessionless', cells, f, world, line);
  // RequestsLibrary checks.
  if (k === 'statusshouldbe') {
    const args = evalArgs(cells, f, (n) => ['expected_status', 'response', 'msg'].includes(n.toLowerCase()));
    const res = asResponse(args.named.response ?? args.pos[1], f);
    const codes = statusList(args.named.expected_status ?? args.pos[0]);
    if (Array.isArray(codes)) addCheck(f, line, res?.req ?? null, `Status ${codes.join(' or ')}`, codes);
    return undefined;
  }
  if (k === 'requestshouldbesuccessful') {
    const args = evalArgs(cells, f, (n) => n.toLowerCase() === 'response');
    const res = asResponse(args.named.response ?? args.pos[0], f);
    addCheck(f, line, res?.req ?? null, 'Status 2xx (any success status)', '2xx');
    return undefined;
  }
  if (k === 'tojson') {
    const args = evalArgs(cells, f, () => false);
    const v = args.pos[0];
    if (v instanceof Sym && v.kind === 'response') {
      const a = v.path[0];
      if (a && 'attr' in a && (a.attr === 'content' || a.attr === 'text')) return new Sym('response', v.req, [{ call: 'json' }], v.label);
    }
    return asJsonish(v ?? null);
  }
  // RESTinstance checks: Integer  response status  200 / String  response body name  Mug.
  if (world.restLibrary && /^(integer|number|string|boolean|null|object|array)$/.test(k)) {
    const args = evalArgs(cells, f, () => false);
    const field = toText(args.pos[0] ?? '', f.trace, 'text').trim();
    const res = lastResponse(f);
    const values = args.pos.slice(1);
    if (/^response status$/i.test(field)) {
      const codes = values.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n >= 100);
      if (codes.length) addCheck(f, line, res?.req ?? null, `Status ${codes.join(' or ')}`, codes);
      return undefined;
    }
    const sub = field.replace(/^response body\s*/i, '');
    const subject = sub ? `body.${sub.replace(/\s+/g, '.')}` : 'the response body';
    addCheck(f, line, res?.req ?? null, `${subject} is ${k === 'null' ? 'null' : `a ${k}`}${values.length ? ` equal to ${values.map((v) => shown(v, f)).join(' or ')}` : ''}`);
    return undefined;
  }
  if (world.restLibrary && k === 'setheaders') {
    const args = evalArgs(cells, f, () => false);
    const h = dictOf(args.pos[0]);
    for (const [hn, v] of Object.entries(h)) if (isCredentialHeader(hn)) collectSecrets(v, f);
    const s = f.sessions.get('__rest__') ?? { base: world.restBase ?? '', headers: {}, auth: false };
    Object.assign(s.headers, h);
    if (Object.keys(h).some((hn) => isCredentialHeader(hn))) s.auth = true;
    f.sessions.set('__rest__', s);
    return undefined;
  }
  // BuiltIn and Collections checks.
  const cmp = /^should(not)?beequal(asstrings|asintegers|asnumbers)?$/.exec(k);
  if (cmp) {
    const args = evalArgs(cells, f, (n) => ['msg', 'values', 'ignore_case', 'formatter', 'strip_spaces', 'collapse_spaces', 'precision', 'base', 'type', 'types'].includes(n.toLowerCase()));
    compare(f, line, args.pos[0] ?? null, args.pos[1] ?? null, '', !!cmp[1], cmp[2] === 'asintegers' || cmp[2] === 'asnumbers');
    return undefined;
  }
  const contain = /^should(not)?contain(any|xtimes)?$/.exec(k);
  if (contain) {
    const args = evalArgs(cells, f, (n) => ['msg', 'values', 'ignore_case', 'strip_spaces', 'collapse_spaces'].includes(n.toLowerCase()));
    const subj = args.pos[0] ?? null;
    const req = subj instanceof Sym && subj.kind === 'response' ? subj.req : null;
    addCheck(f, line, req, `${shown(subj, f)} ${contain[1] ? 'does not contain' : 'contains'} ${args.pos.slice(1, contain[2] === 'any' ? undefined : 2).map((v) => shown(v, f)).join(' or ')}${contain[2] === 'xtimes' ? ` ${shown(args.pos[2] ?? null, f)} times` : ''}`);
    return undefined;
  }
  const simple: Record<string, string> = { shouldnotbeempty: 'is not empty', shouldbeempty: 'is empty', shouldbestring: 'is a string', shouldnotbestring: 'is not a string', shouldbetitlecase: 'is title case', shouldbelowercase: 'is lower case', shouldbeuppercase: 'is upper case', shouldbebytestring: 'is a byte string' };
  if (k in simple || /^(shouldmatch(regexp)?|shouldnotmatch(regexp)?|shouldstartwith|shouldendwith|shouldnotstartwith|shouldnotendwith|lengthshouldbe|shouldbelonger?than)$/.test(k)) {
    const args = evalArgs(cells, f, (n) => ['msg', 'values', 'ignore_case', 'flags'].includes(n.toLowerCase()));
    const subj = args.pos[0] ?? null;
    const req = subj instanceof Sym && subj.kind === 'response' ? subj.req : null;
    const verb = k in simple ? simple[k] : k === 'lengthshouldbe' ? `has length ${toText(args.pos[1] ?? null, f.trace, 'text')}` : `${k.replace(/^should/, '').replace(/regexp$/, ' the pattern').replace(/not/, 'not ').replace(/(start|end)with/, '$1s with').replace(/^match/, 'matches').replace(/^not match/, 'does not match')} ${shown(args.pos[1] ?? null, f)}`;
    addCheck(f, line, req, `${shown(subj, f)} ${verb}`);
    return undefined;
  }
  if (k === 'shouldbetrue' || k === 'shouldnotbetrue') {
    const raw = cells[0] ?? '';
    const st = /\$\{?(\w+)(?:\}|)\.status_code\}?\s*(==|in)\s*\[?\(?([\d, ]+)/.exec(raw);
    if (st && k === 'shouldbetrue') {
      const res = variableValue(st[1], f);
      const codes = st[3].split(/[,\s]+/).filter(Boolean).map(Number);
      if (res instanceof Sym && res.kind === 'response' && codes.length) {
        addCheck(f, line, res.req, `Status ${codes.join(' or ')}`, codes);
        return undefined;
      }
    }
    const text = toText(substitute(raw.replace(/\$(\w+)(?=\W|$)/g, '${$1}'), f), f.trace, 'text');
    const ref = [...raw.matchAll(/\$\{?(\w+)/g)].map((m) => variableValue(m[1], f)).find((v) => v instanceof Sym && v.kind === 'response') as Sym | undefined;
    addCheck(f, line, ref?.req ?? null, `${k === 'shouldnotbetrue' ? 'not: ' : ''}${text}`);
    return undefined;
  }
  const dictCheck = /^dictionary(should(not)?containkey|should(not)?containvalue|shouldcontainitem|shouldcontainsubdictionary)$/.exec(k);
  if (dictCheck || /^list(should(not)?containvalue|shouldcontainsublist)$/.test(k) || /^(dictionaries|lists)shouldbeequal$/.test(k)) {
    const args = evalArgs(cells, f, (n) => ['msg', 'values', 'ignore_order', 'ignore_keys', 'ignore_case'].includes(n.toLowerCase()));
    const subj = args.pos[0] ?? null;
    const req = subj instanceof Sym && subj.kind === 'response' ? subj.req : null;
    const rest = args.pos.slice(1).map((v) => shown(v, f));
    const verb = /containkey$/.test(k) ? `${/not/.test(k) ? 'does not have' : 'has'} the field ${rest[0]}` : /containvalue$/.test(k) ? `${/not/.test(k) ? 'does not contain' : 'contains'} the value ${rest[0]}` : k === 'dictionaryshouldcontainitem' ? `has ${rest[0]} equal to ${rest[1]}` : /equal$/.test(k) ? `equals ${rest[0]}` : `contains ${rest.join(', ')}`;
    addCheck(f, line, req, `${shown(subj, f)} ${verb}`);
    return undefined;
  }
  if (/^validatejson(byschema(file)?)?$/.test(k)) {
    const args = evalArgs(cells, f, () => false);
    const [a, b] = args.pos;
    const subj = [a, b].find((v) => v instanceof Sym && v.kind === 'response') as Sym | undefined;
    const schema = [a, b].find((v) => typeof v === 'string');
    addCheck(f, line, subj?.req ?? lastResponse(f)?.req ?? null, `${subj ? subjectOf(subj) : 'the response body'} matches the JSON schema ${typeof schema === 'string' ? toText(schema, f.trace, 'text').slice(0, 200) : ''}`.trim());
    return undefined;
  }
  // Values.
  if (k === 'setvariable') {
    const args = evalArgs(cells, f, () => false);
    return args.pos.length === 1 ? args.pos[0] : args.pos;
  }
  if (/^set(test|task|suite|global)variable$/.test(k)) {
    const target = (cells[0] ?? '').replace(/^\\/, '');
    const m = /^([$@&])\{([^}]+)\}$/.exec(target) ?? /^\$(\w+)$/.exec(target);
    if (m) {
      const n = m.length === 3 ? m[2] : m[1];
      const vals = cells.slice(1).flatMap((c) => spreadArg(c, f));
      const existing = lookup(n, f);
      const v: Value = vals.length === 0 ? existing ?? new Sym('unresolved', null, [], n) : vals.length === 1 ? vals[0] : vals;
      (/test|task/.test(k) ? f.test : f.suite).set(norm(n), looksLikeSecretName(n) ? new Sym('secret', null, [], n) : v);
    }
    return undefined;
  }
  if (k === 'createdictionary') return dictItems(cells, f);
  if (k === 'createlist') return evalArgs(cells, f, () => false).pos;
  if (k === 'settodictionary') {
    const target = substitute(cells[0] ?? '', f);
    if (isObj(target)) Object.assign(target, dictItems(cells.slice(1), f));
    return undefined;
  }
  if (k === 'removefromdictionary' || k === 'popfromdictionary') {
    const target = substitute(cells[0] ?? '', f);
    const keys = cells.slice(1).map((c) => toText(substitute(c, f), f.trace, 'text'));
    const value = isObj(target) ? target[keys[0]] : undefined;
    if (isObj(target)) for (const key of keys) delete target[key];
    return k === 'popfromdictionary' ? value : undefined;
  }
  if (k === 'appendtolist') {
    const target = substitute(cells[0] ?? '', f);
    if (Array.isArray(target)) target.push(...evalArgs(cells.slice(1), f, () => false).pos);
    return undefined;
  }
  if (k === 'copydictionary' || k === 'copylist') return clone(substitute(cells[0] ?? '', f));
  if (k === 'getfromdictionary' || k === 'getfromlist') {
    const args = evalArgs(cells, f, () => false);
    const key = args.pos[1];
    return access(args.pos[0] ?? null, [{ key: typeof key === 'number' ? key : /^-?\d+$/.test(String(key)) && k === 'getfromlist' ? Number(key) : toText(key ?? '', f.trace, 'text') }], `${name}`);
  }
  if (k === 'getvaluefromjson' || k === 'getvaluesfromjson') {
    const args = evalArgs(cells, f, () => false);
    const src = args.pos[0];
    const jp = toText(args.pos[1] ?? '', f.trace, 'text');
    const keys = jp.replace(/^\$\.?/, '').split(/\.|\[(\d+)\]/).filter((x) => x !== undefined && x !== '').map((x) => (/^\d+$/.test(x) ? Number(x) : x));
    const v = access(src ?? null, keys.map((x) => ({ key: x })), `${jp} of the JSON`);
    return k === 'getvaluesfromjson' ? [v] : v;
  }
  if (k === 'catenate') {
    const args = evalArgs(cells, f, (n) => n === 'SEPARATOR');
    const sepv = args.named.SEPARATOR !== undefined ? toText(args.named.SEPARATOR, f.trace, 'raw') : ' ';
    return args.pos.map((v) => toText(v, f.trace, 'raw')).join(sepv);
  }
  if (/^convertto(integer|number)$/.test(k)) {
    const v = substitute(cells[0] ?? '', f);
    const n = Number(typeof v === 'string' ? v : NaN);
    return Number.isFinite(n) ? n : v;
  }
  if (k === 'converttostring') return toText(substitute(cells[0] ?? '', f), f.trace, 'raw');
  if (k === 'converttoboolean') return /^true$/i.test(toText(substitute(cells[0] ?? '', f), f.trace, 'text'));
  if (k === 'evaluate') {
    const expr = cells[0] ?? '';
    const ref = /^\$\{?(\w+)\}?\.json\(\)$/.exec(expr.trim()) ?? /^json\.loads\(\s*\$\{?(\w+)\}?\.(?:text|content)\s*\)$/.exec(expr.trim());
    if (ref) {
      const r = variableValue(ref[1], f);
      if (r instanceof Sym && r.kind === 'response') return new Sym('response', r.req, [{ call: 'json' }], r.label);
    }
    const lit = asJsonish(toText(substitute(expr.replace(/^json\.loads\(\s*'''([\s\S]*)'''\s*\)$/, '$1'), f), f.trace, 'raw'));
    if (typeof lit !== 'string') return lit;
    if (/^-?\d+(\.\d+)?$/.test(expr.trim())) return Number(expr.trim());
    if (/random|uuid|time|date/i.test(expr)) return new Sym('random', null, [], `Evaluate ${expr}`);
    return new Sym('computed', null, [], `the result of Evaluate ${toText(substitute(expr, f), f.trace, 'text').slice(0, 80)}`);
  }
  if (/^generaterandomstring$|^generaterandom|^uuid|^getuuid/.test(k)) return new Sym('random', null, [], name);
  if (/^getcurrentdate$|^gettime$|^getcurrenttime$/.test(k)) return new Sym('random', null, [], 'the current date');
  if (k === 'getenvironmentvariable') {
    const args = evalArgs(cells, f, () => false);
    return envValue(toText(args.pos[0] ?? '', f.trace, 'text'), args.pos[1] !== undefined ? toText(args.pos[1], f.trace, 'text') : undefined);
  }
  if (k === 'getlength' || k === 'getcount') return new Sym('computed', null, [], `${name} of ${shown(substitute(cells[0] ?? '', f), f)}`);
  // Keywords that run other keywords.
  if (k === 'runkeyword') return callKeyword(cells[0] ?? '', cells.slice(1), f, world, line);
  if (k === 'runkeywords') {
    const groups: string[][] = [[]];
    for (const c of cells) {
      if (c === 'AND') groups.push([]);
      else groups[groups.length - 1].push(c);
    }
    if (groups.length === 1) for (const kwName of cells) callKeyword(kwName, [], f, world, line);
    else for (const g of groups) if (g.length) callKeyword(g[0], g.slice(1), f, world, line);
    return undefined;
  }
  if (k === 'runkeywordif' || k === 'runkeywordunless') {
    const stop = cells.findIndex((c) => c === 'ELSE' || c === 'ELSE IF');
    const branch = cells.slice(1, stop < 0 ? undefined : stop);
    addNote(f, line, `${name}  ${cells[0] ?? ''}`, `"${name}" depends on a condition the converter cannot evaluate; only its first branch was converted`);
    return branch.length ? callKeyword(branch[0], branch.slice(1), f, world, line) : undefined;
  }
  if (/^runkeywordand(ignoreerror|returnstatus|continueonfailure|warnonfailure|returnvalue|return)$/.test(k)) {
    const r = callKeyword(cells[0] ?? '', cells.slice(1), f, world, line);
    return k === 'runkeywordandreturnstatus' ? new Sym('computed', null, [], `whether ${cells[0]} passed`) : r;
  }
  if (k === 'runkeywordandexpecterror') {
    addNote(f, line, `expects the keyword ${cells[1] ?? ''} to fail with "${cells[0] ?? ''}"`, `the Robot test expects "${cells[1] ?? ''}" to fail; check that the Playwright test checks the same failure`);
    return callKeyword(cells[1] ?? '', cells.slice(2), f, world, line);
  }
  if (k === 'waituntilkeywordsucceeds') {
    addNote(f, line, `retries ${cells[2] ?? ''} (${cells[0] ?? ''}, every ${cells[1] ?? ''}) until it passes`, 'the Robot test retries a keyword until it passes; the Playwright test sends the request once');
    return callKeyword(cells[2] ?? '', cells.slice(3), f, world, line);
  }
  if (k === 'sleep') {
    addNote(f, line, `Sleep ${cells[0] ?? ''}`);
    return undefined;
  }
  if (k === 'fail' || k === 'fatalerror' || k === 'skip' || k === 'passexecution') {
    addNote(f, line, `${name} ${toText(substitute(cells[0] ?? '', f), f.trace, 'text')}`.trim());
    return undefined;
  }
  noteUnknown(name, cells, f, line);
  return new Sym('computed', null, [], `the result of ${name}`);
}

// ---------------------------------------------------------------------------------------------------
// From a walk to a sheet case.

// A template row as a keyword call. A template with embedded arguments ("Price ${price} is rejected")
// gets the row's values put into its name, in order, like Robot does.
function templateCall(template: string, s: Step): Step {
  if (!/\$\{[^}]+\}/.test(template)) return { ...s, cells: [template, ...s.cells] };
  let i = 0;
  const name = template.replace(/\$\{[^}]+\}/g, (m) => (i < s.cells.length ? s.cells[i++] : m));
  return { ...s, cells: [name, ...s.cells.slice(i)] };
}

type TestWalk = { name: string; line: number; file: string; tags: string[]; doc: string; trace: Trace; templateRow?: { args: string[]; index: number } };

function walkSuite(suite: Suite, io: RobotIO): { tests: TestWalk[]; suiteTrace: Trace; warnings: string[] } {
  const suiteTrace = new Trace();
  const world: World = { missingResources: [], keywords: [], variables: new Map(), sessions: new Map(), restBase: null, restLibrary: false, suiteSetup: null, testSetup: null, testTeardown: null, template: null, forceTags: [], defaultTags: [], warnings: [], trace: suiteTrace };
  const base: Frame = { local: new Map(), test: new Map(), suite: world.variables, trace: suiteTrace, phase: 'suite-setup', file: suite.file, depth: 0, sessions: world.sessions };
  loadImports(suite, io, world, new Set([resolve(suite.file)]), base, true);
  defineVariables(suite.variables, world, base);
  world.keywords.push(...suite.keywords.map(keywordFrom));
  if (world.suiteSetup) callKeyword(world.suiteSetup[0], world.suiteSetup.slice(1), base, world, 0);
  const tests: TestWalk[] = [];
  for (const t of suite.tests) {
    const setting = (n: string) => t.steps.find((s) => s.cells[0].toLowerCase() === `[${n}]`);
    const tagsCell = setting('tags');
    let tags = [...world.forceTags, ...(tagsCell ? tagsCell.cells.slice(1) : world.defaultTags)];
    const remove = tags.filter((x) => x.startsWith('-')).map((x) => x.slice(1).toLowerCase());
    tags = tags.filter((x) => !x.startsWith('-') && !remove.includes(x.toLowerCase()));
    const doc = setting('documentation')?.cells.slice(1).join(' ') ?? '';
    const templateCell = setting('template');
    const template = templateCell ? (templateCell.cells[1] && !/^none$/i.test(templateCell.cells[1]) ? templateCell.cells[1] : null) : world.template;
    const setupCell = setting('setup');
    const setup = setupCell ? (setupCell.cells[1] && !/^none$/i.test(setupCell.cells[1]) ? setupCell.cells.slice(1) : null) : world.testSetup;
    const teardownCell = setting('teardown');
    const teardown = teardownCell ? (teardownCell.cells[1] && !/^none$/i.test(teardownCell.cells[1]) ? teardownCell.cells.slice(1) : null) : world.testTeardown;
    const body = t.steps.filter((s) => !/^\[.*\]$/.test(s.cells[0]));
    const runs: { steps: Step[]; row?: { args: string[]; index: number }; line: number }[] = template
      ? body.filter((s) => !['FOR', 'END'].includes(s.cells[0].toUpperCase())).map((s, i) => ({ steps: [templateCall(template, s)], row: { args: s.cells, index: i + 1 }, line: s.line }))
      : [{ steps: body, line: t.line }];
    for (const run of runs) {
      const trace = new Trace();
      trace.syms = [...suiteTrace.syms];
      trace.reqs = suiteTrace.reqs.map((r) => ({ ...r }));
      trace.secrets = new Set(suiteTrace.secrets);
      const sessions = new Map([...world.sessions].map(([k, s]) => [k, { ...s, headers: { ...s.headers } }]));
      const suiteVars = new Map([...world.variables].map(([k, v]) => [k, clone(v)]));
      const f: Frame = { local: new Map(), test: new Map(), suite: suiteVars, trace, phase: 'setup', file: suite.file, depth: 0, sessions };
      if (setup) callKeyword(setup[0], setup.slice(1), f, world, t.line);
      f.phase = 'body';
      runSteps(run.steps, f, world);
      f.phase = 'teardown';
      if (teardown) callKeyword(teardown[0], teardown.slice(1), f, world, t.line);
      tests.push({ name: t.name, line: run.line, file: suite.file, tags, doc, trace, ...(run.row ? { templateRow: run.row } : {}) });
    }
    if (!body.length && !template) world.warnings.push(`${shortPath(suite.file)} line ${t.line}: test "${t.name}" has no steps`);
  }
  // A resource that could not be read matters only when a keyword was not found.
  const unknown = [suiteTrace, ...tests.map((x) => x.trace)].some((tr) => tr.notes.some((n) => n.warn?.includes('was not found in the suite')));
  return { tests, suiteTrace, warnings: [...(unknown ? world.missingResources : []), ...world.warnings] };
}

// Response values the main request uses (in its path, query or body), with the placeholder they become.
function usedFrom(r: Req, trace: Trace): { req: number; sym: Sym; placeholder: string }[] {
  const out: { req: number; sym: Sym; placeholder: string }[] = [];
  const visit = (v: Value | undefined) => {
    if (v === undefined || v === null) return;
    if (v instanceof Sym) {
      if (v.kind === 'response' && v.req !== null) out.push({ req: v.req, sym: v, placeholder: `{${placeholderName(v)}}` });
    } else if (typeof v === 'string') {
      for (const m of v.matchAll(MARK)) visit(trace.syms[Number(m[1])]);
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (isObj(v)) Object.values(v).forEach(visit);
  };
  [r.url, r.params, r.json, r.data].forEach(visit);
  return out;
}

function requestLine(r: Req, trace: Trace): string {
  return `${r.method} ${pathText(r, trace)}`;
}

function bodyOf(r: Req, trace: Trace): { label: string; text: string } | null {
  const v = r.json !== undefined ? r.json : r.data;
  if (v === undefined || v === null) return r.files ? { label: 'Files', text: 'a multipart file upload (files=)' } : null;
  const label = r.json !== undefined ? 'JSON body' : isObj(v) || Array.isArray(v) ? 'Body (data=, sent as given)' : 'Body (data=)';
  const text = typeof v === 'string' ? toText(v, trace, 'text') : JSON.stringify(toJson(v, trace));
  return { label, text: r.files ? `${text} with a multipart file upload (files=)` : text };
}

// The statuses a Robot test expects for one request: its expected_status and its status checks.
function statusesOf(r: Req, trace: Trace): number[] {
  return [...new Set([...(Array.isArray(r.expected) ? r.expected : []), ...trace.checks.filter((c) => c.req === r.index && Array.isArray(c.status)).flatMap((c) => c.status as number[])])];
}

// Headers, credentials by name only. A request without credentials is called out only when the test
// expects it to be refused (401 or 403): that is an auth test. A public call that simply sends none is
// not, and the agent's own tests send the session credentials anyway, so it says nothing about auth.
function headerText(r: Req, trace: Trace): string {
  const plain = Object.entries(r.headers).filter(([h]) => !isCredentialHeader(h) && !/^(content-type|accept|user-agent)$/i.test(h)).map(([h, v]) => `${h}: ${toText(v, trace, 'text')}`);
  const refused = statusesOf(r, trace).some((s) => s === 401 || s === 403);
  const auth = !r.sessionKnown ? 'auth unknown: the session is created where the converter cannot see it' : r.auth ? 'the auth credentials of the session are sent' : refused ? 'sent without auth credentials' : '';
  return [...plain, auth].filter(Boolean).join('; ');
}

function queryText(r: Req, trace: Trace): string | null {
  if (r.params === undefined || r.params === null) return null;
  const p = asJsonish(r.params);
  if (isObj(p)) {
    return Object.entries(p).map(([k, v]) => `${k}=${looksLikeSecretName(k) ? REMOVED : toText(v, trace, 'text')}`).join('&');
  }
  return toText(p, trace, 'text');
}

function describeRequest(r: Req, trace: Trace): string[] {
  const out = [`${requestLine(r, trace)}`];
  const q = queryText(r, trace);
  if (q) out.push(`Query: ${q}`);
  const headers = headerText(r, trace);
  if (headers) out.push(`Headers: ${headers}`);
  const b = bodyOf(r, trace);
  if (b) out.push(`${b.label}: ${b.text}`);
  return out;
}

const ID_TAG = /^(?:id|tc|test[ _-]?id|test[ _-]?case|case|testcase)\s*[:=]\s*(\S.*)$/i;
const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const KNOWN_TAG = /^(?:known[ _-]?issue|known[ _-]?bug|bug|defect|issue)\s*[:=]\s*(.+)$/i;
const PRIORITY_TAG = /^(?:priority|prio|severity)\s*[:=]\s*(.+)$/i;
const MANUAL_TAG = /^(manual|not[ _-]?automated|robot:skip|robot:exclude|skip|wip|robot:skip-on-failure)$/i;
const DOC5XX_TAG = /^@?documented[ _-]?5xx$/i;

function scrub(text: string, secrets: Set<string>): string {
  let out = text;
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) if (s.length >= 6) out = out.split(s).join(REMOVED);
  return out;
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 20)} ... (shortened)` : text;
}

function toCase(w: TestWalk, defaultId: string, warnings: SheetWarning[]): SheetCase {
  const t = w.trace;
  const body = t.reqs.filter((r) => r.phase === 'body');
  const setupReqs = t.reqs.filter((r) => r.phase === 'setup');
  const checks = t.checks.filter((c) => c.phase === 'body' || c.phase === 'setup');
  const statusRefs = checks.filter((c) => c.status && c.req !== null).map((c) => c.req!);
  const anyRefs = checks.filter((c) => c.req !== null).map((c) => c.req!);
  const pool = body.length ? body : setupReqs;
  const primary = pool.find((r) => r.index === statusRefs[statusRefs.length - 1]) ?? pool.find((r) => r.index === anyRefs[anyRefs.length - 1]) ?? pool[pool.length - 1] ?? null;
  const id = (() => {
    const tag = w.tags.map((x) => ID_TAG.exec(x)?.[1]).find(Boolean);
    const base = tag ? tag.trim() : defaultId;
    return w.templateRow ? `${base}-${w.templateRow.index}` : base;
  })();
  const file = shortPath(w.file);
  const where = `${file}, line ${w.line}`;
  const caseWarn = (message: string) => warnings.push({ row: w.line, caseId: id, message });

  const steps: string[] = [];
  const pre: string[] = [];
  const expected: string[] = [];
  if (primary) {
    steps.push(...describeRequest(primary, t));
    const before = t.reqs.filter((r) => (r.phase === 'setup' || r.phase === 'body') && r.index < primary.index);
    const after = t.reqs.filter((r) => r.phase === 'body' && r.index > primary.index);
    const used = usedFrom(primary, t);
    for (const r of before) {
      const feeds = used.filter((u) => u.req === r.index).map((u) => `${u.placeholder} comes from its ${subjectOf(u.sym)}`);
      pre.push(`First the Robot test sends ${describeRequest(r, t).join('; ')}${feeds.length ? ` (${[...new Set(feeds)].join(', ')})` : ''}`);
    }
    if (after.length) {
      steps.push('After that, the Robot test also sends:');
      for (const r of after) steps.push(`- ${describeRequest(r, t).join('; ')}`);
      caseWarn(`the Robot test sends ${after.length + 1} requests in a row; the Playwright test is planned around ${requestLine(primary, t)}, the later requests stay in the steps`);
    }
    // Status: a check on the main response wins over expected_status, which wins over the default.
    const own = checks.filter((c) => c.req === primary.index);
    const ownStatus = own.filter((c) => c.status);
    if (ownStatus.length) for (const c of ownStatus) expected.push(c.text);
    else if (Array.isArray(primary.expected)) expected.push(`Status ${primary.expected.join(' or ')}`);
    else if (primary.expected === null && primary.defaultSuccess) expected.push('Status 2xx (any success status)');
    for (const c of own.filter((x) => !x.status)) expected.push(c.text);
    for (const r of t.reqs.filter((x) => (x.phase === 'body' || x.phase === 'setup') && x.index !== primary.index)) {
      const own = checks.filter((c) => c.req === r.index);
      const later = r.index > primary.index;
      // Statuses of the setup requests are the setup's business; a later request's status is part of
      // what the Robot test checks.
      const status = own.filter((c) => c.status);
      if (later) {
        if (status.length) for (const c of status) expected.push(`On the ${requestLine(r, t)} response: ${c.text}`);
        else if (Array.isArray(r.expected)) expected.push(`On the ${requestLine(r, t)} response: Status ${r.expected.join(' or ')}`);
      }
      for (const c of own.filter((x) => !x.status)) expected.push(`On the ${requestLine(r, t)} response: ${c.text}`);
    }
    for (const c of checks.filter((x) => x.req === null)) expected.push(`Check: ${c.text}`);
  } else {
    steps.push('The Robot test sends no request the converter recognises (RequestsLibrary or RESTinstance).');
    for (const c of checks) expected.push(c.text);
    caseWarn('no HTTP request found in this Robot test; the model matches it from the steps, or it is not automated');
  }
  const notes = t.notes.filter((n) => n.phase !== 'suite-setup');
  if (notes.length) {
    steps.push('Other Robot steps, kept as text:');
    for (const n of notes) steps.push(`- ${n.text}`);
  }
  for (const n of notes) if (n.warn) caseWarn(n.warn);
  const teardown = t.reqs.filter((r) => r.phase === 'teardown');
  if (teardown.length) pre.push(`Teardown in Robot: ${teardown.map((r) => requestLine(r, t)).join(', ')} (the agent cleans up what its tests create)`);
  if (w.templateRow) steps.push(`Template row ${w.templateRow.index}: ${w.templateRow.args.join(' | ')}`);
  steps.push(`Source: Robot Framework test "${w.name}" (${where})`);
  if (w.doc) pre.unshift(`Robot documentation: ${w.doc}`);

  const jiraTags = w.tags.filter((x) => JIRA_KEY.test(x));
  const known = w.tags.map((x) => KNOWN_TAG.exec(x)?.[1]).find((x) => x && /\b[A-Z][A-Z0-9]+-\d+\b/.test(x));
  const manual = w.tags.find((x) => MANUAL_TAG.test(x));
  const priority = w.tags.map((x) => PRIORITY_TAG.exec(x)?.[1]).find(Boolean) ?? '';
  const scrubbed = (s: string) => clip(scrub(s, t.secrets));
  const c: SheetCase = {
    id,
    row: w.line,
    title: `${w.name}${w.templateRow ? ` (${w.templateRow.args.join(', ')})` : ''}`,
    steps: scrubbed(steps.join('\n')),
    expected: scrubbed(expected.join('\n')),
    endpoint: '',
    method: primary?.method ?? '',
    priority: priority.trim(),
    preconditions: scrubbed(pre.join('\n')),
    testData: primary ? scrubbed(bodyOf(primary, t)?.text ?? '') : '',
  };
  if (jiraTags.length) c.jira = jiraTags.join(', ');
  if (known) c.knownIssue = known.trim();
  if (manual) c.automation = `Manual: the Robot test is tagged ${manual}`;
  if (w.tags.some((x) => DOC5XX_TAG.test(x))) c.documented5xx = 'Robot tag documented-5xx';
  if (w.tags.some((x) => KNOWN_TAG.test(x)) && !known) caseWarn('a known-issue tag without a Jira key (like known-issue:QA-123) is ignored');
  return c;
}

// "02_tags_and_templates.robot" gives TAGS-AND-TEMPLATES: the order number is dropped, and a long name
// is cut at a word, at most 20 characters.
function prefixFor(file: string): string {
  const words = basename(file, extname(file)).replace(/^\d+[\s_.-]*/, '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  let out = '';
  for (const w of words) {
    const next = out ? `${out}-${w}` : w;
    if (next.length > 20) break;
    out = next;
  }
  return out || words[0]?.slice(0, 20) || 'ROBOT';
}

// Robot suites to a parsed sheet. sources: the .robot files, in order.
export function robotSheet(sources: { file: string; text: string }[], io: RobotIO = NO_IO): ParsedSheet {
  const warnings: SheetWarning[] = [];
  const cases: SheetCase[] = [];
  const seen = new Map<string, number>();
  for (const src of sources) {
    const suite = parseSuiteText(src.text, src.file);
    if (!suite.tests.length) {
      warnings.push({ row: null, caseId: null, message: `${shortPath(src.file)}: no *** Test Cases *** section with tests` });
      continue;
    }
    const walked = walkSuite(suite, io);
    // A resource or variable file several suites import warns once.
    for (const w of walked.warnings) if (!warnings.some((x) => x.caseId === null && x.message === w)) warnings.push({ row: null, caseId: null, message: w });
    const suiteReqs = walked.suiteTrace.reqs;
    if (suiteReqs.length) warnings.push({ row: null, caseId: null, message: `${shortPath(src.file)}: the Suite Setup sends ${suiteReqs.map((r) => requestLine(r, walked.suiteTrace)).join(', ')}; if that is a login, set the login auth type in the input (CLAUDE.md, Auth)` });
    const prefix = prefixFor(src.file);
    let n = 0;
    let lastName = '';
    for (const w of walked.tests) {
      if (w.name !== lastName || !w.templateRow) n++;
      lastName = w.name;
      if (cases.length >= MAX_CASES) throw new RobotError(`the Robot suites have more than ${MAX_CASES} tests; convert a smaller folder at a time`);
      const c = toCase(w, `${prefix}-${String(n).padStart(2, '0')}`, warnings);
      c.id = c.id.replace(/[[\]'"`\\\r\n\t]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 40);
      const k = c.id.toLowerCase();
      const count = seen.get(k) ?? 0;
      if (count) {
        const renamed = `${c.id}-${count + 1}`.slice(0, 40);
        warnings.push({ row: c.row, caseId: renamed, message: `duplicate ID "${c.id}", using ${renamed}` });
        c.id = renamed;
      }
      seen.set(k, count + 1);
      c.title = cleanTitleLocal(c.title);
      cases.push(c);
    }
  }
  if (!cases.length) throw new RobotError(`no Robot tests found in ${sources.map((s) => shortPath(s.file)).join(', ') || 'the input'}`);
  const hash = createHash('sha256').update(JSON.stringify(cases)).digest('hex').slice(0, 16);
  const columns: Partial<Record<CaseField, string>> = {
    id: 'tag id:<ID>, else <SUITE>-<n>',
    title: 'Robot test name',
    steps: 'requests and other steps',
    expected: 'status and response checks',
    method: 'request method',
    preconditions: 'setup requests and [Documentation]',
    testData: 'request body',
  };
  return { format: 'robot', columns, ignored: [], cases, warnings, hash };
}

function cleanTitleLocal(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, ' ').replace(/\\/g, '/').replace(/'/g, '’').replace(/"/g, '”').replace(/`/g, '’').replace(/\$\{/g, '$ {').replace(/\s+/g, ' ').trim().slice(0, 150);
}

// A .robot file or a folder of them (searched recursively, sorted, at most 200 files).
export function robotFiles(path: string): string[] {
  const st = statSync(path);
  if (st.isFile()) {
    if (!ROBOT_EXTENSIONS.includes(extname(path).toLowerCase())) throw new RobotError(`${basename(path)} is not a .robot file`);
    return [path];
  }
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile() && ROBOT_EXTENSIONS.includes(extname(e.name).toLowerCase())) out.push(p);
      if (out.length > MAX_FILES) throw new RobotError(`${path} has more than ${MAX_FILES} .robot files; convert a smaller folder at a time`);
    }
  };
  walk(path, 0);
  if (!out.length) throw new RobotError(`no .robot files in ${path}`);
  return out;
}

export function isRobotSource(path: string): boolean {
  if (ROBOT_EXTENSIONS.includes(extname(path).toLowerCase())) return true;
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function loadRobotCases(path: string): ParsedSheet {
  let files: string[];
  try {
    files = robotFiles(path);
  } catch (err) {
    if (err instanceof RobotError) throw err;
    throw new RobotError(`cannot read ${path}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
  }
  const io = fsIO();
  let total = 0;
  const sources = files.map((file) => {
    const size = statSync(file).size;
    if (size > MAX_FILE_BYTES) throw new RobotError(`${shortPath(file)} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
    if ((total += size) > MAX_TOTAL_BYTES) throw new RobotError(`the .robot files in ${path} are larger than ${MAX_TOTAL_BYTES / 1024 / 1024} MB together`);
    return { file: resolve(file), text: readFileSync(file, 'utf8') };
  });
  return robotSheet(sources, io);
}

// An uploaded .robot file (the UI): only that file, so resource files are listed as not read.
export function parseRobotUpload(input: Buffer | string, name: string): ParsedSheet {
  const text = typeof input === 'string' ? input : input.toString('utf8');
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw new RobotError(`the .robot file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  return robotSheet([{ file: basename(name) || 'suite.robot', text }], NO_IO);
}

// ---------------------------------------------------------------------------------------------------
// The requests of a suite, for the endpoint importer (agent/importers/robot.ts).

export type RobotRequest = {
  test: string;
  line: number;
  method: string;
  url: string; // absolute when the session base is known, else a path
  headers: { name: string; value: string }[];
  body?: { json: unknown } | { text: string } | { unsupported: string };
  query: Record<string, string>;
  auth: boolean;
  unresolved: string[];
  // The statuses the test expects for this request (expected_status and status checks), and whether it
  // expects success (also the default of the On Session keywords).
  statuses: number[];
  success: boolean;
};

export function robotRequests(text: string, file = 'suite.robot', io: RobotIO = NO_IO): { requests: RobotRequest[]; warnings: string[] } {
  const suite = parseSuiteText(text, file);
  if (!suite.tests.length && !suite.keywords.length) throw new RobotError('no *** Test Cases *** or *** Keywords *** section found: is this a Robot Framework .robot file?');
  const walked = walkSuite(suite, io);
  const out: RobotRequest[] = [];
  const traces: { name: string; line: number; trace: Trace; only?: Phase[] }[] = [{ name: 'Suite Setup', line: 0, trace: walked.suiteTrace }, ...walked.tests.map((w) => ({ name: w.name, line: w.line, trace: w.trace, only: ['setup', 'body', 'teardown'] as Phase[] }))];
  for (const { name, trace, only } of traces) {
    for (const r of trace.reqs) {
      if (only && !only.includes(r.phase)) continue;
      const pathMode = (v: Value) => toText(v, trace, 'path');
      const baseText = pathMode(r.base);
      const path = pathText(r, trace).replace(/\[([^\]]+)\]/g, (_m, n: string) => `{${n.toLowerCase().replace(/_(\w)/g, (_x, ch: string) => ch.toUpperCase())}}`);
      const absolute = /^https?:\/\/[^/\s{}[\]]+/i.exec(baseText) ?? /^https?:\/\/[^/\s{}[\]]+/i.exec(pathMode(r.url));
      const headers = Object.entries(r.headers).map(([h, v]) => ({ name: h, value: isCredentialHeader(h) ? REMOVED : toText(v, trace, 'text') }));
      if (r.auth && !headers.some((h) => isCredentialHeader(h.name))) headers.push({ name: 'Authorization', value: REMOVED });
      const qv = r.params !== undefined ? asJsonish(r.params) : undefined;
      const query: Record<string, string> = isObj(qv ?? null) ? Object.fromEntries(Object.entries(qv as { [k: string]: Value }).map(([k, v]) => [k, toText(v, trace, 'text')])) : {};
      const v = r.json !== undefined ? r.json : r.data;
      const body = r.files ? { unsupported: 'a multipart file upload (files=)' } : v === undefined || v === null ? undefined : isObj(v) || Array.isArray(v) ? { json: toJson(v, trace) } : typeof v === 'string' ? { text: toText(v, trace, 'text') } : { json: v };
      const seenText = `${pathText(r, trace)} ${JSON.stringify(body ?? '')} ${JSON.stringify(query)}`;
      const unresolved = [...new Set([...seenText.matchAll(/\[([A-Za-z_][\w ]*)\]/g)].map((m) => m[1]))];
      const statuses = [...new Set([...(Array.isArray(r.expected) ? r.expected : []), ...trace.checks.filter((c) => c.req === r.index && Array.isArray(c.status)).flatMap((c) => c.status as number[])])];
      const okCheck = trace.checks.some((c) => c.req === r.index && c.status === '2xx');
      const success = statuses.some((s) => s >= 200 && s < 300) || okCheck || (!statuses.length && r.expected !== 'any' && r.defaultSuccess);
      out.push({ test: name, line: r.line, method: r.method, url: absolute ? `${absolute[0]}${path}` : path, headers, ...(body ? { body } : {}), query, auth: r.auth, unresolved, statuses, success });
    }
  }
  return { requests: out, warnings: walked.warnings.map((w) => w.replace(/^[^:]+: /, '')) };
}

// The requests of a .robot file or a folder of them on disk (npm run -s import robot -- <path>): the same
// walk as above, but resource files, .yaml/.yml/.py variable files and the keywords in them are read
// (the same files and limits as --test-cases <folder>), so requests sent from resource keywords are found.
export function robotRequestsFromPath(path: string): { requests: RobotRequest[]; warnings: string[] } {
  let files: string[];
  try {
    files = robotFiles(path);
  } catch (err) {
    if (err instanceof RobotError) throw err;
    throw new RobotError(`cannot read ${path}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
  }
  const io = fsIO();
  let total = 0;
  const requests: RobotRequest[] = [];
  const warnings: string[] = [];
  for (const file of files) {
    const size = statSync(file).size;
    if (size > MAX_FILE_BYTES) throw new RobotError(`${shortPath(file)} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
    if ((total += size) > MAX_TOTAL_BYTES) throw new RobotError(`the .robot files in ${path} are larger than ${MAX_TOTAL_BYTES / 1024 / 1024} MB together`);
    const text = readFileSync(file, 'utf8');
    // A suite with only keywords or settings (an __init__.robot, say) has no requests of its own.
    if (!/\*{3}\s*(test cases?|tasks?|keywords?)\s*\*{3}/i.test(text)) continue;
    const found = robotRequests(text, resolve(file), io);
    const name = shortPath(file);
    requests.push(...found.requests.map((r) => ({ ...r, test: files.length > 1 ? `${name}: ${r.test}` : r.test })));
    for (const w of found.warnings) if (!warnings.includes(w)) warnings.push(w);
  }
  return { requests, warnings };
}

// For tests: the internal walk.
export const _internal = { parseExtended, splitNamed, statusList };
