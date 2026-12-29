// End-to-end tickets: problems that start in one part of the system and show up somewhere else.
// Same rules as the other ticket files: setup() breaks the world, goals() judge only the result.
import { file, dir, G, M } from './sim/fs.js';
import { Shell } from './sim/shell.js';
import { planBuild } from './sim/docker.js';
import * as nginx from './sim/nginx.js';
import { addCert, pemOf, certsIn, sslTime, keepTime, chronyUnit, sources } from './sim/ops.js';
import { goal, shopGoal, web, onCopy } from './kit.js';
import { ci01 } from './tickets-plus.js';

const D = s => Date.parse(s) / 1000;
// Cron lines on a server that mention a word, as commands to run (the user field of system crontabs is dropped).
const cronLines = (h, rx) => [['/etc/crontab', 6], ...Object.keys(h.fs.get('/etc/cron.d')?.c ?? {}).map(k => ['/etc/cron.d/' + k, 6]), ...Object.keys(h.fs.get('/var/spool/cron/crontabs')?.c ?? {}).map(k => ['/var/spool/cron/crontabs/' + k, 5])]
  .flatMap(([p, n]) => (h.fs.read(p) ?? '').split('\n').filter(l => l.trim() && !l.trim().startsWith('#') && rx.test(l)).map(l => l.trim().split(/\s+/).slice(l.trim().startsWith('@') ? n - 4 : n).join(' ')));
const restart = (h, u = 'shop') => { h.stop(u); h.start(u); };

// ---- TLS on lb01: certbot renews into /etc/letsencrypt, nginx reads the file only when it starts or reloads
const NAME = 'shop.northbeam.test', LIVE = `/etc/letsencrypt/live/${NAME}`, ARCH = `/etc/letsencrypt/archive/${NAME}`, HOOKS = '/etc/letsencrypt/renewal-hooks';
const proxy = '        proxy_pass http://shop;\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n';
const TLS_CONF = `upstream shop {\n    server 10.0.20.11:8080;\n    server 10.0.20.12:8080;\n}\n\nserver {\n    listen 80;\n    server_name ${NAME};\n\n    # certbot puts its HTTP-01 challenge files here\n    location /.well-known/acme-challenge/ {\n        root /var/www/letsencrypt;\n    }\n\n    location / {\n${proxy}    }\n}\n\nserver {\n    listen 443 ssl;\n    server_name ${NAME};\n\n    ssl_certificate     ${LIVE}/fullchain.pem;\n    ssl_certificate_key ${LIVE}/privkey.pem;\n\n    location / {\n${proxy}    }\n}\n`;
const RENEWAL = `# renew_before_expiry = 30 days\nversion = 2.9.0\narchive_dir = ${ARCH}\ncert = ${LIVE}/cert.pem\nprivkey = ${LIVE}/privkey.pem\nchain = ${LIVE}/chain.pem\nfullchain = ${LIVE}/fullchain.pem\n\n# Options used in the renewal process\n[renewalparams]\naccount = 6f2c41a9d83e5b07c1f49e2a8d5b3c70\nauthenticator = webroot\nwebroot_path = /var/www/letsencrypt,\nserver = https://acme-v02.api.letsencrypt.org/directory\nkey_type = ecdsa\n[[webroot_map]]\n${NAME} = /var/www/letsencrypt\n`;
const sslPath = h => { for (const k of Object.keys(h.fs.get('/etc/nginx/conf.d')?.c ?? {}).sort()) { const m = /^\s*ssl_certificate\s+(\S+);/m.exec(h.fs.read('/etc/nginx/conf.d/' + k) ?? ''); if (m) return m[1]; } };
function loadTls(h) {
  const p = sslPath(h); if (!p) return { id: null }; const t = h.fs.read(p), x = certsIn(h.w, t)[0];
  if (t === undefined) return { err: `nginx: [emerg] cannot load certificate "${p}": BIO_new_file() failed (SSL: error:80000002:system library::No such file or directory:calling fopen(${p}, r) error:10000080:BIO routines::no such file)` };
  if (!x) return { err: `nginx: [emerg] cannot load certificate "${p}": PEM_read_bio_X509_AUX() failed (SSL: error:0480006C:PEM routines::no start line:Expecting: TRUSTED CERTIFICATE)` };
  return { id: x.id };
}
const served = w => w.hosts.lb01.units.nginx.active ? w.certs[w.hosts.lb01.tls] : undefined;
// Renewal day, on a copy: the certbot timer runs "certbot -q renew", then the daily cron jobs that touch nginx run too.
function nextRenewal(w) {
  const lb = w.hosts.lb01;
  return onCopy(w, ['lb01', 'web01', 'web02'], () => {
    const live = certsIn(w, lb.fs.read(`${LIVE}/cert.pem`))[0]; if (!live) return { ok: false, why: 'live/cert.pem is gone' };
    w.time = Math.max(w.time, live.to - 29 * 86400); const sh = new Shell(w, 'lb01', 'root'), r = sh.exec('certbot -q renew'); for (const c of cronLines(lb, /nginx/)) sh.exec(c);
    const now = certsIn(w, lb.fs.read(`${LIVE}/cert.pem`))[0], s = served(w);
    return { ok: !!s && s.to - w.time > 60 * 86400, renewed: now?.id !== live.id, s, code: r.code };
  });
}
const hookText = h => [...['deploy', 'post', 'pre'].flatMap(k => Object.values(h.fs.get(`${HOOKS}/${k}`)?.c ?? {}).map(n => n.data ?? '')), ...((h.fs.read(`/etc/letsencrypt/renewal/${NAME}.conf`) ?? '').match(/^(renew_hook|deploy_hook|post_hook|pre_hook)\s*=.*$/gm) ?? [])].join('\n');

