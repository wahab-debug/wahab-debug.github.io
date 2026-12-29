// In-memory file system for one simulated host.
export const G = 1024 ** 3, M = 1024 ** 2;

export const file = (data = '', o = {}) => ({ t: 'f', data, o: 'root', m: '644', ...o });
export const dir = (c = {}, o = {}) => ({ t: 'd', c, o: 'root', m: '755', ...o });

export class FS {
  constructor(mounts) {
    this.root = dir();
    this.mounts = mounts;       // [{ at, dev, size }]
    this.held = [];             // deleted files a running service still has open: { size, at, by }
  }
  abs(p, cwd = '/') {
    const out = [];
    for (const s of (p.startsWith('/') ? p : cwd + '/' + p).split('/')) {
      if (s === '..') out.pop(); else if (s && s !== '.') out.push(s);
    }
    return '/' + out.join('/');
  }
  // Resolves symlinks. Returns the real path, even when the last part does not exist yet.
  real(p, depth = 0) {
    if (depth > 10) return p;
    const parts = p.split('/').filter(Boolean);
    let n = this.root, cur = '';
    for (let i = 0; i < parts.length; i++) {
      const next = n?.t === 'd' ? n.c[parts[i]] : undefined;
      if (next?.t === 'l') return this.real(this.abs([next.to, ...parts.slice(i + 1)].join('/'), cur || '/'), depth + 1);
      cur += '/' + parts[i];
      n = next;
    }
    return cur || '/';
  }
  raw(p) {
    let n = this.root;
    for (const s of p.split('/').filter(Boolean)) n = n?.t === 'd' ? n.c[s] : undefined;
    return n;
  }
  get(p) { return this.raw(this.real(p)); }
  read(p) { const n = this.get(p); return n?.t === 'f' ? (n.gen ? n.gen() : n.data) : undefined; }
  size(n) { return n.size ?? (n.gen ? n.gen().length : n.data?.length ?? 4096); }
  split(p) { const i = p.lastIndexOf('/'); return [p.slice(0, i) || '/', p.slice(i + 1)]; }
  put(p, node) {
    let n = this.root;
    const parts = p.split('/').filter(Boolean), last = parts.pop();
    for (const s of parts) n = n.c[s] ??= dir();
    n.c[last] = node;
    return node;
  }
  mountOf(p) {
    return this.mounts.filter(m => m.at === '/' || p === m.at || p.startsWith(m.at + '/'))
      .sort((a, b) => b.at.length - a.at.length)[0];
  }
  tree(p, n = this.raw(p), out = []) {
    if (!n) return out;
    out.push([p, n]);
    if (n.t === 'd') for (const k of Object.keys(n.c).sort()) this.tree(p === '/' ? '/' + k : p + '/' + k, n.c[k], out);
    return out;
  }
  du(p) { return this.tree(p).reduce((a, [, n]) => a + (n.t === 'f' ? this.size(n) : 4096), 0); }
  used(m) {
    let u = 0;
    for (const [p, n] of this.tree(m.at)) if (n.t === 'f' && this.mountOf(p) === m) u += this.size(n);
    for (const h of this.held) if (this.mountOf(h.at) === m) u += h.size;
    return Math.min(u, m.size);
  }
  free(m) { return m.size - this.used(m); }
  full(p) { return this.free(this.mountOf(this.real(p))) < 64 * 1024; }
  // Returns an error string, or undefined on success.
  write(p, data, { append = false, owner = 'root' } = {}) {
    const rp = this.real(p), [d] = this.split(rp), parent = this.raw(d), n = this.raw(rp);
    if (rp === '/dev/null') return;
    if (parent?.t !== 'd') return 'No such file or directory';
    if (n?.t === 'd') return 'Is a directory';
    if (data.length && this.full(rp)) return 'No space left on device';
    if (n) {
      if (append) { const old = this.read(rp); if (n.size) n.size += data.length; n.data = old + data; }
      else { n.data = data; delete n.size; }
      delete n.gen; if (this.clock) n.mt = this.clock();
    } else this.put(rp, file(data, { o: owner, ...(this.clock ? { mt: this.clock() } : {}) }));
  }
  remove(p, openBy) {
    const [d, k] = this.split(p), n = this.raw(p);
    for (const [q, f] of this.tree(p)) {
      if (f.t !== 'f') continue;
      const by = openBy?.(q);
      if (by) this.held.push({ size: this.size(f), at: q, by });
    }
    delete this.raw(d).c[k];
    return n;
  }
}
