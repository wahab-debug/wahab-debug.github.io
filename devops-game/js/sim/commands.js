// Everyday Linux commands.
import { G, M, file, dir } from './fs.js';
import { awk } from './awk.js';
import { globRe } from './shell.js';

// Splits args into flags and the rest. `val` lists options that take a value.
export function opt(args, val = '') {
  const o = { _: [] }, V = val.split(' ').filter(Boolean);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { o._.push(...args.slice(i + 1)); break; }
    if (a.startsWith('--')) { const [k, v] = [a.slice(2).split('=')[0], a.includes('=') ? a.slice(a.indexOf('=') + 1) : undefined]; const x = v ?? (V.includes(k) ? args[++i] : true); if (k in o) o[k] = [].concat(o[k], x); else o[k] = x; }
    else if (/^-[^\d\s]/.test(a) || (/^-\d/.test(a) && V.includes('#'))) {
      if (/^-\d+$/.test(a)) { o.n = a.slice(1); continue; }
      if (V.includes(a.slice(1))) { const k = a.slice(1), x = args[++i]; if (k in o) o[k] = [].concat(o[k], x); else o[k] = x; continue; }
      for (let j = 1; j < a.length; j++) { if (V.includes(a[j])) { const x = a.slice(j + 1) || args[++i]; if (a[j] in o) o[a[j]] = [].concat(o[a[j]], x); else o[a[j]] = x; break; } o[a[j]] = true; }
    } else o._.push(a);
  }
  return o;
}
export const hum = n => { if (n < 1024) return String(Math.round(n)); const u = ['K', 'M', 'G', 'T']; let i = -1; do { n /= 1024; i++; } while (n >= 1000 && i < 3); return (n < 9.95 ? Math.ceil(n * 10 - 1e-6) / 10 : Math.ceil(n - 1e-6)).toFixed(n < 9.95 ? 1 : 0) + u[i]; };
export const table = rows => { const w = []; rows.forEach(r => r.forEach((c, i) => w[i] = Math.max(w[i] ?? 0, String(c).length))); return rows.map(r => r.map((c, i) => i === r.length - 1 ? c : String(c).padEnd(w[i] + 2)).join('').trimEnd()).join('\n') + '\n'; };
const err = (e, code = 1) => ({ err: e, code });
export const needRoot = (c, msg) => c.root ? null : err(msg ?? `${c.name}: Permission denied (are you root?)`);
const lines = t => { const a = t.split('\n'); if (a.at(-1) === '') a.pop(); return a; };

// Reads file arguments, or stdin when there are none.
function inputs(c, files) {
  if (!files.length) return { list: [{ name: '-', text: c.stdin }], err: '' };
  const list = []; let e = '';
  for (const f of files) {
    if (f === '-') { list.push({ name: '-', text: c.stdin }); continue; }
    const p = c.path(f), n = c.fs.get(p), no = c.sh.canRead(p);
    if (no) e += `${c.name}: ${f}: ${no}\n`; else if (n.t === 'd') e += `${c.name}: ${f}: Is a directory\n`;
    else { let t = c.fs.read(p); if (n.size > 50 * M && t.length < 1e5 && !n.gen) t = t; list.push({ name: f, text: t }); }
  }
  return { list, err: e };
}
const done = (out, e) => ({ out, err: e, code: e ? 1 : 0 });
const mstr = n => (n.t === 'd' ? 'd' : n.t === 'l' ? 'l' : '-') + n.m.slice(-3).split('').map(d => (d & 4 ? 'r' : '-') + (d & 2 ? 'w' : '-') + (d & 1 ? 'x' : '-')).join('').replace(/.$/, x => n.m.length === 4 && n.m[0] === '1' ? 't' : x);
const openBy = c => p => { for (const u of Object.values(c.h.units)) if (u.active && ((u.name === 'shop' && c.h.shop && c.fs.real(c.h.shop.log) === p) || (u.name === 'nginx' && p.startsWith('/var/log/nginx')))) return u.name; };

function lsLine(c, name, n) { const d = new Date((n.mt ?? c.w.t0 - 86400 * 20) * 1000).toISOString(); return [mstr(n) + (n.acl ? '+' : ''), n.t === 'd' ? 2 + Object.values(n.c ?? {}).filter(x => x.t === 'd').length : 1, n.o, n.g ?? n.o, c.human ? hum(c.fs.size(n)) : Math.round(c.fs.size(n)), c.w.stamp(n.mt ?? c.w.t0 - 86400 * 20).slice(0, 12), name + (n.t === 'l' ? ' -> ' + n.to : '')]; }
const right = rows => { const w = []; rows.forEach(r => r.forEach((x, i) => w[i] = Math.max(w[i] ?? 0, String(x).length))); return rows.map(r => r.map((x, i) => i === 1 || i === 4 ? String(x).padStart(w[i]) : i === r.length - 1 ? x : String(x).padEnd(w[i])).join(' ')).join('\n'); };

const cp = n => n.t === 'd' ? { ...n, c: Object.fromEntries(Object.entries(n.c).map(([k, v]) => [k, cp(v)])) } : { ...n };

