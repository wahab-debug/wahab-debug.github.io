// Certificates (openssl, certbot) and time keeping (timedatectl, chronyc) on the simulated servers.
import { opt } from './commands.js';
import { Shell } from './shell.js';
import { file, dir } from './fs.js';

const err = (e, code = 1) => ({ err: e, code });
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const iso = t => new Date(t * 1000).toISOString();
// openssl's time format: "Mar 12 06:31:44 2027 GMT", with the day padded by a space.
export const sslTime = t => { const d = new Date(t * 1000); return `${MON[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${iso(t).slice(11, 19)} ${d.getUTCFullYear()} GMT`; };
// GNU date's default format: "Mon Jan 11 08:42:00 UTC 2027".
export const dateTime = t => { const d = new Date(t * 1000); return `${DAY[d.getUTCDay()]} ${MON[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${iso(t).slice(11, 19)} UTC ${d.getUTCFullYear()}`; };
// The clock a server believes in: world time plus its error.
export const hostTime = h => h.w.time + (h.skew ?? 0);

// ---- certificates: each one has an id; its PEM text carries the id in its first base64 line
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function body(id) { let x = [...id].reduce((a, c) => a * 131 + c.charCodeAt(0) >>> 0, 2166136261), out = ''; for (let i = 0; i < 64 * 19; i++) { x = Math.imul(x ^ x >>> 13, 1597334677) >>> 0; out += B64[x % 64]; } return out.match(/.{64}/g); }
export const serialOf = id => '04' + [...body(id)[2]].map(ch => (B64.indexOf(ch) % 16).toString(16)).join('').toUpperCase().slice(0, 34);
export function addCert(w, id, c) { (w.certs ??= {})[id] = { id, ...c, b: body(id) }; return w.certs[id]; }
export const pemOf = (w, id) => `-----BEGIN CERTIFICATE-----\nMIIE${w.certs[id].b[0].slice(4)}\n${w.certs[id].b.slice(1).join('\n')}\n-----END CERTIFICATE-----\n`;
// Every certificate in a PEM text, in order (a full chain has the server's certificate first).
export const certsIn = (w, text = '') => [...text.matchAll(/-----BEGIN CERTIFICATE-----\n(\S+)\n/g)].map(m => Object.values(w.certs ?? {}).find(c => m[1].slice(4) === c.b[0].slice(4))).filter(Boolean);
const dn = s => s.replace(/=/g, ' = ').replace(/,/g, ', ').replace(/ ,/g, ',');   // OpenSSL 3 prints "CN = name"