// ---- database password: rotated on db01, Ansible reached only web01
const OLD_PW = 'k2P9vX4mQ8sWj3Hn', NEW_PW = 'R7nB3qZ6tL1yD5cF';
const RECAP = `PLAY [Shop servers] *************************************************************\n\nTASK [Gathering Facts] **********************************************************\nok: [web01]\nfatal: [web02]: UNREACHABLE! => {"changed": false, "msg": "Failed to connect to the host via ssh: ssh: connect to host web02 port 22: No route to host", "unreachable": true}\n\nTASK [shop : Write /etc/shop/shop.env] ******************************************\nchanged: [web01]\n\nRUNNING HANDLER [shop : Restart shop] *******************************************\nchanged: [web01]\n\nPLAY RECAP **********************************************************************\nweb01                      : ok=3    changed=2    unreachable=0    failed=0    skipped=0    rescued=0    ignored=0\nweb02                      : ok=0    changed=0    unreachable=1    failed=0    skipped=0    rescued=0    ignored=0\n`;
const pwOf = h => h.shop?.pass;

// ---- the pricing image on ci01: the base image tag moved under it
const PR = '/home/ops/pricing', REG = 'registry.northbeam.test/base/python';
const BASES = { [`${REG}:latest`]: { repo: REG, py: '3.13', digest: 'sha256:9c2f71d0e84b3a65c1f7e2d48ab06593c7d1e8f42a5b960c3d7e18f04a2b6c95', env: { PYTHON_VERSION: '3.13.1' } },
  [`${REG}:3.13`]: { repo: REG, py: '3.13', digest: 'sha256:9c2f71d0e84b3a65c1f7e2d48ab06593c7d1e8f42a5b960c3d7e18f04a2b6c95', env: { PYTHON_VERSION: '3.13.1' } },
  [`${REG}:3.12`]: { repo: REG, py: '3.12', digest: 'sha256:4e8a03b6f19c72d5a0e6b3c18f7d24a95e0c61b8d3f7a2c49e15b06d8a3f7c21', env: { PYTHON_VERSION: '3.12.8' } } };
const PR_FILES = {
  Dockerfile: `# Pricing service image. The pipeline builds it on every push.\nFROM ${REG}:latest\nWORKDIR /app\nCOPY requirements.txt .\nRUN pip install --no-cache-dir -r requirements.txt\nCOPY . .\nRUN python -m pytest -q\nCMD ["uvicorn", "pricing.app:app", "--host", "0.0.0.0", "--port", "8000"]\n`,
  'requirements.txt': 'numpy==1.26.4\nfastapi==0.115.6\nuvicorn==0.34.0\npytest==8.3.4\n',
  '.dockerignore': '.git\n__pycache__\n',
  'pricing/__init__.py': '',
  'pricing/rounding.py': 'import numpy as np\n\n\ndef round_price(value):\n    """Round a price to whole cents, half up, the way finance wants it."""\n    cents = np.floor(np.float_(value) * 100 + 0.5)\n    return float(cents / 100)\n',
  'pricing/app.py': 'from fastapi import FastAPI\n\nfrom .rounding import round_price\n\napp = FastAPI()\n\n\n@app.get("/price/{cents}")\ndef price(cents: int):\n    return {"price": round_price(cents / 100)}\n',
  'tests/test_rounding.py': 'from pricing.rounding import round_price\n\n\ndef test_round_price():\n    assert round_price(19.994) == 19.99\n    assert round_price(19.995) == 20.0\n',
};
const prPlan = w => planBuild(w.hosts.ci01.fs, PR, 'Dockerfile', new Set(), {}, { bases: BASES });
const fromRef = w => /^\s*FROM\s+(?:--\S+\s+)*(\S+)/im.exec(w.hosts.ci01.fs.read(PR + '/Dockerfile') ?? '')?.[1] ?? '';

