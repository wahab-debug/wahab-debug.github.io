// Git: real commits, branches, three-way merges, and a remote that starts a deploy pipeline.
import { opt } from './commands.js';
import { file, dir } from './fs.js';

const err = (e, code = 1) => ({ err: e, code });
const L = t => { const a = (t ?? '').split('\n'); if (a.at(-1) === '') a.pop(); return a; };
let seq = 0;
const hash = s => { let a = 0x811c9dc5, b = 0x1234567; for (const c of s + seq++) { a = Math.imul(a ^ c.charCodeAt(0), 16777619) >>> 0; b = Math.imul(b + c.charCodeAt(0), 2654435761) >>> 0; } return (a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')).repeat(3).slice(0, 40); };

function lcs(a, b) {
  const t = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < a.length && j < b.length) if (a[i] === b[j]) out.push([i++, j++]); else if (t[i + 1][j] >= t[i][j + 1]) i++; else j++;
  return out;
}
export function diffText(a, b, name) {
  if (a === b) return '';
  const A = L(a), B = L(b), m = lcs(A, B), rows = []; let i = 0, j = 0;
  for (const [x, y] of [...m, [A.length, B.length]]) { while (i < x) rows.push('-' + A[i++]); while (j < y) rows.push('+' + B[j++]); if (i < A.length) rows.push(' ' + A[i]); i++; j++; }
  const keep = rows.map((r, k) => rows.slice(Math.max(0, k - 2), k + 3).some(x => x[0] !== ' ')); let out = '', gap = true;
  rows.forEach((r, k) => { if (keep[k]) { if (gap) out += '@@ ... @@\n'; gap = false; out += r + '\n'; } else gap = true; });
  return `diff --git a/${name} b/${name}\n${a === undefined ? 'new file\n' : b === undefined ? 'deleted file\n' : ''}--- ${a === undefined ? '/dev/null' : 'a/' + name}\n+++ ${b === undefined ? '/dev/null' : 'b/' + name}\n${out}`;
}
export function merge3(base, ours, theirs, label = 'theirs') {
  if (ours === theirs || base === theirs) return { text: ours }; if (base === ours) return { text: theirs };
  if (base === undefined || ours === undefined || theirs === undefined) return { text: ours ?? theirs, conflict: true };
  const O = L(base), A = L(ours), B = L(theirs), ma = new Map(lcs(O, A)), mb = new Map(lcs(O, B)); const out = []; let conflict = false, i = 0, a = 0, b = 0;
  while (i < O.length || a < A.length || b < B.length) {
    if (i < O.length && ma.get(i) === a && mb.get(i) === b) { out.push(O[i]); i++; a++; b++; continue; }
    let k = i; while (k < O.length && !(ma.has(k) && mb.has(k))) k++;
    const ea = k < O.length ? ma.get(k) : A.length, eb = k < O.length ? mb.get(k) : B.length, sO = O.slice(i, k).join('\n'), sA = A.slice(a, ea), sB = B.slice(b, eb);
    if (sA.join('\n') === sB.join('\n') || sB.join('\n') === sO) out.push(...sA); else if (sA.join('\n') === sO) out.push(...sB);
    else { conflict = true; out.push('<<<<<<< HEAD', ...sA, '=======', ...sB, '>>>>>>> ' + label); }
    i = k; a = ea; b = eb;
  }
  return { text: out.join('\n') + '\n', conflict };
}

export class Repo {
  constructor(w, host, path, files, author = 'Mira Novak') {
    Object.assign(this, { w, host, dir: path, commits: {}, branches: {}, head: 'main', index: { ...files }, remote: {}, tracking: {}, tags: {}, protect: true });
    host.fs.put(path, dir({}, { o: 'ops' })); host.fs.put(path + '/.git', dir({ config: file('[remote "origin"]\n\turl = git@git.northbeam.test:platform/shop-config.git\n') }, { o: 'ops' }));
    this.write(files); this.commit('Initial import', author, w.time - 86400 * 9);
  }
  get tip() { return this.detached ?? this.branches[this.head]; }
  set tip(id) { if (this.detached) this.detached = id; else this.branches[this.head] = id; }
  tree(id = this.tip) { return this.commits[id]?.files ?? {}; }
  work() { const f = this.host.fs, o = {}; for (const [p, n] of f.tree(this.dir)) if (n.t === 'f' && !p.startsWith(this.dir + '/.git/')) o[p.slice(this.dir.length + 1)] = n.data; return o; }
  write(files, old = {}) { const f = this.host.fs; for (const k of Object.keys(old)) if (!(k in files) && f.raw(this.dir + '/' + k)) f.remove(this.dir + '/' + k); for (const [k, v] of Object.entries(files)) { const p = this.dir + '/' + k, n = f.raw(p); if (n) n.data = v; else { const parts = k.split('/').slice(0, -1); let d = this.dir; for (const x of parts) { d += '/' + x; if (!f.raw(d)) f.put(d, dir({}, { o: 'ops' })); } f.put(p, file(v, { o: 'ops' })); } } }
  commit(msg, author = 'ops', t = this.w.time, parents = this.tip ? [this.tip] : []) { const id = hash(msg + t); this.commits[id] = { id, msg, author, t, parents, files: { ...this.index } }; this.tip = id; return id; }
  edit(changes, msg, author, t) { const old = this.index; this.index = { ...this.index, ...changes }; this.write(this.index, old); return this.commit(msg, author, t); }
  publish() { this.remote = { ...this.branches }; for (const [k, v] of Object.entries(this.branches)) this.tracking['origin/' + k] = v; }
  anc(id, seen = new Set()) { const q = [id]; while (q.length) { const x = q.pop(); if (!x || seen.has(x)) continue; seen.add(x); q.push(...this.commits[x].parents); } return seen; }
  log(id = this.tip) { return [...this.anc(id)].map(x => this.commits[x]).sort((a, b) => b.t - a.t || (this.anc(b.id).has(a.id) ? 1 : -1)); }
  base(a, b) { const s = this.anc(a); return this.log(b).find(c => s.has(c.id))?.id; }
  rev(r) {
    const m = /^(.*?)((?:[~^]\d*)*)$/.exec(r); let id = m[1] === 'HEAD' || m[1] === '@' ? this.tip : this.branches[m[1]] ?? this.tracking[m[1]] ?? this.tags[m[1]] ?? (m[1].length >= 4 ? Object.keys(this.commits).find(k => k.startsWith(m[1])) : undefined);
    for (const [, k, n] of m[2].matchAll(/([~^])(\d*)/g)) if (k === '~') for (let i = 0; i < (n === '' ? 1 : +n); i++) id = this.commits[id]?.parents[0]; else id = this.commits[id]?.parents[(n || 1) - 1];
    return id;
  }
  checkout(id) { const files = this.tree(id); this.write(files, this.index); this.index = { ...files }; }
}
const dirty = r => { const w = r.work(), h = r.tree(); return { staged: diffKeys(h, r.index), changed: diffKeys(r.index, w).filter(([k]) => k in r.index), untracked: Object.keys(w).filter(k => !(k in r.index)) }; };
const diffKeys = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().filter(k => a[k] !== b[k]).map(k => [k, !(k in a) ? 'new file' : !(k in b) ? 'deleted' : 'modified']);
const when = (r, t) => r.w.stamp(t);
const deco = (r, id) => { const n = [...(r.tip === id ? [r.detached ? 'HEAD' : 'HEAD -> ' + r.head] : []), ...Object.entries(r.branches).filter(([k, v]) => v === id && !(k === r.head && !r.detached)).map(x => x[0]), ...Object.entries(r.tracking).filter(x => x[1] === id).map(x => x[0]), ...Object.entries(r.tags).filter(x => x[1] === id).map(x => 'tag: ' + x[0])]; return n.length ? ` (${n.join(', ')})` : ''; };
const showC = (r, c) => Object.entries({ ...r.tree(c.parents[0]), ...c.files }).map(([k]) => diffText(r.tree(c.parents[0])[k], c.files[k], k)).join('');

function apply(r, base, ours, theirs, label) {
  const files = { ...ours }, conf = [];
  for (const k of new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)])) { const m = merge3(base[k], ours[k], theirs[k], label); if (m.text === undefined) delete files[k]; else files[k] = m.text; if (m.conflict) conf.push(k); }
  r.write(files, r.index);
  if (conf.length) { for (const k of Object.keys(files)) if (!conf.includes(k)) r.index[k] = files[k]; r.conflicts = conf; } else r.index = files;
  return conf;
}