const subj = x => x.subject ?? 'CN=' + x.cn;
// The certificate that signed x, when the world has it (the intermediate in chain.pem).
const issuerOf = (w, x) => Object.values(w.certs ?? {}).find(y => y !== x && subj(y) === x.issuer);
function x509(c, o) {
  const f = o.in, t = f ? c.fs.read(c.path(f)) : c.stdin;
  if (f && t === undefined) return err(`Could not open file or uri for loading certificate from ${f}\n40E7B3C2F57F0000:error:16000069:STORE routines:ossl_store_get0_loader_int:unregistered scheme:../crypto/store/store_register.c:237:scheme=file\n40E7B3C2F57F0000:error:80000002:system library:file_open:No such file or directory:../providers/implementations/storemgmt/file_store.c:267:calling stat(${f})\nUnable to load certificate`);
  const x = certsIn(c.w, t)[0]; if (!x) return err(`Could not read certificate from ${f ?? '<stdin>'}\nUnable to load certificate`);
  const out = [], now = c.w.time;
  for (const a of c.args) {
    if (a === '-subject') out.push(`subject=${dn(subj(x))}`); else if (a === '-issuer') out.push(`issuer=${dn(x.issuer)}`);
    else if (a === '-dates') out.push(`notBefore=${sslTime(x.from)}`, `notAfter=${sslTime(x.to)}`); else if (a === '-startdate') out.push(`notBefore=${sslTime(x.from)}`); else if (a === '-enddate') out.push(`notAfter=${sslTime(x.to)}`);
    else if (a === '-serial') out.push(`serial=${x.serial}`); else if (a === '-ext' && /subjectAltName/.test(o.ext ?? '')) out.push('X509v3 Subject Alternative Name: ', `    DNS:${x.cn}`);
  }
  if (o.checkend !== undefined) { const left = x.to - now > +o.checkend; return { out: [...out, left ? 'Certificate will not expire' : 'Certificate will expire'].join('\n'), code: left ? 0 : 1 }; }
  if (o.text) {
    const hx = (n, from) => { const h = []; for (let k = 0; k < n; k++) h.push((B64.indexOf(x.b[from + Math.floor(k / 32)][k % 32 * 2]) * 4 + B64.indexOf(x.b[from + Math.floor(k / 32)][k % 32 * 2 + 1]) % 4).toString(16).padStart(2, '0')); return h; };
    const rows = (h, pad) => h.map((b, k) => b + (k < h.length - 1 ? ':' : '')).join('').match(/.{1,45}/g).map(l => pad + l).join('\n');
    const leaf = /^CN=/.test(subj(x)), bits = leaf ? 256 : 384, pub = ['04', ...hx(bits / 4, 3)];
    return `Certificate:\n    Data:\n        Version: 3 (0x2)\n        Serial Number:\n            ${x.serial.match(/../g).join(':').toLowerCase()}\n        Signature Algorithm: ecdsa-with-SHA384\n        Issuer: ${dn(x.issuer)}\n        Validity\n            Not Before: ${sslTime(x.from)}\n            Not After : ${sslTime(x.to)}\n        Subject: ${dn(subj(x))}\n        Subject Public Key Info:\n            Public Key Algorithm: id-ecPublicKey\n                Public-Key: (${bits} bit)\n                pub:\n${rows(pub, '                    ')}\n                ASN1 OID: ${leaf ? 'prime256v1' : 'secp384r1'}\n                NIST CURVE: P-${bits}\n        X509v3 extensions:\n${leaf ? `            X509v3 Key Usage: critical\n                Digital Signature\n            X509v3 Extended Key Usage: \n                TLS Web Server Authentication\n            X509v3 Basic Constraints: critical\n                CA:FALSE\n            X509v3 Subject Alternative Name: \n                DNS:${x.cn}` : `            X509v3 Key Usage: critical\n                Digital Signature, Certificate Sign, CRL Sign\n            X509v3 Basic Constraints: critical\n                CA:TRUE, pathlen:0`}\n    Signature Algorithm: ecdsa-with-SHA384\n    Signature Value:\n${rows(['30', '65', '02', '30', ...hx(48, 9), '02', '31', '00', ...hx(48, 12)], '        ')}`;
  }
  if (!o.noout) out.push(pemOf(c.w, x.id).trimEnd());
  return out.join('\n');
}
function sClient(c, o) {
  const [host, port = '443'] = String(o.connect ?? '').split(':'); if (!o.connect) return err('s_client: give -connect host:port');
  const ip = c.w.resolve(c.h, host); if (!ip) return err(`${host}:${port}: Name or service not known\nconnect:errno=2`);
  const r = c.w.reach(c.h, ip, +port); if (r !== 'ok') return err(r === 'refused' ? 'connect:errno=111' : 'connect:errno=110');
  const x = c.w.tlsOf?.(ip, +port); if (!x) return err(`CONNECTED(00000003)\n40B7E1D2A27F0000:error:0A00010B:SSL routines:ssl3_get_record:wrong version number:../ssl/record/ssl3_record.c:354:\n---\nno peer certificate available\n---`);
  const exp = x.to < c.w.time, v = exp ? '10 (certificate has expired)' : '0 (ok)', ca = issuerOf(c.w, x), leaf = dn(subj(x));
  // The verify callback writes to stderr, the session report to stdout.
  const vfy = `${ca ? `depth=2 ${dn(ca.issuer)}\nverify return:1\ndepth=1 ${dn(subj(ca))}\nverify return:1\n` : ''}depth=0 ${leaf}\n${exp ? `verify error:num=10:certificate has expired\nnotAfter=${sslTime(x.to)}\nverify return:1\ndepth=0 ${leaf}\nnotAfter=${sslTime(x.to)}\n` : ''}verify return:1\n`;
  const chain = ` 0 s:${leaf}\n   i:${dn(x.issuer)}\n   a:PKEY: id-ecPublicKey, 256 (bit); sigalg: ecdsa-with-SHA384\n   v:NotBefore: ${sslTime(x.from)}; NotAfter: ${sslTime(x.to)}\n${ca ? ` 1 s:${dn(subj(ca))}\n   i:${dn(ca.issuer)}\n   a:PKEY: id-ecPublicKey, 384 (bit); sigalg: ecdsa-with-SHA384\n   v:NotBefore: ${sslTime(ca.from)}; NotAfter: ${sslTime(ca.to)}\n` : ''}`;
  return { out: `CONNECTED(00000003)\n---\nCertificate chain\n${chain}---\nServer certificate\n${pemOf(c.w, x.id)}subject=${leaf}\nissuer=${dn(x.issuer)}\n---\nNo client certificate CA names sent\nPeer signing digest: SHA256\nPeer signature type: ECDSA\nServer Temp Key: X25519, 253 bits\n---\nSSL handshake has read 2716 bytes and written 393 bytes\nVerification${exp ? ' error: certificate has expired' : ': OK'}\n---\nNew, TLSv1.3, Cipher is TLS_AES_256_GCM_SHA384\nProtocol: TLSv1.3\nServer public key is 256 bit\nThis TLS version forbids renegotiation.\nCompression: NONE\nExpansion: NONE\nNo ALPN negotiated\nEarly data was not sent\nVerify return code: ${v}\n---\n`, err: vfy + 'DONE\n', code: 0 };
}
function openssl(c) {
  const [v, ...rest] = c.args, o = { _: [] }, VAL = ['in', 'out', 'connect', 'servername', 'checkend', 'ext', 'inform', 'nameopt'];   // openssl options are single-dash words
  for (let i = 0; i < rest.length; i++) { const k = rest[i].replace(/^--?/, ''); if (!rest[i].startsWith('-')) o._.push(rest[i]); else if (VAL.includes(k)) o[k] = rest[++i]; else o[k] = true; }
  if (v === 'version') return 'OpenSSL 3.0.13 30 Jan 2024 (Library: OpenSSL 3.0.13 30 Jan 2024)';
  if (v === 'x509') return x509(c, o); if (v === 's_client') return sClient(c, o);
  return err(`openssl: this game simulates openssl x509 (with -in, -noout, -dates, -enddate, -subject, -issuer, -checkend) and openssl s_client -connect`);
}

