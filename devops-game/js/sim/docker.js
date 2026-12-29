// Docker engine on one host: images, containers, networks and compose.
import { opt, table } from './commands.js';
import * as yaml from './yaml.js';

const err = (e, code = 1) => ({ err: e, code });
const cid = n => { let a = 2166136261; for (const c of n) a = Math.imul(a ^ c.charCodeAt(0), 16777619) >>> 0; return (a.toString(16) + (a * 7).toString(16)).padEnd(12, 'a').slice(0, 12); };

export class Docker {
  constructor(w, h, images) { Object.assign(this, { w, h, images, containers: [], nets: { bridge: {} }, n: 0 }); }
  get(n) { return this.containers.find(c => c.name === n || c.id.startsWith(n)); }
  // Two containers can use each other's names only on the same user-made network.
  dns(c, name) { return this.containers.find(x => x.running && (x.name === name || x.alias === name) && x.nets.some(n => n !== 'bridge' && c.nets.includes(n))); }
  create(o) {
    const im = this.images[o.image] ?? this.images[o.image + ':latest']; if (!im) return `Error response from daemon: pull access denied for ${o.image}, repository does not exist or may require 'docker login'`;
    if (this.get(o.name)) return `Error response from daemon: Conflict. The container name "/${o.name}" is already in use. You have to remove (or rename) that container to be able to reuse that name.`;
    const c = { env: {}, ports: [], nets: ['bridge'], restart: 'no', logs: [], restarts: 0, created: this.w.time, ...o, im, id: cid(o.name + this.n++) };
    this.containers.push(c); return this.start(c);
  }
  start(c) {
    for (const [hp] of c.ports) { const u = this.containers.find(x => x !== c && x.running && x.ports.some(p => p[0] === hp)); if (u || (this.h.units.nginx?.active && hp === 80)) { c.running = false; c.exit = 128; return `Error response from daemon: driver failed programming external connectivity on endpoint ${c.name}: Bind for 0.0.0.0:${hp} failed: port is already allocated`; } }
    c.running = true; c.startAt = this.w.time; c.exit = 0; this.probe(c); return '';
  }
  probe(c) {
    const e = c.im.run?.({ ...c.im.env, ...c.env }, c, this);
    if (e?.fail) { c.logs.push(...[].concat(e.fail)); c.running = false; c.exit = e.exit ?? 1; if (c.restart !== 'no') { c.restarting = true; c.restarts++; } }
    else { c.restarting = false; c.listen = e?.listen; if (e?.log) c.logs.push(e.log); }
    c.logs = c.logs.slice(-60);
  }
  tick() { for (const c of this.containers) { if (c.restarting && !c.running) { c.running = true; this.probe(c); } else if (c.running && c.im.run && !(this.w.time % 7 > 5)) { const e = c.im.run({ ...c.im.env, ...c.env }, c, this); if (e?.fail) this.probe(c); } } }
  // When the daemon starts: "always" brings a container back even if someone stopped it by hand, "unless-stopped" only if it was not stopped.
  boot() { for (const c of this.containers) { const was = c.running || c.restarting || c.wasUp; delete c.wasUp; c.running = c.restarting = false; if (c.restart === 'always' ? (was || c.stopped || c.startAt) : c.restart === 'unless-stopped' ? was && !c.stopped : false) { c.stopped = false; this.start(c); } } }
  http(port) { const c = this.containers.find(c => c.running && c.ports.some(p => p[0] === port)); if (!c) return null; const cp = c.ports.find(p => p[0] === port)[1]; if (c.listen !== cp) return { reset: true }; if (c.readyAt && this.w.time < c.readyAt) return { code: 503, body: c.im.busy ?? '{"status":"loading"}\n', server: c.name }; return { code: 200, body: c.im.body ?? 'ok', server: c.name }; }
  // The host path behind a path inside a container, through its bind mounts and volumes, or null for the container's own layer.
  hostPath(c, p) { const m = (c.vols ?? []).filter(v => p === v.dst || p.startsWith(v.dst.replace(/\/$/, '') + '/')).sort((a, b) => b.dst.length - a.dst.length)[0]; if (!m) return null; const base = m.kind === 'volume' ? `/var/lib/docker/volumes/${m.src}/_data` : m.src; return (base + p.slice(m.dst.length)).replace(/\/+/g, '/').replace(/\/$/, '') || '/'; }
  pidOf(c) { return 40000 + parseInt(c.id.slice(0, 4), 16) % 20000; }
}
// Docker's own wording for how long ago (go-units HumanDuration).
const ago = s => { if (s < 1) return 'Less than a second'; if (s < 2) return '1 second'; if (s < 60) return Math.floor(s) + ' seconds'; const m = Math.floor(s / 60); if (m === 1) return 'About a minute'; if (m < 60) return m + ' minutes'; const h = Math.round(s / 3600); if (h === 1) return 'About an hour'; if (h < 48) return h + ' hours'; if (h < 336) return Math.floor(h / 24) + ' days'; if (h < 1440) return Math.floor(h / 168) + ' weeks'; if (h < 17520) return Math.floor(h / 720) + ' months'; return Math.floor(h / 8760) + ' years'; };
const full = id => (id + [...id].reverse().join('')).repeat(3).slice(0, 64);
// docker --format: Go templates, as far as people use them with inspect ({{.A.B}}, {{json .A}}, {{index .A 0}}).
const goVal = v => Array.isArray(v) ? '[' + v.map(goVal).join(' ') + ']' : v && typeof v === 'object' ? 'map[' + Object.keys(v).sort().map(k => k + ':' + goVal(v[k])).join(' ') + ']' : v === undefined || v === null ? '<no value>' : String(v);
function goTpl(obj, t) {
  const at = path => path === '.' ? obj : path.split('.').filter(Boolean).reduce((x, k) => x?.[k], obj);
  return t.replace(/\{\{\s*(.*?)\s*\}\}/g, (_, e) => { let m; if ((m = /^json\s+(\S+)$/.exec(e))) return JSON.stringify(at(m[1]) ?? null); if ((m = /^index\s+(\S+)\s+(\d+|"[^"]*")$/.exec(e))) { const x = at(m[1]); return goVal(x?.[m[2].replace(/"/g, '')]); } return goVal(at(e)); }).replace(/\\n/g, '\n');
}
const state = (w, c) => { const t = ago(w.time - c.startAt); return c.restarting ? `Restarting (${c.exit}) 2 seconds ago` : c.running ? 'Up ' + t : c.startAt ? `Exited (${c.exit}) ${t} ago` : 'Created'; };
const pport = s => { const m = /^(?:[\d.]+:)?(\d+):(\d+)(?:\/tcp)?$/.exec(String(s)); return m && [+m[1], +m[2]]; };

