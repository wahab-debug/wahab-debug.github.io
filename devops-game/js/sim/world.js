// The company's machines and network, and the traffic model that decides whether the shop works.
import { FS, file, dir, G, M } from './fs.js';
import * as nginx from './nginx.js';
import * as yaml from './yaml.js';

export const DOMAIN = 'northbeam.test';
export const BOT = '203.0.113.66';
const T0 = Date.UTC(2027, 0, 11, 8, 42, 0);
const inNet = (ip, cidr) => {
  if (/^(any|anywhere|all|0\.0\.0\.0\/0)$/i.test(cidr)) return true;
  const [n, b = 32] = cidr.split('/'), v = s => s.split('.').reduce((a, x) => a * 256 + +x, 0), k = 2 ** (32 - b);
  return Math.floor(v(ip) / k) === Math.floor(v(n) / k);
};
export { inNet };

const NGINX_MAIN = `user www-data;
worker_processes auto;
pid /run/nginx.pid;

events {
    worker_connections 1024;
}

http {
    sendfile on;
    include /etc/nginx/mime.types;
    default_type application/octet-stream;
    access_log /var/log/nginx/access.log;
    error_log /var/log/nginx/error.log;
    include /etc/nginx/conf.d/*.conf;
}
`;
export const shopConf = (servers) => `upstream shop {
${servers.map(s => `    server ${s};`).join('\n')}
}

server {
    listen 80;
    server_name shop.${DOMAIN};

    location / {
        proxy_pass http://shop;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
`;
const shopEnv = (o = {}) => `# Shop application settings. Restart the shop service after a change.
PORT=8080
WORKERS=${o.workers ?? 4}
LOG_LEVEL=${o.level ?? 'info'}
LOG_FILE=/var/log/shop/shop.log
DB_HOST=${o.db ?? '10.0.20.21'}
DB_PORT=5432
`;
const netplan = (ip, gw) => `network:
  version: 2
  ethernets:
    eno1:
      dhcp4: false
      addresses:
        - ${ip}
${gw ? `      routes:
        - to: default
          via: ${gw}
` : ''}      nameservers:
        addresses: [10.0.10.2]
`;