// ---- certbot, for hosts with /etc/letsencrypt
const LE = '/etc/letsencrypt', BAR = '- '.repeat(40).trim();
const conf = t => Object.fromEntries((t ?? '').split('\n').map(l => /^\s*([\w-]+)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean).map(m => [m[1], m[2]]));
const liveCert = (w, fs, name) => certsIn(w, fs.read(`${LE}/live/${name}/cert.pem`))[0];
const execs = (fs, d) => Object.entries(fs.get(d)?.c ?? {}).filter(([, n]) => n.t === 'f' && /[1357]/.test(n.m.slice(-3))).map(([k]) => `${d}/${k}`).sort();
// One renewal: a new certificate in archive/, the live/ links moved to it.
export function renewCert(w, h, name) {
  const fs = h.fs, a = `${LE}/archive/${name}`, n = Math.max(0, ...Object.keys(fs.get(a)?.c ?? {}).map(k => +(/^cert(\d+)\.pem$/.exec(k)?.[1] ?? 0))) + 1, id = `${name}#${n}`;
  const old = liveCert(w, fs, name); addCert(w, id, { cn: name, issuer: old?.issuer ?? 'C=US,O=Let\'s Encrypt,CN=E5', from: w.time, to: w.time + 90 * 86400 - 1, serial: serialOf(id) });
  const chain = fs.read(`${a}/chain${n - 1}.pem`) ?? '';
  for (const [k, t] of [['cert', pemOf(w, id)], ['chain', chain], ['fullchain', pemOf(w, id) + chain], ['privkey', '-----BEGIN PRIVATE KEY-----\n(key)\n-----END PRIVATE KEY-----\n']]) { fs.put(`${a}/${k}${n}.pem`, file(t, { m: k === 'privkey' ? '600' : '644' })); fs.put(`${LE}/live/${name}/${k}.pem`, { t: 'l', to: `../../archive/${name}/${k}${n}.pem`, o: 'root', m: '777' }); }
  return id;
}
function certbot(c) {
  const fs = c.fs; if (!fs.get(`${LE}/renewal`)) return err('certbot: command not found', 127);
  const o = opt(c.args, 'deploy-hook post-hook pre-hook cert-name'), [v] = o._;
  if (o.version) return 'certbot 2.9.0';
  if (!c.root) return err(`The following error was encountered:\n[Errno 13] Permission denied: '/var/log/letsencrypt/.certbot.lock'\nEither run as root, or set --config-dir, --work-dir, and --logs-dir to writeable paths.`);
  const names = Object.keys(fs.get(`${LE}/renewal`).c).filter(k => k.endsWith('.conf')).map(k => k.slice(0, -5)).filter(n => !o['cert-name'] || n === o['cert-name']), L = ['Saving debug log to /var/log/letsencrypt/letsencrypt.log', ''];
  if (v === 'certificates') {
    L.push(BAR, 'Found the following certs:'); for (const n of names) { const x = liveCert(c.w, fs, n), d = Math.floor((x.to - c.w.time) / 86400); L.push(`  Certificate Name: ${n}`, `    Serial Number: ${x.serial.toLowerCase().replace(/^0+/, '')}`, '    Key Type: ECDSA', `    Domains: ${n}`, `    Expiry Date: ${iso(x.to).slice(0, 19).replace('T', ' ')}+00:00 (${x.to < c.w.time ? 'INVALID: EXPIRED' : `VALID: ${d} days`})`, `    Certificate Path: ${LE}/live/${n}/fullchain.pem`, `    Private Key Path: ${LE}/live/${n}/privkey.pem`); }
    L.push(BAR); return { out: L.slice(2).join('\n') + '\n', err: L[0] + '\n', code: 0 };
  }
  if (v !== 'renew') return err('certbot: this game simulates certbot certificates, certbot renew and certbot renew --dry-run');
  const dry = !!o['dry-run'], sh = new Shell(c.w, c.h.name, 'root'), hookOut = [], run = (kind, cmd, env = {}) => { if (dry && kind === 'deploy') { L.push(`Dry run: skipping deploy hook command: ${cmd}`); return; } L.push(`Running ${kind}-hook command: ${cmd}`); sh.s.env = { ...sh.s.env, ...env }; const r = sh.exec(cmd); if (r.all?.trim()) L.push(`Output from ${kind}-hook command ${cmd.split('/').pop().split(' ')[0]}:`, r.all.trimEnd()); if (r.code) L.push(`Error output from ${kind}-hook command ${cmd.split('/').pop().split(' ')[0]}:`, `exit status ${r.code}`); hookOut.push({ kind, cmd, code: r.code }); };
  const done = [], skipped = [], failed = []; let tried = false;
  for (const n of names) {
    const p = `${LE}/renewal/${n}.conf`, cf = conf(fs.read(p)), x = liveCert(c.w, fs, n); L.push(BAR, `Processing ${p}`, BAR);
    const due = x.to - c.w.time <= 30 * 86400; if (!due && !dry && !o['force-renewal']) { L.push('Certificate not yet due for renewal', ''); skipped.push(`  ${LE}/live/${n}/fullchain.pem expires on ${iso(x.to).slice(0, 10)} (skipped)`); continue; }
    if (!tried) { tried = true; for (const k of [o['pre-hook'], cf.pre_hook].filter(Boolean)) run('pre', k); for (const k of execs(fs, `${LE}/renewal-hooks/pre`)) run('pre', k); }
    const ok = c.w.acme?.(c.h) ?? true; L.push(`${dry ? 'Simulating renewal' : 'Renewing'} of an existing certificate for ${n}`);
    if (ok !== true) { L.push(`\nCertbot failed to authenticate some domains (authenticator: ${cf.authenticator ?? 'webroot'}). The Certificate Authority reported these problems:\n  Domain: ${n}\n  Type:   unauthorized\n  Detail: ${ok}\n\nHint: The Certificate Authority failed to download the temporary challenge files created by Certbot. Ensure that the listed domains serve their content from the provided --webroot-path/-w and that files created there can be downloaded from the internet.\n`, `Failed to renew certificate ${n} with error: Some challenges have failed.`, ''); failed.push(`  ${LE}/live/${n}/fullchain.pem (failure)`); continue; }
    if (!dry) { renewCert(c.w, c.h, n); c.w.renewals = (c.w.renewals ?? 0) + 1; if (o['deploy-hook']) fs.write(p, (fs.read(p) ?? '').replace(/^renew_hook = .*\n/m, '').replace('[renewalparams]\n', `[renewalparams]\nrenew_hook = ${o['deploy-hook']}\n`)); }
    const env = { RENEWED_LINEAGE: `${LE}/live/${n}`, RENEWED_DOMAINS: n }; for (const k of [o['deploy-hook'] ?? cf.renew_hook ?? cf.deploy_hook].filter(Boolean)) run('deploy', k, env); for (const k of execs(fs, `${LE}/renewal-hooks/deploy`)) run('deploy', k, env);
    L.push(''); done.push(`  ${LE}/live/${n}/fullchain.pem (success)`);
  }
  if (tried) { for (const k of [o['post-hook'], ...names.map(n => conf(fs.read(`${LE}/renewal/${n}.conf`)).post_hook)].filter(Boolean)) run('post', k); for (const k of execs(fs, `${LE}/renewal-hooks/post`)) run('post', k); }
  L.push(BAR); if (skipped.length) L.push('The following certificates are not due for renewal yet:', ...skipped); if (done.length) L.push(`Congratulations, all ${dry ? 'simulated ' : ''}renewals succeeded: `, ...done); if (failed.length) L.push(`All ${dry ? 'simulated ' : ''}renewals failed. The following certificates could not be renewed:`, ...failed);
  if (!tried) L.push('No renewals were attempted.'); if (dry) L.push('**          (The test certificates above have not been saved.)'); L.push(BAR); if (failed.length) L.push(`${failed.length} renew failure(s), 0 parse failure(s)`);
  c.w.advance(dry || tried ? 8 : 1);
  const q = o.q || o.quiet, body = L.slice(2).join('\n') + '\n';   // the debug-log line is logging (stderr), the report is stdout
  return q ? { out: '', err: failed.length ? body : '', code: failed.length ? 1 : 0 } : { out: body, err: L[0] + '\n', code: failed.length ? 1 : 0 };
}

