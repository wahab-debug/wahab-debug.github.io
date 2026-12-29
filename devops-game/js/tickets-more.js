// The second half of every stage. Same rules as tickets.js: each ticket breaks the world
// in setup() and judges only the result, so any fix that really works counts.
import { file, dir, G } from './sim/fs.js';
import { DOMAIN, inNet as inCidr } from './sim/world.js';
import { Shell } from './sim/shell.js';
import { Repo } from './sim/git.js';
import { Docker } from './sim/docker.js';
import { Cloud } from './sim/cloud.js';
import { Kube } from './sim/k8s.js';
import { pct, goal, shopGoal, web, fill, debugLog } from './kit.js';

const WEBS = ['web01', 'web02'];
const env = (h, k, v) => { const f = h.fs.get('/etc/shop/shop.env'); f.data = new RegExp(`^${k}=`, 'm').test(f.data) ? f.data.replace(new RegExp(`^${k}=.*$`, 'm'), `${k}=${v}`) : f.data + `${k}=${v}\n`; };
const restartShop = h => { h.stop('shop'); h.start('shop'); };
// What the shop service would say if systemd started it now, without changing anything.
const wouldStart = h => { const u = h.units.shop, keep = h.shop; const e = u.check?.(); h.shop = keep; return !e; };
const unitUser = h => /^User=(\S+)/m.exec(h.fs.read('/etc/systemd/system/shop.service') ?? '')?.[1] ?? 'root';
const daysLeft = (w, h) => w.hoursLeft(h) / 24;

// ---- a settings repository with a pipeline, as in the "A deploy broke the shop" ticket
const envText = (o = {}) => `# Shop application settings. Deployed by the pipeline.\nPORT=8080\nWORKERS=${o.w ?? 4}\nLOG_LEVEL=${o.log ?? 'info'}\nLOG_FILE=/var/log/shop/shop.log\nDB_HOST=${o.db ?? '10.0.20.21'}\nDB_PORT=5432\n${o.pay ? '\n# Payments\n' + o.pay : ''}`;
const README = '# shop-config\n\nSettings for the shop. Every push to main is deployed to web01 and web02.\nThe pipeline reads shop.env from the top folder of the repository.\n';
function shopRepo(w, files) {
  const r = w.git = new Repo(w, w.hosts.ws01, '/home/ops/shop-config', { 'README.md': README, ...files }); r.runs = 520;
  r.deploy = f => { const e = f['shop.env']; if (e === undefined) return `remote: Pipeline #${++r.runs} failed: shop.env is missing in the top folder. Nothing was deployed.`; for (const n of WEBS) { const h = web(w, n); h.fs.get('/etc/shop/shop.env').data = e; restartShop(h); } return `remote: Pipeline #${++r.runs}: deployed main to web01 and web02. Health check: ${w.measure().fail < .01 ? 'passed' : 'FAILED'}`; };
  r.onPush = (b, f) => b === 'main' ? r.deploy(f) : `remote: Branch ${b} saved. Only main is deployed.`; return r;
}
// Deploys main as tonight's pipeline would, measures, and puts the servers back as they were.
function nextDeploy(w, test = () => w.measure().fail < .01) {
  const r = w.git, f = r.tree(r.remote.main), keep = WEBS.map(n => web(w, n).fs.read('/etc/shop/shop.env')), runs = r.runs; const msg = r.deploy(f), ok = !/failed/.test(msg) && test();
  WEBS.forEach((n, i) => { const h = web(w, n); if (h.fs.read('/etc/shop/shop.env') !== keep[i]) { h.fs.get('/etc/shop/shop.env').data = keep[i] ?? ''; restartShop(h); } }); r.runs = runs; return ok;
}
const mainEnv = w => w.git.tree(w.git.remote.main)['shop.env'] ?? '';
const inMain = (w, msg) => w.git.log(w.git.remote.main).some(c => c.msg === msg);
const noMarkers = w => !Object.values(w.git.tree(w.git.remote.main)).some(t => /^(<{7}|>{7}|={7})/m.test(t));

// ---- app01, the container host
function app01(w, images) { const h = w.hosts.app01 ?? w.add('app01', '10.0.20.31', { port: 7, users: { ops: ['ops', 'adm', 'sudo', 'docker'] } }); h.unit('docker', { desc: 'Docker Application Container Engine' }); h.docker = new Docker(w, h, images); return h; }
const answers = (w, port, body) => { const r = w.http(w.hosts.ws01, '10.0.20.31', port); return r.code === 200 && (!body || body.test(r.body)); };
const steady = c => c?.running && !c.restarting;
const lasts = c => /^(always|unless-stopped)$/.test(c?.restart ?? '');
const onPort = (w, port) => w.hosts.app01.docker.containers.find(c => (c.running || c.restarting) && c.ports.some(p => p[0] === port));
const redis = { size: '117MB', expose: { '6379/tcp': {} }, run: (e, c) => ({ listen: 6379, log: c.listen ? undefined : 'Ready to accept connections tcp' }) };

// ---- Terraform code in ~/infra on the workstation
const TF = '/home/ops/infra';
function infra(w, files, state, more = {}) { w.hosts.ws01.fs.put(TF, dir(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, file(v, { o: 'ops' })])), { o: 'ops' })); w.tf = { dir: TF, lost: [], need: { aws_instance: ['ami', 'instance_type'], aws_db_instance: ['identifier', 'engine', 'instance_class'], aws_security_group: ['name'] }, state, ...more }; }
const plan = (w, mk) => { const s = mk('ws01', 'ops'); s.s.cwd = TF; return s.exec('terraform plan').out + s.exec('terraform plan').err; };
const tfKeys = (w, pre) => Object.keys(w.tf.state).filter(k => k.startsWith(pre));
const lost = (w, pre) => w.tf.lost.some(x => x.k.startsWith(pre));

// ---- the Kubernetes cluster, with manifests in ~/k8s on the workstation
function cluster(w, images, deps, svcs = {}) {
  const K = w.k8s = new Kube(w, images); K.svcs = svcs; for (const [spec] of deps) K.apply(spec); for (let i = 0; i < 40; i++) { w.time++; K.tick(); }
  for (const [spec, next] of deps) if (next) K.apply({ ...spec, ...next }); for (let i = 0; i < 150; i++) { w.time++; K.tick(); } for (const d of Object.values(K.deps)) d.at -= 86400 * 9; return K;
}
const svcYaml = (n, x) => ({ apiVersion: 'v1', kind: 'Service', metadata: { name: n }, spec: { type: x.type, selector: x.selector, ports: [{ port: x.port, targetPort: x.target }] } });
const writeK8s = (w, yaml, file_, docs) => { const h = w.hosts.ws01; if (!h.fs.raw('/home/ops/k8s')) h.fs.put('/home/ops/k8s', dir({}, { o: 'ops' })); h.fs.put('/home/ops/k8s/' + file_, file(docs.map(d => yaml.dump(d)).join('---\n'), { o: 'ops' })); };
const readK8s = (w, yaml, f) => { try { return yaml.parseAll(w.hosts.ws01.fs.read('/home/ops/k8s/' + f) ?? ''); } catch { return []; } };
const rolledOut = (K, n) => { const d = K.deps[n]; return d && K.podsOf(d, K.rs(d)).filter(p => p.ready).length >= d.replicas && K.podsOf(d).length === d.replicas; };
const kubeBase = { 'northbeam/checkout:2.4.0': { mem: 92, port: 8080, logs: ['checkout 2.4.0 starting'] } };
const checkoutDep = { name: 'checkout', replicas: 3, image: 'northbeam/checkout:2.4.0', port: 8080, limit: '128Mi', request: '96Mi', env: {}, labels: { app: 'checkout' }, strategy: { surge: 1, unavailable: 0 } };

