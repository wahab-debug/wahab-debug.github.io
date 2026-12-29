// Services, networking, packages and virtual machines.
import { opt, table, needRoot, hum, commands, setNames } from './commands.js';
import { file } from './fs.js';
import * as nginx from './nginx.js';
import { DOMAIN, inNet } from './world.js';
import { gitCommands } from './git.js';
import { dockerCommands } from './docker.js';
import { cloudCommands } from './cloud.js';
import { kubeCommands } from './k8s.js';
import { opsCommands, sslTime } from './ops.js';

const err = (e, code = 1) => ({ err: e, code });
// systemd's own way of writing how long ago: the two largest units, as in "2min 5s ago" or "1 day 3h ago".
const ago = (w, t) => { let s = Math.max(0, Math.round(w.time - t)); const parts = [[86400, n => n + (n === 1 ? ' day' : ' days')], [3600, n => n + 'h'], [60, n => n + 'min'], [1, n => n + 's']].flatMap(([k, f]) => { const n = Math.floor(s / k); s -= n * k; return n ? [f(n)] : []; }); return (parts.slice(0, 2).join(' ') || '0s') + ' ago'; };
const EXE = { docker: 'dockerd', ssh: 'sshd', postgresql: 'postgres', 'isc-dhcp-server': 'dhcpd', chrony: 'chronyd', 'support-bot': 'python3', summarizer: 'python3', 'build-agent': 'run.sh' };
const since = (w, t) => { const d = new Date(t * 1000); return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] + ' ' + d.toISOString().slice(0, 19).replace('T', ' ') + ' UTC'; };
const ALIAS = { chronyd: 'chrony', bind9: 'named', postgres: 'postgresql', 'postgresql@16-main': 'postgresql', sshd: 'ssh', 'dhcpd': 'isc-dhcp-server' };
const jl = (c, j) => `${c.w.stamp(j.t + (j.sk ?? c.h.skew ?? 0))} ${c.h.name} ${j.id ?? j.unit}[${j.pid ?? c.h.units[j.unit]?.pid ?? 1}]: ${j.msg}`;   // a server writes its log with its own clock

function systemctl(c) {
  const o = opt(c.args, 'p n t type property state'), [verb = 'list-units', ...names] = o._, h = c.h;
  if (['list-units', 'list-unit-files'].includes(verb)) return table([['UNIT', 'ACTIVE', 'ENABLED', 'DESCRIPTION'], ...Object.values(h.units).filter(u => !(o.failed || o.state === 'failed') || u.failed).map(u => [(u.failed ? '● ' : '  ') + u.name + '.service', u.active ? 'active' : u.failed ? 'failed' : 'inactive', u.enabled ? 'enabled' : 'disabled', u.desc])]);
  if (verb === 'daemon-reload') return needRoot(c, 'Failed to reload daemon: Access denied') ?? '';
  if (o.failed && !names.length) return systemctl({ ...c, args: ['list-units', '--failed'] });
  if (/^(reboot|poweroff)$/.test(verb)) return toolCommands[verb](c);
  if (!names.length) return err(`Too few arguments.`);
  let out = '', e = '', code = 0;
  for (const raw of names) {
    let n = raw.replace(/\.service$/, ''); n = ALIAS[n] ?? n; const u = h.units[n];
    if (!u) { if (verb === 'is-active') { out += 'inactive\n'; code = 3; continue; } e += verb === 'status' ? `Unit ${n}.service could not be found.\n` : `Failed to ${verb} ${n}.service: Unit ${n}.service not found.\n`; code = 5; continue; }
    if (verb === 'status' || verb === 'show') {
      out += `${u.failed ? '×' : u.active ? '●' : '○'} ${n}.service - ${u.desc}\n     Loaded: loaded (/etc/systemd/system/${n}.service; ${u.enabled ? 'enabled' : 'disabled'}; preset: enabled)\n     Active: ${u.active ? `active (running) since ${since(c.w, u.since)}; ${ago(c.w, u.since)}` : u.failed ? "failed (Result: exit-code)" : 'inactive (dead)'}\n${u.active ? `   Main PID: ${u.pid} (${u.exe ?? EXE[n] ?? n})\n` : ''}${h.journal.filter(j => (j.unit === n || j.unit === 'systemd' && (' ' + j.msg).includes(' ' + n + '.service')) && (j.t ?? 0) <= c.w.time).sort((a, b) => (a.t ?? 0) - (b.t ?? 0)).slice(-5).map(j => '\n' + jl(c, j)).join('')}\n`;
      if (!u.active) code = 3;
    } else if (verb === 'cat') out += c.fs.read(`/etc/systemd/system/${n}.service`) ?? `# /lib/systemd/system/${n}.service\n[Unit]\nDescription=${u.desc}\n`;
    else if (verb === 'is-active') { out += (u.active ? 'active' : u.failed ? 'failed' : 'inactive') + '\n'; if (!u.active) code = 3; }
    else if (verb === 'is-enabled') { out += (u.enabled ? 'enabled' : 'disabled') + '\n'; if (!u.enabled) code = 1; }
    else if (['start', 'stop', 'restart', 'reload', 'try-restart', 'reload-or-restart', 'enable', 'disable', 'reset-failed', 'mask', 'unmask', 'edit'].includes(verb)) {
      if (!c.root) { e += `Failed to ${verb} ${n}.service: Access denied. Try it with sudo.\n`; code = 4; continue; }
      if (verb === 'enable' || verb === 'disable') { u.enabled = verb === 'enable'; e += u.enabled ? `Created symlink /etc/systemd/system/multi-user.target.wants/${n}.service.\n` : `Removed /etc/systemd/system/multi-user.target.wants/${n}.service.\n`; if (o.now) { if (u.enabled) { if (h.start(n)) code = 1; } else h.stop(n); } continue; }
      if (verb === 'reset-failed') { u.failed = false; continue; }
      if (verb === 'edit') { c.sh.effects.edit = { host: h.name, path: `/etc/systemd/system/${n}.service`, user: 'root', text: c.fs.read(`/etc/systemd/system/${n}.service`) ?? '', ro: '' }; continue; }
      if (verb === 'stop') { h.stop(n); continue; }
      if (verb.startsWith('reload') && !/^(nginx|named|ssh|postgresql)$/.test(n) && verb === 'reload') { e += `Failed to reload ${n}.service: Job type reload is not applicable for unit ${n}.service.\n`; code = 1; continue; }
      if (verb === 'start' && u.active) continue;
      if (verb.startsWith('reload') && u.active) { const x = n === 'postgresql' ? u.reload?.() : u.check?.(); if (x) { h.say(n, x); e += `Job for ${n}.service failed. The old configuration is still running.\nSee "journalctl -u ${n}" for details.\n`; code = 1; } else h.say('systemd', `Reloaded ${n}.service - ${u.desc}.`); continue; }
      if (verb !== 'start' && u.active) h.stop(n);
      if (h.start(n)) { e += `Job for ${n}.service failed because the control process exited with error code.\nSee "systemctl status ${n}.service" and "journalctl -xeu ${n}.service" for details.\n`; code = 1; }
    } else return err(`Unknown command verb '${verb}'.`);
  }
  return { out, err: e, code };
}