export class Host {
  constructor(w, name, ip, o = {}) {
    Object.assign(this, { w, name, on: true, cores: o.cores ?? 4, mem: o.mem ?? 8, mac: o.mac ?? '52:54:00:20:00:' + ip.split('.')[3].padStart(2, '0'),
      port: o.port, os: 'Ubuntu 24.04.3 LTS', bootAt: w.time - 86400 * (o.up ?? 41), units: {}, journal: [], pkgs: {}, ipt: [], policy: 'ACCEPT', ufw: { on: false, rules: [], def: 'deny' }, addrs: [], ifUp: true });
    this.users = { root: ['root'], ops: ['ops', 'adm', 'sudo'], 'www-data': ['www-data'], nobody: ['nogroup'], ...o.users };
    this.disk = o.disk ?? 20 * G;
    this.vgFree = o.vgFree ?? 30 * G;
    this.fs = new FS([{ at: '/', dev: '/dev/mapper/vg0-root', size: this.disk }, ...(o.mounts ?? [])]);
    const p = (path, data, x) => this.fs.put(path, file(data, x));
    for (const d of ['bin', 'boot', 'dev', 'etc', 'home', 'mnt', 'opt', 'proc', 'root', 'run', 'srv', 'tmp', 'usr', 'var']) this.fs.put('/' + d, dir());
    this.fs.raw('/tmp').m = '1777'; this.fs.raw('/root').m = '700';
    this.fs.put('/home/ops', dir({}, { o: 'ops' }));
    p('/dev/null', '', { m: '666' });
    p('/usr/lib/system.img', '', { size: 3.1 * G }); p('/boot/vmlinuz-6.8.0-51', '', { size: 14 * M });
    p('/etc/hostname', name + '\n');
    p('/etc/hosts', `127.0.0.1 localhost\n127.0.1.1 ${name}\n`);
    p('/etc/resolv.conf', `nameserver 10.0.10.2\nsearch ${DOMAIN}\n`);
    p('/etc/os-release', 'NAME="Ubuntu"\nVERSION_ID="24.04"\nPRETTY_NAME="Ubuntu 24.04.3 LTS"\n');
    p('/etc/crontab', '# m h dom mon dow user command\n17 * * * * root run-parts /etc/cron.hourly\n25 6 * * * root run-parts /etc/cron.daily\n');
    for (const d of ['/etc/cron.hourly', '/etc/cron.d', '/etc/logrotate.d', '/var/log', '/var/lib', '/var/tmp', '/var/spool/cron/crontabs']) this.fs.put(d, dir());
    p('/etc/cron.daily/logrotate', '#!/bin/sh\n/usr/sbin/logrotate /etc/logrotate.conf\n', { m: '755' });
    p('/etc/logrotate.conf', 'weekly\nrotate 4\ncreate\ninclude /etc/logrotate.d\n');
    p('/var/log/syslog', '').gen = () => this.journal.filter(j => (j.t ?? 0) <= w.time).sort((a, b) => (a.t ?? 0) - (b.t ?? 0)).map(j => w.stamp(j.t) + ' ' + name + ' ' + j.unit + '[812]: ' + j.msg).join('\n') + (this.journal.length ? '\n' : '');
    p('/etc/netplan/01-netcfg.yaml', netplan(ip.includes('/') ? ip : ip + '/24', o.gw === undefined ? ip.replace(/\.\d+$/, '.1') : o.gw), { m: '600' });
    this.netFromFile();
    this.unit('ssh', { desc: 'OpenBSD Secure Shell server' });
    this.unit('cron', { desc: 'Regular background program processing daemon' });
  }
  get ip() { return this.addrs[0]?.split('/')[0]; }
  has(ip) { return this.addrs.some(a => a.split('/')[0] === ip); }
  unit(name, o = {}) { return this.units[name] = { name, active: true, enabled: true, since: this.bootAt, pid: 700 + Object.keys(this.units).length * 137, ...o }; }
  say(unit, msg) { this.journal.push({ t: this.w.time, sk: this.skew ?? 0, pid: this.units[unit]?.pid, unit, msg }); if (this.journal.length > 400) this.journal.shift(); }
  // Reads all netplan files. Returns an error string if they cannot be applied.
  readNet() {
    let addrs = [], gw, dhcp = false;
    const d = this.fs.get('/etc/netplan');
    for (const k of Object.keys(d?.c ?? {}).filter(k => k.endsWith('.yaml')).sort()) {
      let y;
      try { y = yaml.parse(d.c[k].data); } catch (e) { return { err: `/etc/netplan/${k}: Invalid YAML: ${e.message}` }; }
      const eths = y?.network?.ethernets;
      if (!y?.network) return { err: `/etc/netplan/${k}: Error in network definition: missing "network" key` };
      for (const [dev, e] of Object.entries(eths ?? {})) {
        if (dev !== 'eno1') return { err: `Cannot find device "${dev}". This server has eno1.` };
        if (e?.dhcp4 !== undefined) dhcp = e.dhcp4 === true;
        if (e?.addresses) {
          addrs = [].concat(e.addresses).map(String);
          const bad = addrs.find(a => !/^\d+(\.\d+){3}\/\d+$/.test(a) || a.split(/[./]/).slice(0, 4).some(x => x > 255));
          if (bad) return { err: `/etc/netplan/${k}: Error in network definition: address '${bad}' is missing /prefixlength or is not valid` };
        }
        if (e?.gateway4) gw = String(e.gateway4);
        for (const r of e?.routes ?? []) if (/^(default|0\.0\.0\.0\/0)$/.test(r.to)) gw = String(r.via);
      }
    }
    if (dhcp) { const l = this.w.lease(this); if (l) { addrs = [...addrs, l.ip + '/24']; gw ??= l.gw; } }
    return { addrs, gw };
  }
  netFromFile() { const n = this.readNet(); if (n.err) return n.err; this.addrs = n.addrs; this.gw = n.gw; }
  env(path) {
    const o = {};
    for (const l of (this.fs.read(path) ?? '').split('\n')) { const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=(.*)$/.exec(l); if (m) o[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, '$2'); }
    return o;
  }
  start(name) {
    const u = this.units[name];
    const err = u.check?.();
    if (err) { u.active = false; u.failed = true; this.say(name, err); this.say('systemd', `${name}.service: Failed with result 'exit-code'.`); return err; }
    Object.assign(u, { active: true, failed: false, since: this.w.time, pid: u.pid + 211 });
    this.say('systemd', `Started ${name}.service - ${u.desc}.`);
    if (name === 'docker') this.docker?.boot();
  }
  stop(name) {
    const u = this.units[name];
    if (u.active) this.say('systemd', `Stopped ${name}.service - ${u.desc}.`);
    if (name === 'docker' && u.active) for (const c of this.docker?.containers ?? []) { if (c.running || c.restarting) c.wasUp = true; c.running = c.restarting = false; }
    u.active = u.failed = false;
    this.fs.held = this.fs.held.filter(h => h.by !== name);
  }
  reboot() {
    this.on = false; this.upAt = this.w.time + 25;
    this.w.note('reboot', this.name);
  }
  boot() {
    this.on = true; this.bootAt = this.w.time; delete this.upAt;
    this.netFromFile(); this.fs.held = []; this.ipt = this.iptSaved ?? [];
    if (this.pendingKernel) { this.kernel = this.pendingKernel; delete this.pendingKernel; }
    if (this.fs.raw('/var/run/reboot-required')) this.fs.remove('/var/run/reboot-required');
    this.fs.raw('/tmp').c = {};
    for (const u of Object.values(this.units)) { u.active = false; u.failed = false; if (u.enabled) this.start(u.name); }
    if (!this.units.docker) this.docker?.boot(); this.onBoot?.();
  }
}