// ---- time keeping with chrony
const CHRONY = '/etc/chrony/chrony.conf';
// The time sources in chrony.conf as chronyd read it at its start, and whether each one answers NTP.
export function sources(h) { return (h.chronyConf ?? h.fs.read(CHRONY) ?? '').split('\n').map(l => /^\s*(server|pool|peer)\s+(\S+)/.exec(l)).filter(Boolean).map(m => { const ip = h.w.resolve(h, m[2]); return { name: m[2], ip, ok: !!ip && h.w.reach(h, ip) === 'ok' && !!h.w.byIp(ip)?.ntp }; }); }
export const synced = h => !!h.units.chrony?.active && sources(h).some(s => s.ok) && Math.abs(h.skew ?? 0) < 1;
// Called every simulated second: an unsynchronised clock drifts, chrony corrects it (a step, or slowly).
export function keepTime(h, dt) {
  const u = h.units.chrony, ok = u?.active && sources(h).some(s => s.ok);
  if (!ok) { h.skew = (h.skew ?? 0) - (h.drift ?? 0) * dt; return; }
  const since = h.w.time - u.since, step = /^\s*makestep\s+\S+\s+(-?\d+)/m.exec(h.chronyConf ?? h.fs.read(CHRONY) ?? '');
  if (since >= 2 && Math.abs(h.skew ?? 0) > 1 && step && (+step[1] < 0 || !h.stepped)) { const src = sources(h).find(x => x.ok), cj = (msg, sk) => h.journal.push({ t: h.w.time, sk, pid: h.units.chrony?.pid, unit: 'chrony', id: 'chronyd', msg }); if (src) cj(`Selected source ${src.name}`, h.skew ?? 0); cj(`System clock wrong by ${(-h.skew).toFixed(6)} seconds`, h.skew ?? 0); cj(`System clock was stepped by ${(-h.skew).toFixed(6)} seconds`, 0); h.skew = 0; h.stepped = true; return; }
  const s = h.skew ?? 0, max = .083333 * dt; h.skew = Math.abs(s) <= max ? 0 : s - Math.sign(s) * max;   // chrony slews at most 83333 ppm
}
function timedatectl(c) {
  const [v = 'status', ...a] = c.args, h = c.h, t = hostTime(h), d = new Date(t * 1000), u = h.units.chrony;
  if (v === 'status') return `               Local time: ${DAY[d.getUTCDay()]} ${iso(t).slice(0, 19).replace('T', ' ')} UTC\n           Universal time: ${DAY[d.getUTCDay()]} ${iso(t).slice(0, 19).replace('T', ' ')} UTC\n                 RTC time: ${DAY[d.getUTCDay()]} ${iso(t - 1).slice(0, 19).replace('T', ' ')}\n                Time zone: Etc/UTC (UTC, +0000)\nSystem clock synchronized: ${u ? (synced(h) ? 'yes' : 'no') : 'yes'}\n              NTP service: ${u ? (u.active ? 'active' : 'inactive') : 'active'}\n          RTC in local TZ: no`;
  if (!c.root && /^set-/.test(v)) return err('Failed to set ' + (v === 'set-ntp' ? 'ntp' : 'time') + ': Access denied');
  if (v === 'set-ntp') { if (!u) return ''; const on = /^(1|yes|true|on)$/.test(a[0] ?? ''); u.enabled = on; if (on) { if (!u.active) h.start('chrony'); } else h.stop('chrony'); return ''; }
  if (v === 'set-time') { if (u?.active) return err('Failed to set time: Automatic time synchronization is enabled'); const x = Date.parse((a[0] ?? '').replace(' ', 'T') + 'Z'); if (Number.isNaN(x)) return err(`Failed to parse time specification '${a[0] ?? ''}': Invalid argument`); h.skew = x / 1000 - c.w.time; return ''; }
  if (v === 'show') return `Timezone=Etc/UTC\nLocalRTC=no\nCanNTP=yes\nNTP=${u?.active ? 'yes' : 'no'}\nNTPSynchronized=${synced(h) ? 'yes' : 'no'}`;
  return err(`Unknown command verb '${v}'.`);
}
const hex = ip => ip.split('.').map(x => (+x).toString(16).padStart(2, '0')).join('').toUpperCase();
function chronyc(c) {
  const h = c.h, u = h.units.chrony, a = c.args.filter(x => !/^-[a-z]$/.test(x)), [v = 'tracking'] = a;
  if (!u) return err('chronyc: command not found', 127); if (!u.active) return err('506 Cannot talk to daemon');
  const S = sources(h), best = S.find(s => s.ok), ok = !!best && Math.abs(h.skew ?? 0) < 1, age = Math.max(1, Math.round(c.w.time - u.since)), last = Math.min(64, age);   // iburst fills the reach register fast, then one poll every 64 s
  if (v === 'tracking') return ok ? `Reference ID    : ${hex(best.ip)} (${best.name})\nStratum         : 3\nRef time (UTC)  : ${dateTime(c.w.time - last).replace(/ UTC (\d+)$/, ' $1')}\nSystem time     : 0.000012345 seconds slow of NTP time\nLast offset     : -0.000023117 seconds\nRMS offset      : 0.000023117 seconds\nFrequency       : ${((h.drift ?? 0) * 1e6).toFixed(3)} ppm slow\nResidual freq   : -0.012 ppm\nSkew            : 0.331 ppm\nRoot delay      : 0.001248512 seconds\nRoot dispersion : 0.000523419 seconds\nUpdate interval : 64.2 seconds\nLeap status     : Normal`
    : `Reference ID    : 00000000 ()\nStratum         : 0\nRef time (UTC)  : Thu Jan 01 00:00:00 1970\nSystem time     : 0.000000000 seconds fast of NTP time\nLast offset     : +0.000000000 seconds\nRMS offset      : 0.000000000 seconds\nFrequency       : ${((h.drift ?? 0) * 1e6).toFixed(3)} ppm slow\nResidual freq   : +0.000 ppm\nSkew            : 0.000 ppm\nRoot delay      : 1.000000000 seconds\nRoot dispersion : 1.000000000 seconds\nUpdate interval : 0.0 seconds\nLeap status     : Not synchronised`;
  if (v === 'sources') { const row = (ms, n, st, poll, reach, rx, a1, a2, e) => `${ms} ${n.padEnd(27)}${String(st).padStart(4)}${String(poll).padStart(4)}${String(reach).padStart(6)}${String(rx).padStart(6)}${a1.padStart(9)}[${a2.padStart(7)}] +/- ${e.padStart(6)}`;
    return `MS Name/IP address         Stratum Poll Reach LastRx Last sample               \n===============================================================================\n` + S.map(s => s.ok ? row(ok ? '^*' : '^?', s.name, 2, 6, age < 8 ? 1 : age < 70 ? 17 : age < 600 ? 77 : 377, age < 64 ? last : Math.round(age % 64), '-23us', '-41us', '514us') : row('^?', s.name, 0, 10, 0, '-', '+0ns', '+0ns', '0ns')).join('\n'); }
  if (v === 'activity') return `200 OK\n${S.filter(s => s.ok).length} sources online\n0 sources offline\n0 sources doing burst (return to online)\n0 sources doing burst (return to offline)\n${S.filter(s => !s.ok).length} sources with unknown address`;
  if (v === 'makestep') { if (!c.root) return err('501 Not authorised'); if (best) h.skew = 0; return '200 OK'; }
  return err(`Unrecognized command`);
}
// chronyd reads its configuration when it starts.
export function chronyUnit(h) { h.fs.put('/var/lib/chrony', dir()); return h.unit('chrony', { desc: 'chrony, an NTP client/server', check: () => { h.chronyConf = h.fs.read(CHRONY) ?? ''; h.stepped = false; } }); }
export const opsCommands = { openssl, certbot, timedatectl, chronyc };
