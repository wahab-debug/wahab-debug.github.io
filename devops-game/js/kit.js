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