function git(c) {
  let a = [...c.args]; let cwd = c.s.cwd; if (a[0] === '-C') { cwd = c.path(a[1]); a = a.slice(2); } while (a[0] === '-c') a = a.slice(2);
  const v = a.shift(), r = c.w.git;
  if (v === '--version') return 'git version 2.43.0'; if (v === 'config') return '';
  if (v === 'clone') return r ? err(`fatal: this repository is already cloned at ${r.dir.replace('/home/ops', '~')}`, 128) : err('fatal: repository not found', 128);
  if (!r || c.h !== r.host || !(cwd + '/').startsWith(r.dir + '/')) return err(`fatal: not a git repository (or any of the parent directories): .git${r && c.h === r.host ? `\nThe repository is in ${r.dir.replace('/home/ops', '~')}` : ''}`, 128);
  const rel = p => { const x = c.fs.abs(p, cwd); return x === r.dir ? '' : x.slice(r.dir.length + 1); };
  const match = (p, keys) => { const q = rel(p); return keys.filter(k => q === '' || k === q || k.startsWith(q + '/')); };
  const D = dirty(r), isDirty = D.staged.length || D.changed.length, nm = id => id.slice(0, 7);
  const guard = () => isDirty ? err('error: Your local changes to the following files would be overwritten:\n\t' + [...D.staged, ...D.changed].map(x => x[0]).join('\n\t') + '\nPlease commit your changes or stash them before you switch branches.\nAborting') : null;
  const o = opt(a, 'm n b B message author');
  switch (v) {
    case undefined: return 'usage: git <command>. Common ones: status, log, diff, show, add, commit, revert, reset, restore, switch, merge, push, pull';
    case 'status': {
      const up = r.tracking['origin/' + r.head]; const ah = up && !r.detached ? r.log().filter(x => !r.anc(up).has(x.id)).length : 0, be = up && !r.detached ? r.log(up).filter(x => !r.anc(r.tip).has(x.id)).length : 0;
      if (o.s || o.short) return [...D.staged.map(([k, t]) => `${t[0].toUpperCase()}  ${k}`), ...D.changed.map(([k, t]) => ` ${t[0].toUpperCase()} ${k}`), ...D.untracked.map(k => '?? ' + k)].join('\n');
      return `${r.detached ? 'HEAD detached at ' + nm(r.detached) : 'On branch ' + r.head}\n${up && !r.detached ? ah && be ? `Your branch and 'origin/${r.head}' have diverged,\nand have ${ah} and ${be} different commits each, respectively.\n` : ah ? `Your branch is ahead of 'origin/${r.head}' by ${ah} commit${ah > 1 ? 's' : ''}.\n  (use "git push" to publish your local commits)\n` : be ? `Your branch is behind 'origin/${r.head}' by ${be} commit${be > 1 ? 's' : ''}, and can be fast-forwarded.\n` : `Your branch is up to date with 'origin/${r.head}'.\n` : ''}${r.op ? `\nYou are currently ${r.op.kind}ing.\n  (fix conflicts, then git add and "git ${r.op.kind === 'merg' ? 'commit' : r.op.kind + ' --continue'}")\n` : ''}${D.staged.length ? '\nChanges to be committed:\n' + D.staged.map(([k, t]) => `\t${t}:   ${k}`).join('\n') + '\n' : ''}${D.changed.length ? '\nChanges not staged for commit:\n' + D.changed.map(([k, t]) => `\t${r.conflicts?.includes(k) ? 'both modified' : t}:   ${k}`).join('\n') + '\n' : ''}${D.untracked.length ? '\nUntracked files:\n' + D.untracked.map(k => '\t' + k).join('\n') + '\n' : ''}${!isDirty && !D.untracked.length ? '\nnothing to commit, working tree clean' : ''}`;
    }
    case 'log': {
      let refs = o._.filter(x => r.rev(x.split('..')[0] || 'HEAD')), paths = o._.filter(x => !refs.includes(x)).map(rel); let ids = r.tip;
      let list = refs[0]?.includes('..') ? (() => { const [x, y] = refs[0].split('..'); const s = r.anc(r.rev(x || 'HEAD')); return r.log(r.rev(y || 'HEAD')).filter(k => !s.has(k.id)); })() : o.all ? [...new Set([...Object.values(r.branches), ...Object.values(r.tracking)].flatMap(x => r.log(x)))].sort((x, y) => y.t - x.t) : r.log(refs[0] ? r.rev(refs[0]) : ids);
      if (paths.length) list = list.filter(k => paths.some(p => k.files[p] !== r.tree(k.parents[0])[p])); if (o.n) list = list.slice(0, +o.n);
      return list.map(k => o.oneline ? `${nm(k.id)}${deco(r, k.id)} ${k.msg.split('\n')[0]}` + (o.p ? '\n' + showC(r, k) : '') : `commit ${k.id}${deco(r, k.id)}\nAuthor: ${k.author}\nDate:   ${when(r, k.t)}\n\n${k.msg.split('\n').map(x => '    ' + x).join('\n')}\n${o.p ? '\n' + showC(r, k) : o.stat ? '\n' + diffKeys(r.tree(k.parents[0]), k.files).map(([f]) => ' ' + f + ' | changed').join('\n') + '\n' : ''}`).join('\n');
    }
    case 'show': { const t = o._[0] ?? 'HEAD'; if (t.includes(':')) { const [x, f] = t.split(':'), z = r.tree(r.rev(x || 'HEAD'))[f]; return z === undefined ? err(`fatal: path '${f}' does not exist in '${x}'`, 128) : z; } const id = r.rev(t); if (!id) return err(`fatal: ambiguous argument '${t}': unknown revision`, 128); const k = r.commits[id]; return `commit ${id}${deco(r, id)}\nAuthor: ${k.author}\nDate:   ${when(r, k.t)}\n\n    ${k.msg}\n\n${showC(r, k)}`; }
    case 'diff': { let x = r.index, y = r.work(), p = [...o._]; for (const k of Object.keys(y)) if (!(k in x)) delete y[k]; if (o.staged || o.cached) { x = r.tree(); y = r.index; } if (p[0]?.includes('..')) { const [s, t] = p.shift().split(/\.{2,3}/); x = r.tree(r.rev(s || 'HEAD')); y = r.tree(r.rev(t || 'HEAD')); } else if (p[0] && r.rev(p[0])) { x = r.tree(r.rev(p.shift())); if (p[0] && r.rev(p[0])) y = r.tree(r.rev(p.shift())); } return diffKeys(x, y).filter(([k]) => !p.length || p.some(q => match(q, [k]).length)).map(([k]) => o['name-only'] ? k + '\n' : diffText(x[k], y[k], k)).join(''); }
    case 'blame': { const f = rel(o._[0] ?? ''), cur = r.tree()[f]; if (cur === undefined) return err(`fatal: no such path '${f}' in HEAD`, 128); return L(cur).map((l, i) => { let k = r.commits[r.tip]; while (k.parents[0] && L(r.tree(k.parents[0])[f]).includes(l)) k = r.commits[k.parents[0]]; return `${nm(k.id)} (${k.author.padEnd(12)} ${when(r, k.t).slice(0, 6)} ${i + 1}) ${l}`; }).join('\n'); }
    case 'add': case 'stage': { const w = r.work(), all = o.A || o.all || o.u; const paths = all ? [r.dir] : o._; if (!paths.length) return err("Nothing specified, nothing added."); for (const p of paths) { const ks = match(p, [...new Set([...Object.keys(w), ...Object.keys(r.index)])]); if (!ks.length) return err(`fatal: pathspec '${p}' did not match any files`, 128); for (const k of ks) { if (k in w) r.index[k] = w[k]; else delete r.index[k]; r.conflicts = r.conflicts?.filter(x => x !== k); } } return ''; }
    case 'mv': { const [x, y] = o._; if (!x || !y) return err('usage: git mv <source> <destination>', 128); const sp = rel(x); let dp = rel(y); if (!(sp in r.index)) return err(`fatal: not under version control, source=${sp}`, 128); if (c.fs.get(c.fs.abs(y, cwd))?.t === 'd' || y.endsWith('/')) dp = (dp ? dp + '/' : '') + sp.split('/').pop(); const t = c.fs.read(r.dir + '/' + sp); r.write({ [dp]: t }); c.fs.remove(r.dir + '/' + sp); r.index[dp] = t; delete r.index[sp]; return ''; }
    case 'rm': { for (const p of o._) for (const k of match(p, Object.keys(r.index))) { delete r.index[k]; if (!o.cached && c.fs.raw(r.dir + '/' + k)) c.fs.remove(r.dir + '/' + k); } return ''; }
    case 'commit': {
      if (o.a) { const w = r.work(); for (const k of Object.keys(r.index)) if (k in w) r.index[k] = w[k]; else delete r.index[k]; if (r.conflicts) r.conflicts = []; }
      if (r.conflicts?.length) return err(`error: Committing is not possible because you have unmerged files: ${r.conflicts.join(', ')}`, 128);
      const same = !diffKeys(r.tree(), r.index).length; if (same && !o.amend && !r.op && !o['allow-empty']) return err(`On branch ${r.head}\n${D.changed.length || D.untracked.length ? 'no changes added to commit (use "git add" and/or "git commit -a")' : 'nothing to commit, working tree clean'}`);
      let m = [].concat(o.m ?? o.message ?? []).join('\n\n'); if (o.amend) { const k = r.commits[r.tip]; r.tip = k.parents[0]; m ||= k.msg; const id = r.commit(m, 'You', c.w.time, k.parents); return `[${r.head} ${nm(id)}] ${m}`; }
      if (!m && r.op) m = r.op.msg; if (!m) return err('Aborting commit due to empty commit message. Use: git commit -m "message"');
      const id = r.commit(m, 'You', c.w.time, r.op?.parents ?? [r.tip]); const n = diffKeys(r.tree(r.commits[id].parents[0]), r.index).length; delete r.op; return `[${r.detached ? 'detached HEAD' : r.head} ${nm(id)}] ${m.split('\n')[0]}\n ${n} file${n === 1 ? '' : 's'} changed`;
    }
    case 'revert': case 'cherry-pick': {
      if (o.abort) { if (!r.op) return err(`error: no ${v} in progress`, 128); r.checkout(r.tip); delete r.op; r.conflicts = []; return ''; }
      if (o.continue) return git({ ...c, args: ['commit', '-m', r.op?.msg ?? v] });
      const g = guard(); if (g) return g; let out = '', ids = o._.flatMap(x => { if (x.includes('..')) { const [s, t] = x.split('..'), A = r.anc(r.rev(s)); const l = r.log(r.rev(t || 'HEAD')).filter(k => !A.has(k.id)).map(k => k.id); return v === 'revert' ? l : l.reverse(); } return [r.rev(x)]; });
      if (!ids.length || ids.some(x => !x)) return err(`fatal: bad revision '${o._[0] ?? ''}'`, 128);
      for (const id of ids) { const k = r.commits[id], p = r.tree(k.parents[0]), [b, t] = v === 'revert' ? [k.files, p] : [p, k.files], msg = v === 'revert' ? `Revert "${k.msg}"` : k.msg; const cf = apply(r, b, r.tree(), t, nm(id)); if (cf.length) { r.op = { kind: v, msg, parents: [r.tip] }; return err(`Auto-merging ${cf.join(', ')}\nCONFLICT (content): Merge conflict in ${cf.join(', ')}\nerror: could not ${v} ${nm(id)}... ${k.msg}\nhint: Edit the file, then run "git add <file>" and "git ${v} --continue".`); } if (o.n || o['no-commit']) continue; const n = r.commit(msg, 'You'); out += `[${r.head} ${nm(n)}] ${msg}\n 1 file changed\n`; }
      return out;
    }
    case 'reset': { const m = o.hard ? 'hard' : o.soft ? 'soft' : 'mixed'; const id = o._[0] && r.rev(o._[0]); if (o._[0] && !id || o._.length > 1) { for (const p of o._.filter(x => x !== 'HEAD')) for (const k of match(p, [...Object.keys(r.index), ...Object.keys(r.tree())])) if (k in r.tree()) r.index[k] = r.tree()[k]; else delete r.index[k]; return ''; } const t = id ?? r.tip; r.tip = t; if (m === 'hard') { r.checkout(t); delete r.op; r.conflicts = []; return `HEAD is now at ${nm(t)} ${r.commits[t].msg}`; } if (m === 'mixed') r.index = { ...r.tree(t) }; return ''; }
    case 'restore': case 'checkout': case 'switch': {
      if (v === 'restore' || (v === 'checkout' && (a.includes('--') || (o._.length && !r.rev(o._[0]) && !o.b) || (o._.length > 1 && r.rev(o._[0]))))) { let src = r.index, ps = o._; const s = a.find(x => x.startsWith('--source='))?.slice(9) ?? (a.includes('-s') ? a[a.indexOf('-s') + 1] : undefined) ?? (v === 'checkout' && r.rev(ps[0]) ? ps[0] : undefined); if (s) { const id = r.rev(s); if (!id) return err(`fatal: could not resolve ${s}`, 128); src = r.tree(id); ps = ps.filter(x => x !== s); } if (o.staged) { for (const p of ps) for (const k of match(p, [...Object.keys(r.index), ...Object.keys(r.tree())])) if (k in r.tree()) r.index[k] = r.tree()[k]; else delete r.index[k]; return ''; } for (const p of ps) { const ks = match(p, Object.keys(src)); if (!ks.length) return err(`error: pathspec '${p}' did not match any file(s) known to git`); for (const k of ks) { r.write({ [k]: src[k] }); if (s && v === 'checkout') r.index[k] = src[k]; } } return ''; }
      const nb = o.b ?? o.B ?? (o.c ? o._.shift() : undefined); if (nb) { if (r.branches[nb]) return err(`fatal: a branch named '${nb}' already exists`, 128); const id = r.rev(o._[0] ?? 'HEAD'); if (id !== r.tip) { const g = guard(); if (g) return g; r.checkout(id); } delete r.detached; r.branches[nb] = id; r.head = nb; return `Switched to a new branch '${nb}'`; }
      const g = guard(); if (g) return g; const t = o._[0]; if (!t) return err('fatal: missing branch or commit argument', 128); if (r.branches[t] || r.tracking['origin/' + t]) { r.branches[t] ??= r.tracking['origin/' + t]; const old = r.index; delete r.detached; r.head = t; r.write(r.tree(), old); r.index = { ...r.tree() }; return `Switched to branch '${t}'`; } const id = r.rev(t); if (!id) return err(`error: pathspec '${t}' did not match any file(s) known to git`); r.checkout(id); r.detached = id; return `HEAD is now at ${nm(id)} ${r.commits[id].msg}`;
    }
    case 'branch': { if (o.d || o.D) { const b = o._[0]; if (b === r.head) return err(`error: Cannot delete branch '${b}' checked out`); delete r.branches[b]; return `Deleted branch ${b}.`; } if (o._[0]) { r.branches[o._[0]] = r.rev(o._[1] ?? 'HEAD'); return ''; } return [...Object.keys(r.branches).sort().map(b => (b === r.head && !r.detached ? '* ' : '  ') + b), ...(o.a || o.r ? Object.keys(r.tracking).map(b => '  remotes/' + b) : [])].join('\n'); }
    case 'merge': { if (o.abort) { r.checkout(r.tip); delete r.op; r.conflicts = []; return ''; } const g = guard(); if (g) return g; const t = r.rev(o._[0] ?? ''); if (!t) return err(`merge: ${o._[0] ?? ''} - not something we can merge`); if (r.anc(r.tip).has(t)) return 'Already up to date.'; if (r.anc(t).has(r.tip) && !o['no-ff']) { const old = r.tip; r.checkout(t); r.tip = t; return `Updating ${nm(old)}..${nm(t)}\nFast-forward`; } const b = r.base(r.tip, t), msg = `Merge branch '${o._[0]}'`, cf = apply(r, r.tree(b), r.tree(), r.tree(t), o._[0]); if (cf.length) { r.op = { kind: 'merg', msg, parents: [r.tip, t] }; return err(`CONFLICT (content): Merge conflict in ${cf.join(', ')}\nAutomatic merge failed; fix conflicts and then commit the result.`); } r.commit(msg, 'You', c.w.time, [r.tip, t]); return "Merge made by the 'ort' strategy."; }
    case 'fetch': for (const [k, x] of Object.entries(r.remote)) r.tracking['origin/' + k] = x; return '';
    case 'pull': { git({ ...c, args: ['fetch'] }); return git({ ...c, args: ['merge', 'origin/' + r.head] }); }
    case 'push': {
      const force = o.f || o.force || a.some(x => x.startsWith('--force')), ref = o._[1] ?? r.head; const [src, dst] = ref.includes(':') ? ref.split(':') : [ref, ref === 'HEAD' ? r.head : ref]; const id = r.rev(src); if (!id) return err(`error: src refspec ${src} does not match any`); const old = r.remote[dst];
      if (old === id) return 'Everything up-to-date'; if (old && !r.anc(id).has(old)) { if (!force) return err(`To git.northbeam.test:platform/shop-config.git\n ! [rejected]        ${dst} -> ${dst} (non-fast-forward)\nhint: Updates were rejected because the tip of your current branch is behind its remote.`); if (dst === 'main' && r.protect) return err(`remote: error: Protected branch 'main': force pushes are not allowed.\n ! [remote rejected] main -> main (protected branch hook declined)`); }
      r.remote[dst] = id; r.tracking['origin/' + dst] = id; const x = r.onPush?.(dst, r.tree(id)); return { out: '', err: `To git.northbeam.test:platform/shop-config.git\n   ${old ? nm(old) + '..' : '[new branch] '}${nm(id)}  ${src} -> ${dst}${x ? '\n' + x : ''}`, code: 0 };
    }
    case 'stash': { if (o._[0] === 'pop' || o._[0] === 'apply') { const s = r.stash?.pop(); if (!s) return err('No stash entries found.'); r.write(s); return 'Dropped refs/stash@{0}'; } if (o._[0] === 'list') return (r.stash ?? []).map((_, i) => `stash@{${i}}: WIP on ${r.head}`).join('\n'); if (!isDirty) return 'No local changes to save'; (r.stash ??= []).push(r.work()); r.checkout(r.tip); return `Saved working directory and index state WIP on ${r.head}`; }
    case 'tag': if (o._[0]) { r.tags[o._[0]] = r.rev(o._[1] ?? 'HEAD'); return ''; } return Object.keys(r.tags).join('\n');
    case 'remote': return o.v ? 'origin\tgit@git.northbeam.test:platform/shop-config.git (fetch)\norigin\tgit@git.northbeam.test:platform/shop-config.git (push)' : 'origin';
    case 'reflog': return r.log().map((k, i) => `${nm(k.id)} HEAD@{${i}}: commit: ${k.msg}`).join('\n');
    case 'rev-parse': return r.rev(o._[0] ?? 'HEAD') ?? err('fatal: unknown revision', 128); case 'ls-files': return Object.keys(r.index).join('\n');
    case 'rebase': return err('git rebase is not simulated here. git revert, reset, merge and cherry-pick are.');
  }
  return err(`git: '${v}' is not a git command here.`);
}
export const gitCommands = { git };