export class World {
  constructor() {
    this.time = T0 / 1000; this.t0 = this.time;
    this.hosts = {}; this.events = []; this.outage = 0; this.lost = 0; this.maxOutage = 0; this.streak = 0;
    this.traffic = { legit: 40, bot: 0 };
    this.switch = this.makeSwitch();
    this.build();
  }
  stamp(t = this.time) { const d = new Date(t * 1000).toISOString(); return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+d.slice(5, 7) - 1] + ' ' + d.slice(8, 10) + ' ' + d.slice(11, 19); }
  clock() { return new Date(this.time * 1000).toISOString().slice(11, 16); }
  note(kind, what) { this.events.push({ t: this.time, kind, what }); }
  add(name, ip, o) { return this.hosts[name] = new Host(this, name, ip, o); }
  makeSwitch() {
    const p = {};
    for (let i = 1; i <= 24; i++) p[i] = { vlan: 1, up: true, desc: '' };
    const s = (n, vlan, desc) => Object.assign(p[n], { vlan, desc });
    s(1, 20, 'lb01'); s(2, 20, 'web01'); s(3, 20, 'web02'); s(5, 20, 'db01'); s(6, 20, 'hv01'); s(7, 20, 'app01');
    s(10, 10, 'ns01'); s(11, 10, 'office uplink'); s(14, 30, 'guest wifi spare'); s(18, 20, 'spare'); s(22, 20, 'spare');
    p[22].up = false;
    return { ports: p };
  }
  build() {
    const shopDirs = h => {
      h.fs.put('/var/lib/shop/sessions', dir({}, { o: 'shop' })); h.fs.put('/var/log/shop', dir({}, { o: 'shop' }));
      h.users.shop = ['shop'];
    };
    const ws = this.add('ws01', '10.0.10.5', { cores: 8, mem: 16, port: 11, disk: 200 * G });
    ws.fs.put('/home/ops/README', file('Your workstation. Reach the servers with ssh, for example: ssh web01\nThe network team\'s switch: ssh sw01\nServers without network: console <name>\n', { o: 'ops' }));
    const lb = this.add('lb01', '10.0.20.5', { port: 1 });
    lb.fs.put('/etc/nginx/nginx.conf', file(NGINX_MAIN)); lb.fs.put('/etc/nginx/mime.types', file('types { text/html html; }\n'));
    lb.fs.put('/etc/nginx/conf.d/shop.conf', file(shopConf(['10.0.20.11:8080', '10.0.20.12:8080'])));
    lb.fs.put('/var/log/nginx/access.log', file('')).gen = () => this.accessLog();
    lb.fs.put('/var/log/nginx/error.log', file('')).gen = () => this.errorLog();
    lb.fs.put('/var/cache/nginx', dir({}, { o: 'www-data' }));
    lb.unit('nginx', { desc: 'A high performance web server and a reverse proxy server', check: () => {
      try { lb.nginx = nginx.load(lb.fs); } catch (e) { return 'nginx: [emerg] ' + e.message; } } });
    lb.units.nginx.check();
    for (const [n, ip, port] of [['web01', '10.0.20.11', 2], ['web02', '10.0.20.12', 3]]) {
      const h = this.add(n, ip, { port }); shopDirs(h);
      h.fs.put('/etc/shop/shop.env', file(shopEnv()));
      this.shopUnit(h);
    }
    const db = this.add('db01', '10.0.20.21', { port: 5, cores: 4, mem: 16, disk: 100 * G, users: { postgres: ['postgres'] } });
    db.fs.put('/var/lib/postgresql/16/main/base.dat', file('', { size: 31 * G, o: 'postgres' }));
    db.pg = { max: 60, maxNext: 60, indexes: [{ name: 'products_pkey', table: 'products', cols: ['id'], unique: true }] };
    db.unit('postgresql', { desc: 'PostgreSQL RDBMS', check: () => { db.pg.max = db.pg.maxNext; } });
    const ns = this.add('ns01', '10.0.10.2', { port: 10 });
    ns.fs.put('/etc/bind/named.conf.local', file(`zone "${DOMAIN}" {\n    type master;\n    file "/etc/bind/db.${DOMAIN}";\n};\n`));
    ns.fs.put('/etc/bind/db.' + DOMAIN, file(this.zoneFile()));
    ns.fs.put('/etc/dhcp/dhcpd.conf', file('subnet 10.0.20.0 netmask 255.255.255.0 {\n  range 10.0.20.200 10.0.20.220;\n  option routers 10.0.20.1;\n}\n\nsubnet 10.0.30.0 netmask 255.255.255.0 {\n  range 10.0.30.50 10.0.30.250;\n  option routers 10.0.30.1;\n}\n'));
    ns.unit('named', { desc: 'BIND Domain Name Server', check: () => { const z = this.parseZone(ns.fs.read('/etc/bind/db.' + DOMAIN) ?? ''); if (z.err) return `zone ${DOMAIN}/IN: ${z.err}`; ns.zone = z.recs; } });
    ns.units.named.check();
    ns.unit('isc-dhcp-server', { desc: 'ISC DHCP IPv4 server', check: () => { ns.dhcp = ns.fs.read('/etc/dhcp/dhcpd.conf') ?? ''; if ((ns.dhcp.match(/{/g) ?? []).length !== (ns.dhcp.match(/}/g) ?? []).length) return 'dhcpd.conf: unexpected end of file, missing }'; } });
    ns.units['isc-dhcp-server'].check();
    const hv = this.add('hv01', '10.0.20.2', { port: 6, cores: 32, mem: 128, disk: 800 * G });
    hv.unit('libvirtd', { desc: 'libvirt legacy monolithic daemon' });
    this.vms = ['lb01', 'web01', 'web02', 'db01'];
    this.add('desk07', '10.0.10.57', { port: 11 });      // someone else's office PC, used to test for everyone
  }
  shopUnit(h, active = true) {
    h.unit('shop', { desc: 'Northbeam shop application', active, enabled: active, check: () => {
      const e = h.env('/etc/shop/shop.env');
      if (h.fs.read('/etc/shop/shop.env') === undefined) return 'shop: cannot open /etc/shop/shop.env';
      if (h.fs.full('/var/lib/shop/sessions')) return 'shop: write /var/lib/shop/sessions/lock: no space left on device';
      if (!/^\d+$/.test(e.WORKERS ?? '') || +e.WORKERS < 1) return `shop: WORKERS must be a number above 0, got "${e.WORKERS ?? ''}"`;
      if (!/^\d+$/.test(e.PORT ?? '')) return 'shop: PORT is missing or not a number';
      h.shop = { workers: +e.WORKERS, level: (e.LOG_LEVEL ?? 'info').toLowerCase(), log: e.LOG_FILE || '/dev/null', db: e.DB_HOST ?? '', dbPort: +(e.DB_PORT ?? 5432), port: +e.PORT };
    } });
    h.fs.put('/etc/systemd/system/shop.service', file(`[Unit]\nDescription=Northbeam shop application\nAfter=network.target\n\n[Service]\nUser=shop\nEnvironmentFile=/etc/shop/shop.env\nExecStart=/opt/shop/bin/shop\nRestart=on-failure\n\n[Install]\nWantedBy=multi-user.target\n`));
    h.fs.put('/opt/shop/bin/shop', file('\x7fELF shop binary', { m: '755', size: 41 * M }));
    if (!h.fs.raw('/var/log/shop/shop.log')) {
      const f = h.fs.put('/var/log/shop/shop.log', file('', { o: 'shop' }));
      f.data = Array.from({ length: 30 }, (_, i) => `${this.stamp(this.time - 300 + i * 10)} INFO request handled path=/ status=200 ms=${18 + i % 7}`).join('\n') + '\n';
      f.size = 42 * M;
    }
    if (active) h.units.shop.check(); else h.shop = null;
  }
  // ---- physical: a new server waiting to be racked
  addWeb03(racked) {
    const h = this.add('web03', racked ? '10.0.20.13' : '192.168.1.50/24', { port: racked ? 18 : undefined, mac: '52:54:00:20:00:13', gw: racked ? undefined : null, up: 3 });
    h.users.shop = ['shop'];
    h.fs.put('/var/lib/shop/sessions', dir({}, { o: 'shop' })); h.fs.put('/var/log/shop', dir({}, { o: 'shop' }));
    h.fs.put('/etc/shop/shop.env', file(shopEnv()));
    this.shopUnit(h, false);
    if (racked) this.switch.ports[18].desc = 'web03'; else h.on = false;
    return h;
  }
  // ---- network
  zoneFile(shop = '10.0.20.5') {
    const r = { ns01: '10.0.10.2', ws01: '10.0.10.5', shop, lb01: '10.0.20.5', web01: '10.0.20.11', web02: '10.0.20.12', web03: '10.0.20.13', db01: '10.0.20.21', hv01: '10.0.20.2', app01: '10.0.20.31', sw01: '10.0.99.1' };
    return `$TTL 300\n@   IN  SOA ns01.${DOMAIN}. admin.${DOMAIN}. (\n        2027011001 ; serial\n        3600 900 604800 300 )\n    IN  NS  ns01.${DOMAIN}.\n` + Object.entries(r).map(([k, v]) => `${k.padEnd(8)}IN  A   ${v}\n`).join('');
  }
  parseZone(t) {
    const recs = {};
    const lines = t.replace(/;.*$/gm, '').replace(/\(([^)]*)\)/g, (_, s) => s.replace(/\s+/g, ' ')).split('\n');
    if (!/\bSOA\b/.test(t)) return { err: 'has 0 SOA records' };
    let last = '@';
    for (const [i, l] of lines.entries()) {
      if (!l.trim() || l.startsWith('$')) continue;
      const f = l.trim().split(/\s+/), name = /^\s/.test(l) ? last : f.shift();
      last = name;
      while (/^(\d+|IN)$/i.test(f[0] ?? '')) f.shift();
      const [type, val] = f;
      if (/^A$/i.test(type)) {
        if (!/^\d+(\.\d+){3}$/.test(val ?? '') || val.split('.').some(x => +x > 255)) return { err: `db.${DOMAIN}:${i + 1}: near '${val}': bad dotted quad` };
        (recs[name.replace('.' + DOMAIN + '.', '').toLowerCase()] ??= []).push({ type: 'A', val });
      } else if (/^CNAME$/i.test(type)) recs[name.replace('.' + DOMAIN + '.', '').toLowerCase()] = [{ type: 'CNAME', val: val.replace('.' + DOMAIN + '.', '') }];
      else if (!/^(SOA|NS|MX|TXT|AAAA)$/i.test(type ?? '')) return { err: `db.${DOMAIN}:${i + 1}: unknown RR type '${type}'` };
    }
    return { recs };
  }
  dns(name, depth = 0) {   // asks the DNS server only
    const ns = this.hosts.ns01;
    if (!ns.on || !ns.units.named.active) return { err: 'timeout' };
    const r = ns.zone[name.replace(/\.$/, '').replace('.' + DOMAIN, '').toLowerCase()];
    if (!r) return { err: 'NXDOMAIN' };
    if (r[0].type === 'CNAME') return depth > 5 ? { err: 'SERVFAIL' } : { ...this.dns(r[0].val, depth + 1), cname: r[0].val };
    return { ip: r[0].val, all: r.map(x => x.val) };
  }
  resolve(from, name) {
    if (/^\d+(\.\d+){3}$/.test(name)) return name;
    if (name === 'localhost' || name === from.name) return '127.0.0.1';
    for (const l of (from.fs.read('/etc/hosts') ?? '').split('\n')) { const [ip, ...ns] = l.replace(/#.*/, '').trim().split(/\s+/); if (ns.includes(name)) return ip; }
    if (this.publicDns?.[name]) return this.publicDns[name];
    if (name.includes('.') && !name.endsWith(DOMAIN)) return undefined;
    return this.dns(name).ip;
  }
  byIp(ip) { return Object.values(this.hosts).find(h => h.has(ip)); }
  vlanOf(h) { const p = this.switch.ports[h.port]; return p && p.up ? p.vlan : undefined; }
  linked(h) { return h.on && h.ifUp && this.vlanOf(h) !== undefined; }
  // Result: 'ok', 'timeout', 'refused' or 'noroute'. Port undefined means ping.
  reach(from, ip, port) {
    if (ip === '127.0.0.1' || from.has(ip)) return port && !this.listens(from, port) ? 'refused' : 'ok';
    const to = this.byIp(ip);
    if (!this.linked(from) || !from.ip) return 'noroute';
    const same = from.addrs.some(a => inNet(ip, a));
    if (!same && !from.gw) return 'noroute';
    if (!to || !this.linked(to)) return 'timeout';
    const vlan = +ip.split('.')[2];
    if (ip.startsWith('10.0.') && this.vlanOf(to) !== vlan) return 'timeout';
    if (from.ip.startsWith('10.0.') && this.vlanOf(from) !== +from.ip.split('.')[2]) return 'timeout';
    if (!same && !to.gw) return 'timeout';
    const f = this.firewall(to, from.ip, port);
    if (f !== 'ok') return f;
    return port && !this.listens(to, port) ? 'refused' : 'ok';
  }
  firewall(to, src, port) {
    for (const r of to.ipt) if ((!r.src || inNet(src, r.src)) && (!r.port || r.port === port) && !(r.proto === 'icmp' && port)) {
      if (r.act === 'DROP') return 'timeout'; if (r.act === 'REJECT') return 'refused'; if (r.act === 'ACCEPT') return 'ok'; }
    if (to.policy === 'DROP') return 'timeout';
    if (to.ufw.on && port) {
      const r = to.ufw.rules.find(r => (!r.from || inNet(src, r.from)) && (!r.port || r.port === port));
      if (r ? r.act !== 'allow' && r.act !== 'limit' : to.ufw.def !== 'allow') return r?.act === 'reject' ? 'refused' : 'timeout';
    }
    return 'ok';
  }
  listeners(h) {
    const u = h.units, out = [];
    if (u.ssh?.active) out.push([22, 'sshd']);
    if (u.nginx?.active) for (const p of new Set(h.nginx.servers.flatMap(s => s.listen))) out.push([p, 'nginx']);
    if (u.shop?.active) out.push([h.shop.port, 'shop']);
    if (u.postgresql?.active) out.push([5432, 'postgres']);
    if (u.named?.active) out.push([53, 'named']);
    for (const c of h.docker?.containers ?? []) if (c.running) for (const p of c.ports) out.push([p[0], 'docker-proxy']);
    return out;
  }
  listens(h, port) { return this.listeners(h).some(l => l[0] === port); }
  lease(h) {
    const ns = this.hosts.ns01, v = this.vlanOf(h);
    if (!ns?.on || !ns.units['isc-dhcp-server']?.active || !this.linked(h)) return;
    const m = [...(ns.dhcp ?? '').matchAll(/host\s+\S+\s*{([^}]*)}/g)].map(x => x[1]).find(b => b.toLowerCase().includes(h.mac));
    const fx = m && /fixed-address\s+([\d.]+)/.exec(m)?.[1];
    if (fx && +fx.split('.')[2] === v) return { ip: fx, gw: `10.0.${v}.1`, fixed: true };
    if (v === 20 || v === 30) return { ip: `10.0.${v}.${v === 20 ? 207 : 88}`, gw: `10.0.${v}.1` };
  }
  // ---- the shop, as customers see it
  shopAt(h, from) {
    if (!h) return 'timeout';
    const r = this.reach(from, h.ip, h.shop?.port ?? 8080);
    if (r !== 'ok') return r;
    return this.appError(h) ? '500' : 'ok';
  }
  appError(h) {
    if (!h.units.shop?.active) return 'the shop service is not running';
    if (h.fs.full('/var/lib/shop/sessions')) return 'no space left on device';
    const ip = this.resolve(h, h.shop.db), db = ip && this.byIp(ip);
    if (!ip) return `could not resolve database host "${h.shop.db}"`;
    const r = this.reach(h, ip, h.shop.dbPort);
    if (r !== 'ok' || !db?.pg) return `connection to database ${h.shop.db}:${h.shop.dbPort} ${r === 'refused' ? 'refused' : 'timed out'}`;
    return h.appCheck?.(h);   // a ticket can add its own reason why the app fails
  }
  indexed() { return this.hosts.db01.pg.indexes.some(i => i.table === 'products' && i.cols[0] === 'category' && !i.building); }
  measure() {
    const { legit, bot } = this.traffic, lb = this.hosts.lb01, res = { legit, bot, hosts: {}, db: { qps: 0, rho: 0, conns: 0, max: this.hosts.db01.pg.max }, p95: 0, fail: 1, stop: 'lb01', why: '' };
    const down = (stop, why, code = 502) => Object.assign(res, { stop, why, code, fail: 1, p95: 0 });
    if (!this.linked(lb)) return down('lb01', 'lb01 is not reachable', 0);
    if (!lb.units.nginx.active) return down('lb01', 'nothing answers on port 80', 0);
    if (!this.listens(lb, 80)) return down('lb01', 'nothing answers on port 80', 0);
    const flows = [{ k: 'page', path: '/', rps: legit * .65, src: '198.51.100.7' }, { k: 'search', path: '/search', rps: legit * .35, src: '198.51.100.7', search: 1 },
      { k: 'bot', path: '/search', rps: bot, src: BOT, search: 1, bot: 1 }];
    let lostLegit = 0, up;
    const conf = lb.nginx;
    for (const f of flows) {
      const l = pickSafe(conf, f.path);
      if (this.firewall(lb, f.src, 80) !== 'ok') f.pass = 0;
      else if (!l) { f.pass = 0; f.code = 404; }
      else {
        f.pass = 1;
        const a = l.access.find(a => a.who === 'all' || inNet(f.src, a.who));
        if (a?.act === 'deny') { f.pass = 0; f.code = 403; }
        if (l.block.some(b => b.on === 'remote_addr' ? b.val === f.src : (f.bot ? uaMatch(b, 'PriceHound/2.1') : uaMatch(b, 'Mozilla/5.0 (Windows NT 10.0)')))) { f.pass = 0; f.code = 403; }
        for (const z of l.limits) {
          const perClient = /remote_addr/.test(z.key), mine = perClient ? (f.bot ? f.rps : 2) : legit + bot;
          if (mine > z.rate) f.pass *= z.rate / mine;
        }
        if (!l.up) { f.pass = 0; f.code = +(l.ret?.[0] ?? 404); if (l.ret && f.code < 400) f.static = true; }
        f.miss = l.cache && l.cacheValid ? (f.bot ? .9 : .25) : 1;
        f.up = l.up;
      }
      if (!f.bot && !f.static) lostLegit += f.rps * (1 - f.pass);
      up ??= f.up;
    }
    if (!up) return down('lb01', 'nginx has no route to the shop', 404);
    if (lostLegit > legit * .9) return down('lb01', 'lb01 turns customers away', flows[0].code ?? 0);
    const pool = conf.ups[up].map(s => { const [ip, port] = s.addr.split(':'); const h = this.byIp(ip); return { ...s, h, port: +port, st: s.down ? 'down' : !h || !h.shop || h.shop.port !== +port && this.reach(lb, ip, +port) !== 'ok' ? 'timeout' : this.reach(lb, ip, +port) }; });
    let live = pool.filter(s => s.st === 'ok' && !s.backup);
    if (!live.length) live = pool.filter(s => s.st === 'ok');
    res.pool = pool.map(s => ({ name: s.h?.name ?? s.addr, st: s.st }));
    if (!live.length) return down('web', 'no shop server answers');
    for (const f of flows) f.back = f.rps * f.pass * f.miss || 0;
    const back = flows.reduce((a, f) => a + f.back, 0), search = flows.reduce((a, f) => a + (f.search ? f.back : 0), 0);
    const W = live.reduce((a, s) => a + s.weight, 0), db = this.hosts.db01;
    // database
    const cost = this.indexed() ? .002 : .02, qRho = (search * cost + (back - search) * .001) / db.cores;
    const conns = new Set(live.map(s => s.h)).size && [...new Set(live.map(s => s.h))].reduce((a, h) => a + h.shop.workers, 0);
    Object.assign(res.db, { qps: back, rho: qRho, conns, slow: !this.indexed() });
    const dbLoss = Math.max(qRho > 1 ? 1 - 1 / qRho : 0, conns > db.pg.max - 5 ? 1 - (db.pg.max - 5) / conns : 0);
    const dbWait = Math.min(cost / Math.max(1 - qRho, .02), 2), share = back ? search / back : 0;
    let failW = 0, lat = 0;
    for (const s of live) {
      const h = s.h, rps = back * s.weight / W, adj = h.workAdj?.(rps) ?? { hold: 0, busy: 0 }, hold = .015 + share * dbWait + (1 - share) * .001 + adj.hold, cap = Math.min(Math.max(h.shop.workers - adj.busy, .01) / hold, h.cores / .015), rho = rps / cap;
      const err = this.appError(h);
      const x = res.hosts[h.name] ??= { rps: 0, rho: 0, cpu: 0 };
      x.rps += rps; x.rho += rho; x.cpu = Math.min(1, x.rps * .015 / h.cores); x.err = err;
      const loss = err ? 1 : rho > 1 ? 1 - 1 / rho : 0;
      failW += loss * s.weight / W;
      lat += Math.min(hold / Math.max(1 - rho, .02), 10) * s.weight / W;
    }
    const missL = legit ? flows.filter(f => !f.bot).reduce((a, f) => a + f.back, 0) / legit : 1;
    const backFail = 1 - (1 - failW) * (1 - dbLoss);
    res.fail = Math.min(1, lostLegit / legit + missL * backFail);
    res.p95 = Math.round(Math.min(lat * 2.2, 10) * 1000 * (missL > .05 ? 1 : missL));
    const worst = Math.max(0, ...Object.values(res.hosts).map(h => h.rho));
    res.stop = res.fail < .01 && res.p95 < 1000 ? '' : lostLegit > legit * .01 ? 'lb01' : dbLoss > 0 || qRho > .85 ? 'db01' : 'web';
    res.why = !res.stop ? '' : res.stop === 'lb01' ? 'lb01 turns some customers away' : Object.values(res.hosts).find(h => h.err)?.err
      ?? (conns > db.pg.max - 5 ? 'the database is out of connections' : res.stop === 'db01' ? 'the database cannot keep up' : worst > .8 ? (Object.values(res.hosts).some(h => h.cpu >= .99) ? 'the shop servers are out of CPU' : 'the shop servers are out of free workers') : 'the shop answers slowly');
    res.code = res.fail > .5 ? (Object.values(res.hosts).some(h => h.err) ? 500 : 504) : 200;
    return res;
  }
  // One HTTP request from a machine. Returns { st } when no connection is made, else { code, body }.
  http(from, ip, port, path = '/', headers = '', agent = '') {
    if (this.ext?.[ip]) return this.ext[ip](from, port, path);   // a ticket can put a company on the internet
    if (this.cloud && Object.values(this.cloud.instances).some(i => i.ip === ip)) { const r = this.cloud.open(ip, port); return r === 'ok' ? { code: 200, body: 'Northbeam status: all systems normal\n', server: 'Caddy' } : { st: r }; }
    const r = this.reach(from, ip, port); if (r !== 'ok') return { st: r };
    const h = ip === '127.0.0.1' ? from : this.byIp(ip);
    if (h.units.nginx?.active && h.nginx.servers.some(s => s.listen.includes(port))) {
      const m = this.last = this.measure(); this.reqs = (this.reqs ?? 0) + 1;
      const l = pickSafe(h.nginx, path.split('?')[0]); if (!l) return { code: 404, body: '404 Not Found\n' };
      if (l.ret) return { code: +l.ret[0], body: (l.ret[1] ?? '') + '\n' };
      if (l.access.find(a => a.who === 'all' || inNet(from.ip, a.who))?.act === 'deny') return { code: 403, body: '<h1>403 Forbidden</h1>\n' };
      const bad = m.fail > .5 || (m.fail > .01 && this.reqs % Math.max(2, Math.round(1 / m.fail)) === 0);
      if (bad) return { code: m.code >= 400 ? m.code : 504, body: `<h1>${m.code >= 400 ? m.code : 504} ${m.code === 502 ? 'Bad Gateway' : m.code === 500 ? 'Internal Server Error' : 'Gateway Time-out'}</h1>\n`, ms: m.p95 || 5 };
      const up = m.pool?.filter(p => p.st === 'ok') ?? []; return { code: 200, body: '<title>Northbeam shop</title>\n<h1>Shoes, lamps and garden things</h1>\n', via: up[this.reqs % (up.length || 1)]?.name, ms: Math.max(20, m.p95 / 2) };
    }
    if (h.units.shop?.active && h.shop.port === port) { const e = this.appError(h); return e ? { code: 500, body: `{"status":"error","reason":"${e}"}\n`, server: 'shop' } : { code: 200, body: path.startsWith('/health') ? '{"status":"ok"}\n' : '<title>Northbeam shop</title>\n', server: 'shop', via: h.name }; }
    const d = h.docker?.http(port); if (d) return d.reset ? { st: 'reset' } : d;
    return { code: 400, body: 'This port does not speak HTTP.\n' };
  }
  // Gigabytes per hour that the shop log grows on this host.
  growth(h) {
    if (!h.units.shop?.active || h.shop.log === '/dev/null') return 0;
    return ({ debug: .9, trace: 1.6 }[h.shop.level] ?? .01);
  }
  trimmed(h) {
    const jobs = ['/etc/crontab', ...this.kids(h, '/etc/cron.hourly'), ...this.kids(h, '/etc/cron.d'), ...this.kids(h, '/var/spool/cron/crontabs')].map(p => [p, h.fs.read(p) ?? '']);
    return jobs.some(([p, t]) => t.split('\n').some(l => !l.trim().startsWith('#') && (p.startsWith('/etc/cron.hourly') || /^(@hourly|\S+ \*|\*\/\d+ \*|\* \*)/.test(l.trim()))
      && (/truncate|: ?>|rm |find .*-delete/.test(l) && l.includes('shop') || /logrotate/.test(l) && this.rotates(h))));
  }
  rotates(h) { return [...this.kids(h, '/etc/logrotate.d'), '/etc/logrotate.conf'].some(p => { const t = h.fs.read(p) ?? ''; return /\/var\/log\/shop\/\S*\s*{[^}]*(rotate \d+|size|maxsize)[^}]*}/.test(t); }); }
  kids(h, d) { return Object.keys(h.fs.get(d)?.c ?? {}).map(k => d + '/' + k); }
  hoursLeft(h) {
    const g = this.growth(h);
    if (!g || this.trimmed(h)) return Infinity;
    return h.fs.free(h.fs.mountOf(h.fs.real(h.shop.log))) / G / g;
  }
  accessLog() {
    const m = this.last ?? this.measure(), { legit, bot } = this.traffic, n = 600, out = [];
    let r = Math.floor(this.time / 5) * 7919 % 2147483647;
    const rnd = () => (r = r * 48271 % 2147483647) / 2147483647;
    for (let i = 0; i < n; i++) {
      const b = rnd() < bot / (legit + bot), ip = b ? BOT : `198.51.100.${1 + Math.floor(rnd() * 220)}`, s = b || rnd() < .35;
      const cats = ['shoes', 'lamps', 'garden', 'toys', 'coffee'];
      const url = s ? `/search?category=${cats[Math.floor(rnd() * 5)]}${b ? '&page=' + Math.floor(rnd() * 4000) : ''}` : ['/', '/', '/product/' + Math.floor(rnd() * 900), '/cart'][Math.floor(rnd() * 4)];
      const code = rnd() < m.fail ? (m.code >= 400 ? m.code : 504) : 200;
      const d = new Date((this.time - 60 + i / n * 60) * 1000).toISOString();
      out.push(`${ip} - - [${d.slice(8, 10)}/Jan/2027:${d.slice(11, 19)} +0000] "GET ${url} HTTP/1.1" ${code} ${code === 200 ? 4000 + Math.floor(rnd() * 9000) : 160} "-" "${b ? 'PriceHound/2.1' : 'Mozilla/5.0 (Windows NT 10.0)'}"`);
    }
    return out.join('\n') + '\n';
  }
  errorLog() {
    const m = this.last ?? this.measure();
    if (m.fail < .01) return '';
    const up = m.pool?.filter(p => p.st !== 'ok' && p.st !== 'down') ?? [], t = this.stamp();
    return (up.length ? up : [{ name: 'shop', st: 'timeout' }]).map(p => `${t} [error] 1021#1021: *88121 ${p.st === 'refused' ? 'connect() failed (111: Connection refused)' : 'upstream timed out (110: Connection timed out)'} while connecting to upstream, server: shop.${DOMAIN}, upstream: "http://${this.hosts[p.name]?.ip ?? p.name}:8080/"`).join('\n') + '\n';
  }
  // ---- time
  tick(s = 1) {
    this.time += s;
    for (const h of Object.values(this.hosts)) {
      if (!h.on && h.upAt && this.time >= h.upAt) h.boot();
      if (h.on && h.shop) {
        const g = this.growth(h);
        if (g) { const f = h.fs.get(h.shop.log), mt = h.fs.mountOf(h.fs.real(h.shop.log)); if (f && !h.fs.full(h.shop.log)) f.size = Math.min(h.fs.size(f) + g * G / 3600 * s, h.fs.size(f) + h.fs.free(mt)); }
      }
      h.docker?.tick?.(s);
    }
    this.k8s?.tick(s);
    this.last = this.measure();
    this.lost += this.traffic.legit * this.last.fail * s;
    if (this.last.fail > .5) { this.outage += s; this.streak += s; this.maxOutage = Math.max(this.maxOutage, this.streak); } else this.streak = 0;
    this.onTick?.();
  }
  advance(s) { while (s > 0) { this.tick(Math.min(5, s)); s -= 5; } }
}
const pickSafe = (c, p) => { try { return nginx.pick(c, p); } catch { return undefined; } };
const uaMatch = (b, ua) => { try { return b.op === '=' ? b.val === ua : new RegExp(b.val, b.op === '~*' ? 'i' : '').test(ua); } catch { return false; } };
