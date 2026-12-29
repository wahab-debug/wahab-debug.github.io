// The side panels at the desk: network map and load monitor. Both read the live simulated world.
import { INK } from './art.js';
import { KIND_OF } from './kinds.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pct = x => (x * 100).toFixed(x > 0 && x < .1 ? 1 : 0) + '%';
const COL = { ok: '#7bd8b0', warn: '#ffd84d', bad: '#ff7f6a', off: '#8a769b' };

// One word about a server's health, as a lamp on the rack would show it.
export function health(w, h) {
  if (!h.on) return 'off'; const own = h.health?.(); if (own) return own; const m = w.last ?? {}, r = m.hosts?.[h.name];
  if (h.fs.mounts?.some(x => h.fs.free(x) <= 0)) return 'bad';
  if (h.shop && h.units.shop && !h.units.shop.active) return h.units.shop.enabled ? 'bad' : 'warn';
  if (r?.err || r?.rho > 1 || (h.name === 'db01' && m.db?.rho > 1)) return 'bad';
  if (r?.rho > .8 || (h.name === 'db01' && m.db?.rho > .8)) return 'warn';
  return 'ok';
}
const node = (x, y, name, sub, st, w = 96) => `<g transform="translate(${x} ${y})"><rect x="${-w / 2}" y="-25" width="${w}" height="50" rx="10" fill="#4b3a66" stroke="${COL[st] ?? '#cdb8f5'}" stroke-width="3.5"/><text y="-3" text-anchor="middle" class="n">${esc(name)}</text><text y="14" text-anchor="middle" class="s">${esc(sub)}</text></g>`;
function wire(x1, y1, x2, y2, rps, bad, still) {
  const d = `M${x1} ${y1}L${x2} ${y2}`, n = rps > 0 ? Math.min(7, 1 + Math.round(Math.log2(1 + rps / 12))) : 0;
  return `<path d="${d}" stroke="${rps > 0 ? '#8f7bb0' : '#5b4570'}" stroke-width="3" fill="none" ${rps > 0 ? '' : 'stroke-dasharray="4 8"'}/>${still ? '' : Array.from({ length: n }, (_, i) => `<circle r="4.5" fill="${i / n < bad ? COL.bad : COL.ok}"><animateMotion dur="1.6s" begin="${-i * 1.6 / n}s" repeatCount="indefinite" path="${d}"/></circle>`).join('')}`;
}
export function mapView(s, still) {
  const w = s.w, m = w.last, kind = KIND_OF(s.t.id);
  const wrap = (b, note, h = 400) => `<svg class="map" viewBox="0 0 360 ${h}" role="img" aria-label="Map of the systems in this ticket">${b}</svg><p class="note">${note}</p>`;
  if (kind === 'kube') {
    const K = w.k8s, nodes = K.nodes ?? [], names = nodes.map(n => n.name ?? n); let b = '';
    (names.length ? names : ['node-a', 'node-b', 'node-c']).forEach((n, i) => {
      const y = 12 + i * 126, pods = K.pods.filter(p => p.node === n);
      b += `<rect x="6" y="${y}" width="348" height="114" rx="12" fill="#3b2146" stroke="#6b4a7d" stroke-width="3"/><text x="20" y="${y + 24}" class="n">${n}</text>` + pods.slice(0, 6).map((p, k) => { const st = p.ready ? 'ok' : p.restarts > 0 || /Err|Crash|OOM/.test(p.st) ? 'bad' : 'warn', x = 18 + k % 3 * 112, yy = y + 34 + Math.floor(k / 3) * 38; return `<rect x="${x}" y="${yy}" width="106" height="32" rx="8" fill="#4b3a66" stroke="${COL[st]}" stroke-width="3"/><text x="${x + 53}" y="${yy + 20}" text-anchor="middle" class="s">${esc((p.dep ?? p.name).split('-')[p.dep?.includes('-') ? 1 : 0].slice(0, 9))} ${p.name.slice(-3)}</text>`; }).join('');
    });
    const wait = K.pods.filter(p => !p.node).length;
    return wrap(b, `Each box is a pod. Green is ready, yellow is starting, red keeps failing.${wait ? ` ${wait} pod${wait > 1 ? 's' : ''} found no node with enough free memory.` : ''}`, 394);
  }
  if (kind === 'cloud') {
    const A = w.cloud, i = Object.values(A.instances)[0], open = A.open(i.ip, 80) === 'ok';
    return wrap(`<rect x="10" y="126" width="340" height="262" rx="16" fill="#3b2146" stroke="#ffd84d" stroke-width="3" stroke-dasharray="10 8"/><text x="26" y="194" class="s">VPC vpc-0c11d9</text>${wire(180, 60, 100, 254, open ? 60 : 0, 0, still)}
      <rect x="24" y="206" width="150" height="160" rx="12" fill="#4b3a6655" stroke="#7fd9ea" stroke-width="3"/><text x="36" y="354" class="s">subnet-0a11 web</text><rect x="188" y="206" width="150" height="160" rx="12" fill="#4b3a6655" stroke="#7fd9ea" stroke-width="3"/><text x="200" y="354" class="s">subnet-0d44 database</text>
      ${node(180, 40, 'Internet', 'visitors', '', 110)}${node(180, 126, 'igw-0a51c2', 'internet gateway', '', 130)}${node(100, 270, 'status-page', '198.51.100.40', open ? 'ok' : 'bad', 124)}${node(262, 270, 'status-db', '10.50.9.10', 'ok', 124)}`, open ? 'Visitors reach the status page.' : 'Nothing gets from the internet to the status page yet.');
  }
  const H = w.hosts, webs = ['web01', 'web02', 'web03'].filter(n => H[n]), xs = webs.length === 3 ? [62, 180, 298] : [105, 255], inPool = n => m.pool?.some(p => p.name === n && p.st !== 'down');
  const tot = m.legit + m.bot, st = n => health(w, H[n]);
  let b = wire(180, 40, 180, 130, tot, m.fail, still);
  webs.forEach((n, i) => { const r = m.hosts?.[n]; b += wire(180, 130, xs[i], 236, inPool(n) ? r?.rps ?? .1 : 0, r?.err ? 1 : r?.rho > 1 ? 1 - 1 / r.rho : 0, still) + wire(xs[i], 236, 180, 342, inPool(n) && r && !r.err ? r.rps : 0, m.db.rho > 1 ? 1 - 1 / m.db.rho : 0, still); });
  b += node(180, 34, 'Customers', `${Math.round(tot)} requests/s`, m.fail < .01 ? 'ok' : 'bad', 132) + node(180, 130, 'lb01', '10.0.20.5', st('lb01'), 104) + webs.map((n, i) => node(xs[i], 236, n, H[n].ip ?? 'no address', st(n), 102)).join('') + node(180, 342, 'db01', '10.0.20.21', st('db01'), 104);
  const more = [['ns01', 'DNS server, 10.0.10.2'], ['hv01', 'runs the virtual machines, 10.0.20.2'], ['sw01', 'the switch, 10.0.99.1'], ['files01', 'file server, 10.0.10.8'], ['app01', 'containers, 10.0.20.31'], ['ci01', 'build agent, 10.0.20.41']].filter(([n]) => n === 'sw01' || H[n]);
  return wrap(b, 'Green dots are answered requests, red dots fail. A dashed line carries no traffic.', 380) + `<dl class="hosts">${more.map(([n, d]) => `<div><dt><code>${n}</code></dt><dd>${d}</dd></div>`).join('')}</dl>`;
}
const bar = (label, v, detail) => { const st = v >= 1 ? 'bad' : v > .8 ? 'warn' : 'ok'; return `<div class="meter"><div><b>${label}</b><span>${detail}</span></div><i role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(Math.min(1, v) * 100)}"><u class="${st}" style="width:${Math.min(100, Math.max(2, v * 100))}%"></u></i></div>`; };
export function loadView(s, hist) {
  const w = s.w, m = w.last, top = Math.max(.02, ...hist.map(h => h.fail)), n = 60, pts = hist.slice(-n);
  const line = pts.map((h, i) => `${i ? 'L' : 'M'}${(i + n - pts.length) * 320 / (n - 1)} ${62 - h.fail / top * 54}`).join('');
  return `<div class="tiles"><div><b>${Math.round(m.legit + m.bot)}</b><span>requests a second</span></div><div class="${m.fail < .01 ? 'ok' : 'bad'}"><b>${pct(m.fail)}</b><span>customers with errors</span></div><div class="${m.fail >= .99 || m.p95 >= 1000 ? 'bad' : 'ok'}"><b>${m.fail >= .99 ? 'none' : m.p95 < 1000 ? m.p95 + ' ms' : (m.p95 / 1000).toFixed(1) + ' s'}</b><span>slowest 5% of pages</span></div></div>
    <h3>Errors, last minute</h3><svg class="spark" viewBox="0 0 320 70" preserveAspectRatio="none" role="img" aria-label="Error rate over the last minute, now ${pct(m.fail)}"><path d="M0 62H320" stroke="#6b4a7d" stroke-width="2"/>${pts.length > 1 ? `<path d="${line}" fill="none" stroke="${m.fail < .01 ? COL.ok : COL.bad}" stroke-width="3" vector-effect="non-scaling-stroke"/>` : ''}</svg>
    <h3>How full each part is</h3>${Object.entries(m.hosts ?? {}).map(([k, h]) => bar(k, h.err ? 1 : h.rho, h.err ? 'errors: read its log' : `${Math.round(h.rps)} requests/s, CPU ${pct(h.cpu)}`)).join('') || '<p class="note">No shop server receives requests.</p>'}${m.hosts && Object.keys(m.hosts).length ? bar('db01', m.db.rho, `${Math.round(m.db.qps)} queries/s, ${m.db.conns} of ${m.db.max} connections`) : ''}
    ${m.why ? `<p class="why">${esc(m.why[0].toUpperCase() + m.why.slice(1))}.</p>` : '<p class="note">Every part keeps up.</p>'}`;
}