// ---- time: chrony on the web servers, ns01 serves NTP
const CHRONY = t => `# Welcome to the chrony configuration file. See chrony.conf(5) for more\n# information about usable directives.\n\n# Time source. The network team runs NTP on ns01 (10.0.10.2).\nserver ${t} iburst\n\n# This directive specify the location of the file containing ID/key pairs for\n# NTP authentication.\nkeyfile /etc/chrony/chrony.keys\n\n# This directive specify the file into which chronyd will store the rate\n# information.\ndriftfile /var/lib/chrony/chrony.drift\n\n# Log files location.\nlogdir /var/log/chrony\n\n# Stop bad estimates upsetting machine clock.\nmaxupdateskew 100.0\n\n# This directive enables kernel synchronisation (every 11 minutes) of the\n# real-time clock. Note that it can't be used along with the 'rtcfile' directive.\nrtcsync\n\n# Step the system clock instead of slewing it if the adjustment is larger than\n# one second, but only in the first three clock updates.\nmakestep 1 3\n`;
function twoDays(w) { return onCopy(w, ['web01', 'web02'], () => { for (let t = 0; t < 2 * 86400; t += 60) { w.time += 60; for (const n of ['web01', 'web02']) keepTime(w.hosts[n], 60); } return Math.max(...['web01', 'web02'].map(n => Math.abs(w.hosts[n].skew ?? 0))); }); }

// ---- the payment company: a slow answer holds a shop worker for as long as the shop waits
const PAY = 'api.payments.example', PAY_IP = '198.51.100.40', SHARE = .02;
const payEnv = '# Payment company. PAYMENT_TIMEOUT is in seconds.\nPAYMENT_URL=https://api.payments.example/v2/charges\nPAYMENT_TIMEOUT=60\n# PAYMENT_MAX_CONCURRENT=   # most workers that may wait for the payment company at the same time; empty means no limit\n';
const payLine = h => (h.fs.read('/etc/shop/shop.env') ?? '').split('\n').filter(l => /^\s*PAYMENT_/.test(l)).join('\n');

