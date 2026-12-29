// A bash-like shell: quoting, variables, pipes, redirects, && || ;, globs, $(...), for loops, scripts, heredocs.
import { commands } from './commands.js';
import { toolCommands } from './tools.js';
import { modes } from './modes.js';
import * as yaml from './yaml.js';

const ALL = { ...commands, ...toolCommands };
export const commandNames = () => Object.keys(ALL).sort();

function lex(src) {
  const toks = []; let i = 0, w = null;
  const heres = [];
  const push = () => { if (w) { toks.push({ w }); w = null; } };
  const add = (s, q) => { (w ??= []).push({ s, q }); };
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') { if (src[i + 1] !== '\n') add(src[i + 1] ?? '', 1); i += 2; continue; }
    if (c === "'") { const j = src.indexOf("'", i + 1); if (j < 0) throw new Error('unexpected EOF while looking for matching `\'\''); add(src.slice(i + 1, j), 1); i = j + 1; continue; }
    if (c === '"') {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\' && '"\\$`'.includes(src[j + 1])) { if (src[j + 1] === '$') s += '\\$'; else s += src[j + 1]; j += 2; }
        else if (src[j] === '$' && src[j + 1] === '(') { const k = close(src, j + 1); s += src.slice(j, k + 1); j = k + 1; }
        else s += src[j++];
      }
      if (j >= src.length) throw new Error('unexpected EOF while looking for matching `"\'');
      add(s, 2); i = j + 1; continue;
    }
    if (c === '$' && src[i + 1] === '(') { const k = close(src, i + 1); add(src.slice(i, k + 1), 0); i = k + 1; continue; }
    if (c === '`') { const j = src.indexOf('`', i + 1); if (j < 0) throw new Error('unexpected EOF while looking for matching ``\''); add('$(' + src.slice(i + 1, j) + ')', 0); i = j + 1; continue; }
    if (c === '#' && !w) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '\n') {
      push(); toks.push({ op: ';' }); i++;
      while (heres.length) {
        const h = heres.shift(), lines = []; let done = false;
        while (i <= src.length) {
          const e = src.indexOf('\n', i), l = src.slice(i, e < 0 ? src.length : e);
          i = e < 0 ? src.length + 1 : e + 1;
          if ((h.dash ? l.trimStart() : l) === h.end) { done = true; break; }
          lines.push(l);
        }
        if (!done) throw new Error('unexpected end of file in here-document');
        h.tok.text = lines.map(l => l + '\n').join(''); h.tok.quoted = h.quoted;
      }
      continue;
    }
    if (/\s/.test(c)) { push(); i++; continue; }
    const here = /^<<(-?)\s*(['"]?)([\w]+)\2/.exec(src.slice(i));
    if (here) { push(); const tok = { op: '<<' }; toks.push(tok); heres.push({ dash: here[1], quoted: !!here[2], end: here[3], tok }); i += here[0].length; if (src.indexOf('\n', i) < 0) throw new Error('unexpected end of file in here-document'); continue; }
    const op = /^(2>&1|>&2|1>&2|&>>|&>|2>>|2>|1>|>>|>|<|\|\||&&|\||;|&)/.exec(src.slice(i));
    if (op && !(w && /^[12]>/.test(op[0]))) { push(); toks.push({ op: op[0] }); i += op[0].length; continue; }
    add(c, 0); i++;
  }
  push();
  return toks;
}
const close = (s, i) => { let d = 0, q = ''; for (; i < s.length; i++) { if (q) { if (s[i] === q) q = ''; } else if (s[i] === "'" || s[i] === '"') q = s[i]; else if (s[i] === '(') d++; else if (s[i] === ')' && !--d) return i; } throw new Error('unexpected EOF while looking for matching `)\''); };