function compose(c, D, a) {
  let f = 'docker-compose.yml'; a = [...a]; while (a[0]?.startsWith('-')) { const k = a.shift(); if (k === '-f' || k === '--file') f = a.shift(); else if (k === '-p') a.shift(); }
  const v = a.shift(), o = opt(a, 'n tail'); let p = c.path(f), t = c.fs.read(p); if (t === undefined && f === 'docker-compose.yml') { p = c.path('compose.yaml'); t = c.fs.read(p); } if (t === undefined) return err('no configuration file provided: not found', 14);
  let y; try { y = yaml.parse(t); } catch (e) { return err(`yaml: ${e.message}`, 15); } if (!y?.services) return err('services must be a mapping', 15);
  const proj = p.split('/').at(-2), S = Object.entries(y.services), want = o._.length ? S.filter(([k]) => o._.includes(k)) : S, nm = k => y.services[k].container_name ?? `${proj}-${k}-1`, sig = s => JSON.stringify(s);
  const envOf = s => Array.isArray(s.environment) ? Object.fromEntries(s.environment.map(x => { const i = String(x).indexOf('='); return [x.slice(0, i), x.slice(i + 1)]; })) : Object.fromEntries(Object.entries(s.environment ?? {}).map(([k, x]) => [k, String(x)]));
  if (v === 'config') return yaml.dump(y); if (v === 'pull' || v === 'build') return ''; if (v === 'ps') return table([['NAME', 'IMAGE', 'SERVICE', 'STATUS', 'PORTS'], ...S.map(([k]) => D.get(nm(k))).filter(x => x && (o.a || x.running || x.restarting)).map(x => [x.name, x.image, x.alias, state(c.w, x), x.ports.map(q => `0.0.0.0:${q[0]}->${q[1]}/tcp`).join(', ')])]);
  if (v === 'logs') return want.map(([k]) => (D.get(nm(k))?.logs ?? []).slice(-(o.tail ?? o.n ?? 20)).map(l => `${k}-1  | ${l}`).join('\n')).filter(Boolean).join('\n');
  if (v === 'down') { let e = ''; for (const [k] of S) if (D.get(nm(k))) { D.containers.splice(D.containers.indexOf(D.get(nm(k))), 1); e += ` Container ${nm(k)}  Removed\n`; } return { out: '', err: e, code: 0 }; }
  if (v === 'stop' || v === 'restart' || v === 'start') { for (const [k] of want) { const x = D.get(nm(k)); if (!x) continue; x.running = x.restarting = false; x.stopped = v === 'stop'; if (v !== 'stop') D.start(x); } return ''; }
  if (v !== 'up') return err(`unknown docker command: "compose ${v ?? ''}"`);
  let e = ''; const order = [...want].sort((x, z) => ([].concat(z[1].depends_on ?? []).includes(x[0]) ? -1 : 0) - ([].concat(x[1].depends_on ?? []).includes(z[0]) ? -1 : 0));
  for (const [k, s] of order) { if (!s.image) return err(`service "${k}" has neither an image nor a build context specified`); const ports = (s.ports ?? []).map(pport); if (ports.some(q => !q)) return err(`services.${k}.ports contains an invalid type or format, use "HOST:CONTAINER"`); const old = D.get(nm(k)); if (old && old.sig === sig(s) && (old.running || old.restarting) && !o['force-recreate']) { e += ` Container ${nm(k)}  Running\n`; continue; } if (old) D.containers.splice(D.containers.indexOf(old), 1); const nets = s.network_mode === 'host' ? ['host'] : (Array.isArray(s.networks) ? s.networks : Object.keys(s.networks ?? {})).map(n => `${proj}_${n}`); for (const n of nets.length ? nets : [proj + '_default']) D.nets[n] ??= {}; const x = D.create({ name: nm(k), alias: k, image: s.image, env: envOf(s), ports, nets: nets.length ? nets : [proj + '_default'], restart: s.restart ?? 'no', sig: sig(s) }); e += ` Container ${nm(k)}  ${old ? 'Recreated' : 'Started'}\n` + (x ? x + '\n' : ''); }
  return { out: '', err: e, code: /Error/.test(e) ? 1 : 0 };
}
// ---- docker build: layers, the build cache and the build context, close enough to teach layer order.
const hashOf = t => { let a = 5381; for (let i = 0; i < t.length; i++) a = (a * 33 ^ t.charCodeAt(i)) >>> 0; return a.toString(36); };
const glob = g => new RegExp('^' + g.replace(/^\.?\//, '').replace(/\/$/, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0001').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0001/g, '.*') + '(/.*)?$');
const mb = b => b >= 1e9 ? (b / 1024 ** 3).toFixed(2) + 'GB' : b >= 1e6 ? (b / 1024 ** 2).toFixed(1) + 'MB' : (b / 1024).toFixed(1) + 'kB';
// Works out what a build of the Dockerfile in ctx would do. Pure: changes nothing.
// cache: a Set of layer keys already built. touched: { 'src/index.js': 'any text' } pretends files changed.
// Python builds: numpy 1.26 has wheels up to Python 3.12, numpy 2.1 was the first with wheels for 3.13. Without wheels pip
// builds numpy from source, and a slim image has no C compiler. np.float_ was removed in NumPy 2.0.
const NUMPY_NEW = '2.2.1', vnum = v => v.split('.').map(Number), vge = (a, b) => { const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return true; };
const reqs = t => Object.fromEntries((t ?? '').split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean).map(l => { const m = /^([A-Za-z0-9_.\[\]-]+)\s*(==|>=|~=|<=|<|>)?\s*([\w.]*)/.exec(l); return [m[1].toLowerCase().replace(/\[.*\]/, ''), { op: m[2], v: m[3], line: l }]; }));
function pipInstall(py, R) {
  const np = R.numpy; if (!np) return { ok: true, numpy: null };
  const v = np.op === '==' ? np.v : NUMPY_NEW, need = py === '3.13' ? '2.1.0' : '1.26.0';
  if (vge(v, need)) return { ok: true, numpy: v };
  const wheel = `numpy-${v}.tar.gz`, size = v === '1.26.4' ? '15.8 MB' : '18.2 MB';
  return { ok: false, out: `Collecting numpy==${v} (from -r requirements.txt (line ${Object.keys(R).indexOf('numpy') + 1}))\n  Downloading ${wheel} (${size})\n  Installing build dependencies: started\n  Installing build dependencies: finished with status 'done'\n  Getting requirements to build wheel: started\n  Getting requirements to build wheel: finished with status 'done'\n  Installing backend dependencies: started\n  Installing backend dependencies: finished with status 'done'\n  Preparing metadata (pyproject.toml): started\n  Preparing metadata (pyproject.toml): finished with status 'error'\n  error: subprocess-exited-with-error\n\n  × Preparing metadata (pyproject.toml) did not run successfully.\n  │ exit code: 1\n  ╰─> [6 lines of output]\n      The Meson build system\n      Version: 1.2.99\n      Source dir: /tmp/pip-install-k3v9q1w2/numpy_6f0c2a1d9e8b4c7a\n      Build type: native build\n      Project name: NumPy\n      ../meson.build:1:0: ERROR: Unknown compiler(s): [['cc'], ['gcc'], ['clang'], ['nvc'], ['pgcc'], ['icc'], ['icx']]\n      [end of output]\n\n  note: This error originates from a subprocess, and is likely not a problem with pip.\nerror: metadata-generation-failed\n\n× Encountered error while generating package metadata.\n╰─> See above for output.\n\nnote: This is an issue with the package mentioned above, not pip.\nhint: See above for details.` };
}
export function planBuild(fs, ctx, dockerfile = 'Dockerfile', cache = new Set(), touched = {}, opt = {}) {
  const df = fs.read(fs.abs(dockerfile, ctx)); if (df === undefined) return { error: `ERROR: failed to solve: failed to read dockerfile: open ${dockerfile}: no such file or directory` };
  const ign = (fs.read(ctx + '/.dockerignore') ?? '').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(glob);
  const files = fs.tree(ctx).filter(([, n]) => n.t === 'f').map(([p, n]) => ({ rel: p.slice(ctx.length + 1), n })).filter(f => !ign.some(r => r.test(f.rel)));
  const ctxBytes = files.reduce((a, f) => a + fs.size(f.n), 0), sig = f => f.rel + ':' + (fs.size(f.n)) + ':' + hashOf(String(f.n.data ?? '')) + (touched[f.rel] ?? '');
  const lines = df.replace(/\\\n/g, ' ').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  const steps = [], has = new Set(), env = {}, hist = []; let key = 'root', all = true, user = 'root', cmd = false, installed = false, built = false, broken = '', error = '', n = 0, base = null, numpy = null, tested = false, pytest = false;
  const total = lines.filter(l => /^(FROM|RUN|COPY|ADD|WORKDIR)\b/i.test(l)).length;
  for (const l of lines) {
    const [, ins, rest = ''] = /^(\w+)\s*(.*)$/.exec(l), I = ins.toUpperCase();
    if (I === 'ENV' || I === 'ARG') { for (const m of rest.matchAll(/([A-Za-z_][A-Za-z0-9_]*)(?:=|\s+)("[^"]*"|\S+)/g)) { if (I === 'ENV') env[m[1]] = m[2].replace(/^"|"$/g, ''); } hist.push(l); if (rest.includes('=') || I === 'ENV') continue; }
    if (I === 'USER') { user = rest.trim(); hist.push(l); continue; } if (I === 'CMD' || I === 'ENTRYPOINT') { cmd = true; hist.push(l); continue; } if (!/^(FROM|RUN|COPY|ADD|WORKDIR)$/.test(I)) continue; hist.push(l);
    let secs = .1, part = l;
    if (I === 'FROM') { secs = 9; if (opt.bases) { const ref = rest.split(/\s+/).filter(x => !x.startsWith('--'))[0] ?? '', [repo, dig] = ref.split('@'); base = dig ? Object.values(opt.bases).find(b => b.repo === repo && b.digest === dig) : opt.bases[ref.includes(':') || ref.includes('@') ? ref : ref + ':latest'];
      if (!base) { const hub = !/^[\w.-]+\.[a-z]+(:\d+)?\//.test(ref), name = ref.split(/[:@]/)[0], tag = ref.includes('@') ? ref.split('@')[1] : ref.split(':')[1] ?? 'latest'; error = hub ? `ERROR: failed to solve: ${ref}: failed to resolve source metadata for docker.io/library/${ref}: failed to do request: Head "https://registry-1.docker.io/v2/library/${name}/manifests/${tag}": dial tcp: lookup registry-1.docker.io on 10.0.10.2:53: no such host` : `ERROR: failed to solve: ${ref}: failed to resolve source metadata for ${ref}: ${ref}: not found`; steps.push({ l, n: ++n, err: true }); break; }
      Object.assign(env, base.env ?? {}); } }
    if (I === 'COPY' || I === 'ADD') {
      const args = rest.split(/\s+/).filter(x => !x.startsWith('--')), srcs = args.slice(0, -1), pick = files.filter(f => srcs.some(s => glob(s === '.' ? '**' : s).test(f.rel)));
      if (!pick.length) { error = `ERROR: failed to solve: failed to compute cache key: "/${srcs[0] ?? ''}": not found`; steps.push({ l, n: ++n, err: true }); break; }
      for (const f of pick) has.add(f.rel); part += pick.map(sig).join('|'); secs = Math.max(.2, pick.reduce((a, f) => a + fs.size(f.n), 0) / (140 * 1024 ** 2));
      if (pick.some(f => f.rel.startsWith('node_modules/'))) broken = installed ? 'modules' : broken;
    }
    if (I === 'RUN') {
      if (/\b(npm (ci|install|i)|yarn( install)?)\b/.test(rest) && !/run build/.test(rest)) {
        if (!has.has('package.json')) { error = 'npm ERR! enoent Could not read package.json: Error: ENOENT: no such file or directory, open \'/app/package.json\''; steps.push({ l, n: ++n, err: true }); break; }
        if (/npm ci/.test(rest) && !has.has('package-lock.json')) { error = 'npm ERR! The `npm ci` command can only install with an existing package-lock.json.'; steps.push({ l, n: ++n, err: true }); break; }
        secs = 640; installed = true; broken = '';
      } else if (opt.bases && /\bpip3? install\b/.test(rest)) {
        const rf = /-r\s+(\S+)/.exec(rest)?.[1]; if (rf && !has.has(rf.replace(/^\.\//, ''))) { error = `ERROR: Could not open requirements file: [Errno 2] No such file or directory: '${rf}'`; steps.push({ l, n: ++n, err: true, run: rest }); break; }
        const R = rf ? reqs(fs.read(ctx + '/' + rf.replace(/^\.\//, ''))) : reqs(rest.replace(/.*\binstall\b/, '').split(/\s+/).filter(x => x && !x.startsWith('-')).join('\n')), r = pipInstall(base?.py ?? '3.12', R);
        if (!r.ok) { error = r.out; steps.push({ l, n: ++n, err: true, run: rest }); break; } numpy = r.numpy; pytest ||= !!R.pytest; secs = 34; installed = true;
      } else if (opt.bases && /\b(pytest|python3? -m pytest)\b/.test(rest)) {
        if (!pytest) { error = '/usr/local/bin/python: No module named pytest'; steps.push({ l, n: ++n, err: true, run: rest }); break; }
        const old = numpy && vge(numpy, '2.0.0') && files.filter(f => has.has(f.rel) && /\.py$/.test(f.rel)).find(f => /\bnp\.float_\b/.test(String(f.n.data ?? '')));
        if (old) { const tf = files.filter(f => has.has(f.rel) && /^tests?\/.*\.py$/.test(f.rel)), nt = tf.reduce((a, f) => a + (String(f.n.data ?? '').match(/^def test_/gm) ?? []).length, 0) || 1, t = tf.find(f => /^def test_/m.test(String(f.n.data ?? ''))), tl = String(t?.n.data ?? '').split('\n'), di = tl.findIndex(x => /^def test_/.test(x)), ai = tl.findIndex((x, k) => k > di && /^\s+assert/.test(x)), name = /^def (test_\w+)/.exec(tl[di] ?? '')?.[1] ?? 'test', ol = String(old.n.data).split('\n'), oi = ol.findIndex(x => /np\.float_\b/.test(x)), fn = ol.slice(0, oi).reverse().find(x => /^def /.test(x))?.match(/^def (\w+)/)?.[1] ?? '<module>', msg = 'AttributeError: `np.float_` was removed in the NumPy 2.0 release. Use `np.float64` instead.';
          error = `${('F' + '.'.repeat(nt - 1)).padEnd(73)}[100%]\n${'='.repeat(35)} FAILURES ${'='.repeat(35)}\n${'_'.repeat(Math.floor((78 - name.length) / 2))} ${name} ${'_'.repeat(Math.ceil((78 - name.length) / 2))}\n\n    ${tl[di]}\n>   ${tl[ai]?.replace(/^\s{4}/, '    ') ?? ''}\n\n${t?.rel ?? 'tests'}:${ai + 1}: \n${'_ '.repeat(40).trim()}\n${old.rel}:${oi + 1}: in ${fn}\n    ${ol[oi].trim()}\nE   ${msg}\n${'='.repeat(27)} short test summary info ${'='.repeat(28)}\nFAILED ${t?.rel ?? 'tests'}::${name} - ${msg}\n${nt === 1 ? '1 failed' : `1 failed, ${nt - 1} passed`} in 0.84s`; steps.push({ l, n: ++n, err: true, run: rest }); break; }
        secs = 6; tested = true;
      } else if (/npm run build/.test(rest)) {
        if (!installed) { error = 'sh: 1: tsc: not found'; steps.push({ l, n: ++n, err: true }); break; }
        if (!has.has('src/index.js')) { error = 'error: no input files: src/index.js was not found'; steps.push({ l, n: ++n, err: true }); break; }
        secs = 28; built = true;
      } else secs = 3;
    }
    key = hashOf(key + '\n' + part); const hit = all && cache.has(key); all = hit; steps.push({ l, n: ++n, key, secs: hit ? 0 : secs, hit });
  }
  const send = ctxBytes / (60 * 1024 ** 2), secs = send + steps.reduce((a, s) => a + (s.secs ?? 0), 0) + (error ? 0 : 4);
  return { steps, total, error, secs, send, ctxBytes, user, cmd, built, broken, env, hist, base, numpy, tested, keys: steps.filter(s => s.key).map(s => s.key) };
}
function build(c, D, a) {
  const o = opt(a, 't tag f file'), ctx = c.path(o._[0] ?? ''); if (!o._.length) return err('ERROR: docker buildx build requires 1 argument');
  if (!c.fs.get(ctx) || c.fs.get(ctx).t !== 'd') return err(`ERROR: unable to prepare context: path "${o._[0]}" not found`);
  D.cache ??= new Set(); const P = planBuild(c.fs, ctx, o.f ?? o.file ?? 'Dockerfile', o['no-cache'] ? new Set() : D.cache, {}, { bases: D.bases });
  if (P.error && !P.steps.length) return err(P.error);
  const t = s => s.toFixed(1) + 's', L = [`[+] Building ${t(P.secs)} (${P.steps.length}/${P.total}) ${P.error ? 'FAILED' : 'FINISHED'}`, ` => [internal] load build context  ${t(P.send)}`, ` => => transferring context: ${mb(P.ctxBytes)}`];
  for (const s of P.steps) L.push(s.err ? ` => ERROR [${s.n}/${P.total}] ${s.l}` : ` => ${s.hit ? 'CACHED ' : ''}[${s.n}/${P.total}] ${s.l}${s.hit ? '' : '  ' + t(s.secs)}`);
  c.w.advance(Math.round(P.secs));
  const fail = P.steps.find(s => s.err); if (P.error && fail?.run) return { out: '', err: L.join('\n') + `\n------\n > [${fail.n}/${P.total}] ${fail.l}:\n${P.error.split('\n').map(x => x ? x : '').join('\n')}\n------\nERROR: failed to solve: process "/bin/sh -c ${fail.run}" did not complete successfully: exit code: 1\n`, code: 1 };
  if (P.error) return { out: L.join('\n') + '\n', err: P.error + '\n', code: 1 };
  for (const k of P.keys) D.cache.add(k);
  const tag = o.t ?? o.tag; L.push(' => exporting to image  4.0s', ...(tag ? [` => => naming to docker.io/library/${tag.includes(':') ? tag : tag + ':latest'}`] : []));
  if (tag && D.makeImage) D.images[tag.includes(':') ? tag : tag + ':latest'] = D.makeImage(P, tag, ctx);
  else if (tag) D.images[tag.includes(':') ? tag : tag + ':latest'] = { size: P.ctxBytes > 300 * 1024 ** 2 ? '1.38GB' : '212MB', expose: { '3000/tcp': {} }, env: { PORT: '3000' }, body: '{"service":"catalog","status":"ok"}\n', user: P.user, run: () => P.broken ? { fail: ['catalog starting', 'Error: Cannot load native module "sharp": invalid ELF header (/app/node_modules/sharp/build/Release/sharp.node)', '    sharp.node was built for darwin-arm64, this machine is linux-x64'] } : !P.built ? { fail: ['Error: Cannot find module \'/app/dist/server.js\''] } : { listen: 3000, log: 'catalog listening on :3000' } };
  return { out: '', err: L.join('\n') + '\n', code: 0 };
}
function docker(c) {
  const D = c.h.docker; if (!D) return err('docker: command not found', 127); if (c.h.units.docker && !c.h.units.docker.active) return err('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'); const sock = c.fs.get('/var/run/docker.sock'); if (!c.root && !(sock ? c.sh.can(sock, 2) && c.sh.can(sock, 4) : c.sh.groups().includes('docker'))) return err('permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock');
  let [v, ...a] = c.args; if (v === 'container') v = a.shift(); if (v === 'compose') return compose(c, D, a); if (v === 'build' || (v === 'image' && a[0] === 'build') || (v === 'buildx' && a[0] === 'build')) return build(c, D, v === 'build' ? a : a.slice(1)); if (v === 'image') { const sub = a.shift(); v = sub === 'ls' ? 'images' : sub === 'rm' ? 'rmi' : sub; }
  const each = f => { let out = '', e = ''; for (const n of o._) { const x = D.get(n); if (!x) { e += `Error response from daemon: No such container: ${n}\n`; continue; } const r = f(x); if (r) e += r + '\n'; else out += n + '\n'; } return { out, err: e, code: e ? 1 : 0 }; };
  const o = opt(a, v === 'run' || v === 'create' ? 'p e name network restart v volume mount env publish net env-file h m memory gpus w workdir' : v === 'logs' ? 'n tail' : /^(ps|ls|images|inspect)$/.test(v) ? 'f format' : 't time');
  switch (v) {
    case 'ps': case 'ls': return table([['CONTAINER ID', 'IMAGE', 'STATUS', 'PORTS', 'NAMES'], ...D.containers.filter(x => o.a || x.running || x.restarting).map(x => [x.id, x.image, state(c.w, x), x.ports.map(p => `0.0.0.0:${p[0]}->${p[1]}/tcp`).join(', '), x.name])]);
    case 'images': return table([['REPOSITORY', 'TAG', 'SIZE'], ...Object.entries(D.images).map(([k, i]) => [...(k.includes(':') ? k.split(':') : [k, 'latest']), i.size ?? '142MB'])]);
    case 'logs': { const x = D.get(o._[0] ?? ''); if (!x) return err(`Error response from daemon: No such container: ${o._[0] ?? ''}`); const L = x.im.logsOf ? x.im.logsOf(x, D) : x.logs, n = o.tail ?? o.n; return (n === undefined || n === 'all' ? L : L.slice(-n)).join('\n'); }
    case 'top': { const x = D.get(o._[0] ?? ''); if (!x) return err(`Error response from daemon: No such container: ${o._[0] ?? ''}`); if (!x.running) return err(`Error response from daemon: container ${x.id} is not running`); const pid = D.pidOf(x); return table([['UID', 'PID', 'PPID', 'C', 'STIME', 'TTY', 'TIME', 'CMD'], ['root', pid, pid - 22, '0', new Date(x.startAt * 1000).toISOString().slice(11, 16), '?', '00:00:04', x.im.cmd ?? 'python3 -m app']]); }
    case 'history': { const k = o._[0] ?? '', im = D.images[k.includes(':') ? k : k + ':latest']; if (!im) return err(`Error response from daemon: No such image: ${k}`); const hs = (im.hist ?? ['CMD ["/bin/sh"]']).slice().reverse(), cut = t => !o['no-trunc'] && t.length > 45 ? t.slice(0, 44) + '…' : t; return table([['IMAGE', 'CREATED', 'CREATED BY', 'SIZE', 'COMMENT'], ...hs.map((l, n) => [n ? '<missing>' : (im.id ?? cid(k)), im.age ?? '3 weeks ago', cut(/^RUN /.test(l) ? 'RUN /bin/sh -c ' + l.slice(4) + ' # buildkit' : /^(COPY|ADD) /.test(l) ? l + ' # buildkit' : l), /^(RUN|COPY|ADD|FROM)/.test(l) ? (im.sizes?.[l] ?? '12.3MB') : '0B', 'buildkit.dockerfile.v0'])]); }
    case 'inspect': { const f = o.format ?? o.f, show = obj => f ? goTpl(obj, f) : JSON.stringify([obj], null, 2); const x = D.get(o._[0] ?? ''); if (!x) return D.images[o._[0]] ? show({ RepoTags: [o._[0]], ...(D.images[o._[0]].digest ? { RepoDigests: [o._[0].split(':')[0] + '@' + D.images[o._[0]].digest] } : {}), Config: { Env: Object.entries(D.images[o._[0]].env ?? {}).map(([k, z]) => `${k}=${z}`), ExposedPorts: D.images[o._[0]].expose ?? {} } }) : err(`Error: No such object: ${o._[0]}`); return show({ Id: x.id, Name: '/' + x.name, State: { Running: !!x.running, Restarting: !!x.restarting, ExitCode: x.exit }, RestartCount: x.restarts, Mounts: (x.vols ?? []).map(m => ({ Type: m.kind, ...(m.kind === 'volume' ? { Name: m.src, Source: `/var/lib/docker/volumes/${m.src}/_data` } : { Source: m.src }), Destination: m.dst, RW: !m.ro })), HostConfig: { RestartPolicy: { Name: x.restart }, ...(x.gpus ? { DeviceRequests: [{ Driver: '', Count: -1, Capabilities: [['gpu']] }] } : {}), PortBindings: Object.fromEntries(x.ports.map(p => [p[1] + '/tcp', [{ HostPort: String(p[0]) }]])) }, Config: { Image: x.image, Env: Object.entries({ ...x.im.env, ...x.env }).map(([k, z]) => `${k}=${z}`), ExposedPorts: x.im.expose ?? {} }, NetworkSettings: { Networks: Object.fromEntries(x.nets.map(n => [n, {}])) } }); }
    case 'run': case 'create': { const i = o._.shift(); if (!i) return err('"docker run" requires at least 1 argument.'); const env = {};
      for (const ef of [].concat(o['env-file'] ?? [])) { const p = c.path(ef), n = c.fs.get(p); if (!n || n.t !== 'f') return err(`docker: open ${ef}: no such file or directory.`, 125); if (!c.root && !c.sh.can(n, 4)) return err(`docker: open ${ef}: permission denied.`, 125); for (const l of c.fs.read(p).split('\n')) { const t = l.trim(); if (!t || t.startsWith('#')) continue; const k = t.indexOf('='); if (k > 0) env[t.slice(0, k)] = t.slice(k + 1); } }
      for (const e of [].concat(o.e ?? [], o.env ?? [])) { const k = e.indexOf('='); if (k > 0) env[e.slice(0, k)] = e.slice(k + 1); } const ports = [].concat(o.p ?? [], o.publish ?? []).map(pport); if (ports.some(p => !p)) return err('docker: invalid containerPort. Use -p HOST:CONTAINER');
      const vols = []; for (const x of [].concat(o.v ?? [], o.volume ?? [])) { const [src, dst, mode] = String(x).split(':'); if (!dst || !dst.startsWith('/')) return err(`docker: Error response from daemon: invalid volume specification: '${x}'`, 125); const bind = src.startsWith('/'); if (bind && !c.fs.get(src)) c.fs.put(src, { t: 'd', c: {}, o: 'root', m: '755' }); if (!bind) c.fs.put(`/var/lib/docker/volumes/${src}/_data`, c.fs.get(`/var/lib/docker/volumes/${src}/_data`) ?? { t: 'd', c: {}, o: 'root', m: '755' }); vols.push({ kind: bind ? 'bind' : 'volume', src, dst, ro: mode === 'ro' }); }
      for (const x of [].concat(o.mount ?? [])) { const kv = Object.fromEntries(String(x).split(',').map(q => q.split('='))), src = kv.source ?? kv.src, dst = kv.target ?? kv.destination ?? kv.dst, kind = kv.type ?? 'volume'; if (!dst) return err(`docker: invalid argument "${x}" for "--mount" flag: target is required`, 125); if (kind === 'bind' && !c.fs.get(src ?? '')) return err(`docker: Error response from daemon: invalid mount config for type "bind": bind source path does not exist: ${src}`, 125); if (kind === 'volume') c.fs.put(`/var/lib/docker/volumes/${src}/_data`, c.fs.get(`/var/lib/docker/volumes/${src}/_data`) ?? { t: 'd', c: {}, o: 'root', m: '755' }); vols.push({ kind, src, dst, ro: 'readonly' in kv || 'ro' in kv }); }
      const net = o.network ?? o.net; if (net && !D.nets[net] && net !== 'host') return err(`docker: Error response from daemon: network ${net} not found.`); const name = o.name ?? 'quirky_' + ['hopper', 'curie', 'turing', 'noether'][D.n % 4];
      if (o.gpus && !D.gpu) return err('docker: Error response from daemon: could not select device driver "" with capabilities: [[gpu]].', 125);
      const r = D.create({ name, image: i, env, ports, vols, gpus: !!o.gpus, envFiles: [].concat(o['env-file'] ?? []).map(c.path), cmdEnv: [].concat(o.e ?? [], o.env ?? []), nets: [net ?? 'bridge'], restart: (o.restart ?? 'no').split(':')[0] }); return r ? err('docker: ' + r, 125) : full(D.get(name).id); }
    case 'rm': return each(x => (x.running || x.restarting) && !o.f ? `Error response from daemon: cannot remove container "/${x.name}": container is running: stop the container before removing or force remove` : void D.containers.splice(D.containers.indexOf(x), 1));
    case 'stop': case 'kill': return each(x => { x.running = x.restarting = false; x.stopped = true; x.exit = 137; }); case 'start': return each(x => { x.stopped = false; return x.running ? '' : D.start(x); }); case 'restart': return each(x => { x.running = false; x.stopped = false; return D.start(x); });
    case 'update': { const p = a.find(x => x.startsWith('--restart')); const r = p?.split('=')[1] ?? a[a.indexOf('--restart') + 1]; for (const n of o._) { const x = D.get(n); if (x) x.restart = r; } return o._.filter(n => D.get(n)).join('\n'); }
    case 'network': { const [k, ...r] = o._; if (k === 'ls') return table([['NAME', 'DRIVER'], ...Object.keys(D.nets).map(n => [n, 'bridge'])]); if (k === 'create') { D.nets[r[0]] = {}; return cid(r[0]); } if (k === 'connect') { const x = D.get(r[1]); if (!D.nets[r[0]] || !x) return err('Error response from daemon: network or container not found'); x.nets.push(r[0]); return ''; } if (k === 'disconnect') { const x = D.get(r[1]); if (x) x.nets = x.nets.filter(n => n !== r[0]); return ''; } if (k === 'inspect') return JSON.stringify([{ Name: r[0], Containers: D.containers.filter(x => x.nets.includes(r[0])).map(x => x.name) }], null, 2); if (k === 'rm') { delete D.nets[r[0]]; return r[0]; } return err('usage: docker network ls|create|connect|disconnect|inspect|rm'); }
    case 'exec': { const x = D.get(o._[0] ?? ''); if (!x) return err(`Error response from daemon: No such container: ${o._[0] ?? ''}`); if (!x.running) return err(`Error response from daemon: container ${x.id} is not running`); const q = o._.slice(1).join(' '); if (/^(env|printenv)/.test(q)) return Object.entries({ ...x.im.env, ...x.env }).map(([k, z]) => `${k}=${z}`).join('\n'); if (/^(getent|ping|nslookup)/.test(q)) return D.dns(x, q.split(' ').at(-1)) ? `172.18.0.3  ${q.split(' ').at(-1)}` : err(`${q.split(' ').at(-1)}: Name or service not known`); if (/redis-cli/.test(q)) return x.image.startsWith('redis') ? 'PONG' : err('redis-cli: not found', 127); return err(`docker exec: only env, getent hosts <name> and redis-cli ping are simulated inside containers`); }
    case 'stats': return table([['NAME', 'CPU %', 'MEM USAGE'], ...D.containers.filter(x => x.running).map(x => [x.name, '0.4%', '64MiB'])]); case 'port': { const x = D.get(o._[0] ?? ''); return x ? x.ports.map(p => `${p[1]}/tcp -> 0.0.0.0:${p[0]}`).join('\n') : err('No such container'); } case 'pull': { const n = o._[0] ?? '', k = n.includes(':') || n.includes('@') ? n : n + ':latest', im = D.images[k]; if (!im) return err(`Error response from daemon: manifest for ${k} not found: manifest unknown: manifest unknown`); const [path, tag] = k.replace(/^[\w.-]+\.[a-z]+\//, '').split(':'); return `${tag}: Pulling from ${path}\nDigest: ${im.digest ?? 'sha256:' + cid(k).repeat(6).slice(0, 64)}\nStatus: Image is up to date for ${k}\n${k}`; }
    case 'volume': { const [k, ...r] = o._; const all = Object.keys(c.fs.get('/var/lib/docker/volumes')?.c ?? {}); if (k === 'ls') return table([['DRIVER', 'VOLUME NAME'], ...all.map(n => ['local', n])]); if (k === 'create') { c.fs.put(`/var/lib/docker/volumes/${r[0]}/_data`, { t: 'd', c: {}, o: 'root', m: '755' }); return r[0]; } if (k === 'inspect') return all.includes(r[0]) ? JSON.stringify([{ Driver: 'local', Mountpoint: `/var/lib/docker/volumes/${r[0]}/_data`, Name: r[0], Scope: 'local' }], null, 2) : err(`Error response from daemon: get ${r[0]}: no such volume`); return err('docker volume: ls, create and inspect are simulated'); }
    case 'rmi': { let out = ''; for (const k of o._) { const key = k.includes(':') ? k : k + ':latest'; if (!D.images[key]) return err(`Error response from daemon: No such image: ${k}`); if (D.containers.some(x => x.image === k || x.image === key)) return err(`Error response from daemon: conflict: unable to remove repository reference "${k}" (must force) - container is using its referenced image`); delete D.images[key]; out += `Untagged: ${key}\n`; } return out; }
    case 'version': return 'Client: Docker Engine - Community\n Version: 27.3.1'; case 'rename': { const x = D.get(o._[0]); if (x) x.name = o._[1]; return ''; }
  }
  return err(`docker: '${v ?? ''}' is not simulated here. Try ps, logs, inspect, run, rm, network, compose.`);
}
export const dockerCommands = { docker, 'docker-compose': c => c.h.docker ? docker({ ...c, args: ['compose', ...c.args] }) : err('docker-compose: command not found', 127) };