function procs(c) {
  const h = c.h, m = c.w.last ?? c.w.measure(), r = [], hm = m.hosts?.[h.name];
  const add = (user, pid, cpu, mem, cmd, unit) => r.push({ user, pid, cpu, mem, cmd, unit });
  add('root', 1, 0, .1, '/sbin/init');
  for (const u of Object.values(h.units)) {
    if (!u.active) continue;
    if (u.name === 'shop') { const n = Math.min(h.shop.workers, 64), cpu = (hm?.cpu ?? .01) * h.cores * 100 / n; add('shop', u.pid, .1, 1.2, '/opt/shop/bin/shop: master', 'shop'); for (let i = 1; i <= n; i++) add('shop', u.pid + i, cpu, 2.1, `/opt/shop/bin/shop: worker ${i}${hm && hm.rho > .9 ? ' [busy: waiting for db]' : ''}`, 'shop'); }
    else if (u.name === 'postgresql') { add('postgres', u.pid, .1, 3, '/usr/lib/postgresql/16/bin/postgres -D /var/lib/postgresql/16/main', u.name); const n = Math.min(m.db?.conns ?? 0, 12); for (let i = 1; i <= n; i++) add('postgres', u.pid + i, Math.min(m.db.rho, 1) * h.cores * 100 / n, 1.8, `postgres: 16/main: shop shop 10.0.20.${i % 2 + 11} ${m.db.slow && m.db.rho > .3 ? 'SELECT' : 'idle'}`, u.name); }
    else if (u.name === 'nginx') { add('root', u.pid, 0, .1, 'nginx: master process /usr/sbin/nginx', u.name); add('www-data', u.pid + 1, Math.min((m.legit + m.bot) * .03, 60), .3, 'nginx: worker process', u.name); }
    else add('root', u.pid, 0, .2, { ssh: 'sshd: /usr/sbin/sshd -D', cron: '/usr/sbin/cron -f', named: '/usr/sbin/named -f -u bind', docker: '/usr/bin/dockerd -H fd://' }[u.name] ?? '/usr/sbin/' + u.name, u.name);
  }
  add(c.s.user, 4242, 0, .1, '-bash');
  return r;
}
const loadAvg = c => { const n = procs(c).reduce((a, p) => a + p.cpu, 0) / 100, m = c.w.last ?? {}, x = c.h.name === 'db01' && m.db?.rho > 1 ? m.db.rho * c.h.cores * 2 : n; return [x + .08, x * .9 + .06, x * .6 + .05].map(v => v.toFixed(2)).join(', '); };
const up = (c, t) => { const s = c.w.time - t; return s > 86400 ? `${Math.floor(s / 86400)} days` : s > 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}` : `${Math.floor(s / 60)} min`; };

export const commands = {
  pwd: c => c.s.cwd,
  cd: c => { const a = c.args[0] ?? '~', p = a === '~' ? c.s.home : a === '-' ? c.s.old ?? c.s.cwd : c.path(a), n = c.fs.get(p); if (!n) return err(`-bash: cd: ${a}: No such file or directory`); if (n.t !== 'd') return err(`-bash: cd: ${a}: Not a directory`); if (!c.sh.can(n, 1)) return err(`-bash: cd: ${a}: Permission denied`); c.s.old = c.s.cwd; c.s.cwd = c.fs.abs(p); return ''; },
  ls: c => {
    const o = opt(c.args), out = []; let e = ''; c.human = o.h;
    const targets = o._.length ? o._ : ['.'], show = (n, name) => o.l ? null : name;
    const fmt = list => { if (o.S) list.sort((a, b) => c.fs.size(b[1]) - c.fs.size(a[1])); if (o.r) list.reverse(); return o.l ? right(list.map(([k, n]) => lsLine(c, k, n))) : list.map(([k, n]) => k + (o.F && n.t === 'd' ? '/' : '')).join(c.piped || o['1'] ? '\n' : '  '); };
    const files = [], dirs = [];
    for (const t of targets) { const p = c.path(t), n = o.l && !t.endsWith('/') ? c.fs.raw(p) ?? c.fs.get(p) : c.fs.get(p); if (!n || !c.sh.walk(p)) e += `ls: cannot access '${t}': ${n ? 'Permission denied' : 'No such file or directory'}\n`; else if (n.t === 'd' && !o.d) dirs.push([t, n]); else files.push([t, n]); }
    if (files.length) out.push(fmt(files));
    const list = (t, n) => { if (!c.sh.can(n, 4)) { e += `ls: cannot open directory '${t}': Permission denied\n`; return; } const k = Object.keys(n.c).filter(k => o.a || o.A || k[0] !== '.').sort().map(k => [k, n.c[k]]); if (o.a) k.unshift(['.', n], ['..', c.fs.get(c.path(t).replace(/\/[^/]*\/?$/, '') || '/') ?? n]); const b = fmt(k); out.push((targets.length > 1 || o.R ? t + ':\n' : '') + (o.l ? 'total ' + Math.round(k.reduce((a, [, x]) => a + c.fs.size(x), 0) / 1024) + (b ? '\n' : '') : '') + b); if (o.R) for (const [x, y] of k) if (y.t === 'd' && x[0] !== '.') list(t + '/' + x, y); };
    for (const [t, n] of dirs) list(t, n);
    return done(out.filter(x => x !== '').join(dirs.length > 1 || o.R ? '\n\n' : '\n'), e);
  },
  cat: c => { const o = opt(c.args), { list, err: e } = inputs(c, o._); let t = list.map(x => x.text).join(''); if (o.n) t = lines(t).map((l, i) => String(i + 1).padStart(6) + '\t' + l).join('\n') + '\n'; return { ...done(t, e), raw: true }; },
  head: c => { const o = opt(c.args, 'n c #'), { list, err: e } = inputs(c, o._), n = +(o.n ?? 10); return done(list.map(x => (list.length > 1 ? `==> ${x.name} <==\n` : '') + (n < 0 ? lines(x.text).slice(0, n) : lines(x.text).slice(0, n)).join('\n')).join('\n'), e); },
  tail: c => { const o = opt(c.args, 'n c #'), { list, err: e } = inputs(c, o._), n = String(o.n ?? 10); return done(list.map(x => (list.length > 1 ? `==> ${x.name} <==\n` : '') + (n[0] === '+' ? lines(x.text).slice(+n.slice(1) - 1) : +n === 0 ? [] : lines(x.text).slice(-Math.abs(+n))).join('\n')).join('\n') + (o.f || o.F ? '\n[follow mode shows a snapshot here; run it again for newer lines]' : ''), e); },
  wc: c => { const o = opt(c.args), { list, err: e } = inputs(c, o._), all = !(o.l || o.w || o.c); return done(list.map(x => [(o.l || all) && (x.text.match(/\n/g) ?? []).length, (o.w || all) && (x.text.match(/\S+/g) ?? []).length, (o.c || all) && x.text.length].filter(v => v !== false && v !== undefined).join(' ') + (x.name === '-' ? '' : ' ' + x.name)).join('\n'), e); },
  sort: c => { const o = opt(c.args, 'k t'), { list, err: e } = inputs(c, o._); let l = list.flatMap(x => lines(x.text)); const sz = s => { const m = /^\s*([\d.]+)([KMGT]?)/.exec(s); return m ? m[1] * 1024 ** 'KMGT'.indexOf(m[2] || '_') * (m[2] ? 1024 : 1024) : 0; }; const k = o.k ? s => s.trim().split(o.t ?? /\s+/)[parseInt(o.k) - 1] ?? '' : s => s; const nk = o.n || /n/.test(o.k ?? ''); l.sort((a, b) => o.h ? sz(k(a)) - sz(k(b)) : nk ? (parseFloat(k(a)) || 0) - (parseFloat(k(b)) || 0) || (a < b ? -1 : 1) : k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0); if (o.r || /r/.test(o.k ?? '')) l.reverse(); if (o.u) l = [...new Set(l)]; return done(l.join('\n'), e); },
  uniq: c => { const o = opt(c.args), { list, err: e } = inputs(c, o._), out = []; for (const l of lines(list[0]?.text ?? '')) out.at(-1)?.l === l ? out.at(-1).n++ : out.push({ l, n: 1 }); return done(out.filter(x => !o.d || x.n > 1).map(x => o.c ? String(x.n).padStart(7) + ' ' + x.l : x.l).join('\n'), e); },
  cut: c => { const o = opt(c.args, 'd f c'), { list, err: e } = inputs(c, o._); const want = (o.f ?? o.c ?? '1').split(',').flatMap(r => { const m = /^(\d*)-?(\d*)$/.exec(r); return r.includes('-') ? Array.from({ length: (+m[2] || 200) - (+m[1] || 1) + 1 }, (_, i) => (+m[1] || 1) + i) : [+r]; }); return done(list.flatMap(x => lines(x.text)).map(l => { const f = o.c ? [...l] : l.split(o.d ?? '\t'); return f.length === 1 && !o.c ? l : want.map(i => f[i - 1]).filter(v => v !== undefined).join(o.c ? '' : o.d ?? '\t'); }).join('\n'), e); },
  tr: c => { const o = opt(c.args), [a, b] = o._.map(s => s.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/(.)-(.)/g, (_, x, y) => { let r = ''; for (let i = x.charCodeAt(0); i <= y.charCodeAt(0); i++) r += String.fromCharCode(i); return r; }).replace('[:lower:]', 'abcdefghijklmnopqrstuvwxyz').replace('[:upper:]', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ').replace('[:space:]', ' \n\t')); let t = c.stdin; if (o.d) t = [...t].filter(x => !a.includes(x)).join(''); else { t = b ? [...t].map(x => a.includes(x) ? b[Math.min(a.indexOf(x), b.length - 1)] : x).join('') : t; if (o.s) for (const x of b ?? a) t = t.split(x).filter((p, i, r) => p || i === 0 || i === r.length - 1).join(x); } return { out: t, raw: true }; },
  grep: c => {
    const o = opt(c.args, 'e A B C m #'); const pat = o.e ? [].concat(o.e) : [o._.shift()];
    if (pat[0] === undefined) return err('Usage: grep [OPTION]... PATTERNS [FILE]...', 2);
    let rx; const conv = p => o.F ? p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : (o.E || o.P || c.name === 'egrep' ? p : p.replace(/\\([|+?(){}])|([|+?(){}])/g, (_, a, b) => a ? a : '\\' + b)).replace(/\[\[:space:\]\]/g, '\\s').replace(/\[\[:digit:\]\]/g, '\\d');
    try { rx = new RegExp(pat.map(p => o.w ? `\\b(?:${conv(p)})\\b` : conv(p)).join('|'), o.i ? 'i' : ''); } catch { return err('grep: Invalid regular expression', 2); }
    let files = o._, e = '', multi = files.length > 1;
    if (o.r || o.R) { multi = true; files = (files.length ? files : ['.']).flatMap(f => { const p = c.path(f); return c.fs.tree(c.fs.real(p)).filter(([, n]) => n.t === 'f').map(([q]) => f.startsWith('/') ? q : (f === '.' ? '' : f.replace(/\/$/, '')) + q.slice(c.fs.real(p).length).replace(f === '.' ? /^\// : /^$/, '')); }); }
    const { list, err: e2 } = inputs(c, files), out = []; e = o.s ? '' : e2; let hit = false;
    for (const x of list) {
      const L = lines(x.text), pre = multi && !o.h ? x.name + ':' : ''; let n = 0; const keep = new Map();
      L.forEach((l, i) => { if (rx.test(l) !== !!o.v && (!o.m || n < +o.m)) { n++; if (o.o) { for (const m of l.matchAll(new RegExp(rx.source, 'g' + rx.flags))) out.push(pre + m[0]); } else { for (let j = i - (o.B ?? o.C ?? 0); j <= i + +(o.A ?? o.C ?? 0); j++) if (L[j] !== undefined) keep.set(j, j === i || keep.get(j)); } } });
      if (n) hit = true;
      if (o.l) { if (n) out.push(x.name); } else if (o.c) out.push(pre + n); else if (!o.q && !o.o) for (const [j] of [...keep].sort((a, b) => a[0] - b[0])) out.push(pre + (o.n ? j + 1 + ':' : '') + L[j]);
    }
    return { out: o.q ? '' : out.join('\n'), err: e, code: hit ? 0 : 1 };
  },
  sed: c => {
    const o = opt(c.args, 'e'); let scr = o.e ? [].concat(o.e).join(';') : o._.shift(); if (scr === undefined) return err('sed: no script specified');
    if (o.i && typeof o.i === 'string') o.i = true;
    const cmds = []; let r = scr, last = '';
    const re = s => new RegExp(o.E || o.r ? s : s.replace(/\\([|+?(){}])|([|+?(){}])/g, (_, a, b) => a ? a : '\\' + b));
    while ((r = r.replace(/^[\s;]+/, ''))) {
      // An address is a line number, $ or /regex/; two of them make a range, and GNU's 0,/regex/ may end on line 1.
      const one = () => { let m = /^(\d+|\$)/.exec(r); if (m) { r = r.slice(m[0].length); return { n: m[1] }; } m = /^\/((?:[^/\\]|\\.)*)\/(I?)/.exec(r); if (m) { r = r.slice(m[0].length); if (m[1]) last = m[1]; return { rx: new RegExp(re(m[1] || last).source, m[2] ? 'i' : '') }; } return null; };
      const a1 = one(); let a2 = null; if (a1 && r[0] === ',') { r = r.slice(1); const pm = /^\+(\d+)/.exec(r); if (pm) { r = r.slice(pm[0].length); a2 = { plus: +pm[1] }; } else a2 = one(); if (!a2) return err('sed: -e expression #1: unexpected `,\''); }
      if (a1?.n === '0' && !(a2?.rx)) return err('sed: -e expression #1: invalid usage of line address 0');
      const nm = /^\s*(!?)\s*/.exec(r); r = r.slice(nm[0].length);
      const a = { a1, a2, not: nm[1] };
      if (r[0] === 's') { const d = r[1], parts = []; let cur = '', i = 2; for (; i < r.length && parts.length < 2; i++) { if (r[i] === '\\' && r[i + 1] === d) { cur += d; i++; } else if (r[i] === '\\') { cur += r[i] + (r[++i] ?? ''); } else if (r[i] === d) { parts.push(cur); cur = ''; } else cur += r[i]; } if (parts.length < 2) return err("sed: -e expression #1: unterminated `s' command"); const fl = /^[gIip\d]*/.exec(r.slice(i))[0]; r = r.slice(i + fl.length); let rx; if (parts[0]) last = parts[0]; else if (!last) return err('sed: -e expression #1: no previous regular expression'); try { rx = new RegExp(re(parts[0] || last).source, (fl.includes('g') ? 'g' : '') + (/i/i.test(fl) ? 'i' : '')); } catch { return err('sed: invalid regular expression'); } const rep = parts[1]; cmds.push({ a, k: 's', p: fl.includes('p'), f: l => l.replace(rx, (...m) => rep.replace(/\\(\d)|\\n|\\(.)|&/g, (x, g, q) => g ? m[g] ?? '' : x === '\\n' ? '\n' : q ? q : m[0])), t: l => { rx.lastIndex = 0; return rx.test(l); } }); }
      else if (/^[dp]/.test(r)) { cmds.push({ a, k: r[0] }); r = r.slice(1); }
      else if (/^[aic]/.test(r)) { const m = /^([aic])\\?\s*([^\n]*)/.exec(r); cmds.push({ a, k: m[1], text: m[2].replace(/\\n/g, '\n') }); r = r.slice(m[0].length); }
      else return err(`sed: -e expression #1: unknown command: \`${r[0]}'`);
    }
    const run = t => { const L = lines(t), out = [], on = new Map(); L.forEach((l, i) => { let del = false; const after = []; for (const k of cmds) { const { a } = k, n = i + 1, N = v => v === '$' ? L.length : +v; const is = x => x.n !== undefined ? n === N(x.n) : x.rx.test(l); let hit; if (!a.a1) hit = true; else if (!a.a2) hit = is(a.a1); else if (on.get(k)) { hit = true; if (a.a2.plus !== undefined ? n >= on.get(k) + a.a2.plus : a.a2.n !== undefined ? n >= N(a.a2.n) : a.a2.rx.test(l)) on.set(k, 0); } else if (a.a1.n === '0' ? n === 1 : is(a.a1)) { hit = true; const end = a.a2.plus !== undefined ? a.a2.plus === 0 : a.a2.n !== undefined ? n >= N(a.a2.n) : a.a1.n === '0' && a.a2.rx.test(l); on.set(k, end ? 0 : n); } else hit = false; if (a.not) hit = !hit; if (!hit) continue; if (k.k === 's') { const did = k.t(l); l = k.f(l); if (did && k.p) out.push(l); } else if (k.k === 'd') { del = true; break; } else if (k.k === 'p') out.push(l); else if (k.k === 'a') after.push(k.text); else if (k.k === 'i') out.push(k.text); else if (k.k === 'c') l = k.text; } if (!del && !o.n) out.push(l); out.push(...after); }); return out.map(l => l + '\n').join(''); };
    if (o.i) { let e = ''; for (const f of o._) { const p = c.path(f), no = c.sh.canRead(p) || c.sh.canWrite(p); if (no) { e += `sed: couldn't open file ${f}: ${no}\n`; continue; } const x = c.fs.write(p, run(c.fs.read(p))); if (x) e += `sed: couldn't flush ${f}: ${x}\n`; } return done('', e); }
    const { list, err: e } = inputs(c, o._); return done(run(list.map(x => x.text).join('')), e);
  },
  awk: c => { const o = opt(c.args, 'F v'); const prog = o._.shift(); if (!prog) return err('usage: awk [-F fs] program [file ...]'); const { list, err: e } = inputs(c, o._); try { return done(awk(prog, list.map(x => x.text).join(''), o.F, Object.fromEntries([].concat(o.v ?? []).map(s => s.split('=')))), e); } catch (x) { return err('awk: ' + x.message, 2); } },
  tee: c => { const o = opt(c.args); let e = ''; for (const f of o._) { const p = c.path(f), x = c.sh.canWrite(p) || c.fs.write(p, c.stdin, { append: !!o.a, owner: c.s.user }); if (x) e += `tee: ${f}: ${x}\n`; } return { out: c.stdin, err: e, code: e ? 1 : 0, raw: true }; },
  xargs: c => { const o = { n: 0 }; const a = [...c.args]; while (a[0]?.startsWith('-')) { const f = a.shift(); if (f === '-n') o.n = +a.shift(); else if (f === '-I') o.I = a.shift(); else if (/^-n\d/.test(f)) o.n = +f.slice(2); } const items = o.I ? lines(c.stdin) : c.stdin.split(/\s+/).filter(Boolean); if (!a.length) a.push('echo'); if (!items.length) return ''; const runs = o.I ? items.map(i => a.map(x => x.split(o.I).join(i))) : o.n ? Array.from({ length: Math.ceil(items.length / o.n) }, (_, i) => [...a, ...items.slice(i * o.n, i * o.n + o.n)]) : [[...a, ...items]]; let out = '', e = '', code = 0; for (const r of runs) { const x = c.sh.call(r, '', true); out += x.out ? x.out.replace(/\n?$/, '\n') : ''; e += x.err ? x.err.replace(/\n?$/, '\n') : ''; code ||= x.code ?? 0; } return { out, err: e, code }; },
  echo: c => { let a = c.args, n = false, esc = false; while (/^-[neE]+$/.test(a[0] ?? '')) { if (a[0].includes('n')) n = true; if (a[0].includes('e')) esc = true; a = a.slice(1); } let t = a.join(' '); if (esc) t = t.replace(/\\n/g, '\n').replace(/\\t/g, '\t'); return { out: t + (n ? '' : '\n'), raw: true, code: 0 }; },
  printf: c => { const [f = '', ...a] = c.args; const one = args => { let i = 0; return f.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/%(-?\d*)([sd%])/g, (_, w, k) => { if (k === '%') return '%'; const v = args[i++] ?? ''; return w[0] === '-' ? v.padEnd(-w) : v.padStart(+w || 0); }); }; const n = (f.match(/%-?\d*[sd]/g) ?? []).length; let t = ''; if (!n || !a.length) t = one([]); else for (let i = 0; i < a.length; i += n) t += one(a.slice(i, i + n)); return { out: t, raw: true, code: 0 }; },
  touch: c => { let e = ''; for (const f of opt(c.args)._) { const p = c.path(f), ex = c.fs.get(p); if (ex) { if (c.sh.canWrite(p)) e += `touch: cannot touch '${f}': Permission denied\n`; else if (c.fs.clock) ex.mt = c.fs.clock(); continue; } const x = c.sh.canWrite(p) || c.fs.write(p, '', { owner: c.s.user }); if (x) e += `touch: cannot touch '${f}': ${x}\n`; } return done('', e); },
  mkdir: c => { const o = opt(c.args, 'm'); let e = ''; for (const f of o._) { const p = c.path(f); if (c.fs.get(p)) { if (!o.p) e += `mkdir: cannot create directory '${f}': File exists\n`; continue; } const parts = p.split('/').filter(Boolean); let cur = ''; for (const [i, x] of parts.entries()) { const par = cur || '/'; cur += '/' + x; if (c.fs.get(cur)) continue; if (i < parts.length - 1 && !o.p) { e += `mkdir: cannot create directory '${f}': No such file or directory\n`; break; } if (!c.sh.can(c.fs.get(par), 2)) { e += `mkdir: cannot create directory '${f}': Permission denied\n`; break; } c.fs.put(c.fs.real(cur), dir({}, { o: c.s.user, ...(o.m ? { m: o.m } : {}) })); } } return done('', e); },
  rm: c => { const o = opt(c.args), r = o.r || o.R; let e = ''; if (!o._.length && !o.f) return err('rm: missing operand'); for (const f of o._) { const p = c.path(f), rp = c.fs.raw(p) ? p : c.fs.real(p), n = c.fs.raw(rp); if (!n) { if (!o.f) e += `rm: cannot remove '${f}': No such file or directory\n`; continue; } if (p === '/') { e += "rm: it is dangerous to operate recursively on '/'\n"; continue; } if (n.t === 'd' && !r) { e += `rm: cannot remove '${f}': Is a directory\n`; continue; } const par = c.fs.get(c.fs.split(rp)[0]); if (!c.sh.walk(rp) || !c.sh.can(par, 2)) { e += `rm: cannot remove '${f}': Permission denied\n`; continue; } c.fs.remove(rp, openBy(c)); c.w.note('rm', c.h.name + ':' + rp); } return done('', e); },
  rmdir: c => { let e = ''; for (const f of opt(c.args)._) { const p = c.path(f), n = c.fs.get(p); if (n?.t !== 'd') e += `rmdir: failed to remove '${f}': No such file or directory\n`; else if (Object.keys(n.c).length) e += `rmdir: failed to remove '${f}': Directory not empty\n`; else if (!c.sh.can(c.fs.get(c.fs.split(p)[0]), 2)) e += `rmdir: failed to remove '${f}': Permission denied\n`; else c.fs.remove(p); } return done('', e); },
  cp: c => copy(c, false), mv: c => copy(c, true),
  ln: c => { const o = opt(c.args), [a, b] = o._; if (!b) return err('ln: missing file operand'); if (!o.s) return err('ln: only symbolic links (ln -s) are simulated'); let p = c.path(b); if (c.fs.get(p)?.t === 'd') p += '/' + a.split('/').pop(); if (c.fs.raw(p)) { if (!o.f) return err(`ln: failed to create symbolic link '${b}': File exists`); } const no = c.sh.can(c.fs.get(c.fs.split(p)[0]) ?? dir(), 2) ? '' : 'Permission denied'; if (no) return err(`ln: failed to create symbolic link '${b}': ${no}`); c.fs.put(p, { t: 'l', to: a, o: c.s.user, m: '777' }); return ''; },
  readlink: c => c.fs.real(c.path(opt(c.args)._[0] ?? '.')), realpath: c => c.fs.real(c.path(c.args[0] ?? '.')),
  basename: c => (c.args[0] ?? '').split('/').filter(Boolean).pop() ?? '', dirname: c => c.fs.split((c.args[0] ?? '').replace(/\/$/, ''))[0],
  truncate: c => { const o = opt(c.args, 's size'), s = o.s ?? o.size; if (s === undefined) return err('truncate: you must specify either --size or --reference'); let e = ''; for (const f of o._) { const p = c.path(f), no = c.sh.canWrite(p); if (no) { e += `truncate: cannot open '${f}' for writing: ${no}\n`; continue; } const n = c.fs.get(p) ?? c.fs.put(p, file('', { o: c.s.user })), m = /^(\d+)([KMG]?)/.exec(s), b = m[1] * 1024 ** '_KMG'.indexOf(m[2] || '_'); if (n.size !== undefined) n.size = Math.min(b, n.size); delete n.gen; if (!b) { n.data = ''; delete n.size; } else n.data = n.data.slice(0, b); } return done('', e); },
  chmod: c => { const o = opt(c.args.map(a => /^-[rwx]+$/.test(a) ? 'a' + a : a)), [m, ...fs] = o._; let e = ''; for (const f of fs) { const p = c.path(f), n = c.fs.get(p); if (!n) { e += `chmod: cannot access '${f}': No such file or directory\n`; continue; } if (!c.root && n.o !== c.s.user) { e += `chmod: changing permissions of '${f}': Operation not permitted\n`; continue; } for (const [, x] of o.R ? c.fs.tree(c.fs.real(p)) : [[p, n]]) { if (/^\d{3,4}$/.test(m)) { x.m = m; continue; } let d = [...x.m.slice(-3)].map(Number); for (const part of m.split(',')) { const q = /^([ugoa]*)([+=-])([rwxX]*)$/.exec(part); if (!q) return err(`chmod: invalid mode: '${m}'`); const b = [...q[3]].reduce((a, k) => a | { r: 4, w: 2, x: 1, X: x.t === 'd' ? 1 : 0 }[k], 0), who = q[1] && !q[1].includes('a') ? q[1] : 'ugo'; ['u', 'g', 'o'].forEach((w, i) => { if (who.includes(w)) d[i] = q[2] === '+' ? d[i] | b : q[2] === '-' ? d[i] & ~b : b; }); } x.m = d.join(''); } } return done('', e); },
  chown: c => { const o = opt(c.args), [w, ...fs] = o._; if (!w || !fs.length) return err('chown: missing operand'); const [u, g] = w.split(/[:.]/); if (u && !c.h.users[u]) return err(`chown: invalid user: '${w}'`); let e = ''; for (const f of fs) { const p = c.path(f), n = c.fs.get(p); if (!n) { e += `chown: cannot access '${f}': No such file or directory\n`; continue; } if (!c.root) { e += `chown: changing ownership of '${f}': Operation not permitted\n`; continue; } for (const [, x] of o.R ? c.fs.tree(c.fs.real(p)) : [[p, n]]) { x.g ??= x.o; if (u) x.o = u; if (g !== undefined) x.g = g || u; } } return done('', e); },
  chgrp: c => { const o = opt(c.args), [g, ...f] = o._; return c.sh.call(['chown', ...(o.R ? ['-R'] : []), ':' + g, ...f]); },
  setfacl: c => { const o = opt(c.args, 'm x'); if (!c.root) return err('setfacl: Operation not permitted'); for (const f of o._) { const n = c.fs.get(c.path(f)); if (!n) return err(`setfacl: ${f}: No such file or directory`); for (const [, x] of o.R ? c.fs.tree(c.fs.real(c.path(f))) : [['', n]]) for (const r of [].concat(o.m ?? [])) { const m = /^(?:d(?:efault)?:)?u(?:ser)?:(\w+):([rwxX-]+|\d)$/.exec(r); if (!m) return err(`setfacl: Option -m: Invalid argument near character 1 (use u:NAME:rwx)`); (x.acl ??= {})[m[1]] = /\d/.test(m[2]) ? +m[2] : [...m[2]].reduce((a, k) => a | ({ r: 4, w: 2, x: 1, X: 1 }[k] ?? 0), 0); } } return ''; },
  getfacl: c => c.args.map(f => { const n = c.fs.get(c.path(f)); return n ? `# file: ${f}\n# owner: ${n.o}\n# group: ${n.g ?? n.o}\nuser::${mstr(n).slice(1, 4)}\n${Object.entries(n.acl ?? {}).map(([u, b]) => `user:${u}:${b & 4 ? 'r' : '-'}${b & 2 ? 'w' : '-'}${b & 1 ? 'x' : '-'}\n`).join('')}group::${mstr(n).slice(4, 7)}\nother::${mstr(n).slice(7, 10)}` : `getfacl: ${f}: No such file or directory`; }).join('\n'),
  stat: c => c.args.filter(a => a[0] !== '-').map(f => { const n = c.fs.get(c.path(f)); return n ? `  File: ${f}\n  Size: ${c.fs.size(n)}\nAccess: (0${n.m}/${mstr(n)})  Uid: ${n.o}  Gid: ${n.g ?? n.o}` : `stat: cannot statx '${f}': No such file or directory`; }).join('\n'),
  file: c => c.args.map(f => { const n = c.fs.get(c.path(f)); return `${f}: ${!n ? 'cannot open (No such file or directory)' : n.t === 'd' ? 'directory' : /^#!/.test(n.data) ? 'Bourne-Again shell script, ASCII text executable' : n.data.startsWith('\x7fELF') ? 'ELF 64-bit LSB executable' : n.data ? 'ASCII text' : 'empty'}`; }).join('\n'),
  find: c => {
    const a = [...c.args], roots = []; while (a.length && !/^[-(!]/.test(a[0])) roots.push(a.shift()); const T = []; let act = null, md = 99;
    const num = (s, f) => s[0] === '+' ? v => f(v) > +s.slice(1) : s[0] === '-' ? v => f(v) < +s.slice(1) : v => f(v) === +s;
    for (let i = 0; i < a.length; i++) { const k = a[i], neg = a[i - 1] === '!' || a[i - 1] === '-not'; const add = f => T.push(neg ? (...x) => !f(...x) : f); if (k === '-name' || k === '-iname') { const r = globRe(a[++i]); add((p) => r.test(p.split('/').pop())); } else if (k === '-type') { const t = a[++i]; add((p, n) => n.t === t); } else if (k === '-size') { const m = /^([+-]?)(\d+)([kMGc]?)$/.exec(a[++i] ?? ''); if (!m) return err('find: invalid argument to `-size\''); const u = { k: 1024, M, G, c: 1, '': 512 }[m[3]]; const f = num(m[1] + m[2], v => v); add((p, n) => n.t === 'f' && f(Math.ceil(c.fs.size(n) / u))); } else if (/^-[mc]time$/.test(k)) { const f = num(a[++i], v => v); add((p, n) => f(Math.floor((c.w.time - (n.mt ?? c.w.t0 - 86400 * 20)) / 86400))); } else if (k === '-user') { const u = a[++i]; add((p, n) => n.o === u); } else if (k === '-perm') { const m = a[++i].replace(/^[-/]/, ''); add((p, n) => n.m === m); } else if (k === '-maxdepth') md = +a[++i]; else if (k === '-delete') act = { del: 1 }; else if (k === '-exec') { const e = []; i++; while (a[i] && a[i] !== ';' && a[i] !== '+') e.push(a[i++]); act = { ex: e, plus: a[i] === '+' }; } else if (!/^(!|-not|-print|-xdev|-a|-empty)$/.test(k)) return err(`find: unknown predicate \`${k}'`); }
    let e = '', out = ''; const hits = [];
    for (const r of roots.length ? roots : ['.']) { const p = c.fs.real(c.path(r)); if (!c.fs.raw(p)) { e += `find: '${r}': No such file or directory\n`; continue; } for (const [q, n] of c.fs.tree(p)) { const rel = q.slice(p === '/' ? 0 : p.length), depth = rel.split('/').filter(Boolean).length; if (depth > md) continue; if (T.every(f => f(q, n))) hits.push([(r.replace(/\/$/, '') || '') + (p === '/' && r === '/' ? q : rel), q]); } }
    if (act?.del) return c.sh.call(['rm', '-rf', ...hits.map(h => h[1])]);
    if (act?.ex) { for (const x of act.plus ? [hits.map(h => h[0])] : hits.map(h => [h[0]])) { const res = c.sh.call(act.ex.flatMap(z => z === '{}' ? x : [z])); out += (res.out ?? '').replace(/([^\n])$/, '$1\n'); e += (res.err ?? '').replace(/([^\n])$/, '$1\n'); } return done(out, e); }
    return done(hits.map(h => h[0]).join('\n'), e);
  },
  du: c => { const o = opt(c.args, 'd max-depth'), s = o.s, md = s ? 0 : +(o.d ?? o['max-depth'] ?? 99); let e = ''; const out = []; const f = n => o.h ? hum(n) : o.m ? Math.ceil(n / M) : Math.ceil(n / 1024); for (const t of o._.length ? o._ : ['.']) { const p = c.fs.real(c.path(t)), n = c.fs.raw(p); if (!n) { e += `du: cannot access '${t}': No such file or directory\n`; continue; } const base = p === '/' ? 0 : p.split('/').length - 1; const rows = c.fs.tree(p).filter(([q, x]) => (x.t === 'd' || o.a || q === p) && (q === '/' ? 0 : q.split('/').length - 1) - base <= md); for (const [q] of rows.reverse()) out.push(f(c.fs.du(q)) + '\t' + (t === p ? q : t.replace(/\/$/, '') + q.slice(p.length))); } return done(out.join('\n'), e); },
  df: c => { const o = opt(c.args), m = o._.length ? [c.fs.mountOf(c.fs.real(c.path(o._[0])))] : c.fs.mounts; const f = n => o.h ? hum(n) : Math.round(n / 1024); if (o.i) return table([['Filesystem', 'Inodes', 'IUsed', 'IFree', 'IUse%', 'Mounted on'], ...m.map(x => [x.dev, '1.3M', '92K', '1.2M', '8%', x.at])]); return table([['Filesystem', o.h ? 'Size' : '1K-blocks', 'Used', o.h ? 'Avail' : 'Available', 'Use%', 'Mounted on'], ...m.map(x => { const u = Math.max(c.fs.used(x), 24576); return [x.dev, f(x.size), f(u), f(x.size - u), Math.ceil(u / x.size * 100 - 1e-6) + '%', x.at]; })]); },
  lsblk: c => table([['NAME', 'SIZE', 'TYPE', 'MOUNTPOINTS'], ['sda', hum(c.h.disk + c.h.vgFree + G), 'disk', ''], ['└─sda3', hum(c.h.disk + c.h.vgFree), 'part', ''], ['  └─vg0-root', hum(c.fs.mounts[0].lv ?? c.fs.mounts[0].size), 'lvm', '/']]),
  mount: c => c.fs.mounts.map(m => `${m.dev} on ${m.at} type ext4 (rw,relatime)`).join('\n'),
  pvs: c => needRoot(c) ?? table([['PV', 'VG', 'Fmt', 'PSize', 'PFree'], ['/dev/sda3', 'vg0', 'lvm2', hum(c.h.disk + c.h.vgFree), hum(c.h.vgFree)]]),
  vgs: c => needRoot(c) ?? table([['VG', '#PV', '#LV', 'VSize', 'VFree'], ['vg0', 1, 1, hum(c.h.disk + c.h.vgFree), hum(c.h.vgFree)]]),
  vgdisplay: c => c.sh.call(['vgs']),
  lvs: c => needRoot(c) ?? table([['LV', 'VG', 'Attr', 'LSize'], ['root', 'vg0', '-wi-ao----', hum(c.fs.mounts[0].lv ?? c.fs.mounts[0].size)]]),
  lvextend: c => { const no = needRoot(c); if (no) return no; const o = opt(c.args, 'L l size extents'), m = c.fs.mounts[0], cur = m.lv ?? m.size, L = o.L ?? o.size, l = o.l ?? o.extents; if (!/vg0[-/]root/.test(o._[0] ?? '')) return err(`  Failed to find logical volume "${o._[0] ?? ''}"`); let add; if (L) { const q = /^(\+?)([\d.]+)([gmt])/i.exec(L); if (!q) return err('  Invalid argument for --size'); const v = q[2] * { g: G, m: M, t: 1024 * G }[q[3].toLowerCase()]; add = q[1] ? v : v - cur; } else if (l) { const q = /\+?(\d+)%FREE/i.exec(l); if (!q) return err('  Invalid argument for --extents (use +100%FREE)'); add = c.h.vgFree * q[1] / 100; } else return err('  Please specify --size or --extents'); if (add <= 0) return err('  New size not larger than existing size'); if (add > c.h.vgFree + 1) return err(`  Insufficient free space: ${hum(add)} needed, but only ${hum(c.h.vgFree)} available`); c.h.vgFree -= add; m.lv = cur + add; let out = `  Size of logical volume vg0/root changed from ${hum(cur)} to ${hum(m.lv)}.\n  Logical volume vg0/root successfully resized.`; if (o.r || o.resizefs) { m.size = m.lv; out += `\nThe filesystem on /dev/mapper/vg0-root is now ${hum(m.size)}.`; } return out; },
  resize2fs: c => { const no = needRoot(c); if (no) return no; const m = c.fs.mounts[0]; if (!/vg0[-/]root/.test(c.args.join(' '))) return err(`resize2fs: No such file or directory while opening ${c.args[0] ?? ''}`); if ((m.lv ?? m.size) === m.size) return 'The filesystem is already up to date. Nothing to do!'; m.size = m.lv; return `The filesystem on /dev/mapper/vg0-root is now ${Math.round(m.size / 4096)} (4k) blocks long.`; },
  gzip: c => { let e = ''; for (const f of opt(c.args)._) { const p = c.path(f), n = c.fs.get(p), no = c.sh.canWrite(p); if (!n || no) { e += `gzip: ${f}: ${no || 'No such file or directory'}\n`; continue; } if (c.fs.full(p) ) { e += `gzip: ${f}.gz: No space left on device\n`; continue; } const s = c.fs.size(n); c.fs.put(c.fs.real(p) + '.gz', file(n.data, { size: Math.max(20, s * .06), o: n.o })); c.fs.remove(c.fs.real(p), openBy(c)); } return done('', e); },
  tar: c => { const f = c.args[0]?.replace('-', '') ?? ''; if (f.includes('c')) { const [a, ...s] = c.args.slice(1).filter(x => x[0] !== '-'); const sz = s.reduce((t, x) => t + c.fs.du(c.fs.real(c.path(x))), 0) * (f.includes('z') ? .06 : 1); const p = c.path(a), no = c.sh.canWrite(p); if (no) return err(`tar: ${a}: Cannot open: ${no}`); if (c.fs.free(c.fs.mountOf(c.fs.real(p))) < sz) return err(`tar: ${a}: Wrote only 4096 of 10240 bytes\ntar: Error is not recoverable: exiting now`, 2); c.fs.put(c.fs.real(p), file('', { size: Math.max(sz, 100), o: c.s.user })); return ''; } return err('tar: only creating archives (tar czf out.tgz files) is simulated'); },
  ps: c => { const P = procs(c); return table([['USER', 'PID', '%CPU', '%MEM', 'COMMAND'], ...(c.args.length ? P : P.slice(-1)).map(p => [p.user, p.pid, p.cpu.toFixed(1), p.mem.toFixed(1), p.cmd])]); },
  pgrep: c => { const o = opt(c.args), h = procs(c).filter(p => p.cmd.includes(o._[0])); return { out: h.map(p => p.pid + (o.a || o.l ? ' ' + p.cmd : '')).join('\n'), code: h.length ? 0 : 1 }; },
  top: c => { const P = procs(c).sort((a, b) => b.cpu - a.cpu).slice(0, 14), cpu = Math.min(100, P.reduce((a, p) => a + p.cpu, 0) / c.h.cores), used = Math.min(c.h.mem * .93, P.reduce((a, p) => a + p.mem, 0) / 100 * c.h.mem + .7); return `top - ${c.w.stamp().slice(7)} up ${up(c, c.h.bootAt)},  load average: ${loadAvg(c)}\n%Cpu(s): ${cpu.toFixed(1)} us, ${(100 - cpu).toFixed(1)} id   (${c.h.cores} cores)\nMiB Mem : ${c.h.mem * 1024} total, ${Math.round((c.h.mem - used) * 1024)} free, ${Math.round(used * 1024)} used\n\n` + table([['PID', 'USER', '%CPU', '%MEM', 'COMMAND'], ...P.map(p => [p.pid, p.user, p.cpu.toFixed(1), p.mem.toFixed(1), p.cmd])]); },
  htop: c => c.sh.call(['top']),
  uptime: c => ` ${c.w.stamp().slice(7)} up ${up(c, c.h.bootAt)},  1 user,  load average: ${loadAvg(c)}`,
  nproc: c => String(c.h.cores),
  lscpu: c => `Architecture:        x86_64\nCPU(s):              ${c.h.cores}\nVendor ID:           GenuineIntel`,
  free: c => { const u = Math.min(c.h.mem * .93, procs(c).reduce((a, p) => a + p.mem, 0) / 100 * c.h.mem + .7); return table([['', 'total', 'used', 'free', 'available'], ['Mem:', ...[c.h.mem, u, c.h.mem - u, c.h.mem - u].map(x => c.args.some(a => /h/.test(a)) ? x.toFixed(1) + 'Gi' : Math.round(x * 1048576))]]); },
  vmstat: c => { const m = c.w.last ?? c.w.measure(), h = m.hosts?.[c.h.name], cpu = c.h.name === 'db01' ? Math.min(1, m.db.rho) : h?.cpu ?? .02; return `procs -----------memory---------- ---cpu----\n r  b   free      us sy id wa\n ${Math.round(cpu * c.h.cores)}  0 ${Math.round(c.h.mem * 4e5)}   ${Math.round(cpu * 92)}  ${Math.round(cpu * 8)} ${Math.round(100 - cpu * 100)}  0`; },
  kill: c => { const o = opt(c.args.filter(a => !/^-(9|15|KILL|TERM|HUP|SIGTERM|SIGKILL)$/.test(a))); const force = c.args.some(a => /^-(9|KILL|SIGKILL)$/.test(a)); let e = ''; for (const p of o._) { const x = procs(c).find(q => q.pid === +p); if (!x) e += `-bash: kill: (${p}) - No such process\n`; else if (!c.root && x.user !== c.s.user) e += `-bash: kill: (${p}) - Operation not permitted\n`; else if (x.unit && c.h.units[x.unit].pid === x.pid) { c.h.stop(x.unit); if (x.unit === 'shop' && force) c.h.start('shop'); } } return done('', e); },
  pkill: c => { const n = opt(c.args)._.at(-1); const x = procs(c).find(p => p.unit && p.cmd.includes(n)); if (!x) return { code: 1, out: '' }; if (!c.root) return err(`pkill: killing pid ${x.pid} failed: Operation not permitted`); c.h.stop(x.unit); return ''; },
  killall: c => c.sh.call(['pkill', ...c.args]),
  lsof: c => { const rows = [['COMMAND', 'PID', 'USER', 'SIZE/OFF', 'NAME']]; for (const u of Object.values(c.h.units)) if (u.name === 'shop' && u.active && c.fs.get(c.h.shop.log)) rows.push(['shop', u.pid, 'shop', Math.round(c.fs.size(c.fs.get(c.h.shop.log))), c.h.shop.log]); for (const h of c.fs.held) rows.push([h.by, c.h.units[h.by]?.pid ?? 0, h.by, Math.round(h.size), h.at + ' (deleted)']); const i = c.args.find(a => /^-?i?:\d+/.test(a)); if (i) { const p = +/:(\d+)/.exec(i)[1]; return table([rows[0], ...c.w.listeners(c.h).filter(l => l[0] === p).map(l => [l[1], 0, 'root', '0t0', `TCP *:${p} (LISTEN)`])]); } return table(c.args.some(a => a.startsWith('+L')) ? rows.filter((r, i) => !i || /deleted/.test(r[4])) : rows); },
  date: c => {
    const set = c.args.findIndex(a => a === '-s' || a === '--set' || a.startsWith('--set=')); if (set >= 0) { if (!c.root) return { err: 'date: cannot set date: Operation not permitted', code: 1 }; const v = c.args[set].startsWith('--set=') ? c.args[set].slice(6) : c.args[set + 1] ?? '', x = Date.parse(/^\d{4}-\d\d-\d\d[ T]\d/.test(v) ? v.replace(' ', 'T') + (/Z|[+-]\d\d:?\d\d$/.test(v) ? '' : 'Z') : v); if (Number.isNaN(x)) return { err: `date: invalid date '${v}'`, code: 1 }; c.h.skew = x / 1000 - c.w.time; }
    const now = c.w.time + (c.h.skew ?? 0), f = c.args.find(a => a[0] === '+'), d = new Date(now * 1000); if (!f) { const D = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']; return `${D[d.getUTCDay()]} ${M[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${d.toISOString().slice(11, 19)} UTC ${d.getUTCFullYear()}`; } const iso = d.toISOString(); return f.slice(1).replace('%F', '%Y-%m-%d').replace('%T', '%H:%M:%S').replace(/%([YmdHMSs])/g, (_, k) => ({ Y: iso.slice(0, 4), m: iso.slice(5, 7), d: iso.slice(8, 10), H: iso.slice(11, 13), M: iso.slice(14, 16), S: iso.slice(17, 19), s: String(Math.floor(now)) })[k]); },
  sleep: c => { const m = /^([\d.]+)([smh]?)$/.exec(c.args[0] ?? ''); if (!m) return err('sleep: missing operand'); c.w.advance(Math.min(m[1] * { s: 1, m: 60, h: 3600 }[m[2] || 's'], 7200)); return ''; },
  watch: c => { const o = opt(c.args, 'n interval'); return c.sh.exec(o._.join(' ')).all + '[watch shows one snapshot here; run it again for a newer one]'; },
  time: c => { const r = c.sh.call(c.args, c.stdin); return { ...r, err: (r.err ?? '') + '\nreal\t0m0.041s' }; },
  whoami: c => c.s.user, hostname: c => c.args.includes('-I') ? c.h.addrs.map(a => a.split('/')[0]).join(' ') : c.h.name, uname: c => c.args.includes('-r') ? c.h.kernel ?? '6.8.0-51-generic' : c.args.includes('-a') ? `Linux ${c.h.name} ${c.h.kernel ?? '6.8.0-51-generic'} x86_64 GNU/Linux` : 'Linux',
  id: c => { const u = c.args[0] ?? c.s.user, g = c.h.users[u]; if (!g) return err(`id: '${u}': no such user`); const n = k => k === 'root' ? 0 : 1000 + [...k].reduce((a, x) => a * 7 + x.charCodeAt(0), 0) % 900; return `uid=${n(u)}(${u}) gid=${n(g[0])}(${g[0]}) groups=${g.map(x => `${n(x)}(${x})`).join(',')}`; },
  groups: c => (c.h.users[c.args[0] ?? c.s.user] ?? []).join(' '),
  getent: c => { const [db, k] = c.args; if (db === 'hosts') { const ip = c.w.resolve(c.h, k); return ip ? `${ip.padEnd(16)}${k}` : { code: 2, out: '' }; } if (db === 'group') { const gs = {}; for (const [u, g] of Object.entries(c.h.users)) for (const x of g) (gs[x] ??= []).push(u); return Object.entries(gs).filter(([g]) => !k || g === k).map(([g, u]) => `${g}:x:1000:${u.filter(x => x !== g).join(',')}`).join('\n'); } return Object.keys(c.h.users).filter(u => !k || u === k).map(u => `${u}:x:1000:1000::/home/${u}:/bin/bash`).join('\n'); },
  usermod: c => { const no = needRoot(c, 'usermod: Permission denied.'); if (no) return no; const o = opt(c.args, 'G g s'), u = o._[0]; if (!c.h.users[u]) return err(`usermod: user '${u}' does not exist`); if (o.G) { const gs = o.G.split(','); const all = new Set(Object.values(c.h.users).flat().concat(c.h.groups ?? [])); const bad = gs.find(g => !all.has(g)); if (bad) return err(`usermod: group '${bad}' does not exist`); c.h.users[u] = o.a ? [...new Set([...c.h.users[u], ...gs])] : [c.h.users[u][0], ...gs]; } return ''; },
  gpasswd: c => c.args[0] === '-a' ? c.sh.call(['usermod', '-aG', c.args[2], c.args[1]]) : err('gpasswd: only gpasswd -a USER GROUP is simulated'),
  groupadd: c => { const no = needRoot(c); if (no) return no; (c.h.groups ??= []).push(opt(c.args)._[0]); return ''; },
  useradd: c => { const no = needRoot(c, 'useradd: Permission denied.'); if (no) return no; const o = opt(c.args, 'G g s d c'), u = o._[0]; if (!u) return err('Usage: useradd [options] LOGIN'); if (c.h.users[u]) return err(`useradd: user '${u}' already exists`); c.h.users[u] = [u, ...(o.G?.split(',') ?? [])]; if (o.m) c.fs.put('/home/' + u, dir({}, { o: u })); return ''; },
  adduser: c => c.args.length === 2 && c.args[0][0] !== '-' ? c.sh.call(['usermod', '-aG', c.args[1], c.args[0]]) : c.sh.call(['useradd', '-m', opt(c.args)._[0]]),
  sudo: c => {
    let a = [...c.args], user = 'root', login = false;
    if (!c.root && !c.sh.groups().includes('sudo')) return err(`${c.s.user} is not in the sudoers file.`);
    while (a[0]?.startsWith('-')) { const f = a.shift(); if (f === '-u') user = a.shift(); else if (/^-[iS]*i|^-s$/.test(f)) login = true; else if (f === '-l') return `User ${c.s.user} may run the following commands on ${c.h.name}:\n    (ALL : ALL) NOPASSWD: ALL`; }
    if (!c.h.users[user]) return err(`sudo: unknown user ${user}`);
    if (/^\w+=/.test(a[0] ?? '')) a.shift();
    if (!a.length) { if (login) { c.sh.login(c.h, user); c.sh.s.via = 'su'; return ''; } return err('usage: sudo command'); }
    if (a[0] === 'su') { c.sh.login(c.h, a.filter(x => x !== '-').at(1) ?? 'root'); c.sh.s.via = 'su'; return ''; }
    return c.sh.asUser(user, () => c.sh.call(a, c.stdin, c.piped));
  },
  su: c => { const u = c.args.filter(a => a[0] !== '-')[0] ?? 'root'; if (!c.root) return err('su: Authentication failure (use sudo -i)'); if (!c.h.users[u]) return err(`su: user ${u} does not exist`); c.sh.login(c.h, u); c.sh.s.via = 'su'; return ''; },
  exit: c => { if (c.sh.depth) { c.sh.abort = true; return { out: '', code: +(c.args[0] ?? 0) }; } if (c.sh.stack.length < 2) return 'This is your own workstation. There is nowhere to exit to.'; const s = c.sh.stack.pop(); return s.via === 'su' ? 'logout' : s.via === 'console' ? '[console closed]' : `logout\nConnection to ${s.host.name} closed.`; },
  logout: c => c.sh.call(['exit']),
  env: c => Object.entries(c.s.env).map(([k, v]) => `${k}=${v}`).join('\n'), printenv: c => c.args[0] ? c.s.env[c.args[0]] ?? { code: 1, out: '' } : c.sh.call(['env']),
  export: c => { for (const a of c.args) { const i = a.indexOf('='); if (i > 0) c.s.env[a.slice(0, i)] = a.slice(i + 1); } return ''; }, unset: c => { for (const a of c.args) delete c.s.env[a]; return ''; }, set: () => '',
  alias: c => { for (const a of c.args) { const i = a.indexOf('='); if (i > 0) (c.s.alias ??= {})[a.slice(0, i)] = a.slice(i + 1); } return c.args.length ? '' : Object.entries(c.s.alias ?? {}).map(([k, v]) => `alias ${k}='${v}'`).join('\n'); },
  history: c => c.sh.history.map((l, i) => String(i + 1).padStart(5) + '  ' + l).join('\n'),
  clear: c => { if (!c.piped) c.sh.effects.clear = true; return { out: '\x1bc', raw: true }; },
  true: () => '', ':': () => '', false: () => ({ out: '', code: 1 }),
  test: c => test(c, c.args), '[': c => test(c, c.args.slice(0, -1)), '[[': c => test(c, c.args.slice(0, -1)),
  which: c => { const out = c.args.filter(a => c.sh.constructor && allNames().includes(a)); return { out: out.map(a => '/usr/bin/' + a).join('\n'), code: out.length === c.args.length ? 0 : 1 }; },
  type: c => c.args.map(a => allNames().includes(a) ? `${a} is /usr/bin/${a}` : `-bash: type: ${a}: not found`).join('\n'), command: c => c.args[0] === '-v' ? c.sh.call(['which', ...c.args.slice(1)]) : c.sh.call(c.args, c.stdin),
  bash: c => { const o = opt(c.args, 'c'); if (o.c) return c.sh.exec(o.c, c.stdin); const f = o._[0]; if (!f) return c.stdin ? c.sh.exec(c.stdin) : ''; const p = c.path(f), no = c.sh.canRead(p); return no ? err(`bash: ${f}: ${no}`, 127) : c.sh.script(p, o._.slice(1), c.stdin); },
  trap: c => { const [cmd, ...sigs] = c.args; if (cmd === undefined) return c.s.trap ? `trap -- '${c.s.trap}' EXIT` : ''; if (!sigs.length) return err('trap: usage: trap [-lp] [[arg] signal_spec ...]', 2); if (sigs.some(x => /^(EXIT|SIGEXIT|0)$/i.test(x))) c.s.trap = cmd === '-' || cmd === '' ? undefined : cmd; return ''; },
  sh: c => c.sh.call(['bash', ...c.args], c.stdin), source: c => c.sh.exec(c.fs.read(c.path(c.args[0] ?? '')) ?? ''), '.': c => c.sh.call(['source', ...c.args]),
  nano: c => { const f = opt(c.args)._[0]; if (!f) return err('Give nano a file name, for example: nano notes.txt'); const p = c.path(f), n = c.fs.get(p); if (n?.t === 'd') return err(`${f} is a directory`); if (n && c.sh.canRead(p)) return err(`Error reading ${f}: Permission denied`); if (c.piped) return err('nano: standard input is not a terminal'); if ((n?.size ?? 0) > 100 * M) return err(`${f} is ${hum(n.size)}, too big to open in an editor. Use tail or grep.`); c.sh.effects.edit = { host: c.h.name, path: p, user: c.s.user, text: c.fs.read(p) ?? '', ro: c.sh.canWrite(p) }; return ''; },
  crontab: c => { const o = opt(c.args, 'u'), u = o.u ?? c.s.user, p = '/var/spool/cron/crontabs/' + u; if (o.l) return c.fs.read(p) ?? err(`no crontab for ${u}`); if (o.r) { if (c.fs.raw(p)) c.fs.remove(p); return ''; } if (o.e) { c.sh.effects.edit = { host: c.h.name, path: p, user: 'root', text: c.fs.read(p) ?? '# m h  dom mon dow   command\n', ro: '' }; return ''; } const f = o._[0]; if (f) { const t = f === '-' ? c.stdin : c.fs.read(c.path(f)); if (t === undefined) return err(`${f}: No such file or directory`); c.fs.put(p, file(t, { o: u })); return ''; } return err('usage: crontab [-l | -e | file]'); },
  diff: c => { const [a, b] = opt(c.args)._, x = c.fs.read(c.path(a ?? '')), y = c.fs.read(c.path(b ?? '')); if (x === undefined || y === undefined) return err(`diff: ${x === undefined ? a : b}: No such file or directory`, 2); if (x === y) return ''; const X = lines(x), Y = lines(y); return { out: [...X.filter(l => !Y.includes(l)).map(l => '< ' + l), ...Y.filter(l => !X.includes(l)).map(l => '> ' + l)].join('\n'), code: 1 }; },
  seq: c => { const [a, b] = c.args.length > 1 ? c.args : [1, c.args[0]]; return Array.from({ length: Math.max(0, Math.min(b - a + 1, 1000)) }, (_, i) => +a + i).join('\n'); },
  man: c => help[c.args[0]] ? `${c.args[0]}: ${help[c.args[0]]}` : `No manual entry for ${c.args[0] ?? ''} here. Your real knowledge or the official docs apply: commands behave as on Ubuntu 24.04.`,
  help: () => HELP,
};
for (const k of ['less', 'more', 'zcat']) commands[k] = c => commands.cat(c);
for (const k of ['vi', 'vim', 'editor', 'emacs']) commands[k] = c => commands.nano(c);
commands.egrep = c => commands.grep(c); commands.gawk = c => commands.awk(c); commands.mawk = c => commands.awk(c);
commands.sudoedit = c => c.sh.asUser('root', () => c.sh.call(['nano', ...c.args])); commands.fuser = c => c.sh.call(['lsof', ...c.args]);
commands.ncdu = c => c.sh.exec(`du -h -d 1 ${c.args[0] ?? '.'} | sort -rh`);
let names; const allNames = () => names ?? Object.keys(commands); export const setNames = n => { names = n; };

function copy(c, move) {
  const o = opt(c.args), n = move ? 'mv' : 'cp'; const dst = o._.pop(), src = o._; if (!src.length) return err(`${n}: missing file operand`); let e = '';
  const dp = c.path(dst), dn = c.fs.get(dp);
  if (src.length > 1 && dn?.t !== 'd') return err(`${n}: target '${dst}' is not a directory`);
  for (const f of src) {
    const p = c.path(f), node = c.fs.get(p); if (!node) { e += `${n}: cannot stat '${f}': No such file or directory\n`; continue; }
    if (node.t === 'd' && !move && !(o.r || o.R || o.a)) { e += `cp: -r not specified; omitting directory '${f}'\n`; continue; }
    const no1 = c.sh.canRead(p); if (no1 && !move) { e += `cp: cannot open '${f}' for reading: ${no1}\n`; continue; }
    const t = c.fs.real(dn?.t === 'd' ? dp + '/' + f.split('/').filter(Boolean).pop() : dp), par = c.fs.raw(c.fs.split(t)[0]);
    if (!par) { e += `${n}: cannot create regular file '${dst}': No such file or directory\n`; continue; }
    if (!c.sh.walk(t) || !(c.fs.raw(t) && !move ? c.sh.can(c.fs.raw(t), 2) : c.sh.can(par, 2)) || (move && !c.sh.can(c.fs.get(c.fs.split(c.fs.real(p))[0]), 2))) { e += `${n}: cannot ${move ? 'move' : 'create regular file'} '${f}'${move ? ` to '${dst}'` : ''}: Permission denied\n`; continue; }
    const a = c.fs.mountOf(c.fs.real(p)), b = c.fs.mountOf(t), size = c.fs.du(c.fs.real(p));
    if ((!move || a !== b) && c.fs.free(b) < size && size > 0) { e += `${n}: error writing '${dst}': No space left on device\n`; continue; }
    const node2 = cp(node); if (!move && !o.a && !o.p) node2.o = c.s.user; if (node2.gen) { node2.data = node2.gen(); delete node2.gen; }
    if (!move && c.fs.raw(t)?.t === 'f') { const old = c.fs.raw(t); node2.o = old.o; node2.g = old.g; node2.m = old.m; }
    if (move) c.fs.remove(c.fs.real(p), a !== b ? openBy(c) : undefined);
    c.fs.put(t, node2);
  }
  return done('', e);
}
function test(c, a) {
  const f = p => c.fs.get(c.path(p)); let r;
  if (a[0] === '!') { const x = test(c, a.slice(1)); return { out: '', code: x.code ? 0 : 1 }; }
  if (a.length === 1) r = a[0] !== '';
  else if (a.length === 2) r = ({ '-f': () => f(a[1])?.t === 'f', '-d': () => f(a[1])?.t === 'd', '-e': () => !!f(a[1]), '-s': () => c.fs.size(f(a[1]) ?? { data: '' }) > 0, '-z': () => a[1] === '', '-n': () => a[1] !== '', '-x': () => f(a[1]) && c.sh.can(f(a[1]), 1), '-w': () => !c.sh.canWrite(c.path(a[1])), '-r': () => !c.sh.canRead(c.path(a[1])) })[a[0]]?.();
  else r = ({ '=': (x, y) => x === y, '==': (x, y) => x === y, '!=': (x, y) => x !== y, '-eq': (x, y) => +x === +y, '-ne': (x, y) => +x !== +y, '-gt': (x, y) => +x > +y, '-lt': (x, y) => +x < +y, '-ge': (x, y) => +x >= +y, '-le': (x, y) => +x <= +y })[a[1]]?.(a[0], a[2]);
  return { out: '', code: r ? 0 : 1 };
}
const help = { ssh: 'open a shell on another machine. Example: ssh web01', systemctl: 'control services. Example: systemctl status nginx', console: 'open a server\'s serial console, which works even when its network does not. Example: console web03' };
const HELP = `Commands work as they do on Ubuntu, with the usual options for the common cases.

  Files      ls cat tail less grep find du df nano cp mv rm truncate chmod chown sed awk
  Services   systemctl journalctl ps top kill crontab apt reboot
  Network    ssh ip ss ping dig curl nc ufw iptables nginx netplan
  Data       psql
  Machines   virsh (on hv01), console <server>, ssh sw01 (the switch)
  Delivery   git docker terraform aws kubectl, where a ticket gives you them

Tab completes names, the up arrow repeats commands, and sleep 60 lets time pass.
Files open in a simple editor with nano or vim.`;
