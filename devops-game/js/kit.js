// Small helpers that every ticket uses to judge the world it set up.
export const pct = x => (x * 100).toFixed(x < .1 ? 1 : 0) + '%';
export const goal = (ok, label, fail) => ({ ok: !!ok, label, fail });
export const shopGoal = (w, m = w.measure()) => goal(m.fail < .01 && m.p95 < 1000, 'Customers can use the shop', m.fail >= .01 ? `${pct(m.fail)} of customer requests still fail` : `Pages still take ${(m.p95 / 1000).toFixed(1)} seconds for the slowest customers`);
export const web = (w, n) => w.hosts[n];
export function fill(h, path = '/var/log/shop/shop.log') { const f = h.fs.get(path); f.size = 0; f.size = h.fs.free(h.fs.mountOf(path)); }
export function debugLog(w, h) {
  h.fs.get('/etc/shop/shop.env').data = h.fs.get('/etc/shop/shop.env').data.replace('LOG_LEVEL=info', 'LOG_LEVEL=debug');
  h.shop.level = 'debug';
  h.fs.get('/var/log/shop/shop.log').data = Array.from({ length: 40 }, (_, i) => `${w.stamp(w.time - 400 + i * 9)} DEBUG ${['cache lookup key=product:' + (400 + i), 'session read id=8f' + i + 'c', 'template render name=home ms=2', 'sql bind $1=shoes'][i % 4]}`).join('\n') + '\n';
}
export const survives = (w, h) => { const u = h.units.shop; return u.active && u.enabled; };

// Runs fn on copies of some servers (files, services, docker, clock) and puts everything back, so judging changes nothing.
const copyNode = n => n.t === 'd' ? { ...n, c: Object.fromEntries(Object.entries(n.c).map(([k, v]) => [k, copyNode(v)])) } : { ...n };
const KEEP = ['shop', 'nginx', 'tls', 'skew', 'stepped', 'chronyConf', 'on', 'upAt', 'bootAt', 'gw', 'cfg'];
export function onCopy(w, names, fn) {
  const saved = names.map(n => w.hosts[n]).filter(Boolean).map(h => ({ h, root: copyNode(h.fs.root), held: [...h.fs.held], journal: [...h.journal], addrs: [...h.addrs], ipt: [...h.ipt],
    units: Object.entries(h.units).map(([k, u]) => [k, u, { ...u }]), props: Object.fromEntries(KEEP.map(k => [k, h[k] && typeof h[k] === 'object' ? { ...h[k] } : h[k]])),
    docker: h.docker && { cs: h.docker.containers.map(c => [c, { ...c, env: { ...c.env }, logs: [...c.logs] }]), images: { ...h.docker.images }, vols: { ...(h.docker.vols ?? {}) }, cache: new Set(h.docker.cache ?? []) } }));
  const world = { time: w.time, last: w.last, certs: w.certs && { ...w.certs }, renewals: w.renewals, outage: w.outage, lost: w.lost, streak: w.streak, maxOutage: w.maxOutage, onTick: w.onTick };
  try { return fn(); } finally {
    for (const s of saved) {
      const h = s.h; Object.assign(h.fs, { root: s.root, held: s.held }); Object.assign(h, { journal: s.journal, addrs: s.addrs, ipt: s.ipt }, s.props);
      for (const k of Object.keys(h.units)) if (!s.units.some(x => x[0] === k)) delete h.units[k];
      for (const [k, u, copy] of s.units) { for (const key of Object.keys(u)) delete u[key]; Object.assign(u, copy); h.units[k] = u; }
      if (s.docker) { h.docker.containers = s.docker.cs.map(([c, copy]) => { for (const key of Object.keys(c)) delete c[key]; return Object.assign(c, copy); }); h.docker.images = s.docker.images; h.docker.vols = s.docker.vols; h.docker.cache = s.docker.cache; }
    }
    Object.assign(w, world);
  }
}
