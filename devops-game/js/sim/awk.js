// A small awk interpreter: patterns, BEGIN/END, fields, arithmetic, strings, arrays, if, for, print and printf.
export function awk(src, input, fs, vars = {}) {
  const tk = []; let m;
  const re = /\s*(?:(\n|;)|(\d+\.?\d*)|"((?:[^"\\]|\\.)*)"|([A-Za-z_]\w*)|(\+\+|--|\+=|-=|\*=|\/=|==|!=|<=|>=|&&|\|\||!~|[-+*/%<>=!~?:,(){}[\]$]))/y;
  let p = 0;
  while (p < src.length) {
    if (/^\s*$/.test(src.slice(p))) break;
    const sl = /^\s*\/((?:[^/\\\n]|\\.)+)\//.exec(src.slice(p)), last = tk.at(-1);
    if (sl && (!last || /^(\(|,|~|!~|&&|\|\||!|\{|;|\})$/.test(last.v) && last.t !== 's')) { tk.push({ t: 're', v: new RegExp(sl[1]) }); p += sl[0].length; continue; }
    re.lastIndex = p; m = re.exec(src); if (!m) throw new Error(`syntax error near "${src.slice(p, p + 12)}"`);
    p = re.lastIndex;
    if (m[1]) tk.push({ t: 'p', v: ';' }); else if (m[2]) tk.push({ t: 'n', v: +m[2] }); else if (m[3] !== undefined) tk.push({ t: 's', v: m[3].replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\(.)/g, '$1') }); else tk.push({ t: m[4] ? 'i' : 'p', v: m[4] ?? m[5] });
  }
  let i = 0;
  const is = v => tk[i] && tk[i].t !== 's' && tk[i].t !== 're' && tk[i].v === v, eat = v => is(v) && ++i, want = v => { if (!eat(v)) throw new Error(`syntax error: expected "${v}"`); };
  const bin = (next, ops) => () => { let a = next(); for (;;) { const o = ops.find(is); if (!o) return a; i++; const b = next(), l = a; a = { k: 'bin', o, a: l, b }; } };
  const prim = () => {
    const t = tk[i]; if (!t) throw new Error('syntax error: unexpected end');
    if (t.t === 'n' || t.t === 's') { i++; return { k: 'c', v: t.v }; }
    if (t.t === 're') { i++; return { k: 're', v: t.v }; }
    if (eat('$')) return post({ k: 'f', e: prim() });
    if (eat('(')) { const e = expr(); want(')'); return e; }
    if (eat('!')) return { k: 'not', e: prim() };
    if (eat('-')) return { k: 'neg', e: prim() };
    if (is('++') || is('--')) { const o = tk[i++].v, e = prim(); return { k: 'as', l: e, o: o[0] + '=', r: { k: 'c', v: 1 } }; }
    if (t.t === 'i') { i++; if (eat('(')) { const a = []; while (!is(')')) { a.push(expr()); eat(','); } i++; return { k: 'call', f: t.v, a }; } if (eat('[')) { const e = expr(); want(']'); return post({ k: 'ix', n: t.v, e }); } return post({ k: 'v', n: t.v }); }
    throw new Error(`syntax error near "${t.v}"`);
  };
  const post = e => is('++') || is('--') ? { k: 'inc', l: e, o: tk[i++].v } : e;
  const mul = bin(prim, ['*', '/', '%']), add = bin(mul, ['+', '-']);
  const cat = () => { let a = add(); while (tk[i] && (/^(n|s|i)$/.test(tk[i].t) && tk[i].v !== 'in' || is('$') || is('('))) { const l = a; a = { k: 'bin', o: ' ', a: l, b: add() }; } return a; };
  const rel = () => { let a = cat(); for (const o of ['==', '!=', '<=', '>=', '<', '>', '~', '!~']) if (is(o) && !(o === '>' && noGt)) { i++; return { k: 'bin', o, a, b: cat() }; } if (is('in')) { i++; return { k: 'in', e: a, n: tk[i++].v }; } return a; };
  let noGt = false;
  const and = bin(rel, ['&&']), or = bin(and, ['||']);
  const expr = () => { const a = or(); if (eat('?')) { const b = expr(); want(':'); return { k: '?', a, b, c: expr() }; } for (const o of ['=', '+=', '-=', '*=', '/=']) if (is(o)) { i++; return { k: 'as', l: a, o, r: expr() }; } return a; };
  const skip = () => { while (eat(';')); };
  const block = () => { const b = []; if (eat('{')) { skip(); while (!is('}')) { if (!tk[i]) throw new Error('syntax error: missing }'); b.push(stmt()); skip(); } i++; } else { b.push(stmt()); } return b; };
  const stmt = () => {
    if (is('{')) return { k: 'b', b: block() };
    if (eat('if')) { want('('); const c = expr(); want(')'); const a = block(); const sv = i; skip(); if (eat('else')) return { k: 'if', c, a, b: block() }; i = sv; return { k: 'if', c, a }; }
    if (eat('for')) { want('('); if (tk[i].t === 'i' && tk[i + 1]?.v === 'in') { const v = tk[i].v, n = tk[i + 2].v; i += 3; want(')'); return { k: 'forin', v, n, b: block() }; } const a = expr(); want(';'); const c = expr(); want(';'); const s = expr(); want(')'); return { k: 'for', a, c, s, b: block() }; }
    if (eat('next')) return { k: 'next' };
    if (is('print') || is('printf')) { const k = tk[i++].v, a = []; noGt = true; const par = is('('); while (tk[i] && !is(';') && !is('}')) { a.push(expr()); if (!eat(',')) break; } noGt = false; return { k, a }; }
    return { k: 'e', e: expr() };
  };
  const rules = [];
  while (skip(), tk[i]) { let pat = null; if (is('BEGIN') || is('END')) pat = tk[i++].v; else if (!is('{')) pat = expr(); rules.push({ pat, body: is('{') ? block() : [{ k: 'print', a: [] }] }); }
  const V = { NR: 0, NF: 0, OFS: ' ', ...vars }, A = {}; let F = [''], out = '', steps = 0;
  const num = v => typeof v === 'number' ? v : parseFloat(v) || 0, str = v => typeof v === 'number' ? String(Number.isInteger(v) ? v : +v.toPrecision(6)) : v ?? '';
  const numeric = v => typeof v === 'number' || /^\s*-?\d+(\.\d+)?\s*$/.test(v ?? '');
  const get = l => l.k === 'f' ? F[num(ev(l.e))] ?? '' : l.k === 'ix' ? (A[l.n] ??= new Map()).get(str(ev(l.e))) ?? '' : V[l.n] ?? '';
  const put = (l, v) => { if (l.k === 'f') { const n = num(ev(l.e)); F[n] = str(v); if (n) F[0] = F.slice(1).join(V.OFS); } else if (l.k === 'ix') (A[l.n] ??= new Map()).set(str(ev(l.e)), v); else V[l.n] = v; return v; };
  const truth = v => typeof v === 'number' ? v !== 0 : v !== '' && !(numeric(v) && num(v) === 0);
  const fmt = (f, a) => { let k = 0; return f.replace(/%(-?)(\d*)(?:\.(\d+))?([sdfi%])/g, (_, l, w, d, t) => { if (t === '%') return '%'; let v = ev(a[k++] ?? { k: 'c', v: '' }); v = t === 's' ? str(v) : t === 'f' ? num(v).toFixed(d ?? 6) : String(Math.trunc(num(v))); return l ? v.padEnd(w) : v.padStart(w); }); };
  const ev = e => {
    if (++steps > 2e6) throw new Error('program ran too long');
    switch (e.k) {
      case 'c': return e.v; case 're': return e.v.test(F[0]) ? 1 : 0; case 'f': case 'ix': case 'v': return get(e);
      case 'not': return truth(ev(e.e)) ? 0 : 1; case 'neg': return -num(ev(e.e)); case '?': return truth(ev(e.a)) ? ev(e.b) : ev(e.c);
      case 'in': return A[e.n]?.has(str(ev(e.e))) ? 1 : 0;
      case 'as': { const r = ev(e.r); return put(e.l, e.o === '=' ? r : { '+=': (a, b) => a + b, '-=': (a, b) => a - b, '*=': (a, b) => a * b, '/=': (a, b) => a / b }[e.o](num(get(e.l)), num(r))); }
      case 'inc': { const v = num(get(e.l)); put(e.l, v + (e.o === '++' ? 1 : -1)); return v; }
      case 'call': { const a = e.a.map(x => x.k === 're' ? x.v : x); const s = n => str(ev(a[n])); if (e.f === 'length') return a.length ? (a[0].k === 'v' && A[a[0].n] ? A[a[0].n].size : s(0).length) : F[0].length; if (e.f === 'substr') return s(0).substr(num(ev(a[1])) - 1, a[2] ? num(ev(a[2])) : undefined); if (e.f === 'int') return Math.trunc(num(ev(a[0]))); if (e.f === 'tolower') return s(0).toLowerCase(); if (e.f === 'toupper') return s(0).toUpperCase(); if (e.f === 'index') return s(0).indexOf(s(1)) + 1; if (e.f === 'split') { const p = s(0).split(a[2] ? (a[2] instanceof RegExp ? a[2] : s(2)) : /\s+/); A[a[1].n] = new Map(p.map((x, k) => [String(k + 1), x])); return p.length; } if (e.f === 'gsub' || e.f === 'sub') { const l = a[2] ?? { k: 'f', e: { k: 'c', v: 0 } }, r = a[0] instanceof RegExp ? a[0].source : s(0); let n = 0; put(l, str(get(l)).replace(new RegExp(r, e.f === 'gsub' ? 'g' : ''), () => (n++, s(1)))); return n; } throw new Error(`function ${e.f} is not supported here`); }
      case 'bin': { if (e.o === '&&') return truth(ev(e.a)) && truth(ev(e.b)) ? 1 : 0; if (e.o === '||') return truth(ev(e.a)) || truth(ev(e.b)) ? 1 : 0; if (e.o === '~' || e.o === '!~') { const r = e.b.k === 're' ? e.b.v : new RegExp(str(ev(e.b))); return r.test(str(ev(e.a))) === (e.o === '~') ? 1 : 0; } const a = ev(e.a), b = ev(e.b); switch (e.o) { case ' ': return str(a) + str(b); case '+': return num(a) + num(b); case '-': return num(a) - num(b); case '*': return num(a) * num(b); case '/': if (!num(b)) throw new Error('division by zero'); return num(a) / num(b); case '%': return num(a) % num(b); } const [x, y] = numeric(a) && numeric(b) ? [num(a), num(b)] : [str(a), str(b)]; return +({ '==': x === y, '!=': x !== y, '<': x < y, '>': x > y, '<=': x <= y, '>=': x >= y }[e.o]); }
    }
  };
  const NEXT = {};
  const run = b => { for (const s of b) { if (s.k === 'print') out += (s.a.length ? s.a.map(x => str(ev(x))).join(V.OFS) : F[0]) + '\n'; else if (s.k === 'printf') out += fmt(str(ev(s.a[0])), s.a.slice(1)); else if (s.k === 'e') ev(s.e); else if (s.k === 'b') run(s.b); else if (s.k === 'if') { if (truth(ev(s.c))) run(s.a); else if (s.b) run(s.b); } else if (s.k === 'forin') { for (const k of [...(A[s.n] ?? new Map()).keys()]) { V[s.v] = k; run(s.b); } } else if (s.k === 'for') { for (ev(s.a); truth(ev(s.c)); ev(s.s)) run(s.b); } else if (s.k === 'next') throw NEXT; } };
  const go = r => { try { run(r); } catch (e) { if (e !== NEXT) throw e; return true; } };
  if (fs !== undefined) V.FS = fs;
  for (const r of rules) if (r.pat === 'BEGIN') go(r.body);
  const L = input.split('\n'); if (L.at(-1) === '') L.pop();
  for (const l of L) { V.NR++; const sep = V.FS; F = [l, ...(sep === undefined || sep === ' ' ? l.trim().split(/\s+/).filter(Boolean) : l.split(sep.length > 1 ? new RegExp(sep) : sep))]; V.NF = F.length - 1; for (const r of rules) if (typeof r.pat !== 'string' && (!r.pat || truth(ev(r.pat))) && go(r.body)) break; }
  for (const r of rules) if (r.pat === 'END') go(r.body);
  return out;
}