export class Shell {
  constructor(world, hostName = 'ws01', user = 'ops') {
    this.w = world; this.stack = []; this.history = []; this.vars = {};
    this.login(world.hosts[hostName], user);
  }
  login(host, user, extra = {}) {
    const home = user === 'root' ? '/root' : host.fs.raw('/home/' + user) ? '/home/' + user : '/';
    this.stack.push({ host, user, cwd: home, home, env: { HOME: home, USER: user, PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', SHELL: '/bin/bash', ...extra }, code: 0 });
  }
  get s() { return this.stack.at(-1); }
  get mode() { return this.s.mode; }
  prompt() {
    const s = this.s;
    if (s.mode) return modes[s.mode].prompt(s, this);
    const d = s.cwd === s.home ? '~' : s.cwd.startsWith(s.home + '/') && s.home !== '/' ? '~' + s.cwd.slice(s.home.length) : s.cwd;
    const b = s.host.fs.raw(s.cwd + '/.git') && this.w.git ? ` (${this.w.git.head})` : '';
    return `${s.user}@${s.host.name}:${d}${b}${s.user === 'root' ? '#' : '$'} `;
  }
  incomplete(line) {
    if (this.mode) return modes[this.mode].incomplete?.(line) ?? false;
    try { const t = lex(line); if (/\\$/.test(line)) return true; const ws = t.map(x => x.w?.length === 1 || x.w ? x.w.map(p => p.s).join('') : ''); return ws.filter(x => x === 'do').length > ws.filter(x => x === 'done').length || (ws.includes('for') && ws[0] === 'for' && !ws.includes('done')); }
    catch (e) { return /unexpected (EOF|end of file)/.test(e.message); }
  }
  // Drops sessions on machines that went down. Returns a message when that happened.
  checkSessions() {
    for (let i = 1; i < this.stack.length; i++) {
      const s = this.stack[i];
      if (s.via === 'ssh' && (!s.host.on || !s.host.linkOk && this.w.reach(this.stack[i - 1].host, s.ip, s.switch ? undefined : 22) !== 'ok' && !s.switch)) { const n = s.host.name; this.stack.length = i; return `\nclient_loop: send disconnect: Broken pipe\nConnection to ${n} closed.\n`; }
      if (s.via === 'console' && !s.host.on) { const n = s.host.name; this.stack.length = i; return `\n[${n} is off. Console closed.]\n`; }
    }
    return '';
  }
  // Runs one line typed by the player. Returns { out, edit, clear }.
  run(line) {
    const gone = this.checkSessions();
    if (gone) return { out: gone.trimStart() };
    this.effects = {};
    let out;
    if (this.mode) out = modes[this.mode].run(line, this.s, this) ?? '';
    else {
      const bang = /^!!|\s!!/.test(line) ? line.replace('!!', this.history.at(-1) ?? '') : line;
      if (bang.trim()) this.history.push(bang.trim());
      const r = this.exec(bang);
      out = (bang !== line ? bang + '\n' : '') + r.all;
    }
    this.w.last = this.w.measure();
    out += this.checkSessions();
    if (out.includes('\x1bc')) out = out.slice(out.lastIndexOf('\x1bc') + 2);   // clear wipes what came before it on the same line
    return { out: out && !out.endsWith('\n') ? out + '\n' : out, ...this.effects };
  }
  exec(src, stdin = '') {
    let toks;
    try { toks = lex(src); } catch (e) { this.s.code = 2; const t = `-bash: ${e.message}\n`; return { out: '', err: t, all: t, code: 2 }; }
    return this.list(toks, stdin);
  }
  list(toks, stdin = '') {
    const R = { out: '', err: '', all: '', code: this.s.code };
    const add = r => { R.out += r.out; R.err += r.err; R.all += r.all; R.code = r.code; };
    let i = 0, cond = null;
    const word = t => t?.w && t.w.every(p => !p.q) ? t.w.map(p => p.s).join('') : null;
    while (i < toks.length) {
      if (this.abort) break;   // exit inside a script ends every enclosing list; script() clears it
      if (toks[i].op === ';' || toks[i].op === '&') { i++; cond = null; continue; }
      if (word(toks[i]) === 'for') {
        const v = word(toks[i + 1]); let j = i + 2; const items = [];
        if (word(toks[j]) !== 'in') return this.syntax(R, word(toks[j]) ?? ';');
        for (j++; toks[j] && !toks[j].op; j++) items.push(...this.expand(toks[j].w));
        while (toks[j]?.op) j++;
        if (word(toks[j]) !== 'do') return this.syntax(R, word(toks[j]) ?? 'newline');
        let d = 1, k = j + 1;
        for (; k < toks.length; k++) { if (word(toks[k]) === 'do') d++; if (word(toks[k]) === 'done' && !--d) break; }
        if (k >= toks.length) return this.syntax(R, 'end of file');
        if (cond === null || cond === (R.code === 0)) for (const it of items.slice(0, 200)) { if (this.abort) break; this.s.env[v] = it; add(this.list(toks.slice(j + 1, k))); }
        i = k + 1; cond = null; continue;
      }
      if (word(toks[i]) === 'if') {
        let k = i + 1, d = 1; const cut = { then: -1, else: -1 };
        for (; k < toks.length; k++) { const x = word(toks[k]); if (x === 'if') d++; if (x === 'fi' && !--d) break; if (d === 1 && x in cut) cut[x] = k; }
        if (cut.then < 0 || k >= toks.length) return this.syntax(R, 'end of file');
        const c = this.list(toks.slice(i + 1, cut.then)); add(c);
        if (c.code === 0) add(this.list(toks.slice(cut.then + 1, cut.else > 0 ? cut.else : k))); else if (cut.else > 0) add(this.list(toks.slice(cut.else + 1, k))); else R.code = 0;   // an if with no branch taken succeeds, as in bash
        i = k + 1; cond = null; continue;
      }
      let j = i;
      while (j < toks.length && !/^(;|&&|\|\||&)$/.test(toks[j].op ?? '')) j++;
      const go = cond === null || cond === (R.code === 0);
      if (go) { add(this.pipeline(toks.slice(i, j), stdin)); this.s.code = R.code; }
      const op = toks[j]?.op;
      cond = op === '&&' ? true : op === '||' ? false : null;
      if ((op === '&&' || op === '||') && j + 1 >= toks.length) return this.syntax(R, 'newline');
      i = j + 1;
      if (this.abort) break;
    }
    this.s.code = R.code;
    return R;
  }
  syntax(R, t) { const m = `-bash: syntax error near unexpected token \`${t}'\n`; R.err += m; R.all += m; R.code = 2; return R; }
  pipeline(toks, stdin) {
    const cmds = [[]];
    for (const t of toks) if (t.op === '|') cmds.push([]); else cmds.at(-1).push(t);
    const R = { out: '', err: '', all: '', code: 0 };
    if (cmds.some(c => !c.length)) return this.syntax(R, '|');
    let input = stdin;
    for (const [n, c] of cmds.entries()) {
      const r = this.simple(c, input, cmds.length > 1);
      R.err += r.err; R.code = r.code; input = r.out;
      if (n === cmds.length - 1) { R.out = r.out; R.all += r.all; } else R.all += r.err;
    }
    return R;
  }
  simple(toks, stdin, piped) {
    const s = this.s, words = [], redir = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.w) words.push(t);
      else if (t.op === '<<') { stdin = t.quoted ? t.text : this.subst(t.text); }
      else if (/^(2>&1|>&2|1>&2)$/.test(t.op)) redir.push({ op: t.op });
      else { const f = toks[++i]; if (!f?.w) { return this.syntax({ out: '', err: '', all: '', code: 0 }, f?.op ?? 'newline'); } redir.push({ op: t.op, file: this.expand(f.w).join(' ') }); }
    }
    let args = [];
    let assign = {}, lead = true;
    for (const { w } of words) {
      const a = lead && !w[0].q && /^([A-Za-z_]\w*)=/.exec(w.map(p => p.q ? '\0'.repeat(p.s.length) : p.s).join(''));
      if (a) { assign[a[1]] = this.expand(w, true).join('').slice(a[0].length); continue; }
      lead = false;
      args.push(...this.expand(w));
    }
    const fail = (e, code = 1) => ({ out: '', err: e + '\n', all: e + '\n', code });
    for (const r of redir) if (r.op === '<') { const t = s.host.fs.read(s.host.fs.abs(r.file, s.cwd)); if (t === undefined) return fail(`-bash: ${r.file}: No such file or directory`); stdin = t; }
    for (const r of redir) if (r.file && r.op !== '<') {
      const e = this.canWrite(s.host.fs.abs(r.file, s.cwd));
      if (e) return fail(`-bash: ${r.file}: ${e}`);
      if (!r.op.includes('>>')) { const e2 = s.host.fs.write(s.host.fs.abs(r.file, s.cwd), '', { owner: s.user }); if (e2 && !/space/.test(e2)) return fail(`-bash: ${r.file}: ${e2}`); }
    }
    if (!args.length) { Object.assign(s.env, assign); return { out: '', err: '', all: '', code: 0 }; }
    if (s.alias?.[args[0]]) args = [...s.alias[args[0]].split(/\s+/), ...args.slice(1)];
    const saved = { ...s.env }; Object.assign(s.env, assign);
    let r = this.call(args, stdin, piped);
    if (Object.keys(assign).length) s.env = saved;
    let out = r.out ?? '', err = r.err ?? '';
    if (out && !out.endsWith('\n') && !r.raw) out += '\n';
    if (err && !err.endsWith('\n')) err += '\n';
    let all = null;
    for (const x of redir) {
      if (x.op === '2>&1') { out = err + out; err = ''; continue; }
      if (x.op === '>&2' || x.op === '1>&2') { err += out; out = ''; continue; }
      if (x.op === '<') continue;
      const p = s.host.fs.abs(x.file, s.cwd), data = x.op.startsWith('2') ? err : x.op.startsWith('&') ? err + out : out;
      const e = s.host.fs.write(p, data, { append: true, owner: s.user });
      if (x.op.startsWith('2')) err = ''; else if (x.op.startsWith('&')) out = err = ''; else {
        out = '';
        if (redir.some(y => y.op === '2>&1') && redir.findIndex(y => y.op === '2>&1') > redir.indexOf(x)) { s.host.fs.write(p, err, { append: true }); err = ''; }
      }
      if (e) { err += `-bash: echo: write error: ${e}\n`; r.code = 1; }
    }
    return { out, err, all: all ?? err + out, code: r.code ?? (err && !r.out ? 1 : 0) };
  }
  call(args, stdin = '', piped = false) {
    let name = args[0];
    const s = this.s, f = s.host.fs;
    if (name.includes('/')) {
      const p = f.abs(name, s.cwd), n = f.get(p);
      if (!n) return { err: `-bash: ${name}: No such file or directory`, code: 127 };
      if (n.t === 'd') return { err: `-bash: ${name}: Is a directory`, code: 126 };
      if (!this.can(n, 1)) return { err: `-bash: ${name}: Permission denied`, code: 126 };
      if (/^(\/usr)?\/s?bin\//.test(p) && ALL[f.split(p)[1]]) name = f.split(p)[1];
      else return this.script(p, args.slice(1), stdin);
    }
    const c = s.host.cmds?.[name] ?? ALL[name];   // a ticket can add a program that only one server has
    if (!c) {
      if (/^(python3?|perl|ruby|node|npm|go|java|gcc|make)$/.test(name)) return { err: `${name}: this game does not simulate ${name}. Use shell tools instead.`, code: 127 };
      return { err: `${name}: command not found`, code: 127 };
    }
    const ctx = { sh: this, w: this.w, h: s.host, s, fs: f, args: args.slice(1), stdin, piped, name, root: s.user === 'root', path: p => f.abs(p, s.cwd) };
    const r = c(ctx);
    return typeof r === 'string' ? { out: r, code: 0 } : r ?? { out: '', code: 0 };
  }
  script(p, args = [], stdin = '') {
    if ((this.depth ?? 0) > 8) return { err: 'bash: too many nested scripts', code: 1 };
    const t = this.s.host.fs.read(p);
    this.depth = (this.depth ?? 0) + 1;
    const old = this.s.pos, oldTrap = this.s.trap; this.s.pos = [p, ...args]; this.s.trap = undefined;
    const lines = t.replace(/^#!.*\n/, '').replace(/\\\n/g, '');   // a backslash at the end of a line joins it with the next
    const strict = /^\s*set -\w*e/m.test(lines);
    let R = { out: '', err: '', all: '', code: 0 };
    this.s.code = 0;   // a new bash starts with $? = 0
    if (strict) for (const l of joinBlocks(lines)) { if (!l.replace(/#.*$/gm, '').trim()) continue; const r = this.exec(l, stdin); R.out += r.out; R.err += r.err; R.all += r.all; R.code = r.code; if (r.code || this.abort) break; }
    else R = this.exec(lines, stdin);
    this.abort = false;
    // trap '...' EXIT runs when the script ends, however it ends, and keeps the script's exit code.
    if (this.s.trap) { const t2 = this.s.trap; this.s.trap = undefined; const r = this.exec(t2); R.out += r.out; R.err += r.err; R.all += r.all; this.abort = false; }
    this.s.pos = old; this.s.trap = oldTrap; this.s.code = R.code; this.depth--;
    return { ...R };
  }
  asUser(user, fn) { const s = this.s, old = { user: s.user, env: s.env }; s.user = user; s.env = { ...s.env, USER: user, HOME: user === 'root' ? '/root' : '/home/' + user }; const depth = this.stack.length; try { return fn(); } finally { if (this.stack.length >= depth && this.stack[depth - 1] === s) Object.assign(s, old); } }
  groups(user = this.s.user, h = this.s.host) { return h.users[user] ?? [user]; }
  can(n, bit, user = this.s.user, h = this.s.host) {
    if (user === 'root') return bit !== 1 || n.t === 'd' || /[1357]/.test(n.m.slice(-3));
    if (n.acl?.[user] !== undefined) return !!(n.acl[user] & bit);
    const m = n.m.slice(-3), g = this.groups(user, h);
    const d = n.o === user ? m[0] : g.includes(n.g ?? n.o) ? m[1] : m[2];
    return !!(+d & bit);
  }
  walk(p) {   // can the current user pass through every parent directory?
    const parts = p.split('/').filter(Boolean); let cur = '';
    for (const x of parts.slice(0, -1)) { cur += '/' + x; const n = this.s.host.fs.get(cur); if (n?.t === 'd' && !this.can(n, 1)) return false; }
    return true;
  }
  canRead(p) { const f = this.s.host.fs, n = f.get(p); if (!this.walk(p)) return 'Permission denied'; if (!n) return 'No such file or directory'; return this.can(n, 4) ? '' : 'Permission denied'; }
  canWrite(p) {
    const f = this.s.host.fs, rp = f.real(p), n = f.raw(rp), par = f.raw(f.split(rp)[0]);
    if (!this.walk(rp)) return 'Permission denied';
    if (n) return n.t === 'd' ? 'Is a directory' : this.can(n, 2) ? '' : 'Permission denied';
    if (!par) return 'No such file or directory';
    return this.can(par, 2) ? '' : 'Permission denied';
  }
  subst(s) {
    let out = '', i = 0;
    while (i < s.length) {
      if (s[i] === '\\' && s[i + 1] === '$') { out += '$'; i += 2; continue; }
      if (s[i] !== '$') { out += s[i++]; continue; }
      if (s[i + 1] === '(' && s[i + 2] !== '(') { const k = close(s, i + 1); const r = this.exec(s.slice(i + 2, k)); out += r.out.replace(/\n+$/, ''); i = k + 1; continue; }
      if (s[i + 1] === '(') { const k = close(s, i + 1), e = this.subst(s.slice(i + 3, k - 1)).replace(/[A-Za-z_]\w*/g, v => this.v(v) || 0); out += arith(e); i = k + 1; continue; }
      const m = /^\$(?:(\w+|[?#@*$])|\{(\w+)(?::-([^}]*))?\})/.exec(s.slice(i));
      if (!m) { out += '$'; i++; continue; }
      out += this.v(m[1] ?? m[2]) || m[3] || ''; i += m[0].length;
    }
    return out;
  }
  v(k) { const p = this.s.pos ?? ['bash']; return k === '?' ? String(this.s.code) : k === '#' ? String(p.length - 1) : k === '@' || k === '*' ? p.slice(1).join(' ') : k === '$' ? '4242' : /^\d+$/.test(k) ? p[k] ?? '' : k === 'HOSTNAME' ? this.s.host.name : k === 'PWD' ? this.s.cwd : this.s.env[k] ?? ''; }
  expand(parts, noSplit) {
    // Builds words from quoted and unquoted pieces, splitting only unquoted expansions.
    let words = [{ s: '', g: false, has: false }];
    const joined = []; for (const p of parts) { const l = joined.at(-1); if (l && !l.q && !p.q) l.s += p.s; else joined.push({ ...p }); }
    joined.forEach((p, i) => {
      let t = p.q === 1 ? p.s : this.subst(p.s);
      const cur = words.at(-1);
      if (p.q) { cur.s += t.replace(/[*?[\\]/g, '\\$&'); cur.has = true; return; }
      if (i === 0 && /^~(\/|$)/.test(t)) t = this.s.home + t.slice(1);
      if (noSplit) { cur.s += t; cur.has = true; return; }
      const alts = /\{[^{}\s]*(,|\.\.)[^{}\s]*\}/.test(p.s) && joined.length === 1 ? brace(t) : null;
      if (alts) { words.pop(); for (const a of alts) words.push({ s: a, g: /[*?[]/.test(a), has: true }); return; }
      const dyn = p.s.includes('$'), bits = dyn ? t.split(/\s+/) : [t];
      bits.forEach((b, k) => { if (k) words.push({ s: '', g: false, has: false }); const c = words.at(-1); c.s += b; if (/[*?[]/.test(b)) c.g = true; if (b || !dyn) c.has = true; });
    });
    const un = x => x.replace(/\\([*?[\\])/g, '$1');
    return words.filter(x => x.has).flatMap(x => { if (!x.g || noSplit) return un(x.s); const m = this.glob(x.s); return m.length ? m : un(x.s); });
  }
  glob(pat) {
    const f = this.s.host.fs, abs = pat.startsWith('/'), segs = pat.split('/').filter(Boolean);
    let cur = [''];
    for (const seg of segs) {
      const rx = globRe(seg), next = [];
      for (const c of cur) {
        const base = abs ? c || '/' : f.abs(c || '.', this.s.cwd), n = f.get(base);
        if (n?.t !== 'd') continue;
        for (const k of Object.keys(n.c).sort()) if (rx.test(k) && (k[0] !== '.' || seg[0] === '.')) next.push(abs ? c + '/' + k : c ? c + '/' + k : k);
      }
      cur = next;
    }
    return cur;
  }
  // Saves a file from the editor. Returns an error string, or '' when saved.
  save(edit, text) {
    if (edit.ro) return edit.ro;
    if (edit.kube) { try { this.w.k8s.fromYaml(yaml.parse(text)); return ''; } catch (e) { return e.message.replace('\u0001', edit.path); } }
    return this.w.hosts[edit.host].fs.write(edit.path, text, { owner: edit.user }) ?? '';
  }
  complete(line) {
    const word = /(\S*)$/.exec(line)[1], first = !/\S\s/.test(line.trimStart().replace(/^sudo\s+/, ''));
    let opts = [];
    const f = this.s.host.fs;
    if (this.mode) return { word, opts: [] };
    if (first && !word.includes('/')) opts = commandNames().filter(c => c.startsWith(word));
    else if (/^(\S+\s+)*ssh\s+\S*$/.test(line)) opts = [...Object.keys(this.w.hosts).filter(h => h !== 'desk07'), 'sw01'].filter(c => c.startsWith(word));
    else if (/systemctl\s+\S+\s+\S*$|journalctl.*-u\s*\S*$|service\s+\S*$/.test(line)) opts = Object.keys(this.s.host.units).filter(c => c.startsWith(word));
    if (!opts.length) {
      const i = word.lastIndexOf('/'), d = word.slice(0, i + 1), base = word.slice(i + 1), full = d.startsWith('~') ? this.s.home + d.slice(1) : f.abs(d || '.', this.s.cwd);
      const n = f.get(full);
      if (n?.t === 'd' && this.can(n, 4)) opts = Object.keys(n.c).filter(k => k.startsWith(base) && (base[0] === '.' || k[0] !== '.')).map(k => d + k + (f.get(full + '/' + k)?.t === 'd' ? '/' : ''));
    }
    let pre = opts[0] ?? '';
    for (const o of opts) while (!o.startsWith(pre)) pre = pre.slice(0, -1);
    return { word, opts: opts.sort(), pre: opts.length === 1 && !pre.endsWith('/') ? pre + ' ' : pre };
  }
}
export const globRe = g => new RegExp('^' + g.replace(/[.+^$()|{}]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/\[!/g, '[^') + '$');
const brace = t => {
  const m = /^(.*?)\{([^{}]*)\}(.*)$/.exec(t); if (!m) return [t];
  const r = /^(\d+)\.\.(\d+)$/.exec(m[2]);
  const xs = r ? Array.from({ length: Math.min(Math.abs(r[2] - r[1]) + 1, 200) }, (_, i) => String(+r[1] + i * Math.sign(r[2] - r[1])).padStart(r[1][0] === '0' ? r[1].length : 0, '0')) : m[2].includes(',') ? m[2].split(',') : null;
  return xs ? xs.flatMap(x => brace(m[3]).map(e => m[1] + x + e)) : [t];
};
const joinBlocks = t => { const out = []; let cur = ''; for (const l of t.split('\n')) { cur += (cur ? '\n' : '') + l; let ok = true; try { const w = lex(cur + '\n').map(x => x.w?.map(p => p.s).join('')); ok = w.filter(x => x === 'do' || x === 'then').length <= w.filter(x => x === 'done' || x === 'fi').length; } catch { ok = false; } if (ok) { out.push(cur); cur = ''; } } if (cur) out.push(cur); return out; };
export function arith(e) {
  const t = e.match(/\d+|[-+*/%()]/g) ?? []; let i = 0;
  const atom = () => { if (t[i] === '(') { i++; const v = sum(); i++; return v; } if (t[i] === '-') { i++; return -atom(); } return +t[i++] || 0; };
  const prod = () => { let v = atom(); while (/^[*/%]$/.test(t[i] ?? '')) { const o = t[i++], b = atom(); v = o === '*' ? v * b : o === '/' ? Math.trunc(v / b) : v % b; } return v; };
  const sum = () => { let v = prod(); while (/^[-+]$/.test(t[i] ?? '')) v = t[i++] === '+' ? v + prod() : v - prod(); return v; };
  return sum();
}
