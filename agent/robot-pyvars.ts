// Robot Framework Python variable files (`Variables  env/qa.py`), read without running them.
//
// Only top-level assignments of plain values are read: strings, numbers, True/False/None, lists, tuples
// and dicts of those, os.getenv("X", "default") / os.environ.get(...) / os.environ["X"] (the agent never
// reads the environment: they become %{X} for agent/robot.ts, a placeholder or, named like a secret,
// removed), names assigned earlier in the same file, + between strings or between numbers, and f-strings
// whose braces hold such a name. Everything else (function calls, imports, get_variables(), other
// expressions) is not read and listed by name, so its uses become [NAME] placeholders.
//
// Strings come back written as Robot cells (backslashes and ${ escaped), so agent/robot.ts can pass them
// through its own substitution: only the %{X} written for an environment lookup is interpreted.

export type PyValue = string | number | boolean | null | PyValue[] | { [k: string]: PyValue };

type Tok = { t: 'str'; v: string; f: boolean } | { t: 'num'; v: number } | { t: 'name'; v: string } | { t: 'op'; v: string };

class Unsupported extends Error {}

const MAX_STATEMENT = 64 * 1024;

// Tokens of one statement. open > 0 or an unterminated string means the statement goes on to the next line.
function tokenize(src: string): { toks: Tok[]; incomplete: boolean } {
  const toks: Tok[] = [];
  let depth = 0;
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '#') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '\\' && src[i + 1] === '\n') {
      i += 2;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const str = /^([rRbBuUfF]{0,2})('''|"""|'|")/.exec(src.slice(i, i + 5));
    if (str) {
      const prefix = str[1].toLowerCase();
      const quote = str[2];
      let j = i + str[0].length;
      let out = '';
      let closed = false;
      while (j < src.length) {
        if (src.startsWith(quote, j)) {
          closed = true;
          j += quote.length;
          break;
        }
        const ch = src[j];
        if (quote.length === 1 && ch === '\n') break;
        if (ch === '\\' && !prefix.includes('r')) {
          const n = src[j + 1];
          const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '0': '\0', '\n': '' };
          if (n in simple) {
            out += simple[n];
            j += 2;
          } else if (n === 'x' && /^[0-9a-f]{2}$/i.test(src.slice(j + 2, j + 4))) {
            out += String.fromCharCode(parseInt(src.slice(j + 2, j + 4), 16));
            j += 4;
          } else if (n === 'u' && /^[0-9a-f]{4}$/i.test(src.slice(j + 2, j + 6))) {
            out += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16));
            j += 6;
          } else {
            out += ch;
            j += 1;
          }
          continue;
        }
        out += ch;
        j++;
      }
      if (!closed) return { toks, incomplete: quote.length === 3 || depth > 0 };
      if (prefix.includes('b')) throw new Unsupported('bytes');
      toks.push({ t: 'str', v: out, f: prefix.includes('f') });
      i = j;
      continue;
    }
    const num = /^(?:0[xX][0-9a-fA-F_]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][+-]?\d+)?)/.exec(src.slice(i));
    if (num && num[0] && /\d/.test(num[0])) {
      const text = num[0].replace(/_/g, '');
      toks.push({ t: 'num', v: /^0x/i.test(text) ? parseInt(text, 16) : Number(text) });
      i += num[0].length;
      continue;
    }
    const name = /^[A-Za-z_]\w*/.exec(src.slice(i));
    if (name) {
      toks.push({ t: 'name', v: name[0] });
      i += name[0].length;
      continue;
    }
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth--;
    if ('()[]{},:+-.'.includes(c)) {
      toks.push({ t: 'op', v: c });
      i++;
      continue;
    }
    throw new Unsupported(`"${c}"`);
  }
  return { toks, incomplete: depth > 0 };
}

// A literal string written as a Robot cell: robot.ts substitutes cells, so \ and ${ @{ &{ %{ are escaped.
function cell(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/([$@&%])\{/g, '\\$1{');
}

type Val = { kind: 'str'; cell: string } | { kind: 'other'; value: PyValue };

function asPy(v: Val): PyValue {
  return v.kind === 'str' ? v.cell : v.value;
}

class Parser {
  i = 0;
  constructor(
    private toks: Tok[],
    private names: Map<string, Val>,
  ) {}
  peek(): Tok | undefined {
    return this.toks[this.i];
  }
  op(v: string): boolean {
    const t = this.peek();
    if (t && t.t === 'op' && t.v === v) {
      this.i++;
      return true;
    }
    return false;
  }
  expect(v: string) {
    if (!this.op(v)) throw new Unsupported(`expected ${v}`);
  }
  done(): boolean {
    return this.i >= this.toks.length;
  }
  expr(): Val {
    let left = this.unary();
    while (this.op('+')) {
      const right = this.unary();
      if (left.kind === 'str' && right.kind === 'str') left = { kind: 'str', cell: left.cell + right.cell };
      else if (left.kind === 'other' && right.kind === 'other' && typeof left.value === 'number' && typeof right.value === 'number') left = { kind: 'other', value: left.value + right.value };
      else throw new Unsupported('+ between different types');
    }
    return left;
  }
  unary(): Val {
    if (this.op('-')) {
      const v = this.atom();
      if (v.kind === 'other' && typeof v.value === 'number') return { kind: 'other', value: -v.value };
      throw new Unsupported('- on a non-number');
    }
    return this.atom();
  }
  fstring(text: string): string {
    let out = '';
    let i = 0;
    while (i < text.length) {
      if (text.startsWith('{{', i) || text.startsWith('}}', i)) {
        out += cell(text[i]);
        i += 2;
        continue;
      }
      if (text[i] === '{') {
        const end = text.indexOf('}', i);
        const name = text.slice(i + 1, end).trim();
        if (end < 0 || !/^[A-Za-z_]\w*$/.test(name)) throw new Unsupported('an f-string expression');
        const v = this.names.get(name);
        if (!v) throw new Unsupported(`${name} is not a value read from this file`);
        if (v.kind === 'str') out += v.cell;
        else if (typeof v.value === 'number' || typeof v.value === 'boolean') out += String(v.value);
        else throw new Unsupported('an f-string with a list or dict');
        i = end + 1;
        continue;
      }
      out += cell(text[i]);
      i++;
    }
    return out;
  }
  atom(): Val {
    const t = this.peek();
    if (!t) throw new Unsupported('nothing');
    if (t.t === 'str') {
      let c = '';
      while (this.peek()?.t === 'str') {
        const s = this.toks[this.i++] as { t: 'str'; v: string; f: boolean };
        c += s.f ? this.fstring(s.v) : cell(s.v);
      }
      return { kind: 'str', cell: c };
    }
    if (t.t === 'num') {
      this.i++;
      return { kind: 'other', value: t.v };
    }
    if (t.t === 'name') {
      this.i++;
      if (t.v === 'True') return { kind: 'other', value: true };
      if (t.v === 'False') return { kind: 'other', value: false };
      if (t.v === 'None') return { kind: 'other', value: null };
      // os.getenv("X"[, "default"]), os.environ.get(...), os.environ["X"]: never read here.
      if (t.v === 'os') {
        const path: string[] = [];
        while (this.op('.')) {
          const n = this.peek();
          if (n?.t !== 'name') throw new Unsupported('os.');
          path.push(n.v);
          this.i++;
        }
        const dotted = path.join('.');
        if (dotted === 'environ' && this.op('[')) {
          const key = this.envName();
          this.expect(']');
          return { kind: 'str', cell: `%{${key}}` };
        }
        if ((dotted === 'getenv' || dotted === 'environ.get') && this.op('(')) {
          const key = this.envName();
          let fallback: string | null = null;
          if (this.op(',')) {
            const d = this.peek();
            if (d?.t === 'str' && !d.f) {
              fallback = d.v;
              this.i++;
            } else if (d?.t === 'name' && d.v === 'None') this.i++;
            else throw new Unsupported('a default that is not a plain string');
          }
          this.op(',');
          this.expect(')');
          return { kind: 'str', cell: fallback !== null && /^[^}]*$/.test(fallback) ? `%{${key}=${fallback.replace(/\\/g, '\\\\')}}` : `%{${key}}` };
        }
        throw new Unsupported(`os.${dotted}`);
      }
      const known = this.names.get(t.v);
      if (known && !(this.peek()?.t === 'op' && ['(', '.', '['].includes((this.peek() as { v: string }).v))) return known;
      throw new Unsupported(`${t.v}${known ? '' : ' (not a value read from this file)'}`);
    }
    if (this.op('[')) return { kind: 'other', value: this.seq(']') };
    if (this.op('(')) {
      const first = this.peek();
      if (first?.t === 'op' && first.v === ')') {
        this.i++;
        return { kind: 'other', value: [] };
      }
      const v = this.expr();
      if (this.op(')')) return v;
      this.expect(',');
      const rest = this.seq(')');
      return { kind: 'other', value: [asPy(v), ...rest] };
    }
    if (this.op('{')) {
      const out: { [k: string]: PyValue } = {};
      while (!this.op('}')) {
        const k = this.expr();
        this.expect(':');
        const v = this.expr();
        const key = k.kind === 'str' ? k.cell : typeof k.value === 'number' || typeof k.value === 'boolean' ? String(k.value) : null;
        if (key === null) throw new Unsupported('a dict key that is not a string or number');
        out[key.replace(/\\\\/g, '\\').replace(/\\([$@&%])\{/g, '$1{')] = asPy(v);
        if (!this.op(',')) {
          this.expect('}');
          break;
        }
      }
      return { kind: 'other', value: out };
    }
    throw new Unsupported(t.t === 'op' ? `"${t.v}"` : 'this value');
  }
  envName(): string {
    const k = this.peek();
    if (k?.t !== 'str' || k.f) throw new Unsupported('an environment variable name that is not a plain string');
    this.i++;
    if (!/^[\w.-]+$/.test(k.v)) throw new Unsupported('an unusual environment variable name');
    return k.v;
  }
  seq(close: string): PyValue[] {
    const out: PyValue[] = [];
    while (!this.op(close)) {
      out.push(asPy(this.expr()));
      if (!this.op(',')) {
        this.expect(close);
        break;
      }
    }
    return out;
  }
}

const ASSIGN = /^([A-Za-z_]\w*)\s*(?::[^=]*)?=(?!=)(.*)$/s;

export function readPythonVariables(text: string): { values: Record<string, PyValue>; notRead: string[]; hasGetVariables: boolean } {
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/);
  const names = new Map<string, Val>();
  const values: Record<string, PyValue> = {};
  const notRead: string[] = [];
  let hasGetVariables = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^def\s+get_variables\s*\(/.test(line)) hasGetVariables = true;
    const m = ASSIGN.exec(line);
    if (!m || /^\s/.test(line)) continue;
    const name = m[1];
    let src = m[2];
    let toks: Tok[] | null = null;
    let reason = '';
    for (;;) {
      try {
        const r = tokenize(src);
        if (!r.incomplete) {
          toks = r.toks;
          break;
        }
      } catch (err) {
        reason = err instanceof Unsupported ? err.message : 'not readable';
        break;
      }
      if (i + 1 >= lines.length || src.length > MAX_STATEMENT) {
        reason = 'not complete';
        break;
      }
      src += `\n${lines[++i]}`;
    }
    if (name.startsWith('_')) continue;
    if (!toks) {
      notRead.push(name);
      continue;
    }
    try {
      const p = new Parser(toks, names);
      const v = p.expr();
      if (!p.done()) throw new Unsupported('more after the value');
      names.set(name, v);
      values[name] = asPy(v);
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err;
      void reason;
      notRead.push(name);
      names.delete(name);
      delete values[name];
    }
  }
  return { values, notRead: [...new Set(notRead)], hasGetVariables };
}