const dig = (c, name, short, server) => {
  if (server) { const ip = c.w.resolve(c.h, server) ?? server; if (c.w.reach(c.h, ip, 53) !== 'ok') return err(`;; communications error to ${ip}#53: ${c.w.reach(c.h, ip, 53) === 'refused' ? 'connection refused' : 'timed out'}\n;; no servers could be reached`, 9); }
  else if (c.w.reach(c.h, c.w.hosts.ns01.ip, 53) !== 'ok') return err(`;; communications error to 10.0.10.2#53: timed out\n;; no servers could be reached`, 9);
  const pub = c.w.publicDns?.[name], r = pub ? { ip: pub, all: [pub] } : c.w.dns(name), fq = name.replace(/\.$/, '') + '.';
  if (short) return (r.cname ? r.cname + '.' + DOMAIN + '.\n' : '') + (r.all?.join('\n') ?? '');
  return `; <<>> DiG 9.18 <<>> ${name}\n;; ->>HEADER<<- opcode: QUERY, status: ${r.err ?? 'NOERROR'}\n\n;; QUESTION SECTION:\n;${fq}\t\tIN\tA\n${r.ip ? `\n;; ANSWER SECTION:\n${r.cname ? `${fq}\t300\tIN\tCNAME\t${r.cname}.${DOMAIN}.\n` : ''}${r.all.map(ip => `${r.cname ? r.cname + '.' + DOMAIN + '.' : fq}\t300\tIN\tA\t${ip}`).join('\n')}\n` : ''}\n;; SERVER: 10.0.10.2#53(10.0.10.2)`;
};