export const E2E = [
  // ---------------- 11 End to end ----------------
  {
    id: 'cert-expired', level: 11, title: 'Browsers say the shop is not secure', from: 'sara', prio: 'Critical', mins: 20,
    text: 'Since this morning, browsers show customers a big warning that our connection is not private. Most of them leave. Mira says our certificate renews itself. Please make the warning go away, and make sure it does not come back with the next renewal.',
    want: ['Customers get a valid certificate', 'The next renewal reaches customers by itself'],
    hint: 'Compare the certificate on disk (openssl x509 -in /etc/letsencrypt/live/shop.northbeam.test/cert.pem -noout -enddate) with the one lb01 sends (openssl s_client -connect shop.northbeam.test:443). nginx reads certificate files only when it starts or reloads.',
    talk: { sara: 'The warning says the certificate expired. A few customers click through anyway, most leave.', mira: 'certbot on lb01 renews the certificate by itself, from a systemd timer. The December renewal worked, I saw it in /var/log/letsencrypt/letsencrypt.log.', lin: 'Nothing changed in the network. Customers reach lb01 on port 443 as always.', jonas: 'Funny thing: sudo certbot certificates says the certificate is valid for two more months.' },
    setup(w) {
      const lb = w.hosts.lb01, E5 = addCert(w, 'e5', { cn: 'E5', subject: "C=US,O=Let's Encrypt,CN=E5", issuer: 'C=US,O=Internet Security Research Group,CN=ISRG Root X2', from: D('2024-03-13T00:00:00Z'), to: D('2027-03-12T23:59:59Z'), serial: '8A7D3E13D62F30EF2386BD29076B34F8' });
      const c1 = addCert(w, NAME + '#1', { cn: NAME, issuer: "C=US,O=Let's Encrypt,CN=E5", from: D('2026-10-13T06:59:13Z'), to: D('2027-01-11T06:59:12Z'), serial: '04A3F9C1D27E85B60C4D19E7F28A3B5C61D0' });
      const c2 = addCert(w, NAME + '#2', { cn: NAME, issuer: "C=US,O=Let's Encrypt,CN=E5", from: D('2026-12-12T06:31:45Z'), to: D('2027-03-12T06:31:44Z'), serial: '04B71E6C0F3D92A85E1B47C9D06F28A3E471' });
      lb.fs.get('/etc/nginx/conf.d/shop.conf').data = TLS_CONF; lb.fs.put('/var/www/letsencrypt', dir()); lb.fs.put('/etc/letsencrypt/renewal', dir({ [NAME + '.conf']: file(RENEWAL) }));
      for (const k of ['deploy', 'post', 'pre']) lb.fs.put(`${HOOKS}/${k}`, dir());
      for (const [n, x] of [[1, c1], [2, c2]]) for (const [k, t] of [['cert', pemOf(w, x.id)], ['chain', pemOf(w, E5.id)], ['fullchain', pemOf(w, x.id) + pemOf(w, E5.id)], ['privkey', '-----BEGIN PRIVATE KEY-----\n(key)\n-----END PRIVATE KEY-----\n']]) lb.fs.put(`${ARCH}/${k}${n}.pem`, file(t, { m: k === 'privkey' ? '600' : '644' }));
      for (const k of ['cert', 'chain', 'fullchain', 'privkey']) lb.fs.put(`${LIVE}/${k}.pem`, { t: 'l', to: `../../archive/${NAME}/${k}2.pem`, o: 'root', m: '777' });
      lb.fs.put('/var/log/letsencrypt/letsencrypt.log', file(`2026-12-12 06:31:39,212:DEBUG:certbot._internal.main:certbot version: 2.9.0\n2026-12-12 06:31:39,214:DEBUG:certbot._internal.main:Arguments: ['-q']\n2026-12-12 06:31:39,602:INFO:certbot._internal.renewal:Certificate is due for renewal, auto-renewing...\n2026-12-12 06:31:40,118:INFO:certbot._internal.client:Performing the following challenges:\n2026-12-12 06:31:40,118:INFO:certbot._internal.client:http-01 challenge for ${NAME}\n2026-12-12 06:31:45,806:DEBUG:certbot._internal.storage:Writing new certificate to ${ARCH}/cert2.pem.\n2026-12-12 06:31:45,811:DEBUG:certbot._internal.renewal:no renewal failures\n`));
      // nginx loaded certificate 1 when lb01 last started, 41 days ago, and has not reloaded since
      const orig = lb.units.nginx.check; lb.units.nginx.check = () => orig() ?? (() => { const r = loadTls(lb); if (r.err) return r.err; lb.tls = r.id; })(); lb.tlsCheck = () => loadTls(lb).err;
      lb.units.nginx.check(); lb.tls = c1.id;
      w.tlsOf = (ip, port) => ip === lb.ip && port === 443 && lb.on && lb.units.nginx.active && lb.nginx.servers.some(s => s.listen.includes(443)) ? w.certs[lb.tls] : undefined;
      w.acme = h => { try { return h.units.nginx.active && nginx.pick(h.nginx, '/.well-known/acme-challenge/x')?.path?.includes('acme-challenge') ? true : `203.0.113.10: Invalid response from http://${NAME}/.well-known/acme-challenge/kN3qT8xP: 404`; } catch { return 'Connection refused'; } };
      w.renewals = 0;
      // The office screen checks the shop the way a browser does, over HTTPS.
      w.status = () => { const s = served(w); return s && s.to > w.time ? undefined : { title: 'Shop status', ok: false, big: s ? 'Not secure' : 'No HTTPS', small: s ? 'Certificate expired' : 'Nothing answers on port 443' }; };
    },
    goals(w) {
      const s = served(w), R = nextRenewal(w);
      return [goal(s && s.to > w.time && s.from <= w.time, 'Customers get a valid certificate', !w.hosts.lb01.units.nginx.active ? 'nginx is not running on lb01' : !s ? 'lb01 does not serve a certificate on port 443' : `lb01 still sends the certificate that expired on ${sslTime(s.to)}. certbot renewed it in December, but nginx only reads certificate files when it starts or reloads`),
        goal(R.ok, 'The next renewal reaches customers by itself', !R.renewed ? 'At the next renewal, certbot cannot renew the certificate' : 'At the next renewal in about two months, certbot writes a new certificate and nginx keeps sending the old one, so customers see the same warning again')];
    },
    extras(w) {
      const lb = w.hosts.lb01, hooks = hookText(lb), cron = cronLines(lb, /nginx/);
      return [goal(!w.renewals, 'You asked for no certificate you did not need', 'certbot fetched a new certificate although a valid one was already on disk. Let\'s Encrypt allows only five identical certificates per week'),
        goal(!/restart/.test(hooks + cron.join('\n')), 'nginx reloads, it does not restart', 'The hook restarts nginx, which drops every open connection. A reload swaps the certificate without dropping any'),
        goal(!cron.length, 'nginx reloads only when the certificate changes', 'A cron job reloads nginx every day, whether or not anything changed. A certbot deploy hook runs exactly when a new certificate arrives')];
    },
    review: 'certbot renewed the certificate on December 12 and wrote it to /etc/letsencrypt/live. But nginx loads certificate files only when it starts or reloads, and lb01 had not done either for 41 days. So it kept sending the old certificate until it expired this morning. The certificate was obtained with certonly --webroot, which never touches nginx, so certbot needs a deploy hook that reloads nginx after each renewal.',
    ways: ['sudo systemctl reload nginx now, plus a script in /etc/letsencrypt/renewal-hooks/deploy/ that runs systemctl reload nginx', 'renew_hook = systemctl reload nginx under [renewalparams] in /etc/letsencrypt/renewal/shop.northbeam.test.conf', 'sudo certbot renew --force-renewal --deploy-hook "systemctl reload nginx" works and fetches a certificate you did not need', 'A daily cron job that reloads nginx also works, but reloads for no reason most days'],
  },
  {
    id: 'stale-secret', level: 11, title: 'Every second click fails since the password change', from: 'sara', prio: 'Critical', mins: 15,
    text: 'Since about eight o\'clock, roughly every second page in the shop is an error page. Refreshing sometimes helps. Customers are complaining on the phone. Please fix it.',
    want: ['Customers can use the shop', 'Both shop servers serve customers'],
    hint: 'The errors come from one server only. journalctl -u shop on each web server shows why. The Ansible output in ~/ansible on your workstation shows which servers got the new settings this morning.',
    talk: { mira: 'The database team changes the shop\'s database password every quarter. This morning at 7:55 our Ansible run wrote the new password to the shop servers, and at 8:00 they changed it in the database and closed the old connections. The output of the run is in ~/ansible/rotate-db-password.log on your workstation.', lin: 'web02 was in maintenance this morning, for a firmware update on its network card. It came back at about 8:10.', sara: 'Every second click or so is an error page. If I refresh, it often works.' },
    setup(w) {
      const db = w.hosts.db01; db.pg.pass = { shop: NEW_PW };
      for (const [n, pw] of [['web01', NEW_PW], ['web02', OLD_PW]]) {
        const h = web(w, n), f = h.fs.get('/etc/shop/shop.env'); f.data += `DB_USER=shop\nDB_PASSWORD=${pw}\n`; Object.assign(f, { o: 'root', g: 'shop', m: '640' });
        const orig = h.units.shop.check; h.units.shop.check = () => orig() ?? void (h.shop.pass = h.env('/etc/shop/shop.env').DB_PASSWORD ?? ''); h.units.shop.check();
        h.appCheck = x => pwOf(x) !== db.pg.pass.shop ? 'password authentication failed for user "shop"' : undefined;
      }
      const h2 = web(w, 'web02'); for (let i = 0; i < 6; i++) h2.journal.push({ t: w.time - 300 + i * 47, unit: 'shop', msg: `ERROR database: FATAL:  password authentication failed for user "shop" (request ${8820 + i * 13} returned 500)` });
      h2.fs.get('/var/log/shop/shop.log').data += Array.from({ length: 8 }, (_, i) => `${w.stamp(w.time - 200 + i * 20)} ERROR db connect failed: FATAL:  password authentication failed for user "shop"`).join('\n') + '\n';
      db.fs.put('/var/log/postgresql/postgresql-16-main.log', file(Array.from({ length: 6 }, (_, i) => `2027-01-11 08:${String(30 + i * 2).padStart(2, '0')}:1${i}.${118 + i * 7} UTC [${48211 + i * 17}] shop@shop FATAL:  password authentication failed for user "shop"\n2027-01-11 08:${String(30 + i * 2).padStart(2, '0')}:1${i}.${118 + i * 7} UTC [${48211 + i * 17}] shop@shop DETAIL:  Connection matched file "/etc/postgresql/16/main/pg_hba.conf" line 118: "host    shop    shop    10.0.20.0/24    scram-sha-256"`).join('\n') + '\n', { o: 'postgres', g: 'adm', m: '640' }));
      w.hosts.ws01.fs.put('/home/ops/ansible', dir({ 'rotate-db-password.log': file(RECAP, { o: 'ops' }) }, { o: 'ops' }));
    },
    goals(w) {
      const m = w.measure(), both = ['web01', 'web02'].every(n => (m.pool ?? []).some(p => p.name === n && p.st === 'ok') && !w.appError(web(w, n)));
      return [shopGoal(w, m), goal(both, 'Both shop servers serve customers', (m.pool ?? []).some(p => p.name === 'web02' && p.st !== 'ok') ? 'web02 is out of the pool, so web01 carries all customers alone' : `web02 still fails: ${w.appError(web(w, 'web02')) ?? 'it does not answer'}`)];
    },
    extras(w) {
      const f = web(w, 'web02').fs.get('/etc/shop/shop.env'), same = web(w, 'web01').fs.read('/etc/shop/shop.env') === web(w, 'web02').fs.read('/etc/shop/shop.env');
      return [goal(f && !(+f.m.slice(-1) & 4), 'Only root and the shop can read the password', 'Every user on web02 can read the database password in /etc/shop/shop.env. It was 640 root:shop before'),
        goal(same, 'Both servers have the same settings', 'shop.env differs between web01 and web02, so the next problem on one of them is harder to find')];
    },
    review: 'Ansible wrote the new database password to web01 and web02 at 7:55, but web02 was offline for maintenance and missed the run. At 8:00 the old password stopped working, so web02 answered every request with an error. nginx kept sending customers there, because a server that answers with 500 still counts as up. Rotated secrets need a check that every server got them, and a run for the servers that missed it.',
    ways: ['Copy DB_PASSWORD from web01\'s shop.env into web02\'s with sed, then sudo systemctl restart shop on web02', 'Run the Ansible playbook again for web02 (in real life the cleanest way)', 'Take web02 out of the nginx pool first, then repair it calmly', 'Setting the old password back in the database undoes the rotation'],
  },
  {
    id: 'floating-base', level: 11, title: 'The pricing image stopped building overnight', from: 'jonas', prio: 'High', mins: 20,
    text: 'Nobody has touched the pricing service in weeks, but since last night every pipeline run fails at pip install. The code is in ~/pricing on ci01. Please get the image building again, and make sure this cannot surprise us again.',
    want: ['The pricing image builds again', 'A base image update cannot break the build by surprise'],
    hint: 'Build it yourself on ci01: cd pricing; docker build -t pricing .  Then look at which base image the Dockerfile asks for, and what docker images shows for that repository.',
    talk: { jonas: 'The last good build was yesterday at 17:00. Since then, nothing changed in the code, I promise. The image is built FROM the platform team\'s base image.', mira: 'The platform team moved base/python:latest from Python 3.12 to 3.13 last night. They announced it last week, and the 3.12 tag stays for anyone who needs time.', omar: 'The price rounding has to stay exactly as it is. Finance checks every cent.' },
    setup(w) {
      const h = ci01(w, { job: u => `Job ${u.job} (pricing image): docker build failed at step 4/7, pip install exited with 1` }), Dk = h.docker; Dk.bases = BASES;
      for (const [k, b] of Object.entries(BASES)) Dk.images[k] = { size: '153MB', digest: b.digest, env: b.env };
      h.fs.put(PR, dir({}, { o: 'ops' })); for (const [k, t] of Object.entries(PR_FILES)) h.fs.put(`${PR}/${k}`, file(t, { o: 'ops' })); for (const d of ['pricing', 'tests']) h.fs.raw(`${PR}/${d}`).o = 'ops';
      for (const [k, t] of [[4498, 62000], [4503, 21000], [4507, 9000], [4511, 1500]]) h.journal.push({ t: w.time - t, unit: 'build-agent', msg: k === 4498 ? `Job ${k} (pricing image): docker build finished, image pushed` : `Job ${k} (pricing image): docker build failed at step 4/7, pip install exited with 1` });
    },
    goals(w) {
      const P = prPlan(w), ref = fromRef(w), pinned = /@sha256:[0-9a-f]{64}$/.test(ref) || (ref.includes(':') && !/:latest$/.test(ref));
      return [goal(!P.error, 'The pricing image builds again', P.error ? (/metadata-generation-failed/.test(P.error) ? 'pip install still fails: numpy 1.26.4 has no ready-made wheels for Python 3.13, and the slim image cannot compile it' : /np\.float_/.test(P.error) ? 'The image builds, but the tests fail: NumPy 2 removed np.float_' : P.error.split('\n').find(l => /error/i.test(l)) ?? 'The build fails') : ''),
        goal(pinned, 'A base image update cannot break the build by surprise', `The Dockerfile still builds FROM ${ref || 'nothing'}, a tag that the platform team moves whenever they like`)];
    },
    extras(w) {
      const P = prPlan(w), R = (w.hosts.ci01.fs.read(PR + '/requirements.txt') ?? '').split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean);
      return [goal(P.tested || P.error, 'The tests still run in the build', 'The Dockerfile no longer runs the tests, so a broken price rounding could ship'),
        goal(R.every(l => /==/.test(l)), 'Every dependency is pinned', `${R.filter(l => !/==/.test(l)).map(l => l.split(/[<>=~ ]/)[0]).join(', ')} is not pinned, so a new release can break the build the same way`)];
    },
    review: 'The Dockerfile used base/python:latest. Last night the platform team moved latest to Python 3.13. numpy 1.26.4 has no ready-made wheels for 3.13, so pip tried to compile it and the slim image has no C compiler. Nothing in our code changed: a floating tag changed underneath us. Pin the base image to a version, or a digest for fully repeatable builds, and upgrade on purpose.',
    ways: ['FROM registry.northbeam.test/base/python:3.12, the same Python as yesterday', 'Move to 3.13 on purpose: numpy 2.1 or later, np.float64 in place of the removed np.float_, and FROM ...:3.13', 'Pin the digest: FROM registry.northbeam.test/base/python@sha256:..., which never changes under you', 'Deleting the test step makes the build pass and ships untested code'],
  },
  {
    id: 'clock-drift', level: 11, title: 'Customers are logged out right after they log in', from: 'sara', prio: 'High', mins: 15,
    text: 'Since this week, customers tell us they log in and are thrown out again on the next page. Not everyone, and not every time. Jonas says the login code has not changed for months. Please find out what is going on and fix it for good.',
    want: ['Logins work on both shop servers', 'The clocks stay right'],
    hint: 'Login tokens carry the time they were made. Compare the time on web01 and web02 with date, then look at timedatectl and chronyc sources on each.',
    talk: { jonas: 'A login token says when it was made. A server refuses a token that seems to come from the future, with a leeway of 60 seconds. The shop logs say "token issued in the future" sometimes.', lin: 'We switched off the old time server ntp01 (10.0.10.9) last month. ns01 at 10.0.10.2 serves time now. We sent a mail to everyone.', mira: 'web01 was set up again in December. web02 is older.', sara: 'It happens to maybe half of the customers who log in. Refreshing does not help, logging in again sometimes does.' },
    setup(w) {
      w.hosts.ns01.ntp = true;
      for (const [n, src] of [['web01', '10.0.10.2'], ['web02', '10.0.10.9']]) { const h = web(w, n); h.fs.put('/etc/chrony/chrony.conf', file(CHRONY(src))); h.fs.put('/etc/chrony/chrony.keys', file('', { m: '640' })); chronyUnit(h).check(); h.drift = n === 'web02' ? 10 / 86400 : 4 / 86400; }
      const h2 = web(w, 'web02'); h2.skew = -431.4;
      const t2 = t => new Date((t + h2.skew) * 1000).toISOString().slice(0, 19) + 'Z';
      h2.fs.get('/var/log/shop/shop.log').data += Array.from({ length: 8 }, (_, i) => { const at = w.time - 600 + i * 70; return `${w.stamp(at + h2.skew)} WARN rejected login token for customer ${55120 + i * 37}: token issued in the future (iat ${new Date((at - 20) * 1000).toISOString().slice(0, 19)}Z, now ${t2(at)})`; }).join('\n') + '\n';
      for (let i = 0; i < 4; i++) h2.journal.push({ t: w.time - 7200 + i * 1800, unit: 'chrony', id: 'chronyd', msg: 'Can\'t synchronise: no selectable sources' });
      w.onTick = (() => { let last = w.time; return () => { const dt = w.time - last; last = w.time; if (dt > 0) for (const n of ['web01', 'web02']) keepTime(web(w, n), dt); }; })();
    },
    goals(w) {
      const s2 = web(w, 'web02').skew ?? 0, drift = twoDays(w);
      return [goal(Math.abs(s2) < 1 && Math.abs(web(w, 'web01').skew ?? 0) < 1, 'Logins work on both shop servers', `web02's clock is ${Math.abs(s2).toFixed(0)} seconds ${s2 < 0 ? 'behind' : 'ahead'}. Tokens made on web01 look like they come from the future there`),
        goal(drift < 1, 'The clocks stay right', 'Two days from now, web02 is wrong by more than a second again: its clock drifts about 10 seconds a day, and chrony there has no working time source')];
    },
    extras(w) { const u = web(w, 'web02').units.chrony; return [goal(u?.enabled, 'chrony starts when web02 boots', 'chrony is not enabled on web02, so after the next reboot nothing keeps its clock right')]; },
    review: 'web02\'s chrony still used the old time server 10.0.10.9, which was switched off last month. With no time source, its clock drifted about 10 seconds a day and was 7 minutes behind. Customers logged in on web01 and the next page landed on web02, which saw a token from "the future" and threw them out. Pointing chrony at ns01 and restarting it fixes the clock, and keeps it right.',
    ways: ['Change server 10.0.10.9 to server 10.0.10.2 in /etc/chrony/chrony.conf on web02, then sudo systemctl restart chrony (makestep 1 3 corrects the clock at once)', 'Fix the file, restart chrony, then sudo chronyc makestep to step the clock right away', 'sudo date -s fixes the clock for today, and it drifts away again'],
  },
  {
    id: 'slow-provider', level: 11, title: 'A slow payment company takes the whole shop down', from: 'sara', prio: 'Critical', mins: 20,
    text: 'Around noon yesterday the whole shop hung for twenty minutes, not only the checkout. The payment company says they had a slow period. It is happening again right now. Please get the shop back, and make sure a slow payment company can never take the whole shop down again.',
    want: ['Customers can use the shop', 'A hanging payment company cannot take the shop down', 'Payments still work on a normal day'],
    hint: 'journalctl -u shop on a web server shows what the workers wait for. curl -w "%{time_total}\\n" -o /dev/null -s https://api.payments.example/v2/health shows how long the payment company takes. Look at the PAYMENT_ settings in /etc/shop/shop.env.',
    talk: { sara: 'Not just checkout: product pages, search, everything hangs. Then it comes back by itself.', jonas: 'Each shop server has four workers. A checkout calls the payment company and waits for the answer. On a normal day they answer in about 0.35 seconds, and almost always within 0.8.', omar: 'The payment company\'s status page says "degraded performance". When payments are slow, I would rather a customer sees "please try again" than the whole shop being gone.', mira: 'More workers would mean more database connections. db01 allows 60 in total, and we must leave room for the admin tools.' },
    setup(w) {
      w.traffic = { legit: 60, bot: 0 }; w.payLat = 25; (w.publicDns ??= {})[PAY] = PAY_IP;
      (w.ext ??= {})[PAY_IP] = (from, port) => port === 443 ? { code: 200, body: '{"status":"ok"}\n', server: 'payments', ms: Math.min(w.payLat, 120) * 1000 } : { st: 'timeout' };
      for (const n of ['web01', 'web02']) {
        const h = web(w, n); h.fs.get('/etc/shop/shop.env').data += payEnv;
        const orig = h.units.shop.check; h.units.shop.check = () => orig() ?? (() => { const e = h.env('/etc/shop/shop.env'), T = e.PAYMENT_TIMEOUT ?? '60', C = e.PAYMENT_MAX_CONCURRENT ?? ''; if (!/^\d+(\.\d+)?$/.test(T) || +T <= 0) return `shop: PAYMENT_TIMEOUT must be a number of seconds above 0, got "${T}"`; if (C !== '' && (!/^\d+$/.test(C) || +C < 1)) return `shop: PAYMENT_MAX_CONCURRENT must be a whole number above 0, got "${C}"`; Object.assign(h.shop, { payT: +T, payMax: C === '' ? 0 : +C }); })();
        h.units.shop.check();
        h.workAdj = rps => { const wait = Math.min(w.payLat, h.shop.payT ?? 60), need = rps * SHARE * wait; return h.shop.payMax ? { hold: 0, busy: Math.min(h.shop.payMax, need, h.shop.workers - .5) } : { hold: SHARE * wait, busy: 0 }; };
        for (let i = 0; i < 5; i++) h.journal.push({ t: w.time - 50 + i * 11 + (h.name === 'web02' ? 3 : 0), unit: 'shop', msg: i % 2 ? `WARN all ${h.shop.workers} workers busy, ${30 + i * 9} requests waiting` : `WARN payment request to ${PAY} still waiting after 25.0s (PAYMENT_TIMEOUT=60s)` });
      }
    },
    goals(w) {
      const m = w.measure(), hang = (() => { const keep = w.payLat; w.payLat = Infinity; try { return w.measure(); } finally { w.payLat = keep; } })(), T = ['web01', 'web02'].map(n => web(w, n).shop?.payT ?? 60);
      return [shopGoal(w, m), goal(hang.fail < .01 && hang.p95 < 1000, 'A hanging payment company cannot take the shop down', 'If the payment company stops answering, every worker ends up waiting for it, and the whole shop stops'),
        goal(T.every(t => t >= 1), 'Payments still work on a normal day', `With PAYMENT_TIMEOUT=${Math.min(...T)}, payments that take 0.8 seconds on a normal day would fail`)];
    },
    extras(w) {
      const same = payLine(web(w, 'web01')) === payLine(web(w, 'web02')), cap = ['web01', 'web02'].every(n => { const s = web(w, n).shop; return s?.payMax && s.payMax < s.workers; });
      return [goal(same, 'Both servers have the same payment settings', 'web01 and web02 have different PAYMENT_ settings, so they behave differently the next time'),
        goal(cap, 'Payments can never take every worker', 'Nothing limits how many workers wait for payments. PAYMENT_MAX_CONCURRENT below the number of workers keeps the rest of the shop free, whatever the payment company does')];
    },
    review: 'Every checkout called the payment company and waited up to 60 seconds for an answer. When the payment company slowed down to 25 seconds, the four workers on each server soon all waited for it, and product pages and search queued behind them. A timeout close to the normal answer time frees a worker quickly, and a limit on concurrent payment calls (a bulkhead) keeps some workers for the rest of the shop. A slow dependency should fail one feature, not the whole site.',
    ways: ['PAYMENT_TIMEOUT=3 and PAYMENT_MAX_CONCURRENT=2 on both servers, then restart the shop', 'PAYMENT_MAX_CONCURRENT alone already protects the rest of the shop', 'A short timeout alone frees workers quickly, as long as it stays above the 0.8 seconds that normal payments take', 'More WORKERS only delays the problem, and runs into the database connection limit'],
  },
];