export const MORE = [
  // ---------------- 1 Linux ----------------
  {
    id: 'env-perms', level: 1, title: 'The shop will not start after the audit', from: 'sara', prio: 'Critical', mins: 10,
    text: 'The security audit was last night, and the servers were restarted afterwards. Since then the shop shows an error page. The auditors said they "only tightened some permissions". Please bring it back without undoing their work.',
    want: ['The shop works on web01 and web02', 'It starts by itself after the next restart'],
    hint: 'Ask systemd why the service failed, then check who the service runs as and whether that user can open its settings.',
    talk: { sara: 'The auditors left at midnight. They were very proud of their checklist.', mira: 'shop.env has the database password in it. That is why the auditors touched it. It must not be readable by every user on the server.', jonas: 'The service file says which user runs the shop. Look at /etc/systemd/system/shop.service.' },
    setup(w) {
      for (const n of WEBS) {
        const h = web(w, n), f = h.fs.get('/etc/shop/shop.env'); env(h, 'DB_PASSWORD', 'Wint3r-Sale-2027'); Object.assign(f, { m: '600', o: 'root', g: 'root' });
        const base = h.units.shop.check; h.units.shop.check = () => { const u = unitUser(h); if (new Shell(w, n, u).canRead('/etc/shop/shop.env')) return 'shop: open /etc/shop/shop.env: permission denied'; return base(); };
        h.stop('shop'); h.start('shop'); h.reboot(); h.boot();
      }
    },
    goals(w) { return [shopGoal(w), goal(WEBS.every(n => web(w, n).units.shop.enabled && wouldStart(web(w, n))), 'It starts by itself after a restart', 'After a restart, the shop would fail to start on one of the servers')]; },
    extras(w) {
      const ok = n => { const f = web(w, n).fs.get('/etc/shop/shop.env'); return f && !(+f.m.slice(-1) & 4) && !f.acl?.['www-data']; };
      return [goal(WEBS.every(ok), 'The password file is not readable by every user', 'shop.env can be read by every user on the server again, password included'), goal(WEBS.every(n => unitUser(web(w, n)) !== 'root'), 'The shop does not run as root', 'The shop now runs as root, so a bug in it can change anything on the server')];
    },
    review: 'The audit made shop.env readable only by root. The shop runs as the user shop, so it could not read its own settings and stopped at boot. The right fix gives exactly that one user, or its group, read access.',
    ways: ['chown root:shop and chmod 640, so only the shop group can read it', 'Give the one user access with setfacl -m u:shop:r', 'chmod 644 works, and shows the password to every user again', 'Running the service as root works, and gives a bug in the shop the keys to the server'],
  },
  {
    id: 'ghost-disk', level: 1, title: 'The disk is full, but nothing is on it', from: 'mira', prio: 'High', mins: 10,
    text: 'web02 ran out of disk yesterday, so I deleted its big shop log. df still says 100% full, and about half of the shop pages fail. du finds almost nothing. I am confused. Can you sort it out?',
    want: ['The shop works for customers', 'It still works 24 hours from now'],
    hint: 'A deleted file only frees its space when the last program that has it open lets go. lsof +L1 lists such files.',
    talk: { mira: 'I used rm on /var/log/shop/shop.log. It was huge. The file is gone, I checked.', jonas: 'I may have left debug logging on for web02 as well. Sorry.', sara: 'Some customers say the shop works, others get an error. Refreshing sometimes helps.' },
    setup(w) { const h = web(w, 'web02'); debugLog(w, h); fill(h); h.fs.remove('/var/log/shop/shop.log', () => 'shop');
      const base = h.units.shop.check; h.units.shop.check = () => { const e = base(); if (!e && h.shop.log !== '/dev/null' && !h.fs.get(h.shop.log) && h.fs.get('/var/log/shop')) h.fs.put(h.shop.log, file('', { o: 'shop' })); return e; }; h.say('shop', 'ERROR write /var/lib/shop/sessions/9a1f: no space left on device'); },
    goals(w) { const m = w.measure(), live = (m.pool ?? []).filter(p => p.st === 'ok').map(p => web(w, p.name)), left = Math.min(Infinity, ...live.map(h => w.hoursLeft(h))); return [shopGoal(w, m), goal(live.length > 1 && left > 24, 'It will still work in 24 hours', live.length < 2 ? 'Only one shop server is left in service' : `A disk on a shop server fills up again in about ${Math.floor(left)} hours`)]; },
    extras(w) { const h = web(w, 'web02'), m = h.fs.mounts[0]; return [goal(h.fs.used(m) / m.size < .9, 'web02 has free disk space again', 'web02 is still nearly full'), goal(daysLeft(w, h) > 30, 'The cause is fixed, not just the symptom', 'The shop log on web02 still grows by about 20 GB a day'), goal(h.bootAt < w.t0, 'You did not need to restart the whole server', 'You restarted web02. Restarting only the shop service is enough to free the space')]; },
    review: 'rm removes the name of a file, not its data. The shop still had the log open and kept writing into it, so the space stayed in use. Restarting the shop releases it. Debug logging was the reason it grew so fast.',
    ways: ['Restart the shop on web02 and set LOG_LEVEL=info', 'Find the file with lsof +L1, then restart the service that holds it', 'Rebooting web02 also frees the space, with more downtime', 'Next time, empty a log with truncate -s 0 instead of deleting it'],
  },
  {
    id: 'new-colleague', level: 1, title: 'Give Priya access to the web servers', from: 'mira', prio: 'Normal', mins: 15,
    text: 'Priya starts in the team today. Please give her an account on web01 and web02, so she can log in with her SSH key. Her public key is in ~/priya.pub on your workstation. She should read the logs, but she does not get root yet.',
    want: ['Priya can log in to web01 and web02 with her key', 'She can read the logs in /var/log', 'She cannot use sudo'],
    hint: 'Create the account with a home folder, then put the key in ~/.ssh/authorized_keys. sudo does not apply to a > redirection, so use sudo tee. Check the result with sudo ls -la.',
    talk: { mira: 'On our servers, the group adm can read the system logs. sudo is the group for root access. Priya gets that in a month.', jonas: 'Keys go in ~/.ssh/authorized_keys in the user\'s home folder. One key per line.', lin: 'Priya\'s laptop is already in the office network. Nothing to do on the firewall.' },
    setup(w) {
      w.hosts.ws01.fs.put('/home/ops/priya.pub', file('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK7pr1yaSh4hN0rthb3amKey priya@laptop\n', { o: 'ops' }));
      for (const n of WEBS) { const h = web(w, n); h.fs.put('/var/log/shop', dir(h.fs.raw('/var/log/shop').c, { o: 'shop', g: 'adm', m: '750' })); h.fs.get('/var/log/syslog').g = 'adm'; h.fs.get('/var/log/syslog').m = '640'; }
    },
    goals(w) {
      const KEY = 'AAAAC3NzaC1lZDI1NTE5AAAAIK7pr1yaSh4hN0rthb3amKey', why = {};
      const login = n => { const h = web(w, n), f = h.fs, u = h.users.priya; if (!u) return why[n] = `${n} has no user priya`, false; const home = f.get('/home/priya'), s = f.get('/home/priya/.ssh'), k = f.get('/home/priya/.ssh/authorized_keys');
        if (!home || !s || !k) return why[n] = `${n} has no /home/priya/.ssh/authorized_keys`, false; if (!(f.read('/home/priya/.ssh/authorized_keys') ?? '').includes(KEY)) return why[n] = `The key in authorized_keys on ${n} is not Priya's`, false;
        const loose = x => !['priya', 'root'].includes(x.o) || /[2367]/.test(x.m.slice(-2)); if ([home, s, k].some(loose)) return why[n] = `sshd on ${n} refuses the key: the folder or file is not owned by priya, or others can change it`, false;
        return true; };
      const all = WEBS.map(login), logs = WEBS.every(n => web(w, n).users.priya && !new Shell(w, n, 'priya').canRead('/var/log/syslog') && !new Shell(w, n, 'priya').canRead('/var/log/shop/shop.log'));
      return [goal(all.every(Boolean), 'Priya can log in on both servers', Object.values(why)[0] ?? 'Priya cannot log in yet'), goal(logs, 'She can read the logs', 'Priya cannot read /var/log/syslog or the shop log yet'), goal(WEBS.every(n => !(web(w, n).users.priya ?? []).includes('sudo')), 'She has no root access', 'Priya is in the group sudo, so she has root access')];
    },
    extras(w) { return [goal(WEBS.every(n => { const k = web(w, n).fs.get('/home/priya/.ssh/authorized_keys'); return k && !(+k.m.slice(-1) & 4) && !(+k.m.slice(-2, -1) & 4); }), 'Her key file is private', 'authorized_keys can be read by other users. Use chmod 600'), goal(WEBS.every(n => web(w, n).users.priya?.[0] === 'priya'), 'She has her own private group', 'Priya\'s main group is shared with other users')]; },
    review: 'An account that works needs three things: the user, the right groups, and a key file that sshd trusts. Files made with sudo belong to root, and sshd is strict about who may change ~/.ssh. Group adm gives read access to logs without root.',
    ways: ['useradd -m -G adm priya, then copy the key, then chown -R priya:priya /home/priya/.ssh', 'Pipe the key: cat priya.pub | ssh web01 "sudo tee /home/priya/.ssh/authorized_keys"', 'Do both servers in one for loop', 'adduser priya, then adduser priya adm'],
  },
  // ---------------- 2 Networking ----------------
  {
    id: 'moved-cable', level: 2, title: 'The shop is slow since the weekend', from: 'sara', prio: 'High', mins: 15,
    text: 'Since this morning the shop is slow and some customers get errors. Facilities tidied the cables in the server room on Saturday. They swear they put every cable back where it was.',
    want: ['web02 serves customers again', 'Customers get no errors'],
    hint: 'If a server has the right address but nobody can reach it, check which switch port its cable is really in, and which VLAN that port belongs to.',
    talk: { sara: 'Saturday was quiet, so nobody noticed. Monday morning is our busiest time.', lin: 'The switch knows which MAC address it sees on which port: ssh sw01, then show mac address-table. web02 should be on port 3. The servers are in VLAN 20.', mira: 'web02 itself looks fine from its console. Right address, shop running. It just cannot talk to anyone.' },
    setup(w) { w.traffic = { legit: 220, bot: 0 }; web(w, 'web02').port = 14; },
    goals(w) { const m = w.measure(), on = (m.pool ?? []).some(p => p.name === 'web02' && p.st === 'ok'); return [goal(on, 'web02 serves customers again', 'lb01 still cannot reach web02'), shopGoal(w, m)]; },
    extras(w) { const p = w.switch.ports[web(w, 'web02').port], s = w.switch.saved && JSON.parse(w.switch.saved)[web(w, 'web02').port]; return [goal(s && s.vlan === p.vlan, 'The switch keeps the change after a restart', 'The change is only in the running configuration. Save it with write memory'), goal(/web02/.test(p.desc), 'The port is labelled with what is plugged in', `Port ${web(w, 'web02').port} is still labelled "${p.desc}"`)]; },
    review: 'The cable for web02 went back into port 14 instead of 3. Port 14 is in the guest Wi-Fi VLAN, so web02 was alone in another network. The address was right, but layer 2 was wrong, and lb01 took web02 out of service by itself.',
    ways: ['Put port 14 into VLAN 20 on sw01 and label it', 'Find the port with show mac address-table, compare with show interfaces status', 'Always finish with write memory, or the switch forgets after a restart'],
  },
  {
    id: 'lost-gateway', level: 2, title: 'I locked myself out of web02', from: 'jonas', prio: 'Normal', mins: 15,
    text: 'I added a second DNS server to the network settings on web02 and ran netplan apply. Since then SSH to web02 times out from the office, and its backup job says it cannot resolve any name. The shop still works. Can you get me back in?',
    want: ['The office can reach web02 again', 'web02 can resolve names', 'It stays that way after a restart'],
    hint: 'web02 is in 10.0.20.0/24, the office is in 10.0.10.0/24. A server answers another network only through its default gateway. Without SSH, use the console from your workstation.',
    talk: { jonas: 'I only changed the nameservers block. Maybe I deleted a few lines around it, the editor was small.', mira: '"console web02" from your workstation works without the network. The gateway for the server network is 10.0.20.1.', lin: 'The second DNS server Jonas wanted is 10.0.10.3. It is not built yet, so it does not answer.' },
    setup(w) { const h = web(w, 'web02'); h.fs.get('/etc/netplan/01-netcfg.yaml').data = 'network:\n  version: 2\n  ethernets:\n    eno1:\n      dhcp4: false\n      addresses:\n        - 10.0.20.12/24\n      nameservers:\n        addresses: [10.0.10.2, 10.0.10.3]\n'; h.netFromFile(); },
    goals(w) {
      const h = web(w, 'web02'), ws = w.hosts.ws01, a = [h.addrs, h.gw], n = h.readNet(); let later = false; if (!n.err) { h.addrs = n.addrs; h.gw = n.gw; later = w.reach(ws, '10.0.20.12', 22) === 'ok' && w.reach(h, '10.0.10.2', 53) === 'ok' && w.reach(w.hosts.lb01, '10.0.20.12', 8080) === 'ok'; [h.addrs, h.gw] = a; }
      return [goal(w.reach(ws, '10.0.20.12', 22) === 'ok', 'The office can reach web02', 'SSH from your workstation to web02 still times out'), goal(w.reach(h, '10.0.10.2', 53) === 'ok', 'web02 can resolve names', 'web02 still cannot reach the DNS server 10.0.10.2'), goal(later, 'It survives a restart', n.err ? 'netplan cannot read its file: ' + n.err : 'After a restart, web02 would lose its route again'), shopGoal(w)];
    },
    extras(w) { const t = web(w, 'web02').fs.read('/etc/netplan/01-netcfg.yaml') ?? ''; return [goal(/10\.0\.10\.2/.test(t), 'The main DNS server is still listed', 'The DNS server 10.0.10.2 is no longer in the netplan file'), goal(web(w, 'web02').fs.raw('/etc/netplan/01-netcfg.yaml')?.m === '600', 'The netplan file keeps safe permissions', 'netplan warns when its files can be read by other users. Keep them at 600')]; },
    review: 'When Jonas edited the nameservers, the routes block went with them. web02 still reached everything in its own subnet, so lb01 and the shop worked. Anything in another network, like the office and the DNS server, needs the default gateway.',
    ways: ['console web02, add the routes block back to netplan, netplan apply', 'ip route add default via 10.0.20.1 fixes it until the next restart only', 'netplan try applies a change and rolls it back if you lose the connection, safer next time'],
  },
  {
    id: 'lb-firewall', level: 2, title: 'Security hardened lb01 and the shop vanished', from: 'mira', prio: 'Critical', mins: 10,
    text: 'The security team switched on the firewall on lb01 ten minutes ago. Their notes say: allow SSH from the office, block the old admin port from outside. Since then the shop does not load at all. Keep the firewall on, but bring the shop back.',
    want: ['Customers can open the shop', 'The firewall on lb01 stays on'],
    hint: 'ufw checks its rules from the top, and the first rule that matches wins. sudo ufw status numbered shows the order.',
    talk: { mira: 'The old admin page ran on port 8080. Nobody uses it any more.', lin: 'Customers come from the internet, so they reach lb01 on port 80 from anywhere.', sara: 'The shop just spins and then gives up. Nothing loads.' },
    setup(w) { const lb = w.hosts.lb01; lb.ufw = { on: true, def: 'deny', rules: [{ act: 'allow', from: '10.0.10.0/24', port: 22, proto: 'tcp' }, { act: 'deny', port: 80, proto: 'tcp' }] }; },
    goals(w) { return [shopGoal(w), goal(w.hosts.lb01.ufw.on, 'The firewall is still on', 'The firewall on lb01 is switched off')]; },
    extras(w) { const lb = w.hosts.lb01; return [goal(w.firewall(lb, '198.51.100.7', 22) !== 'ok', 'SSH stays closed to the internet', 'Anyone on the internet can now try to log in to lb01 by SSH'), goal(w.firewall(lb, '198.51.100.7', 8080) !== 'ok', 'The old admin port stays closed', 'Port 8080 on lb01 is open to the internet now'), goal(!lb.ipt.length, 'The fix survives a restart', 'iptables rules on lb01 are gone after a restart unless you save them')]; },
    review: 'The rule meant for port 8080 was written for port 80. A rule added later with ufw allow 80 lands below it and never matches, because ufw stops at the first match. Replacing the wrong rule, with an allow for port 80, fixes the cause.',
    ways: ['ufw delete the deny 80 rule, allow 80/tcp, and deny 8080 as the notes meant', 'ufw insert 1 allow 80/tcp puts the allow above the mistake', 'An iptables ACCEPT rule works until the next restart', 'ufw disable brings the shop back and removes all protection'],
  },
  // ---------------- 3 On-prem ----------------
  {
    id: 'crowded-host', level: 3, title: 'The shop got slow after the migration', from: 'sara', prio: 'High', mins: 15,
    text: 'Since the weekend move to the new hypervisor, the shop is slow at lunchtime and some customers get errors. Nothing else changed, the vendor says. Please make it fast again before the lunch rush tomorrow.',
    want: ['Customers get no errors', 'Pages load in under a second'],
    hint: 'Compare how many CPUs each virtual machine has with what it had before. virsh list and virsh dominfo on hv01 tell you.',
    talk: { sara: 'Lunchtime is when the office crowd shops. About 180 requests a second.', mira: 'web01 and web02 always had 4 vCPUs each. hv01 has 32 CPUs in total. Do not overbook it.', jonas: 'ci01 is our test runner on the same host. We gave it lots of CPUs for the big build last week. We need it again tomorrow morning, please do not delete it.' },
    setup(w) { w.traffic = { legit: 180, bot: 0 }; for (const n of WEBS) web(w, n).cores = 1; const ci = w.add('ci01', '10.0.20.41', { port: 9, cores: 20, mem: 32 }); w.switch.ports[9] = { vlan: 20, up: true, desc: 'ci01' }; ci.unit('gitlab-runner', { desc: 'GitLab Runner' }); w.vms.push('ci01'); },
    goals(w) { const m = w.measure(); return [goal(m.fail < .01, 'Customers get through', `${pct(m.fail)} of customer requests fail: ${m.why || 'requests are lost'}`), goal(m.fail < .5 && m.p95 < 1000, 'Pages load in under a second', `The slowest pages take ${(m.p95 / 1000).toFixed(1)} seconds`)]; },
    extras(w) { return [goal(w.hosts.ci01.on || w.hosts.ci01.upAt, 'The test runner still runs', 'ci01 is switched off, so the developers cannot test tomorrow'), goal(web(w, 'web01').cores === web(w, 'web02').cores, 'Both web servers have the same size', 'web01 and web02 have different CPU counts, but nginx sends each the same share of traffic')]; },
    review: 'The migration gave web01 and web02 one vCPU each instead of four. Each server could handle about 65 requests a second, so 180 was too much. The CPUs they needed were taken by the test runner, which was set up much larger than usual.',
    ways: ['Shrink ci01 with virsh setvcpus, then give web01 and web02 4 vCPUs back', 'Stop ci01 for the night and grow the web servers, if nobody needs it', 'More shop workers do not help: the servers are out of CPU, not out of workers'],
  },
  {
    id: 'grow-files', level: 3, title: 'Finance cannot save scans', from: 'omar', prio: 'High', mins: 10,
    text: 'The scanner says "disk full" when it saves contracts to files01. Every scan we keep there is a signed contract, so nothing in /srv/scans may be deleted. The quarter closes on Friday and we scan about 3 GB a month.',
    want: ['files01 has free space again', 'Every scan is still there'],
    hint: 'The volume group may have space that the disk does not use yet. vgs shows it. Growing a volume is two steps: the volume, then the filesystem on it.',
    talk: { omar: 'We cannot delete or move any contract. The auditors check them every year.', mira: 'files01 is a virtual machine. When we built it, I left room in the volume group for exactly this.', lin: 'lvextend -r grows the filesystem in the same step. Without -r you need resize2fs afterwards.' },
    setup(w) {
      const h = w.add('files01', '10.0.10.8', { port: 12, disk: 100 * G, vgFree: 120 * G, users: { finance: ['finance'] } }); Object.assign(w.switch.ports[12], { vlan: 10, desc: 'files01' }); w.hosts.ws01.fs.get('/etc/hosts').data += '10.0.10.8 files01\n';
      const c = {}; for (let i = 0; i < 12; i++) c[`2026-${String(i + 1).padStart(2, '0')}`] = dir(Object.fromEntries(Array.from({ length: 4 }, (_, k) => [`contract-${i * 40 + k + 100}.pdf`, file('%PDF-1.7 scan', { size: 1.9 * G, o: 'finance' })])), { o: 'finance' });
      h.fs.put('/srv/scans', dir(c, { o: 'finance', m: '770', g: 'finance' })); h.fs.put('/srv/scans/2026-12/contract-batch-december.pdf', file('%PDF-1.7 scan', { o: 'finance' })); fill(h, '/srv/scans/2026-12/contract-batch-december.pdf'); w.scans = h.fs.du('/srv/scans');
    },
    goals(w) { const h = w.hosts.files01, m = h.fs.mounts[0], free = h.fs.free(m); return [goal(free > 10 * G, 'files01 has free space again', free < G ? 'files01 is still full' : `Only ${(free / G).toFixed(1)} GB are free`), goal(h.fs.du('/srv/scans') >= w.scans, 'Every scan is still there', 'Some scans in /srv/scans are gone. Restart the ticket to get them back')]; },
    extras(w) { const h = w.hosts.files01, free = h.fs.free(h.fs.mounts[0]); return [goal(free > 40 * G, 'There is room for at least a year', `${(free / G).toFixed(0)} GB free lasts only a few months at 3 GB a month`), goal(h.vgFree > 0, 'Some space is kept back for later', 'The volume group is now completely used, so the next emergency has no reserve')]; },
    review: 'The disk of files01 was full, but its volume group still had 120 GB free. Growing the logical volume and then the filesystem gives the space to the scans without touching a single file, and without a restart.',
    ways: ['lvextend -r -L +60G /dev/vg0/root, done in one step', 'lvextend first, then resize2fs on the same volume', 'Use only part of the free space and keep the rest for later'],
  },
  {
    id: 'patch-db', level: 3, title: 'Patch the database tonight', from: 'mira', prio: 'High', mins: 15,
    text: 'There is a security update for PostgreSQL and the kernel on db01. Tonight is our maintenance window, the shop shows a short notice, and only a few people are online. Please take a snapshot of db01 first, then patch and restart it, and make sure the shop works afterwards.',
    want: ['db01 runs the new kernel and has all updates', 'A snapshot was taken before the update', 'The shop works afterwards'],
    hint: 'Snapshots are made on hv01 with virsh. After the restart, check that the database really came back by itself.',
    talk: { mira: 'snapshot-create-as on hv01 takes a few seconds. If the update goes wrong, we go back to it.', jonas: 'Last time someone restarted db01, PostgreSQL did not come up, and we only noticed in the morning. I never found out why.', sara: 'The notice says ten minutes. Please do not make it an hour.' },
    setup(w) {
      w.traffic = { legit: 6, bot: 0 }; const h = w.hosts.db01; h.kernel = '6.8.0-51-generic'; h.units.postgresql.enabled = false;
      h.pkgs = { 'postgresql-16': { cur: '16.4-0ubuntu0.24.04.1', new: '16.6-0ubuntu0.24.04.1' }, 'linux-image-generic': { cur: '6.8.0-51.52', new: '6.8.0-64.67', kernel: '6.8.0-64-generic' }, openssl: { cur: '3.0.13-0ubuntu3.4', new: '3.0.13-0ubuntu3.7' } };
      for (const p of Object.values(h.pkgs)) { let v = p.cur; Object.defineProperty(p, 'cur', { get: () => v, set: x => { if (x !== v) w.patchedAt ??= w.time; v = x; }, enumerable: true }); }
    },
    goals(w) { const h = w.hosts.db01, old = Object.entries(h.pkgs).filter(([, p]) => p.cur !== p.new).map(x => x[0]), s = (h.snaps ?? []).filter(x => x.t <= (w.patchedAt ?? Infinity)); return [goal(h.on && !old.length && h.kernel.includes('-64-'), 'db01 is patched and restarted', !h.on ? 'db01 is still starting' : old.length ? `db01 still has old packages: ${old.join(', ')}` : 'db01 still runs the old kernel. It needs a restart'), goal(s.length && w.patchedAt, 'There is a snapshot from before the update', (h.snaps ?? []).length ? 'The snapshot was taken after the update, so it cannot undo it' : 'There is no snapshot of db01'), shopGoal(w)]; },
    extras(w) { const h = w.hosts.db01; return [goal(h.units.postgresql.enabled, 'PostgreSQL starts by itself after a restart', 'PostgreSQL is not enabled, so the next restart takes the shop down again'), goal(w.maxOutage < 300, 'The shop was back within the window', `The shop was down for ${Math.round(w.maxOutage / 60)} minutes in one go`)]; },
    review: 'A snapshot before patching is a quick way back if an update breaks the database. PostgreSQL was installed but never enabled, so it did not start after the restart. That was the mystery from last time.',
    ways: ['virsh snapshot-create-as db01 pre-patch, then apt upgrade, reboot, and systemctl enable --now postgresql', 'Enable PostgreSQL before the restart, so it comes up by itself', 'Check with systemctl status postgresql and the shop health page afterwards'],
  },
  // ---------------- 4 Web and load ----------------
  {
    id: 'slow-search', level: 4, pos: 1, title: 'Search takes seconds', from: 'jonas', prio: 'High', mins: 10,
    text: 'Since we imported the big supplier catalogue on Friday, search on the shop takes seconds and sometimes fails. Normal pages are fine. The code did not change. Please make search fast again without stopping the shop.',
    want: ['Customers get no errors', 'The slowest pages load in under a second'],
    hint: 'Ask the database what it does for one search. EXPLAIN shows whether it reads an index or the whole table.',
    talk: { jonas: 'Search runs SELECT * FROM products WHERE category = $1 ORDER BY price. The import added two million products.', mira: 'You can reach the database with: ssh db01, then sudo -u postgres psql shop. Customers buy all day, so do not lock the products table.', sara: 'People search for a category and then give up. That is lost money.' },
    setup(w) { w.traffic = { legit: 230, bot: 0 }; w.hosts.db01.cores = 2; },
    goals(w) { const m = w.measure(); return [goal(m.fail < .01, 'Customers get no errors', `${pct(m.fail)} of customer requests fail: ${m.why || 'requests are lost'}`), goal(m.fail < .5 && m.p95 < 1000, 'Pages load in under a second', `The slowest pages take ${(m.p95 / 1000).toFixed(1)} seconds`)]; },
    extras(w) { return [goal(!w.events.some(e => e.kind === 'index-locked'), 'No long lock on the products table', 'CREATE INDEX without CONCURRENTLY blocked every order while it ran'), goal(w.indexed(), 'The cause is fixed, not just hidden', 'Search still reads the whole table. More hardware only buys time until the next import')]; },
    review: 'Every search read all 2.4 million products, because there was no index on category. With the index, the database jumps straight to the 48 rows it needs. CONCURRENTLY builds it without blocking orders.',
    ways: ['CREATE INDEX CONCURRENTLY ON products (category)', 'An index on (category, price) also serves the ORDER BY', 'More vCPUs for db01 on hv01 helps for a while, without fixing the cause'],
  },
  {
    id: 'port-change', level: 4, pos: 2, title: 'Every page says 502 Bad Gateway', from: 'sara', prio: 'Critical', mins: 10,
    text: 'The shop shows "502 Bad Gateway" on every page since a few minutes ago. Jonas was doing something with ports on the shop servers. He is in a meeting now.',
    want: ['Customers can use the shop', 'Both shop servers take traffic'],
    hint: '502 comes from nginx on lb01: it cannot reach the servers behind it. Compare the port in its upstream block with the port the shop listens on.',
    talk: { sara: 'It worked at nine. At ten past, nothing.', mira: 'Jonas left a note on his desk: "moved shop to 8081, 8080 is for the new metrics exporter". Nothing about lb01.', lin: 'The firewall is fine, I checked. 8081 is open between lb01 and the web servers.' },
    setup(w) { for (const n of WEBS) { const h = web(w, n); env(h, 'PORT', '8081'); restartShop(h); } },
    goals(w) { const m = w.measure(); return [shopGoal(w, m), goal((m.pool ?? []).filter(p => p.st === 'ok').length >= 2, 'Both shop servers take traffic', 'Only one shop server takes traffic')]; },
    extras(w) { return [goal(WEBS.every(n => web(w, n).shop?.port !== 8080), 'Port 8080 stays free for the metrics exporter', 'The shop is back on 8080, so Jonas\'s exporter cannot start there'), goal(!w.hosts.lb01.units.nginx.failed, 'nginx was never left broken', 'nginx failed on a restart because of a mistake in its configuration')]; },
    review: 'The shop moved to port 8081, but nginx on lb01 still sent requests to 8080, where nothing listened. A change on one side of a connection always needs the other side too. That is why such changes deserve a checklist.',
    ways: ['Change the upstream servers in lb01 to :8081, nginx -t, then reload', 'Put PORT back to 8080, if the exporter can wait', 'sed -i "s/:8080/:8081/" on the nginx config does it in one line'],
  },
  {
    id: 'db-connections', level: 4, pos: 3, title: '"Too many connections" during the sale', from: 'jonas', prio: 'Critical', mins: 15,
    text: 'To be safe for today\'s sale I raised WORKERS on both shop servers from 4 to 40. Now a third of all requests fail, and the shop log says "too many clients already". More workers should mean more capacity, right?',
    want: ['Fewer than 1% of customer requests fail', 'The slowest pages load in under a second'],
    hint: 'Every shop worker keeps one connection to the database open. Add up the workers and compare with max_connections on db01.',
    talk: { jonas: 'The sale brings about 120 requests a second. That is three times a normal day.', mira: 'db01 allows 60 connections and keeps a few for us admins. Raising the limit needs a restart of PostgreSQL, and more memory per connection.', sara: 'Customers see "Something went wrong" when they add to the cart.' },
    setup(w) { w.traffic = { legit: 120, bot: 0 }; for (const n of WEBS) { const h = web(w, n); env(h, 'WORKERS', '40'); restartShop(h); h.say('shop', 'ERROR pq: sorry, too many clients already'); } },
    goals(w) { const m = w.measure(); return [goal(m.fail < .01, 'Customers get through', `${pct(m.fail)} of customer requests fail: ${m.why || 'requests are lost'}`), goal(m.fail < .5 && m.p95 < 1000, 'Pages load in under a second', `The slowest pages take ${(m.p95 / 1000).toFixed(1)} seconds`)]; },
    extras(w) { const t = w.traffic; w.traffic = { legit: t.legit * 1.3, bot: 0 }; const m = w.measure(); w.traffic = t; return [goal(m.fail < .01 && m.p95 < 1500, 'There is room for 30% more traffic', 'It works now, but 30% more visitors would break it again'), goal(WEBS.every(n => web(w, n).shop?.workers === web(w, 'web01').shop?.workers), 'Both servers use the same settings', 'web01 and web02 now run with different WORKERS values')]; },
    review: 'Eighty workers wanted eighty database connections, but db01 only had room for 55. Workers beyond that waited for a free connection and failed. More capacity on one layer only helps when the next layer can take it.',
    ways: ['Set WORKERS to 20 on both servers, which fits the database', 'Raise max_connections with ALTER SYSTEM and restart PostgreSQL', 'A connection pooler such as PgBouncer is the long-term answer'],
  },
  {
    id: 'tv-advert', level: 4, pos: 4, title: 'The TV advert is running tonight', from: 'sara', prio: 'High', mins: 20,
    text: 'Our TV advert just started, and the homepage is very slow. Marketing expects about 600 visitors a second for the next hours. Search seems fine, it is everything. Please keep the shop up for the whole evening.',
    want: ['Fewer than 1% of customer requests fail', 'The slowest pages load in under a second'],
    hint: 'Look at the Monitoring tab: which layer is full? If the web servers are out of CPU, more workers do not help. Either serve fewer requests from them, or give them more to work with.',
    talk: { sara: 'Most people only look at the homepage and a product or two. The homepage is the same for everyone.', jonas: 'The search index went in last week, so the database should be fine.', lin: 'web03 is racked with the shop installed, but it is not in the pool yet. And hv01 has spare CPUs.' },
    setup(w) { w.traffic = { legit: 600, bot: 0 }; w.hosts.db01.pg.indexes.push({ name: 'products_category_idx', table: 'products', cols: ['category'] }); w.addWeb03(true); },
    goals(w) { const m = w.measure(); return [goal(m.fail < .01, 'Customers get through', `${pct(m.fail)} of customer requests fail: ${m.why || 'requests are lost'}`), goal(m.fail < .5 && m.p95 < 1000, 'Pages load in under a second', `The slowest pages take ${(m.p95 / 1000).toFixed(1)} seconds`)]; },
    extras(w) { const t = w.traffic; w.traffic = { legit: t.legit * 1.3, bot: 0 }; const m = w.measure(); w.traffic = t; return [goal(m.fail < .01 && m.p95 < 1500, 'There is room for 30% more traffic', 'It works now, but a bigger wave of visitors would break it again'), goal(!w.hosts.web03 || !w.hosts.web03.units.shop.active || w.hosts.web03.units.shop.enabled, 'Everything you started also survives a restart', 'The shop on web03 is not enabled, so it stays off after a restart')]; },
    review: 'The web servers were out of CPU. Four workers per server were not the limit, the four cores were. Caching the homepage on lb01 takes most requests away from them, and a third server adds capacity.',
    ways: ['Cache pages on lb01 for a few seconds with proxy_cache', 'Start the shop on web03 and add it to the upstream pool', 'More vCPUs and more workers on web01 and web02 together', 'Raising only WORKERS does not help when the CPU is full'],
  },
  // ---------------- 5 Git ----------------
  {
    id: 'wrong-branch', level: 5, title: 'My fix is on the wrong branch', from: 'jonas', prio: 'High', mins: 15,
    text: 'Debug logging is still on in main and fills the disks of web01 and web02. I made the fix, but I committed it on my branch experiment, together with an unfinished change that must not go live. Please get only the fix into main. The repository is ~/shop-config.',
    want: ['main no longer turns on debug logging', 'The unfinished experiment stays out of main', 'The shop keeps working after the deploy'],
    hint: 'git log --oneline experiment shows both commits. git cherry-pick copies one commit to the branch you are on.',
    talk: { jonas: 'The experiment reads from a database replica that is not built yet. If that goes live, the shop cannot find its database.', mira: 'Every push to main is deployed. main is protected, so no force-push.', sara: 'Please do not break anything, we have customers in the shop.' },
    setup(w) {
      const t = w.time, r = shopRepo(w, { 'shop.env': envText() }); r.edit({ 'shop.env': envText({ log: 'debug' }) }, 'Turn on debug logging for the checkout bug', 'Jonas Weber', t - 86400); const tip = r.tip; r.publish(); r.deploy(r.tree());
      r.branches.experiment = tip; r.head = 'experiment'; r.edit({ 'shop.env': envText({ log: 'debug', db: 'db-replica.northbeam.test' }) }, 'WIP: read from the new replica', 'Jonas Weber', t - 7200); r.edit({ 'shop.env': envText({ log: 'info', db: 'db-replica.northbeam.test' }) }, 'Turn debug logging off again', 'Jonas Weber', t - 3600);
      r.remote.experiment = r.tip; r.tracking['origin/experiment'] = r.tip; r.head = 'main'; r.checkout(tip);
    },
    goals(w) { const e = mainEnv(w), lvl = /^LOG_LEVEL=(\w+)/m.exec(e)?.[1]; return [goal(lvl && lvl !== 'debug' && lvl !== 'trace', 'main no longer turns on debug logging', 'main still sets LOG_LEVEL=' + (lvl ?? '(nothing)')), goal(!/db-replica/.test(e), 'The experiment stays out of main', 'main now points the shop at db-replica, which does not exist yet'), goal(nextDeploy(w, () => w.measure().fail < .01 && WEBS.every(n => w.hoursLeft(web(w, n)) > 24 * 30)), 'The deployed shop works', 'After tonight\'s deploy from main, the shop would fail or fill its disks again'), shopGoal(w)]; },
    extras(w) { return [goal(!inMain(w, 'WIP: read from the new replica'), 'Unfinished work is not in main\'s history', 'The WIP commit is now part of main. Reverting it later is extra work'), goal(noMarkers(w), 'No conflict markers in main', 'There are leftover conflict markers in main')]; },
    review: 'The fix lived on top of an unfinished commit. Merging the branch would have shipped both, and the experiment points the shop at a database that does not exist. cherry-pick takes just the one change. If it conflicts, keep main\'s database line.',
    ways: ['git cherry-pick the fix onto main, solve the conflict, and push', 'Make the same one-line change on main yourself and push', 'Merging experiment and then fixing DB_HOST works, and leaves the WIP commit in main\'s history'],
  },
  {
    id: 'push-rejected', level: 5, title: 'git push says rejected', from: 'mira', prio: 'High', mins: 10,
    text: 'Yesterday I asked you to raise WORKERS to 6 for the sale, and you committed it in ~/shop-config. It never reached the servers, because the push was never done. Now git push says "rejected". Please get your change live today without losing anyone else\'s work.',
    want: ['WORKERS=6 is deployed to web01 and web02', 'Everyone else\'s changes stay in main'],
    hint: 'Rejected means main on the server has commits that you do not have. Fetch them, combine them with yours, then push again. Force-pushing is not allowed on main.',
    talk: { mira: 'Priya pushed a payment setting this morning. Do not lose it, the payment provider needs it.', jonas: 'git pull merges the remote branch into yours. git status tells you how the two differ.', sara: 'The sale starts at noon. More workers would really help.' },
    setup(w) {
      const t = w.time, r = shopRepo(w, { 'shop.env': envText() }), a = r.tip; r.edit({ 'shop.env': envText({ pay: 'PAYMENT_TIMEOUT=8\n' }) }, 'Add payment timeout', 'Priya Shah', t - 3600);
      r.remote.main = r.tip; r.tracking['origin/main'] = a; r.deploy(r.tree()); r.branches.main = a; r.checkout(a); r.edit({ 'shop.env': envText({ w: 6 }) }, 'Raise workers to 6 for the sale', 'You', t - 80000);
    },
    goals(w) { return [goal(WEBS.every(n => web(w, n).shop?.workers === 6) && /^WORKERS=6$/m.test(mainEnv(w)), 'WORKERS=6 is live', !/^WORKERS=6$/m.test(mainEnv(w)) ? 'main on the server does not have WORKERS=6 yet' : 'main has it, but the servers do not run it'), goal(/^PAYMENT_TIMEOUT=8$/m.test(mainEnv(w)), 'Priya\'s change is still in main', 'PAYMENT_TIMEOUT=8 is no longer in main'), shopGoal(w)]; },
    extras(w) { return [goal(inMain(w, 'Add payment timeout'), 'Priya\'s commit is still in the history', 'Priya\'s commit is missing from main\'s history'), goal(noMarkers(w), 'No conflict markers in main', 'There are leftover conflict markers in main')]; },
    review: 'Your commit and Priya\'s both started from the same point. The server refused your push because it would have thrown hers away. git pull brings her commit in, Git merges both changes because they touch different lines, and the push works.',
    ways: ['git pull, then git push', 'git fetch, git merge origin/main, git push', 'git reset --hard origin/main, make the change again, commit and push', 'git push --force is refused on main, and would have deleted Priya\'s work'],
  },
  {
    id: 'merge-conflict', level: 5, title: 'Merge Priya\'s payment branch', from: 'mira', prio: 'Normal', mins: 15,
    text: 'Priya finished the new payment settings on the branch payments, then went on holiday. Please merge it into main and push, so it goes live today. Git will probably complain, her branch is a week old.',
    want: ['Priya\'s payment settings are in main and live', 'main keeps WORKERS=6', 'The shop works after the deploy'],
    hint: 'A conflict means both sides changed the same lines. Open the file, keep what is right from each side, delete the markers, then git add and git commit.',
    talk: { mira: 'We raised WORKERS to 6 on main for the sale. Priya branched before that, so her branch still has the old value. Keep 6.', jonas: 'Her branch adds PAYMENT_PROVIDER and PAYMENT_TIMEOUT. Both have to go live.', sara: 'The new payment provider is cheaper for every order. Finance is waiting for it.' },
    setup(w) {
      const t = w.time, r = shopRepo(w, { 'shop.env': envText() }), a = r.tip;
      r.branches.payments = a; r.head = 'payments'; r.edit({ 'shop.env': envText({ w: 5, pay: 'PAYMENT_PROVIDER=stripe-eu\nPAYMENT_TIMEOUT=8\n' }).replace('WORKERS=5', 'WORKERS=5  # payments need a spare worker') }, 'Switch to the EU payment provider', 'Priya Shah', t - 86400 * 7);
      r.head = 'main'; r.checkout(a); r.edit({ 'shop.env': envText({ w: 6 }) }, 'Raise workers to 6 for the sale', 'Mira Novak', t - 86400 * 2); r.publish(); r.deploy(r.tree());
    },
    goals(w) { const e = mainEnv(w); return [goal(/^PAYMENT_PROVIDER=stripe-eu$/m.test(e) && /^PAYMENT_TIMEOUT=8$/m.test(e) && WEBS.every(n => /PAYMENT_PROVIDER=stripe-eu/.test(web(w, n).fs.read('/etc/shop/shop.env') ?? '')), 'The payment settings are live', /PAYMENT_PROVIDER=stripe-eu/.test(e) ? 'main has them, but the servers do not' : 'main does not have Priya\'s payment settings yet'), goal(/^WORKERS=6\s*$/m.test(e) && !/^WORKERS=(?!6\s*$)/m.test(e), 'main keeps WORKERS=6', 'WORKERS is not 6 in main, or it appears twice'), goal(noMarkers(w), 'No conflict markers in main', 'main contains conflict markers, so the settings file is broken'), shopGoal(w)]; },
    extras(w) { return [goal(inMain(w, 'Switch to the EU payment provider'), 'Priya\'s commit keeps her name in the history', 'Priya\'s work is in main, but her commit is not, so nobody can see who wrote it'), goal(nextDeploy(w), 'The next deploy works too', 'The next deploy from main would break the shop')]; },
    review: 'Both branches changed the WORKERS line, so Git could not decide alone and marked the conflict. Resolving it means keeping 6 from main and the new lines from payments. A merge keeps Priya\'s commit, so the history still says who did what.',
    ways: ['git merge payments, fix shop.env by hand, git add, git commit, git push', 'git checkout --ours shop.env, then add the payment lines yourself', 'cherry-pick her commit and solve the same conflict there'],
  },
  {
    id: 'missing-file', level: 5, title: 'The pipeline fails since the tidy-up', from: 'mira', prio: 'High', mins: 15,
    text: 'Since Jonas tidied up the repository, every deploy fails, and my change from this morning is not live: LOG_LEVEL=warn, to save disk space. The servers still run the old settings. Please make the pipeline work again.',
    want: ['The pipeline deploys main again', 'LOG_LEVEL=warn is live on web01 and web02'],
    hint: 'Read the pipeline message after a push, and the README. Then compare where the settings file is with where the pipeline looks for it.',
    talk: { jonas: 'I moved shop.env into a config folder. Folders are tidier. I did not know the pipeline cared.', mira: 'Nobody can change the pipeline today. The person who owns it is out until next week.', sara: 'As long as the shop works, I am happy.' },
    setup(w) {
      const t = w.time, r = shopRepo(w, { 'shop.env': envText() }); r.publish(); r.deploy(r.tree());
      r.index = { 'README.md': README, 'config/shop.env': envText() }; r.write(r.index, { 'shop.env': '' }); r.commit('Tidy up: move settings into config/', 'Jonas Weber', t - 86400); r.edit({ 'config/shop.env': envText({ log: 'warn' }) }, 'Log less: LOG_LEVEL=warn', 'Mira Novak', t - 5400); r.publish();
    },
    goals(w) { return [goal(nextDeploy(w), 'The pipeline deploys main', 'The next deploy from main would fail again'), goal(WEBS.every(n => /^LOG_LEVEL=warn$/m.test(web(w, n).fs.read('/etc/shop/shop.env') ?? '')), 'LOG_LEVEL=warn is live', 'The servers do not run LOG_LEVEL=warn yet'), shopGoal(w)]; },
    extras(w) { const f = w.git.tree(w.git.remote.main); return [goal(!('config/shop.env' in f), 'There is only one copy of the settings', 'main has both shop.env and config/shop.env. The next person edits the wrong one'), goal(inMain(w, 'Log less: LOG_LEVEL=warn'), 'Mira\'s commit is still in the history', 'Mira\'s commit is missing from main')]; },
    review: 'The pipeline reads shop.env from the top folder, and the tidy-up moved it. Every deploy since then failed quietly, and the servers kept old settings. Moving the file back, with its newest content, fixes the deploy.',
    ways: ['git mv config/shop.env shop.env, commit, push', 'mv the file, git add -A, commit, push', 'Reverting the tidy-up conflicts with Mira\'s change, and needs care'],
  },
  // ---------------- 6 Containers ----------------
  {
    id: 'port-taken', level: 6, title: 'The new catalogue will not start', from: 'jonas', prio: 'Normal', mins: 10,
    text: 'Catalogue 2.0 is ready in /opt/catalog on app01. docker compose up -d says something about a port, and http://app01:8080 still shows the old version 1.0. Please get 2.0 running there.',
    want: ['http://app01:8080 answers with version 2.0', 'It keeps running, also after a restart of app01'],
    hint: 'Only one program can listen on a port. docker ps shows who holds 8080 right now.',
    talk: { jonas: 'Last month I started version 1.0 by hand to test it. I may have left it running. The shop has used it ever since, so swap it quickly.', mira: 'Containers that are started by hand are easy to forget. That is why we want everything in compose files.', lin: 'The shop calls app01:8080 for the catalogue. Do not move it to another port, then the shop would need a change too.' },
    setup(w) {
      const img = v => ({ env: { PORT: '3000' }, expose: { '3000/tcp': {} }, size: '96MB', body: `{"service":"catalog","version":"${v}"}\n`, run: e => ({ listen: +e.PORT, log: `catalog ${v} listening on :${e.PORT}` }) });
      const h = app01(w, { 'northbeam/catalog:1.0': img('1.0'), 'northbeam/catalog:2.0': img('2.0') });
      h.fs.put('/opt/catalog', dir({ 'docker-compose.yml': file('services:\n  catalog:\n    image: northbeam/catalog:2.0\n    restart: unless-stopped\n    ports:\n      - "8080:3000"\n', { o: 'ops' }) }, { o: 'ops' }));
      h.docker.create({ name: 'catalog-test', image: 'northbeam/catalog:1.0', ports: [[8080, 3000]], restart: 'always' }); h.docker.containers[0].startAt -= 86400 * 31;
    },
    goals(w) { const c = onPort(w, 8080); return [goal(answers(w, 8080, /"2\.0"/), 'http://app01:8080 serves version 2.0', answers(w, 8080) ? 'app01:8080 still serves version 1.0' : 'Nothing answers on app01:8080'), goal(steady(c) && lasts(c) && c.image.endsWith(':2.0'), 'It comes back after a restart', 'The 2.0 container has no restart policy, or the old one would start again after a restart')]; },
    extras(w) { const D = w.hosts.app01.docker, old = D.get('catalog-test'); return [goal(!old || !lasts(old), 'The old test container cannot come back', 'catalog-test still has restart=always, so it fights 2.0 for the port after every restart'), goal(D.containers.some(c => c.name === 'catalog-catalog-1' && c.running), 'Version 2.0 runs from the compose file', 'Version 2.0 was started by hand, so the next person will not know how it was started')]; },
    review: 'Version 1.0, started by hand a month ago with restart=always, still held port 8080. Compose could not bind the port for 2.0. Removing the forgotten container frees the port, and the compose file keeps the setup known.',
    ways: ['docker rm -f catalog-test, then docker compose up -d', 'docker stop catalog-test and docker update --restart=no catalog-test, then compose up', 'Starting 2.0 by hand with docker run works, and repeats the original mistake'],
  },
  {
    id: 'missing-env', level: 6, title: 'The newsletter service crashes at start', from: 'sara', prio: 'High', mins: 10,
    text: 'The newsletter goes out at 18:00 and its service on app01 keeps crashing. Jonas moved it to containers today. http://app01:8090 should show the newsletter admin page. The files are in /opt/newsletter.',
    want: ['http://app01:8090 answers', 'The container keeps running'],
    hint: 'docker logs shows what the program says before it exits. Settings reach a container as environment variables.',
    talk: { sara: '18:00 sharp. 40,000 customers are waiting for the January offers.', jonas: 'On the old server the settings were in /etc/newsletter.conf. I copied that file to /opt/newsletter but I think I forgot to use it.', mira: 'Our mail relay is mail.northbeam.test. Every service sends mail through it.' },
    setup(w) {
      const h = app01(w, { 'northbeam/newsletter:1.4': { env: { PORT: '8000', SMTP_PORT: '25' }, expose: { '8000/tcp': {} }, size: '141MB', body: '<h1>Newsletter admin</h1>\n', run: (e, c) => !e.SMTP_HOST ? { fail: ['newsletter 1.4 starting', 'Error: SMTP_HOST is not set. Set it to the mail relay, for example SMTP_HOST=mail.example.com', 'exiting'] } : e.SMTP_HOST !== 'mail.northbeam.test' ? { fail: ['newsletter 1.4 starting', `Error: getaddrinfo ENOTFOUND ${e.SMTP_HOST}`, 'exiting'] } : { listen: +e.PORT, log: c.listen ? undefined : `newsletter 1.4 ready, mail via ${e.SMTP_HOST}:${e.SMTP_PORT}` } } });
      h.fs.put('/opt/newsletter', dir({ 'docker-compose.yml': file('services:\n  newsletter:\n    image: northbeam/newsletter:1.4\n    restart: unless-stopped\n    ports:\n      - "8090:8000"\n    environment:\n      LIST_ID: january-offers\n', { o: 'ops' }), 'newsletter.conf': file('# copied from the old server\nsmtp_host = mail.northbeam.test\nsmtp_port = 25\nlist = january-offers\n', { o: 'ops' }) }, { o: 'ops' }));
      h.docker.nets.newsletter_default = {}; h.docker.create({ name: 'newsletter-newsletter-1', alias: 'newsletter', image: 'northbeam/newsletter:1.4', nets: ['newsletter_default'], restart: 'unless-stopped', ports: [[8090, 8000]], env: { LIST_ID: 'january-offers' } });
    },
    goals(w) { const c = onPort(w, 8090); return [goal(answers(w, 8090), 'http://app01:8090 answers', c && !steady(c) ? 'The newsletter container still stops right after it starts' : 'Nothing answers on app01:8090'), goal(steady(c), 'The container keeps running', 'The container is not running steadily')]; },
    extras(w) { const f = w.hosts.app01.fs.read('/opt/newsletter/docker-compose.yml') ?? '', c = onPort(w, 8090); return [goal(/mail\.northbeam\.test/.test(f), 'The compose file has the setting too', 'docker-compose.yml still has no SMTP_HOST, so the next deploy crashes again'), goal(lasts(c), 'It starts again after a restart of app01', 'The container has no restart policy')]; },
    review: 'The program needs SMTP_HOST to know where to send mail, and stops without it. On the old server it came from a config file. In a container, it has to be passed in, for example in the environment block of the compose file.',
    ways: ['Add SMTP_HOST: mail.northbeam.test under environment and run docker compose up -d', 'Put the settings in an .env file that compose reads', 'docker run -e SMTP_HOST=... works, and is forgotten at the next deploy'],
  },
  {
    id: 'lost-network', level: 6, title: 'The API cannot find its cache', from: 'jonas', prio: 'High', mins: 15,
    text: 'I started the new stock API and its Redis cache on app01 by hand, with two docker run commands. The API crashes and says it cannot find the host "cache". On my laptop the same commands work. http://app01:8080 should answer.',
    want: ['http://app01:8080 answers', 'The API keeps running'],
    hint: 'Containers find each other by name only on a network that you created. On the default bridge network they have no names for each other.',
    talk: { jonas: 'On my laptop I use docker compose, which makes a network by itself. On the server I typed the commands, it should be the same.', mira: 'Redis must not be reachable from other machines. It has no password.', lin: 'Port 8080 on app01 is open for the shop. Nothing else needs to be open.' },
    setup(w) {
      const h = app01(w, { 'northbeam/stock-api:5.1': { env: { PORT: '8080', REDIS_HOST: 'cache' }, expose: { '8080/tcp': {} }, size: '122MB', body: '{"sku":"TRAIL-42","stock":17}\n', run: (e, c, D) => { const t = e.REDIS_HOST === '10.0.20.31' ? D.containers.find(x => x.running && x.image.startsWith('redis') && x.ports.some(p => p[0] === 6379)) : D.dns(c, e.REDIS_HOST); if (!t) return { fail: ['stock-api 5.1 starting', `Error: getaddrinfo ENOTFOUND ${e.REDIS_HOST}`, 'exiting'] }; if (!t.image.startsWith('redis')) return { fail: `Error: ${e.REDIS_HOST} is not a Redis server` }; return { listen: +e.PORT, log: c.listen ? undefined : `stock-api 5.1 listening on :${e.PORT}` }; } }, 'redis:7': redis });
      h.docker.create({ name: 'cache', image: 'redis:7', restart: 'unless-stopped' }); h.docker.create({ name: 'api', image: 'northbeam/stock-api:5.1', ports: [[8080, 8080]], restart: 'unless-stopped' });
    },
    goals(w) { const c = onPort(w, 8080); return [goal(answers(w, 8080), 'http://app01:8080 answers', c && !steady(c) ? 'The API still stops right after it starts' : 'Nothing answers on app01:8080'), goal(steady(c), 'The API keeps running', 'The API is not running steadily')]; },
    extras(w) { const D = w.hosts.app01.docker, r = D.containers.filter(c => c.image.startsWith('redis') && c.running); return [goal(r.length && r.every(c => !c.ports.length && !c.nets.includes('host')), 'Redis stays private', 'Redis now answers on a port of app01, without a password'), goal([onPort(w, 8080), ...r].every(lasts), 'Both start again after a restart', 'A container has no restart policy')]; },
    review: 'Docker\'s default bridge network has no name service, so "cache" meant nothing to the API. A network you create yourself gives every container a name the others can use. Compose does this for you, which is why it worked on the laptop.',
    ways: ['docker network create stock, connect both containers, restart the API', 'Remove both and run them again with --network stock', 'Write a compose file for the two, the lasting fix', 'Publishing Redis on the host and using the server\'s address works, and opens Redis to the network'],
  },
  {
    id: 'no-restart', level: 6, title: 'After last night\'s restart, reviews are gone', from: 'sara', prio: 'High', mins: 10,
    text: 'app01 was restarted last night for a kernel update. Since then the product reviews are missing on the shop. Please bring them back, and make sure the next restart does not do this again.',
    want: ['http://app01:8080 answers', 'It comes back by itself after the next restart'],
    hint: 'After a restart, two things must start by themselves: the Docker service, and each container. Check both.',
    talk: { sara: 'Customers buy less when they cannot see the stars. The restart was at 02:00.', jonas: 'I installed Docker on app01 myself from the website. I started it once and it ran fine for months.', mira: 'docker ps -a also shows containers that are stopped.' },
    setup(w) {
      const h = app01(w, { 'northbeam/reviews:3.2': { env: { PORT: '3000' }, expose: { '3000/tcp': {} }, size: '188MB', body: '{"product":17,"stars":4.6}\n', run: (e, c, D) => D.containers.some(x => x.running && x.name === 'reviews-cache') && c.nets.some(n => n !== 'bridge') ? { listen: +e.PORT, log: c.listen ? undefined : 'reviews 3.2 listening on :3000' } : { fail: ['reviews 3.2 starting', 'Error: connect ECONNREFUSED reviews-cache:6379', 'exiting'] } }, 'redis:7': redis });
      const D = h.docker; D.nets.reviews = {}; D.create({ name: 'reviews-cache', image: 'redis:7', nets: ['reviews'] }); D.create({ name: 'reviews', image: 'northbeam/reviews:3.2', nets: ['reviews'], ports: [[8080, 3000]] });
      h.units.docker.enabled = false; h.reboot(); h.boot(); h.bootAt = w.time - 6 * 3600; for (const c of D.containers) { c.startAt = w.time - 6 * 3600; c.exit = 0; } h.say('kernel', 'Linux version 6.8.0-64-generic booted');
    },
    goals(w) { const h = w.hosts.app01, D = h.docker, need = [D.get('reviews-cache'), onPort(w, 8080) ?? D.get('reviews')]; return [goal(answers(w, 8080), 'http://app01:8080 answers', !h.units.docker.active ? 'Docker itself is not running on app01' : 'The reviews containers are not running'), goal(h.units.docker.enabled && need.every(c => c && lasts(c)), 'It comes back after a restart', !h.units.docker.enabled ? 'The Docker service is not enabled, so it stays off after a restart' : 'A container has no restart policy, so it stays off after a restart')]; },
    extras(w) { const D = w.hosts.app01.docker; return [goal(D.containers.length <= 2, 'No leftover copies', 'There are extra copies of the reviews containers now. Remove the ones you do not use'), goal(D.containers.some(c => c.running && c.image.startsWith('redis') && !c.ports.length), 'The cache stays private', 'The cache is not running, or it is published on a port of app01')]; },
    review: 'Two things failed after the restart. Docker was never enabled, so it did not start at boot. And the containers had no restart policy, so even a running Docker would have left them off. Both settings are one command each.',
    ways: ['systemctl enable --now docker, then docker update --restart unless-stopped on both containers and start them', 'Start Docker, remove the containers and run them again with --restart', 'Starting them once by hand brings reviews back until the next restart only'],
  },
  // ---------------- 7 Cloud ----------------
  {
    id: 'ssh-world', level: 7, title: 'The security scan found open SSH', from: 'mira', prio: 'High', mins: 10,
    text: 'The weekly security scan says SSH on our two AWS web servers is open to the whole internet. Please close it today. The team must still reach them by SSH from the office, and the websites must stay online.',
    want: ['SSH is closed to the internet', 'The office can still use SSH', 'The websites still work on 80 and 443'],
    hint: 'Security group rules only allow, they never deny. To close something, remove the rule that allows it, then add a narrower one.',
    talk: { mira: 'The office leaves the internet through one address: 192.0.2.10. Nobody works from home on these servers.', jonas: 'I opened 22 to everyone during the migration, so I could work from the train. I meant to close it.', lin: 'aws ec2 describe-security-groups shows every rule with its CIDR.' },
    setup(w) { const A = w.cloud = new Cloud(w); A.subnets = { 'subnet-0a11': { name: 'web', cidr: '10.50.1.0/24' } }; A.rtbs = { 'rtb-0pub1': { name: 'public', main: true, subnets: ['subnet-0a11'], routes: [{ cidr: '10.50.0.0/16', gw: 'local' }, { cidr: '0.0.0.0/0', gw: A.igw }] } }; A.sgs = { 'sg-0web1': { name: 'web', rules: [{ proto: 'tcp', from: 80, to: 80, cidr: '0.0.0.0/0' }, { proto: 'tcp', from: 443, to: 443, cidr: '0.0.0.0/0' }, { proto: 'tcp', from: 22, to: 22, cidr: '0.0.0.0/0' }] } }; A.instances = { 'i-0w1a01': { name: 'web-1', state: 'running', type: 't3.small', priv: '10.50.1.11', ip: '198.51.100.21', subnet: 'subnet-0a11', sgs: ['sg-0web1'], ports: [22, 80, 443] }, 'i-0w1a02': { name: 'web-2', state: 'running', type: 't3.small', priv: '10.50.1.12', ip: '198.51.100.22', subnet: 'subnet-0a11', sgs: ['sg-0web1'], ports: [22, 80, 443] } }; },
    goals(w) { const A = w.cloud, ips = ['198.51.100.21', '198.51.100.22']; return [goal(ips.every(ip => A.open(ip, 22) !== 'ok'), 'SSH is closed to the internet', 'Anyone on the internet can still reach SSH'), goal(ips.every(ip => A.open(ip, 22, '192.0.2.10') === 'ok'), 'The office can still use SSH', 'The office at 192.0.2.10 cannot reach SSH any more'), goal(ips.every(ip => A.open(ip, 80) === 'ok' && A.open(ip, 443) === 'ok'), 'The websites still work', 'A website no longer answers on port 80 or 443')]; },
    extras(w) { const r = Object.values(w.cloud.sgs).flatMap(g => g.rules).filter(r => r.proto === '-1' || (r.from <= 22 && r.to >= 22)); return [goal(r.every(x => !x.cidr || x.cidr.endsWith('/32')), 'SSH is open to one address only', 'The SSH rule allows a whole range of addresses, not only the office'), goal(r.length <= 1, 'No leftover rules', 'There is more than one rule for SSH, which makes the next review harder')]; },
    review: 'A security group is a list of allows. The rule 0.0.0.0/0 on port 22 let the whole internet try passwords and keys. Replacing it with one rule for the office address closes it without locking the team out.',
    ways: ['revoke-security-group-ingress for 0.0.0.0/0 on 22, then authorize 192.0.2.10/32', 'Create a separate admin group for SSH and attach it to both servers', 'Long term, AWS Systems Manager Session Manager needs no open SSH port at all'],
  },
  {
    id: 'db-open', level: 7, title: 'The orders database is on the internet', from: 'omar', prio: 'Critical', mins: 10,
    text: 'Our auditor connected to the orders database from her hotel room, with the public address. Nobody outside AWS should even see it. The orders API must keep working, it takes orders all day.',
    want: ['Nobody on the internet reaches the database port', 'The orders API can still reach the database'],
    hint: 'A security group rule can name another security group as its source, instead of addresses. Then every server in that group is allowed, whatever its address.',
    talk: { omar: 'She only saw the login prompt, she says. That was enough to scare me.', jonas: 'I opened 5432 to 0.0.0.0/0 so I could load test data from home last month. Sorry.', mira: 'The API servers are in the group orders-api. They get new private addresses every time they are replaced.' },
    setup(w) { const A = w.cloud = new Cloud(w); A.subnets = { 'subnet-0a11': { name: 'apps', cidr: '10.50.1.0/24' } }; A.rtbs = { 'rtb-0pub1': { name: 'public', main: true, subnets: ['subnet-0a11'], routes: [{ cidr: '10.50.0.0/16', gw: 'local' }, { cidr: '0.0.0.0/0', gw: A.igw }] } }; A.sgs = { 'sg-0api1': { name: 'orders-api', rules: [{ proto: 'tcp', from: 443, to: 443, cidr: '0.0.0.0/0' }] }, 'sg-0odb1': { name: 'orders-db', rules: [{ proto: 'tcp', from: 5432, to: 5432, cidr: '0.0.0.0/0' }] } }; A.instances = { 'i-0api01': { name: 'orders-api', state: 'running', type: 't3.medium', priv: '10.50.1.30', ip: '198.51.100.60', subnet: 'subnet-0a11', sgs: ['sg-0api1'], ports: [443] }, 'i-0odb01': { name: 'orders-db', state: 'running', type: 'r6g.large', priv: '10.50.1.40', ip: '198.51.100.61', subnet: 'subnet-0a11', sgs: ['sg-0odb1'], ports: [5432] } }; },
    goals(w) { const A = w.cloud, db = A.instances['i-0odb01'], api = A.instances['i-0api01'], ok = db.sgs.some(g => A.sgs[g]?.rules.some(r => (r.proto === '-1' || (r.from <= 5432 && r.to >= 5432)) && (api.sgs.includes(r.src) || r.cidr && inCidr(api.priv, r.cidr)))); return [goal(A.open(db.ip, 5432) !== 'ok', 'The database is closed to the internet', 'The database port still answers from the internet'), goal(ok, 'The orders API can still reach it', 'No rule lets the orders API reach the database any more'), goal(A.open(api.ip, 443) === 'ok', 'The API still takes orders', 'The orders API no longer answers on 443')]; },
    extras(w) { const A = w.cloud, rs = A.instances['i-0odb01'].sgs.flatMap(g => A.sgs[g]?.rules ?? []); return [goal(rs.some(r => r.src === 'sg-0api1'), 'The rule follows the API servers, not their address', 'The rule uses an IP address, so the next replaced API server loses its database'), goal(!rs.some(r => r.cidr && !inCidr(r.cidr.split('/')[0], '10.50.0.0/16')), 'Only the private network is allowed at all', 'A rule still allows addresses outside the VPC')]; },
    review: 'The database group allowed port 5432 from everywhere. A rule that names the group orders-api allows exactly the API servers, even when they are replaced and get new addresses. Everything else is denied, because nothing allows it.',
    ways: ['Revoke the 0.0.0.0/0 rule and authorize --source-group sg-0api1', 'Allow the API\'s private address 10.50.1.30/32, which breaks when the server is replaced', 'Move the database into a private subnet as well, the next step'],
  },
  {
    id: 'media-private', level: 7, title: 'The new product pictures do not show', from: 'sara', prio: 'High', mins: 15,
    text: 'We moved the product pictures to a new bucket, northbeam-media, but every picture on the shop is a broken icon now. The invoices bucket must of course stay closed. Please make the pictures visible.',
    want: ['Everyone can see the pictures in northbeam-media', 'northbeam-invoices stays private'],
    hint: 'Two things decide whether a bucket is public: a policy that allows it, and Block Public Access, which can overrule any policy. Look at both.',
    talk: { sara: 'The shop links straight to the pictures, like https://northbeam-media.s3.amazonaws.com/img/lamp.jpg. Visitors are not logged in, of course.', mira: 'Every new bucket starts with Block Public Access on. Turn off only what you need: public ACLs should stay blocked.', omar: 'If invoices become public again, I quit. Only joking. Mostly.' },
    setup(w) { const A = w.cloud = new Cloud(w), on = { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true }; A.buckets = { 'northbeam-media': { keys: [['img/lamp.jpg', 81211], ['img/shoe.jpg', 90112], ['img/watering-can.jpg', 77003]], block: { ...on } }, 'northbeam-invoices': { keys: [['2027/01/invoice-88120.pdf', 50190]], block: { ...on }, policy: { Version: '2012-10-17', Statement: [{ Sid: 'BillingApp', Effect: 'Allow', Principal: { AWS: 'arn:aws:iam::123456789012:role/billing-app' }, Action: ['s3:GetObject', 's3:PutObject'], Resource: 'arn:aws:s3:::northbeam-invoices/*' }] } } }; },
    goals(w) { const A = w.cloud, m = A.buckets['northbeam-media']; return [goal(A.isPublic(m), 'The pictures are visible', m.policy ? 'The policy is there, but Block Public Access still overrules it' : 'There is no policy that lets visitors read the pictures'), goal(!A.isPublic(A.buckets['northbeam-invoices']), 'The invoices stay private', 'The invoices bucket is public now')]; },
    extras(w) { const m = w.cloud.buckets['northbeam-media'], acts = (m.policy?.Statement ?? []).filter(s => s.Effect === 'Allow' && (s.Principal === '*' || s.Principal?.AWS === '*')).flatMap(s => [].concat(s.Action)); return [goal(acts.length && acts.every(a => a === 's3:GetObject'), 'Visitors can only read pictures', 'The public rule allows more than reading, such as listing, writing or deleting'), goal(m.block?.BlockPublicAcls && m.block?.IgnorePublicAcls, 'Public ACLs stay blocked', 'Block Public Access is fully off, so an object ACL can make files public by accident')]; },
    review: 'A public bucket needs a policy that allows s3:GetObject for everyone, and Block Public Access must let that policy through. Turning off only the two policy settings keeps the ACL protection in place.',
    ways: ['put-public-access-block with only BlockPublicPolicy and RestrictPublicBuckets set to false, then put-bucket-policy', 'A policy with Principal "*" and Action s3:GetObject on arn:aws:s3:::northbeam-media/*', 'A CDN such as CloudFront in front of a private bucket is the bigger, better version'],
  },
  // ---------------- 8 Terraform ----------------
  {
    id: 'broken-code', level: 8, pos: 1, title: 'terraform plan fails on Jonas\'s change', from: 'jonas', prio: 'Normal', mins: 10,
    text: 'I added two queue workers to ~/infra, but terraform plan only prints errors, and I have to leave for the airport. Can you get the two workers created? Same image and size as the web server.',
    want: ['Two queue workers exist', 'Nothing else changes'],
    hint: 'Terraform reads all .tf files before it plans. Fix one error at a time, from the top. terraform validate checks the code without touching anything.',
    talk: { jonas: 'I copied the web server block and changed the name. Then I made the count a variable, because that is what Mira always does.', mira: 'Read the plan before you apply. It should only say 2 to add.', lin: 'Workers do not need a public address, but that is not in our code anyway.' },
    setup(w) { infra(w, { 'main.tf': 'resource "aws_instance" "web" {\n  ami           = "ami-0a1b2c"\n  instance_type = "t3.small"\n}\n\nresource "aws_instance" "worker" {\n  count = var.worker_count\n  ami   = "ami-0a1b2c"\n', 'variables.tf': '# Settings for the infrastructure.\n' }, { 'aws_instance.web': { id: 'i-0w1', ami: 'ami-0a1b2c', instance_type: 't3.small' } }); },
    goals(w) { const n = tfKeys(w, 'aws_instance.worker').filter(k => w.tf.state[k].instance_type === 't3.small').length; return [goal(n >= 2, 'Two queue workers exist', `${n} queue worker${n === 1 ? ' exists' : 's exist'} with the same size as the web server`), goal(!lost(w, 'aws_instance.web') && w.tf.state['aws_instance.web'], 'The web server is untouched', 'The web server was replaced or destroyed')]; },
    extras(w, mk) { const p = plan(w, mk); return [goal(/No changes/.test(p), 'Code and reality match', 'terraform plan still shows changes or errors'), goal(/variable\s+"worker_count"/.test(w.hosts.ws01.fs.read(TF + '/variables.tf') ?? ''), 'The count stays a variable', 'The count is written into the resource, so changing it means editing main.tf')]; },
    review: 'There were three small errors: a missing closing brace, a missing instance_type, and a variable that was used but never declared. Terraform stops at the first error, so fixing them one by one, with validate in between, is the quick way.',
    ways: ['Close the block, add instance_type, declare variable "worker_count" with default = 2', 'Use terraform validate after each change', 'Write count = 2 directly, simpler and less flexible'],
  },
  {
    id: 'replace-web', level: 8, title: 'Terraform wants to replace every web server', from: 'mira', prio: 'High', mins: 15,
    text: 'For the sale, the three web servers in ~/infra need the bigger size t3.medium instead of t3.small. When I changed it, terraform plan said all three "must be replaced". That would take the whole website down at once. Please resize them without replacing them.',
    want: ['All three web servers are t3.medium', 'No web server is destroyed or replaced'],
    hint: 'Read why the plan replaces them: Terraform marks the attribute that forces a replacement. Then find out where that change came from.',
    talk: { mira: 'Changing the size is fine, AWS does that in place with a short restart.', jonas: 'Oh. I also bumped the image to our new AMI in variables.tf last week. We want it eventually, but one server at a time, after testing.', lin: 'terraform plan shows "# forces replacement" next to the attribute that is the problem.' },
    setup(w) { infra(w, { 'main.tf': 'resource "aws_instance" "web" {\n  count         = 3\n  ami           = var.web_ami\n  instance_type = var.web_size\n}\n', 'variables.tf': 'variable "web_ami" {\n  default = "ami-0new77"\n}\n\nvariable "web_size" {\n  default = "t3.small"\n}\n' }, Object.fromEntries([0, 1, 2].map(i => [`aws_instance.web[${i}]`, { id: 'i-0w' + i, ami: 'ami-0a1b2c', instance_type: 't3.small' }]))); },
    goals(w) { const k = tfKeys(w, 'aws_instance.web'), big = k.filter(x => w.tf.state[x].instance_type === 't3.medium').length; return [goal(big >= 3, 'All three are t3.medium', `${big} of 3 web servers are t3.medium`), goal(!lost(w, 'aws_instance.web'), 'No web server was replaced', 'Web servers were destroyed and created again, so the website was down. Restart the ticket to try again')]; },
    extras(w, mk) { const p = plan(w, mk); return [goal(!/must be replaced|destroyed/.test(p), 'The next plan is safe', 'terraform plan still wants to replace the web servers, so the next person may do it'), goal(tfKeys(w, 'aws_instance.web').length === 3, 'There are still exactly three', 'The number of web servers changed')]; },
    review: 'The new AMI in variables.tf was waiting in the code. A changed image cannot be applied in place, so every plan wanted new servers. Setting the old image back, or telling Terraform to ignore the image for now, leaves only the size change.',
    ways: ['Set web_ami back to ami-0a1b2c and change web_size', 'lifecycle { ignore_changes = [ami] } while the new image is tested', 'apply with -var=web_ami=ami-0a1b2c -var=web_size=t3.medium, which fixes nothing for the next person'],
  },
  {
    id: 'import-sg', level: 8, title: 'Bring the hand-made security group into Terraform', from: 'lin', prio: 'Normal', mins: 15,
    text: 'Last month I made the security group office-ssh by hand in the AWS console, because it was urgent. Mira wrote it into ~/infra, but terraform apply fails with "already exists". Please get Terraform to manage the group we already have, not a second one.',
    want: ['Terraform manages the existing office-ssh group', 'No second group is created'],
    hint: 'Terraform only knows what is in its state. terraform import, or an import block in the code, adds an existing object to the state.',
    talk: { lin: 'Its id is sg-0ofs7. Servers use it, so it must not be deleted and made again.', mira: 'After an import, terraform plan should show no changes for that group.', jonas: 'Can you not just delete it in the console and let Terraform create it? Lin says no. Lin is right.' },
    setup(w) { infra(w, { 'main.tf': 'resource "aws_security_group" "web" {\n  name = "web"\n}\n\nresource "aws_security_group" "office_ssh" {\n  name = "office-ssh"\n}\n' }, { 'aws_security_group.web': { id: 'sg-0aa1', name: 'web' } }, { orphans: { console: { id: 'sg-0ofs7', name: 'office-ssh' } }, taken: (k, b) => b.name === 'office-ssh' && Object.values(w.tf.orphans ?? {}).some(o => o.name === 'office-ssh') ? 'InvalidGroup.Duplicate: The security group \'office-ssh\' already exists for VPC \'vpc-0c11d9\'' : '' }); },
    goals(w) { const s = w.tf.state['aws_security_group.office_ssh']; return [goal(s?.id === 'sg-0ofs7', 'Terraform manages the existing group', s ? `Terraform manages a different group, ${s.id}` : 'office-ssh is not in the Terraform state yet'), goal(!Object.values(w.tf.state).some(x => x.name === 'office-ssh' && x.id !== 'sg-0ofs7'), 'No second group was made', 'There is a second group called office-ssh now')]; },
    extras(w, mk) { return [goal(/No changes/.test(plan(w, mk)), 'Code and reality match', 'terraform plan still shows changes'), goal(w.tf.state['aws_security_group.web'], 'The other group is still managed', 'The group web is no longer in the state')]; },
    review: 'The group existed in AWS, but not in the Terraform state, so Terraform tried to create it and AWS refused the duplicate name. Importing tells Terraform that the object in the code is the one that already exists.',
    ways: ['terraform import aws_security_group.office_ssh sg-0ofs7', 'An import block with to and id in main.tf, then plan and apply, which also documents it', 'Deleting the group in AWS and creating it again would break every server that uses it'],
  },
  {
    id: 'state-rm', level: 8, title: 'Hand the reports server to the data team', from: 'mira', prio: 'Normal', mins: 10,
    text: 'From today the data team runs the reports server in their own Terraform code. Please remove it from ~/infra, so our runs no longer touch it. It must keep running: their dashboards read from it all day.',
    want: ['Our Terraform no longer manages the reports server', 'The reports server keeps running'],
    hint: 'Deleting the block from main.tf makes Terraform plan to destroy the server. Make Terraform forget it first, without touching the real server.',
    talk: { mira: 'The data team imports it on their side this afternoon.', jonas: 'I would just delete the block and apply. Is that not how you remove things?', lin: 'terraform state list shows everything we manage.' },
    setup(w) { infra(w, { 'main.tf': 'resource "aws_instance" "web" {\n  ami           = "ami-0a1b2c"\n  instance_type = "t3.small"\n}\n\nresource "aws_instance" "reports" {\n  ami           = "ami-0rep11"\n  instance_type = "r6g.large"\n}\n' }, { 'aws_instance.web': { id: 'i-0w1', ami: 'ami-0a1b2c', instance_type: 't3.small' }, 'aws_instance.reports': { id: 'i-0rep1', ami: 'ami-0rep11', instance_type: 'r6g.large' } }); },
    goals(w) { return [goal(!w.tf.state['aws_instance.reports'], 'We no longer manage it', 'aws_instance.reports is still in our state'), goal(!lost(w, 'aws_instance.reports'), 'The reports server keeps running', 'The reports server was destroyed. Restart the ticket to try again')]; },
    extras(w, mk) { const p = plan(w, mk); return [goal(/No changes/.test(p), 'Our next plan is clean', /reports/.test(p) ? 'The reports block is still in main.tf, so the next plan creates a new server' : 'terraform plan still shows changes'), goal(w.tf.state['aws_instance.web'], 'Our web server is still managed', 'The web server is no longer in our state')]; },
    review: 'Terraform destroys what it manages and no longer finds in the code. Removing the server from the state first, or a removed block with destroy = false, ends the management without ending the server.',
    ways: ['terraform state rm aws_instance.reports, then delete the block', 'A removed block with lifecycle { destroy = false }, then apply', 'Deleting the block and applying destroys the server'],
  },
  // ---------------- 9 Kubernetes ----------------
  {
    id: 'image-typo', level: 9, pos: 1, title: 'Search 2.0 does not roll out', from: 'jonas', prio: 'High', mins: 10,
    text: 'I released search 2.0 this morning with kubectl apply -f ~/k8s/search.yaml. One new pod is stuck and the old 1.9 pods are still serving. Marketing announced the new search for today, so 2.0 has to go live.',
    want: ['3 search pods run version 2.0 and are ready', 'The rollout is finished'],
    hint: 'A pod that never starts usually tells you why in kubectl describe pod, under Events. Compare the image it wants with the images that exist.',
    talk: { jonas: 'The build pipeline pushed northbeam/search:2.0 to the registry last night. I checked.', mira: 'Kubernetes keeps the old pods until new ones are ready. That is why customers see nothing wrong yet.', lin: 'The registry is reachable from the nodes. It is not a network problem this time.' },
    setup(w) { const K = cluster(w, { ...kubeBase, 'northbeam/search:1.9': { mem: 300, port: 9000, logs: ['search 1.9 ready'] }, 'northbeam/search:2.0': { mem: 300, port: 9000, logs: ['search 2.0 ready, new ranking on'] } }, [[checkoutDep], [{ name: 'search', replicas: 3, image: 'northbeam/search:1.9', port: 9000, limit: '400Mi', request: '320Mi', env: {}, labels: { app: 'search' }, strategy: { surge: 1, unavailable: 0 } }, { image: 'northbeam/search:v2.0' }]]); K.svcs.search = { selector: { app: 'search' }, port: 80, target: 9000, type: 'ClusterIP' }; w.k8sDocs = [K.toYaml(K.deps.search), svcYaml('search', K.svcs.search)]; },
    late(w, yaml) { writeK8s(w, yaml, 'search.yaml', w.k8sDocs); },
    goals(w) { const K = w.k8s, d = K.deps.search, up = K.ready('search').filter(p => p.spec.image === 'northbeam/search:2.0').length; return [goal(up >= 3, '3 pods run 2.0', `${up} of 3 search pods run 2.0 and are ready. New pods need a few seconds`), goal(rolledOut(K, 'search') && d.spec.image.endsWith(':2.0'), 'The rollout is finished', 'Old and new pods are still mixed, or new pods do not start'), goal(K.service('search').length >= 3, 'The search service reaches the pods', 'The service does not find enough ready pods')]; },
    extras(w, mk, yaml) { const y = readK8s(w, yaml, 'search.yaml').find(x => x?.kind === 'Deployment'), img = y?.spec?.template?.spec?.containers?.[0]?.image; return [goal(img === w.k8s.deps.search?.spec.image, 'The manifest matches the cluster', '~/k8s/search.yaml still has the wrong image, so the next apply breaks the rollout again'), goal(Object.values(w.k8s.deps).length === 2 && rolledOut(w.k8s, 'checkout'), 'Checkout is untouched', 'Something happened to the checkout deployment')]; },
    review: 'The manifest asked for the tag v2.0, but the registry has 2.0. The node could not pull it, so the pod waited in ImagePullBackOff. The rolling update keeps old pods until new ones are ready, so customers never noticed.',
    ways: ['Fix the tag in ~/k8s/search.yaml and kubectl apply it', 'kubectl set image deployment/search search=northbeam/search:2.0, then fix the file too', 'kubectl rollout undo brings back 1.9, which is safe but not what marketing wants'],
  },
  {
    id: 'no-endpoints', level: 9, title: 'The catalogue service finds no pods', from: 'sara', prio: 'Critical', mins: 10,
    text: 'Product pages say "catalogue unavailable" since Jonas renamed some labels for the new monitoring dashboards. He says all catalogue pods are running and healthy. Please bring the product pages back.',
    want: ['The catalog service sends traffic to ready pods'],
    hint: 'A Service does not know Deployments. It picks pods by their labels. Compare the selector of the service with the labels on the pods.',
    talk: { sara: 'Every product page. Customers can still search, but they cannot see a product.', jonas: 'I changed the app label of the pods from catalog to catalog-api, so it matches the image name. The dashboards look great now.', mira: 'The monitoring dashboards now use the new label, so do not change the pods back without asking Jonas.' },
    setup(w) { const K = cluster(w, { ...kubeBase, 'northbeam/catalog-api:4.0': { mem: 120, port: 8080, logs: ['catalog-api 4.0 listening'] } }, [[checkoutDep], [{ name: 'catalog', replicas: 3, image: 'northbeam/catalog-api:4.0', port: 8080, limit: '256Mi', request: '128Mi', env: {}, labels: { app: 'catalog' }, strategy: { surge: 1, unavailable: 0 } }, { labels: { app: 'catalog-api' } }]]); K.svcs.catalog = { selector: { app: 'catalog' }, port: 80, target: 8080, type: 'ClusterIP' }; w.k8sDocs = [K.toYaml(K.deps.catalog), svcYaml('catalog', K.svcs.catalog)]; },
    late(w, yaml) { writeK8s(w, yaml, 'catalog.yaml', w.k8sDocs); },
    goals(w) { const n = w.k8s.service('catalog').length; return [goal(n >= 3, 'The service reaches the pods', n ? `The service reaches only ${n} ready pods` : 'kubectl get endpoints catalog would show none: the selector matches no ready pod')]; },
    extras(w, mk, yaml) { const K = w.k8s, docs = readK8s(w, yaml, 'catalog.yaml'), sv = docs.find(x => x?.kind === 'Service'); return [goal(Object.values(K.pods).filter(p => p.dep === 'catalog' && p.ready).every(p => p.spec.labels.app === 'catalog-api'), 'The dashboards keep working', 'The pods lost the label catalog-api, so Jonas\'s dashboards are empty'), goal(sv && JSON.stringify(sv.spec?.selector) === JSON.stringify(K.svcs.catalog?.selector), 'The manifest matches the cluster', '~/k8s/catalog.yaml still has the old selector, so the next apply breaks it again')]; },
    review: 'The pods were renamed to app=catalog-api, but the service still selected app=catalog. A service with no matching pods has no endpoints, so every request failed, while every pod looked healthy.',
    ways: ['Change the service selector to app: catalog-api in the file and kubectl apply', 'kubectl edit service catalog, then fix the file the same way', 'Changing the pod labels back works, and breaks the new dashboards'],
  },
  {
    id: 'probe-port', level: 9, title: 'Cart 3.1 never gets ready', from: 'jonas', prio: 'High', mins: 15,
    text: 'Cart 3.1 fixes the double-charge bug, so it has to go out today. The new pods start and their logs look fine, but they stay at 0/1 READY and the rollout never finishes. I changed almost nothing in ~/k8s/cart.yaml.',
    want: ['3 cart pods run 3.1 and are ready', 'The rollout is finished'],
    hint: 'READY 0/1 with a running container means the readiness probe fails. kubectl describe pod shows which address the probe tries.',
    talk: { jonas: 'I added a metrics port for the new dashboards. Maybe I changed a number in the wrong place.', mira: 'Rolling back is not an option today, the double charges cost us real money.', sara: 'Three customers were charged twice yesterday. Finance had to refund them by hand.' },
    setup(w) { const K = cluster(w, { ...kubeBase, 'northbeam/cart:3.0': { mem: 110, port: 8080, logs: ['cart 3.0 listening on :8080'] }, 'northbeam/cart:3.1': { mem: 110, port: 8080, logs: ['cart 3.1 listening on :8080', 'metrics on :9102'] } }, [[checkoutDep], [{ name: 'cart', replicas: 3, image: 'northbeam/cart:3.0', port: 8080, limit: '256Mi', request: '128Mi', env: {}, labels: { app: 'cart' }, ready: { path: '/ready', port: 8080 }, strategy: { surge: 1, unavailable: 0 } }, { image: 'northbeam/cart:3.1', ready: { path: '/ready', port: 9102 } }]]); K.svcs.cart = { selector: { app: 'cart' }, port: 80, target: 8080, type: 'ClusterIP' }; w.k8sDocs = [K.toYaml(K.deps.cart), svcYaml('cart', K.svcs.cart)]; },
    late(w, yaml) { writeK8s(w, yaml, 'cart.yaml', w.k8sDocs); },
    goals(w) { const K = w.k8s, up = K.ready('cart').filter(p => p.spec.image === 'northbeam/cart:3.1').length; return [goal(up >= 3, '3 pods run 3.1 and are ready', `${up} of 3 cart pods run 3.1 and are ready`), goal(rolledOut(K, 'cart') && K.deps.cart.spec.image.endsWith(':3.1'), 'The rollout is finished', 'Old and new pods are still mixed'), goal(K.service('cart').length >= 3, 'The cart service reaches the pods', 'The service does not find enough ready pods')]; },
    extras(w, mk, yaml) { const y = readK8s(w, yaml, 'cart.yaml').find(x => x?.kind === 'Deployment'), c = y?.spec?.template?.spec?.containers?.[0], d = w.k8s.deps.cart?.spec; return [goal(c && c.image === d?.image && +c.readinessProbe?.httpGet?.port === d?.ready?.port, 'The manifest matches the cluster', '~/k8s/cart.yaml still has the wrong probe, so the next apply breaks the rollout again'), goal(d?.ready, 'The readiness probe is still there', 'The readiness probe was removed, so Kubernetes sends traffic to pods before they are ready')]; },
    review: 'Jonas put the metrics port into the readiness probe. The probe asked port 9102 for /ready, but the app answers /ready on 8080, so no pod ever became ready. Kubernetes kept the old pods, as a safe rolling update should.',
    ways: ['Set the readiness probe port back to 8080 in cart.yaml and kubectl apply', 'kubectl edit deployment cart, then fix the file the same way', 'Deleting the probe also finishes the rollout, and removes the safety check'],
  },
  {
    id: 'pending-pods', level: 9, title: 'Search needs six pods for the sale', from: 'mira', prio: 'High', mins: 15,
    text: 'For the sale I scaled search to 6 pods. Three new pods have been Pending for an hour. Please get all six running. We cannot buy more nodes before the sale. The manifest is ~/k8s/search.yaml.',
    want: ['6 search pods are ready'],
    hint: 'Pending means the scheduler found no node with room. It decides by the memory each pod requests, not by what it really uses. Compare the two.',
    talk: { mira: 'Each node has 1 GB. Checkout runs there too, and it must keep its three pods.', jonas: 'kubectl top pods shows that search uses about 300 MB. I gave it a big request last year, to be safe.', lin: 'There are three nodes. No more until March.' },
    setup(w) { const K = cluster(w, { ...kubeBase, 'northbeam/search:2.0': { mem: 300, port: 9000, logs: ['search 2.0 ready'] } }, [[checkoutDep], [{ name: 'search', replicas: 3, image: 'northbeam/search:2.0', port: 9000, limit: '700Mi', request: '600Mi', env: {}, labels: { app: 'search' }, strategy: { surge: 2, unavailable: 2 } }]]); K.deps.search.replicas = 6; K.deps.search.spec = { ...K.deps.search.spec, replicas: 6 }; for (let i = 0; i < 30; i++) { w.time++; K.tick(); } w.k8sDocs = [K.toYaml(K.deps.search)]; },
    late(w, yaml) { writeK8s(w, yaml, 'search.yaml', w.k8sDocs); },
    goals(w) { const K = w.k8s, up = K.ready('search').length; return [goal(up >= 6 && K.deps.search?.replicas >= 6, '6 search pods are ready', `${up} of 6 search pods are ready`), goal(K.ready('checkout').length >= 3, 'Checkout keeps its pods', 'Checkout lost pods, so payments are at risk')]; },
    extras(w, mk, yaml) { const d = w.k8s.deps.search?.spec, r = parseInt(d?.request ?? '0') * (/Gi/.test(d?.request ?? '') ? 1024 : 1), y = readK8s(w, yaml, 'search.yaml').find(x => x?.kind === 'Deployment'); return [goal(r >= 300, 'The request still covers what search uses', 'The memory request is below what search really uses, so nodes get overbooked'), goal(y && y.spec?.replicas === d?.replicas && y.spec?.template?.spec?.containers?.[0]?.resources?.requests?.memory === d?.request, 'The manifest matches the cluster', '~/k8s/search.yaml does not match the cluster, so the next apply undoes your fix')]; },
    review: 'Each search pod asked for 600 MB, so only one fitted on each 1 GB node. Search really uses about 300 MB. With a request close to real use, two pods fit per node and all six run on the same hardware.',
    ways: ['Lower the memory request to about 320Mi in search.yaml, set replicas: 6, and apply', 'kubectl set resources deployment search --requests=memory=320Mi', 'Lowering the request below real use makes the numbers fit, and overbooks the nodes'],
  },
  // ---------------- 13 On call ----------------
  {
    id: 'db-disk', level: 13, night: true, title: '1 a.m.: the database stopped', from: 'mira', prio: 'Critical', mins: 20,
    text: 'Pager alert: every shop page fails, and db01 reports a full disk. It is 1 a.m. and you are on call. The runbook says: "Never delete files in the PostgreSQL data folder. Logs in /var/log/postgresql may be emptied." Yesterday Jonas turned on full statement logging to chase a slow query.',
    want: ['Customers can use the shop', 'It still works 24 hours from now'],
    hint: 'Find what filled the disk with du. Free the space without touching /var/lib/postgresql, start PostgreSQL, then switch off what wrote so much.',
    talk: { mira: '"Zzz..." Her status says: asleep until 7.', jonas: '"Zzz..." His last message: "log_min_duration_statement = 0 is on, I will turn it off tomorrow."' },
    setup(w) {
      w.time -= 460 * 60; w.traffic = { legit: 30, bot: 0 }; const h = w.hosts.db01, conf = '/etc/postgresql/16/main/postgresql.conf';
      h.fs.put(conf, file("# PostgreSQL configuration\nlisten_addresses = '*'\nmax_connections = 60\nshared_buffers = 4GB\nlog_directory = '/var/log/postgresql'\nlog_min_duration_statement = 0      # Jonas: log every statement, turn off after debugging\n"));
      h.fs.put('/var/log/postgresql', dir({ 'postgresql-16-main.log': file(Array.from({ length: 30 }, (_, i) => `${w.stamp(w.time - 300 + i * 10)} UTC [2211] LOG:  duration: 0.4${i % 9} ms  statement: SELECT * FROM products WHERE id = ${4000 + i}`).join('\n') + '\n', { o: 'postgres' }) }, { o: 'postgres' }));
      fill(h, '/var/log/postgresql/postgresql-16-main.log');
      const u = h.units.postgresql, base = u.check; u.check = () => { if (h.fs.full('/var/lib/postgresql')) return 'postgres: PANIC:  could not write to file "pg_wal/xlogtemp.2211": No space left on device'; return base(); };
      h.stop('postgresql'); u.failed = true; h.say('postgresql', 'PANIC:  could not write to file "pg_wal/xlogtemp.2211": No space left on device'); h.say('systemd', "postgresql.service: Failed with result 'exit-code'.");
      w.pgLog = () => /^\s*log_min_duration_statement\s*=\s*0\b/m.test(h.fs.read(conf) ?? '') || /^\s*log_statement\s*=\s*'?all/m.test(h.fs.read(conf) ?? '');
      w.onTick = () => { const f = h.fs.get('/var/log/postgresql/postgresql-16-main.log'); if (f && u.active && w.pgLive) f.size = Math.min(h.fs.size(f) + 3 * G / 3600 * 5, h.fs.size(f) + h.fs.free(h.fs.mounts[0])); };
      const start = u.check; u.check = () => { const e = start(); if (!e) w.pgLive = w.pgLog(); return e; }; u.reload = () => { w.pgLive = w.pgLog(); };
    },
    goals(w) { const h = w.hosts.db01, free = h.fs.free(h.fs.mounts[0]), left = w.pgLive && h.units.postgresql.active ? free / G / 3 : Infinity; return [shopGoal(w), goal(h.units.postgresql.active && left > 24, 'It still works in 24 hours', !h.units.postgresql.active ? 'PostgreSQL is not running' : `The statement log fills db01 again in about ${Math.floor(left)} hours`)]; },
    extras(w) { const h = w.hosts.db01; return [goal(h.fs.du('/var/lib/postgresql') >= 31 * G, 'The database files are untouched', 'Files in the PostgreSQL data folder are gone. That is how databases get lost'), goal(w.outage < 900, 'You were quick', 'Customers saw errors for more than 15 minutes')]; },
    review: 'Logging every statement wrote about 3 GB an hour, until db01 was full and PostgreSQL could not write its journal. Emptying the log brings it back. Setting log_min_duration_statement back, and restarting or reloading, keeps it up.',
    ways: ['truncate the PostgreSQL log, start postgresql, set log_min_duration_statement = -1 or 250, reload', 'Grow the disk with lvextend -r, which buys a day or two', 'Delete files in /var/lib/postgresql: never, that is the database itself'],
  },
  {
    id: 'dns-down', level: 13, night: true, title: '2 a.m.: "could not resolve database host"', from: 'mira', prio: 'Critical', mins: 20,
    text: 'Pager alert: the shop answers every request with an error, and its log says it cannot resolve db01.northbeam.test. The office DNS server ns01, at 10.0.10.2, restarted at 02:00 for updates. Last evening Lin added a record for the new CDN server. You are on call.',
    want: ['Customers can use the shop', 'Names resolve for everyone again'],
    hint: 'Without DNS, names do not work, so reach ns01 by its address. Then ask why named does not start: named-checkzone names the broken line of a zone file.',
    talk: { mira: '"Zzz..." Her status says: asleep until 7.', lin: '"Zzz..." His note on the zone file: "cdn01 is 10.0.20.30".' },
    setup(w) {
      w.time -= 380 * 60; w.traffic = { legit: 25, bot: 0 }; for (const n of WEBS) { const h = web(w, n); env(h, 'DB_HOST', 'db01.' + DOMAIN); restartShop(h); }
      const ns = w.hosts.ns01, z = ns.fs.get('/etc/bind/db.' + DOMAIN); z.data = z.data.replace('2027011001', '2027011101') + '; Lin: CDN server for the new pictures, cdn01 is 10.0.20.30\ncdn01   IN  A   10.0.20.300\n';
      ns.reboot(); ns.boot(); ns.bootAt = w.time - 1400;
    },
    goals(w) { const ns = w.hosts.ns01; return [shopGoal(w), goal(ns.units.named.active && w.resolve(w.hosts.desk07, 'shop.' + DOMAIN), 'Names resolve for everyone', ns.units.named.active ? 'Office PCs still cannot resolve names' : 'named is still not running on ns01, so the office has no DNS')]; },
    extras(w) { const z = w.parseZone(w.hosts.ns01.fs.read('/etc/bind/db.' + DOMAIN) ?? ''); return [goal(z.recs?.cdn01?.[0]?.val === '10.0.20.30', 'Lin\'s new record works', 'The record for cdn01 is gone or still wrong, so tomorrow\'s launch fails'), goal(w.hosts.ns01.units.named.enabled, 'named starts by itself after a restart', 'named is not enabled on ns01')]; },
    review: 'One typo, 10.0.20.300, made the whole zone invalid. named had kept running with the old zone, until the restart at 02:00 made it read the file again. Without DNS the shop could not find its database.',
    ways: ['Correct the address to 10.0.20.30 and start named', 'named-checkzone northbeam.test /etc/bind/db.northbeam.test finds the line', 'An entry for db01 in /etc/hosts on the web servers brings the shop back, but the office still has no DNS'],
  },
  {
    id: 'nginx-typo', level: 13, night: true, title: '11 p.m.: the shop is gone', from: 'mira', prio: 'Critical', mins: 15,
    text: 'Pager alert: nothing answers on port 80 of lb01. Jonas changed the nginx configuration at 22:50 to compress pages, restarted nginx, and logged off. You are on call. If you can, keep the compression: it saves us a lot of bandwidth.',
    want: ['Customers can use the shop', 'nginx starts with a valid configuration'],
    hint: 'nginx -t names the file and the line it does not like. Count the semicolons around it.',
    talk: { mira: '"Zzz..." Her status says: asleep until 7.', jonas: '"Zzz..." His last message: "gzip is on, going to bed. I left a backup next to the file."' },
    setup(w) {
      w.time -= 580 * 60; w.traffic = { legit: 70, bot: 0 }; const lb = w.hosts.lb01, p = '/etc/nginx/conf.d/shop.conf', old = lb.fs.read(p);
      lb.fs.put(p + '.bak', file(old)); lb.fs.get(p).data = old.replace('    location / {', '    gzip on;\n    gzip_types text/css application/javascript application/json;\n\n    location / {').replace('        proxy_set_header X-Real-IP $remote_addr;\n    }', '        proxy_set_header X-Real-IP $remote_addr;\n        gzip_proxied any\n    }');
      lb.stop('nginx'); lb.start('nginx');
    },
    goals(w) { const lb = w.hosts.lb01, bad = lb.units.nginx.check(); return [shopGoal(w), goal(lb.units.nginx.active && !bad, 'nginx has a valid configuration', 'nginx -t still fails')]; },
    extras(w) { const t = w.hosts.lb01.fs.read('/etc/nginx/conf.d/shop.conf') ?? ''; return [goal(/^\s*gzip\s+on;/m.test(t), 'Compression is still on', 'gzip is off again. That costs bandwidth every day'), goal(w.outage < 600, 'You were quick', 'Customers saw errors for more than ten minutes')]; },
    review: 'A missing semicolon after gzip_proxied made nginx read the closing brace as part of the directive. nginx refused the whole file, so after the restart nothing listened on port 80. nginx -t before a restart catches this.',
    ways: ['Add the semicolon, run nginx -t, then start nginx', 'Copy the backup back, which loses the compression', 'Next time: nginx -t && systemctl reload nginx, so a broken file never stops the running nginx'],
  },
  {
    id: 'cron-storm', level: 13, night: true, title: '3 a.m.: files01 fills up fast', from: 'omar', prio: 'High', mins: 15,
    text: 'Pager alert: the disk of files01 is 80% full and grows by more than a gigabyte a minute. The finance export changed yesterday. You are on call, and Omar needs today\'s report when he arrives at 8. Older reports must stay, the auditors need them.',
    want: ['files01 is no longer filling up', 'It has room again', 'Today\'s report is there for Omar'],
    hint: 'Look at what is new in /srv/reports, then at the schedule of the job that writes there. Read each of the five time fields of the cron line.',
    talk: { omar: '"Zzz..." His last message: "I asked for the export to run at 3 instead of 2. Thanks, IT!"', mira: '"Zzz..." Her status says: asleep until 7.' },
    setup(w) {
      w.time -= 318 * 60; const t0 = w.time - 24 * 60;
      const h = w.add('files01', '10.0.10.8', { port: 12, disk: 100 * G, vgFree: 10 * G, users: { export: ['export', 'finance'], finance: ['finance'] } }); Object.assign(w.switch.ports[12], { vlan: 10, desc: 'files01' }); w.hosts.ws01.fs.get('/etc/hosts').data += '10.0.10.8 files01\n';
      const rep = { 'orders-2027-01-08.csv': file('id,total\n', { size: 1.5 * G, o: 'export', g: 'finance', m: '640' }), 'orders-2027-01-09.csv': file('id,total\n', { size: 1.5 * G, o: 'export', g: 'finance', m: '640' }), 'orders-2027-01-10.csv': file('id,total\n', { size: 1.6 * G, o: 'export', g: 'finance', m: '640' }) };
      h.fs.put('/srv/data', dir({ 'orders.csv': file('id,total\n88118,34.50\n', { size: 1.6 * G }) })); h.fs.put('/srv/reports', dir(rep, { o: 'export', g: 'finance', m: '770' }));
      h.fs.put('/opt/export', dir({ 'export.sh': file('#!/bin/bash\nset -e\nSTAMP=$(date +%F-%H%M)\ncp /srv/data/orders.csv /srv/reports/orders-$STAMP.csv\nchmod 640 /srv/reports/orders-$STAMP.csv\n', { o: 'export', m: '755' }) }, { o: 'export' }));
      h.fs.put('/etc/cron.d/export', file('# m h dom mon dow user command\n# Omar asked for 03:00 instead of 02:00\n* 3 * * * export /opt/export/export.sh\n'));
      h.fs.put('/srv/archive', dir({ 'scans-2025.tar': file('', { size: 30 * G, o: 'finance' }) }, { o: 'finance' }));
      const add = t => { const n = `orders-${w.stamp(t) && new Date(t * 1000).toISOString().slice(0, 10)}-${new Date(t * 1000).toISOString().slice(11, 16).replace(':', '')}.csv`, d = h.fs.get('/srv/reports'); if (!d.c[n] && h.fs.free(h.fs.mounts[0]) > 0) d.c[n] = file('id,total\n', { size: Math.min(1.6 * G, h.fs.free(h.fs.mounts[0])), o: 'export', g: 'finance', m: '640' }); };
      const runs = () => { const l = (h.fs.read('/etc/cron.d/export') ?? '').split('\n').find(x => x.trim() && x.trim()[0] !== '#' && /export\.sh/.test(x)); return l?.trim().split(/\s+/); };
      w.cronRuns = runs; for (let t = t0; t <= w.time; t += 60) add(t);
      w.onTick = () => { const f = runs(); if (!f) return; const d = new Date(w.time * 1000), m = d.getUTCMinutes(), hr = d.getUTCHours(); const hit = (x, v) => x === '*' || x.split(',').some(y => y.startsWith('*/') ? v % +y.slice(2) === 0 : +y === v); if (hit(f[0], m) && hit(f[1], hr) && d.getUTCSeconds() < 5) add(w.time); };
    },
    goals(w) {
      const h = w.hosts.files01, f = w.cronRuns(), daily = f && /^\d+$/.test(f[0]) && /^\d+$/.test(f[1]) && f[2] === '*' && f[4] === '*', free = h.fs.free(h.fs.mounts[0]);
      const today = Object.keys(h.fs.get('/srv/reports')?.c ?? {}).filter(k => k.includes('2027-01-11')), readable = today.some(k => !new Shell(w, 'files01', 'finance').canRead('/srv/reports/' + k));
      return [goal(daily || !f, 'The export no longer runs every minute', 'The cron line still starts the export more than once a day'), goal(free > 15 * G, 'files01 has room again', `Only ${(free / G).toFixed(1)} GB are free`), goal(today.length && readable, 'Today\'s report is there for Omar', today.length ? 'Omar cannot read today\'s report' : 'There is no report from today left')];
    },
    extras(w) { const h = w.hosts.files01, d = h.fs.get('/srv/reports')?.c ?? {}, f = w.cronRuns(); return [goal(['08', '09', '10'].every(x => d[`orders-2027-01-${x}.csv`]) && h.fs.get('/srv/archive/scans-2025.tar'), 'Older reports and the archive are untouched', 'An older report or the 2025 archive is gone. The auditors need those'), goal(f && f[0] === '0' && f[1] === '3', 'It still runs at 03:00, as Omar asked', f ? 'The export no longer runs at 03:00, which is what Omar asked for' : 'The export is switched off, so tomorrow there is no report'), goal(Object.keys(d).filter(k => k.includes('2027-01-11')).length === 1, 'Only one report for today', 'Several copies of today\'s report are left. Omar will not know which one to use')]; },
    review: 'The new schedule "* 3 * * *" means every minute of the 3 o\'clock hour, not once at 03:00. Each run copied 1.6 GB. "0 3 * * *" runs once. Removing the extra copies of today, and keeping one, makes room without touching older reports.',
    ways: ['Change the minute field to 0, then delete all but one of today\'s copies', 'Comment the line out first to stop the storm, then fix it', 'Deleting the archive also makes room, and loses the scans of 2025'],
  },
];