function curl(c) {
  const o = opt(c.args, 'o w m X H d A u connect-timeout max-time resolve retry'), url = o._[0];
  if (!url) return err("curl: try 'curl --help' for more information", 2);
  const m = /^(?:(https?):\/\/)?([^/:?]+)(?::(\d+))?([/?].*)?$/.exec(url); if (!m) return err('curl: (3) URL using bad/illegal format', 3);
  const port = +(m[3] ?? (m[1] === 'https' ? 443 : 80)), path = m[4] ?? '/', q = o.s && !o.S;
  let ip = c.w.resolve(c.h, m[2]);
  for (const r of [].concat(o.resolve ?? [])) if (String(r).startsWith(m[2] + ':')) ip = r.split(':')[2];
  const fail = (code, msg) => ({ out: o.w ? String(o.w).replace('%{http_code}', '000').replace(/\\n/g, '\n').replace(/%\{\w+\}/g, '0') : '', err: q ? '' : `curl: (${code}) ${msg}`, code, raw: true });
  if (!ip) return fail(6, `Could not resolve host: ${m[2]}`);
  const tls = m[1] === 'https' ? c.w.tlsOf?.(ip, port) : undefined, now = c.w.time + (c.h.skew ?? 0), bad = tls && (tls.to < now ? 'certificate has expired' : tls.from > now ? 'certificate is not yet valid' : '');
  const vtls = tls && o.v ? `* Server certificate:\n*  subject: CN=${tls.cn}\n*  start date: ${sslTime(tls.from)}\n*  expire date: ${sslTime(tls.to)}\n*  subjectAltName: host "${m[2]}" matched cert's "${tls.cn}"\n*  issuer: ${tls.issuer.replace(/,/g, '; ')}\n` : '';
  if (bad && !o.k && !o.insecure) return { out: '', err: q ? '' : `${vtls}curl: (60) SSL certificate problem: ${bad}\nMore details here: https://curl.se/docs/sslcerts.html\n\ncurl failed to verify the legitimacy of the server and therefore could not\nestablish a secure connection to it. To learn more about this situation and\nhow to fix it, please visit the webpage mentioned above.`, code: 60 };
  let r = c.w.http(c.h, ip, port, path, [].concat(o.H ?? []).join('\n'), o.A);
  if (r.st === 'reset') return fail(56, 'Recv failure: Connection reset by peer');
  if (r.st) return fail(r.st === 'refused' ? 7 : 28, r.st === 'refused' ? `Failed to connect to ${m[2]} port ${port}: Connection refused` : r.st === 'noroute' ? `Failed to connect to ${m[2]} port ${port}: No route to host` : `Failed to connect to ${m[2]} port ${port} after 5001 ms: Connection timed out`);
  const phrase = { 200: 'OK', 301: 'Moved Permanently', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Time-out' }[r.code] ?? '';
  const head = `HTTP/1.1 ${r.code} ${phrase}\nServer: ${r.server ?? 'nginx'}\nContent-Type: text/html\n${r.via ? `X-Served-By: ${r.via}\n` : ''}`;
  let out = o.I ? head : (o.i || o.v ? (o.v ? `* Connected to ${m[2]} (${ip}) port ${port}\n${vtls}> GET ${path} HTTP/1.1\n< ` : '') + head + '\n' : '') + r.body;
  if (o.o) { if (o.o !== '/dev/null') c.fs.write(c.path(o.o), out, { owner: c.s.user }); out = ''; }
  if (o.w) out += String(o.w).replace('%{http_code}', r.code).replace(/%\{time_total\}/, ((r.ms ?? 24) / 1000).toFixed(3)).replace(/\\n/g, '\n').replace(/%\{\w+\}/g, '');
  if (o.f && r.code >= 400) return { out: '', err: `curl: (22) The requested URL returned error: ${r.code}`, code: 22 };
  return { out, raw: !!o.w, code: 0 };
}
const reachMsg = { timeout: 'Connection timed out', refused: 'Connection refused', noroute: 'No route to host' };

function ssh(c) {
  const o = opt(c.args.slice(0, sshHostIndex(c.args) + 1), 'p i l o J F'), t = o._[0], cmd = c.args.slice(sshHostIndex(c.args) + 1).join(' ');
  if (!t) return err('usage: ssh [user@]host [command]');
  const [user, name] = t.includes('@') ? t.split('@') : [o.l ?? (c.s.user === 'root' ? 'root' : c.s.user), t];
  const ip = c.w.resolve(c.h, name.replace(/^sw01$/, '10.0.99.1')); if (!ip) return err(`ssh: Could not resolve hostname ${name}: ${c.w.reach(c.h, '10.0.10.2', 53) === 'ok' ? 'Name or service not known' : 'Temporary failure in name resolution'}`, 255);
  if (ip === '10.0.99.1') { if (cmd) return err('sw01: running a command directly is not supported on this switch. Open a session with: ssh sw01', 255); c.sh.stack.push({ host: { ...c.h, name: 'sw01', on: true, fs: c.fs, users: {}, units: {}, linkOk: true }, ip, switch: true, user: 'admin', cwd: '/', home: '/', env: {}, code: 0, mode: 'ios', via: 'ssh', ios: 'exec' }); return `Connected to sw01. Type ? for the commands this switch knows.`; }
  const h = c.w.byIp(ip), r = c.w.reach(c.h, ip, 22);
  if (r !== 'ok') return err(`ssh: connect to host ${name} port 22: ${reachMsg[r]}`, 255);
  if (h.name === 'desk07') return err(`${user}@${name}: Permission denied (publickey). This is a colleague's PC.`, 255);
  const u = h.users[user] ? user : null; if (!u || /^(shop|postgres|www-data)$/.test(user)) return err(`${user}@${name}: Permission denied (publickey).`, 255);
  c.sh.login(h, u); Object.assign(c.sh.s, { via: 'ssh', ip });
  if (cmd) { const x = c.sh.exec(cmd, c.stdin); while (c.sh.s.host === h && c.sh.stack.length > 1 && c.sh.s !== c.s) c.sh.stack.pop(); return { out: x.out, err: x.err, code: x.code, raw: true }; }
  const root = h.fs.mounts[0], pc = Math.ceil(h.fs.used(root) / root.size * 100 - 1e-6);
  return `Welcome to ${h.os}\n\n  System load is ${commandsLoad(c, h)}    Usage of /: ${pc}% of ${hum(root.size)}\n${h.fs.raw('/var/run/reboot-required') ? '\n*** System restart required ***\n' : ''}`;
}
const commandsLoad = (c, h) => commands.uptime({ ...c, h }).split('average: ')[1].split(',')[0];
const sshHostIndex = a => { for (let i = 0; i < a.length; i++) { if (/^-[pilJoF]$/.test(a[i])) { i++; continue; } if (a[i][0] !== '-') return i; } return a.length; };

function ip(c) {
  const a = c.args.filter(x => !/^-(4|br|brief|c|color|j)$/.test(x)), h = c.h, [obj = '', verb = 'show', ...r] = a, brief = c.args.some(x => /^-br/.test(x));
  if (/^a(ddr(ess)?)?$/.test(obj)) {
    if (/^(show|s|list|sh)$/.test(verb)) return brief ? table([['lo', 'UNKNOWN', '127.0.0.1/8'], ['eno1', c.w.linked(h) ? 'UP' : 'DOWN', h.addrs.join(' ')]]) : `1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 state UNKNOWN\n    inet 127.0.0.1/8 scope host lo\n2: eno1: <${c.w.linked(h) ? 'BROADCAST,MULTICAST,UP,LOWER_UP' : 'NO-CARRIER,BROADCAST,MULTICAST,UP'}> mtu 1500 state ${c.w.linked(h) ? 'UP' : 'DOWN'}\n    link/ether ${h.mac}\n${h.addrs.map(x => `    inet ${x} scope global eno1`).join('\n')}`;
    const no = needRoot(c, 'RTNETLINK answers: Operation not permitted'); if (no) return no; const x = r[0]?.includes('/') ? r[0] : r[0] + '/32';
    if (/^(add|a)$/.test(verb)) { if (!/^\d+(\.\d+){3}\/\d+$/.test(x)) return err(`Error: any valid prefix is expected rather than "${r[0] ?? ''}".`); if (h.addrs.includes(x)) return err('RTNETLINK answers: File exists'); h.addrs.push(x); return ''; }
    if (/^(del|d|delete)$/.test(verb)) { if (!h.addrs.includes(x) && !h.addrs.some(z => z.startsWith(r[0] + '/'))) return err('RTNETLINK answers: Cannot assign requested address'); h.addrs = h.addrs.filter(z => z !== x && !z.startsWith(r[0] + '/')); return ''; }
    if (verb === 'flush') { h.addrs = []; return ''; }
  }
  if (/^l(ink)?$/.test(obj)) { if (verb === 'set') { const no = needRoot(c, 'RTNETLINK answers: Operation not permitted'); if (no) return no; if (r.includes('up')) h.ifUp = true; if (r.includes('down')) h.ifUp = false; return ''; } return `2: eno1: <${c.w.linked(h) ? 'BROADCAST,MULTICAST,UP,LOWER_UP' : 'NO-CARRIER,BROADCAST,MULTICAST,UP'}> mtu 1500 state ${c.w.linked(h) ? 'UP' : 'DOWN'}\n    link/ether ${h.mac}`; }
  if (/^r(oute)?$/.test(obj)) {
    if (/^(show|list|get)$/.test(verb)) return [h.gw ? `default via ${h.gw} dev eno1 proto static` : '', ...h.addrs.map(x => `${x.replace(/\d+\/(\d+)$/, '0/$1')} dev eno1 proto kernel scope link src ${x.split('/')[0]}`)].filter(Boolean).join('\n');
    const no = needRoot(c, 'RTNETLINK answers: Operation not permitted'); if (no) return no; const via = r[r.indexOf('via') + 1];
    if (/^(add|replace)$/.test(verb) && r[0] === 'default') { if (!h.addrs.some(x => inNet(via, x))) return err('Error: Nexthop has invalid gateway.'); h.gw = via; return ''; }
    if (/^del/.test(verb)) { h.gw = undefined; return ''; }
  }
  if (/^n(eigh)?/.test(obj)) return Object.values(c.w.hosts).filter(x => x !== h && c.w.linked(x) && h.addrs.some(a => inNet(x.ip ?? '0.0.0.0', a))).map(x => `${x.ip} dev eno1 lladdr ${x.mac} REACHABLE`).join('\n');
  return err(`Object "${obj}" is unknown, try "ip help". Try: ip addr, ip route, ip link`);
}

const PORTS = { ssh: 22, http: 80, https: 443, 'nginx http': 80, openssh: 22, postgresql: 5432, domain: 53 };
function ufw(c) {
  const no = needRoot(c, 'ERROR: You need to be root to run this script'); if (no) return no; const f = c.h.ufw, a = c.args.filter(x => x !== '--force'), v = a[0];
  const show = r => [`${r.port ?? 'Anywhere'}${r.port && r.proto ? '/' + r.proto : ''}`, r.act.toUpperCase() + ' IN', r.from ?? 'Anywhere'];
  if (v === 'status') { if (!f.on) return 'Status: inactive'; const rows = f.rules.map(show); return `Status: active\n${a[1] === 'verbose' ? `Default: ${f.def} (incoming), allow (outgoing)\n` : ''}\n` + (a[1] === 'numbered' ? table([['', 'To', 'Action', 'From'], ...rows.map((r, i) => [`[${i + 1}]`, ...r])]) : table([['To', 'Action', 'From'], ['--', '------', '----'], ...rows])); }
  if (v === 'enable') { f.on = true; return 'Firewall is active and enabled on system startup'; } if (v === 'disable') { f.on = false; return 'Firewall stopped and disabled on system startup'; } if (v === 'reload') return 'Firewall reloaded'; if (v === 'reset') { f.on = false; f.rules = []; return 'Resetting all rules to installed defaults.'; }
  if (v === 'default') { f.def = a[1]; return `Default incoming policy changed to '${a[1]}'`; }
  const parse = x => { x = [...x]; let ins; if (x[0] === 'insert') { ins = +x[1]; x = x.slice(2); } const act = x.shift(); if (!/^(allow|deny|reject|limit)$/.test(act)) return null; if (x[0] === 'in') x.shift(); if (x[0] === 'on') x.splice(0, 2); const r = { act }; const s = x.join(' ').toLowerCase(); if (s.includes('from')) { r.from = /from (\S+)/.exec(s)[1]; if (r.from === 'any') delete r.from; const p = /to \S+ port (\d+)/.exec(s) ?? /port (\d+)/.exec(s); if (p) r.port = +p[1]; const q = /proto (\w+)/.exec(s); if (q) r.proto = q[1]; } else { const m = /^(\d+)(?:\/(tcp|udp))?$/.exec(s); if (m) { r.port = +m[1]; r.proto = m[2]; } else if (PORTS[s]) r.port = PORTS[s]; else if (/^to any port (\d+)/.test(s)) r.port = +/port (\d+)/.exec(s)[1]; else return null; } return { r, ins }; };
  const same = (x, y) => x.act === y.act && x.from === y.from && x.port === y.port;
  if (v === 'delete') { if (/^\d+$/.test(a[1] ?? '')) { if (!f.rules[a[1] - 1]) return err('ERROR: Could not find a matching rule'); f.rules.splice(a[1] - 1, 1); return 'Rule deleted'; } const p = parse(a.slice(1)), i = p ? f.rules.findIndex(r => same(r, p.r)) : -1; if (i < 0) return err('Could not delete non-existent rule'); f.rules.splice(i, 1); return 'Rule deleted'; }
  const p = parse(a); if (!p) return err('ERROR: Wrong number of arguments or unknown rule. Example: ufw allow from 10.0.20.13 to any port 5432');
  if (f.rules.some(r => same(r, p.r))) return 'Skipping adding existing rule'; if (p.ins) f.rules.splice(p.ins - 1, 0, p.r); else f.rules.push(p.r); return p.ins ? 'Rule inserted' : 'Rule added';
}
function iptables(c) {
  const no = needRoot(c, 'iptables: Permission denied (you must be root)'); if (no) return no; const a = c.args, h = c.h, g = k => { const i = a.indexOf(k); return i < 0 ? undefined : a[i + 1]; };
  const f = r => `${r.act.padEnd(8)} ${(r.proto ?? 'all').padEnd(5)} ${(r.src ?? '0.0.0.0/0').padEnd(18)} 0.0.0.0/0${r.port ? '  dpt:' + r.port : ''}`;
  if (a.some(x => /^-[nv]*L/.test(x) || x === '--list')) return `Chain INPUT (policy ${h.policy})\n${a.includes('--line-numbers') ? 'num  ' : ''}target   prot  source             destination\n${h.ipt.map((r, i) => (a.includes('--line-numbers') ? String(i + 1).padEnd(5) : '') + f(r)).join('\n')}`;
  if (a.includes('-S')) return [`-P INPUT ${h.policy}`, ...h.ipt.map(r => `-A INPUT${r.src ? ' -s ' + r.src : ''}${r.proto ? ' -p ' + r.proto : ''}${r.port ? ' --dport ' + r.port : ''} -j ${r.act}`)].join('\n');
  if (a.includes('-F')) { h.ipt = []; return ''; } if (g('-P')) { h.policy = a[a.indexOf('-P') + 2]; return ''; }
  const op = ['-A', '-I', '-D'].find(x => a.includes(x)); if (!op) return err("iptables: Bad argument. Try 'iptables -L -n'"); if (g(op) !== 'INPUT') return err('iptables: only the INPUT chain is simulated here.');
  if (op === '-D' && /^\d+$/.test(a[a.indexOf('-D') + 2] ?? '')) { h.ipt.splice(a[a.indexOf('-D') + 2] - 1, 1); return ''; }
  const act = g('-j'); if (!/^(DROP|REJECT|ACCEPT)$/.test(act ?? '')) return err('iptables: No chain/target/match by that name.'); const r = { act, src: g('-s'), proto: g('-p'), port: g('--dport') ? +g('--dport') : undefined };
  if (r.port && !r.proto) return err('iptables v1.8.10: unknown option "--dport" (it needs -p tcp first)');
  if (op === '-A') h.ipt.push(r); else if (op === '-I') h.ipt.splice((+a[a.indexOf('-I') + 2] || 1) - 1, 0, r); else { const i = h.ipt.findIndex(x => JSON.stringify(x) === JSON.stringify(r)); if (i < 0) return err('iptables: Bad rule (does a matching rule exist in that chain?).'); h.ipt.splice(i, 1); } return '';
}

function apt(c) {
  const o = opt(c.args), [v, ...n] = o._, P = c.h.pkgs, ups = Object.entries(P).filter(([, p]) => p.seen && p.cur !== p.new);
  if (v === 'list') return 'Listing...\n' + (o.upgradable ? ups : Object.entries(P)).map(([k, p]) => o.upgradable ? `${k}/noble-security ${p.new} amd64 [upgradable from: ${p.cur}]` : `${k}/noble,now ${p.cur} amd64 [installed]`).join('\n');
  if (!/^(update|upgrade|full-upgrade|dist-upgrade|install|autoremove|clean)$/.test(v ?? '')) return err(`E: Invalid operation ${v ?? ''}`);
  if (!c.root) return err('E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)\nE: Unable to acquire the dpkg frontend lock, are you root?', 100);
  if (v === 'update') { for (const p of Object.values(P)) p.seen = true; const k = Object.values(P).filter(p => p.cur !== p.new).length; return `Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease\nGet:2 http://security.ubuntu.com/ubuntu noble-security InRelease [126 kB]\nReading package lists... Done\n${k ? `${k} packages can be upgraded. Run 'apt list --upgradable' to see them.` : 'All packages are up to date.'}`; }
  if (v === 'clean' || v === 'autoremove') return '0 upgraded, 0 newly installed, 0 to remove.';
  const list = v === 'install' ? ups.filter(([k]) => n.includes(k)) : ups; if (v === 'install') { const bad = n.find(k => !P[k]); if (bad) return err(`E: Unable to locate package ${bad}`, 100); }
  if (!list.length) return `${ups.length ? '' : 'All packages are up to date, as far as this server knows. Run apt update to refresh the list.\n'}0 upgraded, 0 newly installed, 0 to remove.`;
  if (c.fs.full('/var')) return err('E: You don\'t have enough free space in /var/cache/apt/archives/.', 100);
  let out = `The following packages will be upgraded:\n  ${list.map(l => l[0]).join(' ')}\n${list.length} upgraded, 0 newly installed, 0 to remove.\n`;
  for (const [k, p] of list) { out += `Setting up ${k} (${p.new}) ...\n`; p.cur = p.new; if (k.startsWith('linux-image')) { c.h.pendingKernel = p.kernel; c.fs.put('/var/run/reboot-required', file('*** System restart required ***\n')); } }
  c.w.advance(12);
  return out + (c.fs.raw('/var/run/reboot-required') ? 'A new kernel is installed. It is used after a reboot.' : '');
}

function virsh(c) {
  if (!c.h.units.libvirtd) return err('virsh: command not found (virtual machines are managed on hv01)', 127);
  if (!c.root) return err("error: failed to connect to the hypervisor\nerror: authentication unavailable: no polkit agent available. Try sudo.");
  const o = opt(c.args), [v = 'list', name, n] = o._, W = c.w, h = W.hosts[name];
  if (v === 'list') return table([[' Id', 'Name', 'State', 'vCPU', 'Memory'], ...W.vms.map((k, i) => [' ' + (W.hosts[k].on || W.hosts[k].upAt ? i + 1 : '-'), k, W.hosts[k].on || W.hosts[k].upAt ? 'running' : 'shut off', W.hosts[k].cores, W.hosts[k].mem + ' GiB']).filter(r => o.all || r[2] === 'running')]);
  if (v === 'nodeinfo') return `CPU(s):              ${c.h.cores}\nIn use by VMs:       ${W.vms.filter(k => W.hosts[k].on || W.hosts[k].upAt).reduce((a, k) => a + W.hosts[k].cores, 0)} (running machines only)\nMemory size:         ${c.h.mem} GiB`;
  if (!W.vms.includes(name)) return err(`error: failed to get domain '${name ?? ''}'`);
  if (v === 'dominfo') return `Name:           ${name}\nState:          ${h.on ? 'running' : 'shut off'}\nCPU(s):         ${h.cores}\nMax CPU(s):     16\nUsed memory:    ${h.mem} GiB`;
  if (v === 'setvcpus') { const k = +(o.count ?? n), used = W.vms.filter(x => x !== name && (W.hosts[x].on || W.hosts[x].upAt)).reduce((a, x) => a + W.hosts[x].cores, 0); if (!k || k > 16) return err('error: invalid argument: requested vcpus must be between 1 and 16'); if (used + k > c.h.cores) return err(`error: hv01 has ${c.h.cores} CPUs and ${used} are used by other machines`); if (!o.live && o.config) { h.coresNext = k; return 'Takes effect after the machine restarts.'; } h.cores = k; return ''; }
  if (v === 'setmem') { h.mem = Math.min(64, parseInt(n) >= 1e5 ? parseInt(n) / 1048576 : parseInt(n)) || h.mem; return ''; }
  if (v === 'reboot') { h.reboot(); return `Domain '${name}' is being rebooted`; }
  if (v === 'shutdown' || v === 'destroy') { h.on = false; delete h.upAt; return `Domain '${name}' ${v === 'destroy' ? 'destroyed' : 'is being shutdown'}`; }
  if (v === 'start') { if (h.on) return err('error: Domain is already active'); if (h.coresNext) h.cores = h.coresNext; h.upAt = W.time + 15; return `Domain '${name}' started`; }
  if (v === 'snapshot-create-as' || v === 'snapshot-create') { (h.snaps ??= []).push({ name: o._[2] ?? 'snap' + (h.snaps.length + 1), t: W.time }); return `Domain snapshot ${h.snaps.at(-1).name} created`; }
  if (v === 'snapshot-list') return table([[' Name', 'Creation Time'], ...(h.snaps ?? []).map(s => [' ' + s.name, W.stamp(s.t)])]);
  return err(`error: unknown command: '${v}' (try list --all, dominfo, setvcpus, start, shutdown, reboot, snapshot-create-as)`);
}

export const toolCommands = {
  systemctl, curl, ssh, ip, ufw, iptables, apt, virsh, 'apt-get': c => apt(c),
  service: c => c.args[1] ? systemctl({ ...c, args: [c.args[1], c.args[0]] }) : systemctl({ ...c, args: ['list-units'] }),
  journalctl: c => { const o = opt(c.args, 'u n S since p t U until'), us = [].concat(o.u ?? []).map(u => u.replace(/\.service$/, '')).map(u => ALIAS[u] ?? u); let j = c.h.journal.filter(j => (j.t ?? 0) <= c.w.time && (!us.length || us.includes(j.unit) || us.some(u => j.msg.includes(u + '.service')))).sort((a, b) => (a.t ?? 0) - (b.t ?? 0)); if (o.k) return `${c.w.stamp(c.h.bootAt)} ${c.h.name} kernel: Linux version ${c.h.kernel ?? '6.8.0-51-generic'}`; if (o.n) j = j.slice(-o.n); if (o.r) j = [...j].reverse(); return j.length ? j.map(x => jl(c, x)).join('\n') : '-- No entries --'; },
  dmesg: c => needRoot(c, 'dmesg: read kernel buffer failed: Operation not permitted') ?? c.h.fs.mounts.filter(m => c.h.fs.free(m) < 65536).map(m => `EXT4-fs (dm-0): Delayed block allocation failed for ${m.at}: error 28 (No space left on device)`).join('\n'),
  nginx: c => { if (!c.h.units.nginx) return err('nginx: command not found', 127); const o = opt(c.args, 's c g'); const no = needRoot(c, 'nginx: [emerg] open() "/run/nginx.pid" failed (13: Permission denied)'); if (o.v || o.V) return err('nginx version: nginx/1.24.0 (Ubuntu)', 0); if (no) return no; if (o.t || o.T) { try { nginx.load(c.fs); } catch (e) { return err(`nginx: [emerg] ${e.message}\nnginx: configuration file /etc/nginx/nginx.conf test failed`); } const tl = c.h.tlsCheck?.(); if (tl) return err(`${tl}\nnginx: configuration file /etc/nginx/nginx.conf test failed`); return { err: 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful', out: o.T ? c.fs.read('/etc/nginx/nginx.conf') + Object.values(c.fs.get('/etc/nginx/conf.d').c).map(n => n.data).join('\n') : '', code: 0 }; } if (o.s) return systemctl({ ...c, args: [o.s === 'reload' ? 'reload' : 'stop', 'nginx'] }); return systemctl({ ...c, args: ['start', 'nginx'] }); },
  logrotate: c => { const no = needRoot(c); if (no) return no; const o = opt(c.args, 's'); if (o.d) return c.w.rotates(c.h) ? 'considering log /var/log/shop/*.log\n  log needs rotating' : 'Handling 0 logs'; if (c.w.rotates(c.h) && (o.f || true)) { const p = c.h.shop?.log ?? '/var/log/shop/shop.log', n = c.fs.get(p); if (n && (o.f || (n.size ?? 0) > 1e8)) { c.fs.put(c.fs.real(p) + '.1.gz', file('', { size: Math.min(c.fs.size(n) * .05, 4e8), o: n.o })); n.data = ''; delete n.size; } return ''; } return ''; },
  netplan: c => { const v = c.args[0]; if (v === 'get') return c.sh.call(['cat', '/etc/netplan/01-netcfg.yaml']); const no = needRoot(c, 'ERROR: netplan needs to be run as root'); if (no) return no; if (!/^(apply|try|generate)$/.test(v ?? '')) return err('usage: netplan {apply,try,generate,get}'); if (v === 'generate') { const n = c.h.readNet(); return n.err ? err(n.err) : ''; } const e = c.h.netFromFile(); if (e) return err(e); return v === 'try' ? 'Configuration accepted.' : ''; },
  ping: c => { const o = opt(c.args, 'c W i w s'), t = o._[0]; if (!t) return err('ping: usage error: Destination address required'); const ip = c.w.resolve(c.h, t); if (!ip) return err(`ping: ${t}: Name or service not known`, 2); const r = c.w.reach(c.h, ip), n = Math.min(+(o.c ?? 3), 10); if (r === 'noroute') return err('ping: connect: Network is unreachable', 2); return { out: `PING ${t} (${ip}) 56(84) bytes of data.\n` + (r === 'ok' ? Array.from({ length: n }, (_, i) => `64 bytes from ${ip}: icmp_seq=${i + 1} ttl=64 time=0.${31 + i * 7 % 20} ms\n`).join('') : '') + `\n--- ${t} ping statistics ---\n${n} packets transmitted, ${r === 'ok' ? n : 0} received, ${r === 'ok' ? 0 : 100}% packet loss`, code: r === 'ok' ? 0 : 1 }; },
  nc: c => { const o = opt(c.args, 'w'), [t, p] = o._, ip = c.w.resolve(c.h, t ?? ''); if (!ip) return err(`nc: getaddrinfo for host "${t}" port ${p}: Name or service not known`); const r = c.w.reach(c.h, ip, +p); return r === 'ok' ? { out: '', err: `Connection to ${t} ${p} port [tcp/*] succeeded!`, code: 0 } : err(`nc: connect to ${t} port ${p} (tcp) failed: ${reachMsg[r]}`); },
  telnet: c => { const [t, p = 23] = c.args, ip = c.w.resolve(c.h, t), r = ip ? c.w.reach(c.h, ip, +p) : 'noroute'; return r === 'ok' ? `Connected to ${t}.\nConnection closed.` : err(`telnet: Unable to connect to remote host: ${reachMsg[r]}`); },
  dig: c => { const a = c.args.filter(x => !/^(\+(?!short)\S*|A|IN)$/.test(x)), s = a.find(x => x[0] === '@'), n = a.find(x => !/^[+@-]/.test(x)); if (!n) return err('usage: dig [@server] name [+short]'); return dig(c, n, a.includes('+short'), s?.slice(1)); },
  nslookup: c => { const r = dig(c, c.args[0] ?? '', true, c.args[1]); if (r.err) return r; return r ? `Server:\t\t10.0.10.2\n\nName:\t${c.args[0]}\nAddress: ${r.trim().split('\n').pop()}` : err(`** server can't find ${c.args[0]}: NXDOMAIN`); },
  resolvectl: c => 'Link 2 (eno1)\n    Current DNS Server: 10.0.10.2\n    DNS Domain: ' + DOMAIN,
  traceroute: c => { const t = c.args.at(-1), ip = c.w.resolve(c.h, t ?? ''); if (!ip) return err(`${t}: Name or service not known`); const same = c.h.addrs.some(a => inNet(ip, a)), r = c.w.reach(c.h, ip); return `traceroute to ${t} (${ip}), 30 hops max\n${same ? '' : ` 1  ${c.h.gw ?? '* * *'}  0.4 ms\n`} ${same ? 1 : 2}  ${r === 'ok' ? `${ip}  0.6 ms` : '* * *'}`; },
  ss: c => { const l = c.w.listeners(c.h); return table([['State', 'Local Address:Port', 'Process'], ...l.map(([p, n]) => ['LISTEN', '0.0.0.0:' + p, n]), ...(c.args.some(a => /l/.test(a)) || !c.h.pg ? [] : [['ESTAB', `10.0.20.21:5432`, `(${c.w.last?.db.conns ?? 0} connections from the shop servers)`]])]); },
  rndc: c => { const no = needRoot(c); if (no) return no; if (!c.h.units.named) return err('rndc: connect failed: 127.0.0.1#953: connection refused'); if (/^(reload|reconfig)$/.test(c.args[0])) { const r = systemctl({ ...c, args: ['reload', 'named'] }); return r.code ? r : 'server reload successful'; } if (c.args[0] === 'status') return 'server is up and running'; return ''; },
  'named-checkzone': c => { const t = c.fs.read(c.path(c.args[1] ?? '')); if (t === undefined) return err('usage: named-checkzone zone file'); const z = c.w.parseZone(t); return z.err ? err(`zone ${c.args[0]}/IN: ${z.err}\nzone ${c.args[0]}/IN: not loaded due to errors.`) : `zone ${c.args[0]}/IN: loaded serial ${/(\d+)\s*;\s*serial/.exec(t)?.[1] ?? 1}\nOK`; }, 'named-checkconf': () => '',
  reboot: c => { const no = needRoot(c, 'Call to Reboot failed: Access denied. Try it with sudo.'); if (no) return no; if (c.h.name === 'ws01') return err('This is your own workstation. Restarting it would end your session, so the game skips it.'); c.h.reboot(); return ''; },
  poweroff: c => { const no = needRoot(c); if (no) return no; if (c.h.name === 'ws01') return err('This is your own workstation.'); c.h.on = false; return ''; },
  shutdown: c => c.sh.call([c.args.includes('-r') ? 'reboot' : 'poweroff']),
  console: c => { if (c.h.name !== 'ws01') return err('The console server is reachable from your workstation, ws01.'); const n = c.args[0], h = c.w.hosts[n]; if (!h || /^(ws01|desk07)$/.test(n)) return err(`console: no such console '${n ?? ''}'. Try: ${Object.keys(c.w.hosts).filter(k => !/^(ws01|desk07)$/.test(k)).join(' ')}`); if (!h.on) return err(`[Connected to ${n}: no signal. The server is powered off.]`); c.sh.login(h, 'ops'); c.sh.s.via = 'console'; return `[Connected to the serial console of ${n}. Type exit to leave.]`; },
  psql: c => {
    if (!c.h.pg && !c.args.includes('-h')) return err('psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: No such file or directory\n\tIs the server running locally and accepting connections on that socket?', 2);
    const o = opt(c.args, 'c U h p d f'); const db = c.w.hosts.db01; if (o.h) { const ip = c.w.resolve(c.h, o.h), r = ip && c.w.reach(c.h, ip, 5432); if (r !== 'ok') return err(`psql: error: connection to server at "${o.h}", port 5432 failed: ${reachMsg[r] ?? 'could not translate host name'}`, 2); }
    if (!db.units.postgresql.active) return err('psql: error: connection to server failed: Connection refused', 2);
    const u = o.U ?? c.s.user; if (!/^(postgres|ops|shop)$/.test(u)) return err(`psql: error: FATAL:  role "${u}" does not exist (try: sudo -u postgres psql shop)`, 2);
    if (o.c || c.stdin || o.f) { const q = o.c ? [].concat(o.c) : [o.f ? c.fs.read(c.path(o.f)) ?? '' : c.stdin]; let out = ''; for (const x of q) out += sql(c.w, x, u); return out; }
    c.s.mode = 'psql'; c.s.role = u; c.s.buf = ''; return `psql (16.4)\nType "help" for help, \\q to quit.\n`;
  },
  pg_ctl: () => err('Use systemctl restart postgresql on this server.'),
  ...gitCommands, ...dockerCommands, ...cloudCommands, ...kubeCommands, ...opsCommands,
};
setNames([...Object.keys(commands), ...Object.keys(toolCommands)]);

const CATS = ['shoes', 'lamps', 'garden', 'toys', 'coffee'];
const tab = (h, rows) => { const all = [h, ...rows].map(r => r.map(String)), w = h.map((_, i) => Math.max(...all.map(r => r[i].length))); return all.map(r => ' ' + r.map((x, i) => x.padEnd(w[i])).join(' | ')).join('\n').replace('\n', '\n' + w.map(x => '-'.repeat(x + 2)).join('+') + '\n') + `\n(${rows.length} row${rows.length === 1 ? '' : 's'})\n\n`; };
export function sql(w, text, role = 'postgres') {
  let out = '';
  for (let q of text.split(/;(?=(?:[^']*'[^']*')*[^']*$)/).flatMap(x => x.trim().startsWith('\\') ? x.trim().split('\n') : [x.trim()])) if (q) out += one(w, q.replace(/\s+/g, ' ').trim(), role);
  return out;
}
function one(w, q, role) {
  const pg = w.hosts.db01.pg, m = w.measure(), l = q.toLowerCase(), E = s => `ERROR:  ${s}\n`; let x;
  const idx = () => pg.indexes.map(i => [i.name, 'index', i.table, i.cols.join(', ')]);
  if (/^\\d[t]?$/.test(l) || l === '\\dt+') return tab(['Name', 'Type', 'Size'], [['customers', 'table', '412 MB'], ['orders', 'table', '2210 MB'], ['products', 'table', '26 GB']]);
  if (/^\\di/.test(l) || /from pg_indexes/.test(l)) return tab(['Name', 'Type', 'Table', 'Columns'], idx());
  if (/^\\d\+? products/.test(l)) return ` Table "public.products"\n  Column  |  Type\n----------+---------\n id       | bigint\n name     | text\n category | text\n price    | numeric\n stock    | integer\nIndexes:\n${pg.indexes.filter(i => i.table === 'products').map(i => `    "${i.name}" ${i.unique ? 'PRIMARY KEY, ' : ''}btree (${i.cols.join(', ')})`).join('\n')}\n\n`;
  if (/^\\(l|du|conninfo|x|timing)/.test(l)) return 'You are connected to database "shop".\n';
  if (l[0] === '\\') return `invalid command ${q.split(' ')[0]}\n`;
  if (/pg_stat_activity/.test(l)) { if (/count/.test(l)) return tab(['count'], [[m.db.conns + 3]]); const n = Math.min(m.db.conns, 12), busy = m.db.rho > .8; return tab(['pid', 'client_addr', 'state', 'seconds', 'query'], Array.from({ length: n }, (_, i) => [2210 + i, `10.0.20.${11 + i % 2}`, busy || i < n * m.db.rho ? 'active' : 'idle', busy ? (2 + i * .4).toFixed(1) : '0.0', `SELECT * FROM products WHERE category = '${CATS[i % 5]}' ORDER BY price`])); }
  if (/pg_stat_statements/.test(l)) return tab(['query', 'calls', 'mean_exec_time', 'rows'], [['SELECT * FROM products WHERE category = $1 ORDER BY price', '8812043', w.indexed() ? '2.0' : '20.3', '48'], ['SELECT * FROM products WHERE id = $1', '4120993', '0.4', '1'], ['INSERT INTO orders ...', '88120', '0.9', '1']]);
  if (/^explain/.test(l) && /category/.test(l)) return tab(['QUERY PLAN'], w.indexed() ? [['Index Scan using ' + pg.indexes.find(i => i.cols[0] === 'category').name + ' on products  (cost=0.43..92.10 rows=48)'], ['  Index Cond: (category = \'shoes\'::text)'], ['Execution Time: 2.0 ms']] : [['Sort  (cost=48211.40..48211.52 rows=48)'], ['  Sort Key: price'], ['  ->  Seq Scan on products  (cost=0.00..48210.06 rows=48)'], ['        Filter: (category = \'shoes\'::text)'], ['        Rows Removed by Filter: 2399952'], ['Execution Time: 20.3 ms']]);
  if (/^explain/.test(l)) return tab(['QUERY PLAN'], [['Index Scan using products_pkey on products  (cost=0.43..8.45 rows=1)']]);
  if ((x = /^create (unique )?index (concurrently )?(?:if not exists )?(?:(\w+) )?on (?:public\.)?(\w+)(?: using \w+)? ?\(([^)]+)\)/.exec(l))) { const cols = x[5].split(',').map(s => s.trim().split(' ')[0]); if (!/^(products|orders|customers)$/.test(x[4])) return E(`relation "${x[4]}" does not exist`); if (x[4] === 'products') { const bad = cols.find(c => !/^(id|name|category|price|stock)$/.test(c)); if (bad) return E(`column "${bad}" does not exist`); } if (x[1] && cols[0] === 'category') return E('could not create unique index\nDETAIL:  Key (category)=(shoes) is duplicated.'); const name = x[3] ?? `${x[4]}_${cols.join('_')}_idx`; if (pg.indexes.some(i => i.name === name)) return E(`relation "${name}" already exists`); pg.indexes.push({ name, table: x[4], cols }); w.note(x[2] ? 'index-online' : 'index-locked', name); if (!x[2]) w.note('lock', 'products'); return 'CREATE INDEX\n'; }
  if ((x = /^drop index (?:concurrently )?(?:if exists )?(\w+)/.exec(l))) { const i = pg.indexes.findIndex(i => i.name === x[1]); if (i < 0) return E(`index "${x[1]}" does not exist`); pg.indexes.splice(i, 1); return 'DROP INDEX\n'; }
  if (/^show max_connections/.test(l)) return tab(['max_connections'], [[pg.max]]);
  if ((x = /^alter system set max_connections (?:=|to) ?'?(\d+)/.exec(l))) { if (role !== 'postgres') return E('permission denied to set parameter "max_connections"'); pg.maxNext = Math.min(+x[1], 500); return 'ALTER SYSTEM\n'; }
  if (/pg_reload_conf/.test(l)) { w.hosts.db01.units.postgresql.reload?.(); return tab(['pg_reload_conf'], [['t']]); }
  if (/^(vacuum|analyze)/.test(l)) return l.split(' ')[0].toUpperCase() + '\n';
  if (/^(drop table|truncate|delete from|drop database)/.test(l)) return E('permission denied: the game protects customer data. In real life, this would be a very bad day.');
  if (/^select count\(\*\) from products/.test(l)) return tab(['count'], [['2400000']]);
  if (/^select .* from products/.test(l)) return tab(['id', 'name', 'category', 'price'], [[1, 'Trail shoe', 'shoes', '89.00'], [2, 'Desk lamp', 'lamps', '34.50'], [3, 'Watering can', 'garden', '18.00']]);
  if (/^select (1|now\(\)|version\(\))/.test(l)) return tab(['result'], [[/version/.test(l) ? 'PostgreSQL 16.4' : /now/.test(l) ? w.stamp() : 1]]);
  if ((x = /pg_(terminate|cancel)_backend/.exec(l))) return tab([x[0]], [['t']]);
  return /^(select|insert|update|alter|with|begin|commit)/.test(l) ? 'This statement is not simulated. The products table, pg_stat_activity, pg_stat_statements, EXPLAIN, CREATE INDEX and max_connections are.\n' : E(`syntax error at or near "${q.split(' ')[0]}"`);
}
