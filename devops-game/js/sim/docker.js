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
  boot() { for (const c of this.containers) { const was = c.running || c.restarting || c.wasUp; delete c.wasUp; c.running = false; if (/^(always|unless-stopped)$/.test(c.restart) && (was || c.restart === 'always') && !c.stopped) this.start(c); } }
  http(port) { const c = this.containers.find(c => c.running && c.ports.some(p => p[0] === port)); if (!c) return null; const cp = c.ports.find(p => p[0] === port)[1]; if (c.listen !== cp) return { reset: true }; return { code: 200, body: c.im.body ?? 'ok', server: c.name }; }
}
const state = (w, c) => { const a = Math.max(1, Math.round(w.time - c.startAt)); const t = a < 60 ? a + ' seconds' : a < 3600 ? Math.round(a / 60) + ' minutes' : a < 172800 ? Math.round(a / 3600) + ' hours' : Math.round(a / 86400) + ' days'; return c.restarting ? `Restarting (${c.exit}) 2 seconds ago` : c.running ? 'Up ' + t : c.startAt ? `Exited (${c.exit}) ${t} ago` : 'Created'; };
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
export function planBuild(fs, ctx, dockerfile = 'Dockerfile', cache = new Set(), touched = {}) {
  const df = fs.read(fs.abs(dockerfile, ctx)); if (df === undefined) return { error: `ERROR: failed to solve: failed to read dockerfile: open ${dockerfile}: no such file or directory` };
  const ign = (fs.read(ctx + '/.dockerignore') ?? '').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(glob);
  const files = fs.tree(ctx).filter(([, n]) => n.t === 'f').map(([p, n]) => ({ rel: p.slice(ctx.length + 1), n })).filter(f => !ign.some(r => r.test(f.rel)));
  const ctxBytes = files.reduce((a, f) => a + fs.size(f.n), 0), sig = f => f.rel + ':' + (fs.size(f.n)) + ':' + hashOf(String(f.n.data ?? '')) + (touched[f.rel] ?? '');
  const lines = df.replace(/\\\n/g, ' ').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  const steps = [], has = new Set(); let key = 'root', all = true, user = 'root', cmd = false, installed = false, built = false, broken = '', error = '', n = 0;
  const total = lines.filter(l => /^(FROM|RUN|COPY|ADD|WORKDIR)\b/i.test(l)).length;
  for (const l of lines) {
    const [, ins, rest = ''] = /^(\w+)\s*(.*)$/.exec(l), I = ins.toUpperCase();
    if (I === 'USER') { user = rest.trim(); continue; } if (I === 'CMD' || I === 'ENTRYPOINT') { cmd = true; continue; } if (!/^(FROM|RUN|COPY|ADD|WORKDIR)$/.test(I)) continue;
    let secs = .1, part = l;
    if (I === 'FROM') secs = 9;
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
      } else if (/npm run build/.test(rest)) {
        if (!installed) { error = 'sh: 1: tsc: not found'; steps.push({ l, n: ++n, err: true }); break; }
        if (!has.has('src/index.js')) { error = 'error: no input files: src/index.js was not found'; steps.push({ l, n: ++n, err: true }); break; }
        secs = 28; built = true;
      } else secs = 3;
    }
    key = hashOf(key + '\n' + part); const hit = all && cache.has(key); all = hit; steps.push({ l, n: ++n, key, secs: hit ? 0 : secs, hit });
  }
  const send = ctxBytes / (60 * 1024 ** 2), secs = send + steps.reduce((a, s) => a + (s.secs ?? 0), 0) + (error ? 0 : 4);
  return { steps, total, error, secs, send, ctxBytes, user, cmd, built, broken, keys: steps.filter(s => s.key).map(s => s.key) };
}
function build(c, D, a) {
  const o = opt(a, 't tag f file'), ctx = c.path(o._[0] ?? ''); if (!o._.length) return err('ERROR: docker buildx build requires 1 argument');
  if (!c.fs.get(ctx) || c.fs.get(ctx).t !== 'd') return err(`ERROR: unable to prepare context: path "${o._[0]}" not found`);
  D.cache ??= new Set(); const P = planBuild(c.fs, ctx, o.f ?? o.file ?? 'Dockerfile', o['no-cache'] ? new Set() : D.cache);
  if (P.error && !P.steps.length) return err(P.error);
  const t = s => s.toFixed(1) + 's', L = [`[+] Building ${t(P.secs)} (${P.steps.length}/${P.total}) ${P.error ? 'FAILED' : 'FINISHED'}`, ` => [internal] load build context  ${t(P.send)}`, ` => => transferring context: ${mb(P.ctxBytes)}`];
  for (const s of P.steps) L.push(s.err ? ` => ERROR [${s.n}/${P.total}] ${s.l}` : ` => ${s.hit ? 'CACHED ' : ''}[${s.n}/${P.total}] ${s.l}${s.hit ? '' : '  ' + t(s.secs)}`);
  c.w.advance(Math.round(P.secs));
  if (P.error) return { out: L.join('\n') + '\n', err: P.error + '\n', code: 1 };
  for (const k of P.keys) D.cache.add(k);
  const tag = o.t ?? o.tag; L.push(' => exporting to image  4.0s', ...(tag ? [` => => naming to docker.io/library/${tag.includes(':') ? tag : tag + ':latest'}`] : []));
  if (tag) D.images[tag.includes(':') ? tag : tag + ':latest'] = { size: P.ctxBytes > 300 * 1024 ** 2 ? '1.38GB' : '212MB', expose: { '3000/tcp': {} }, env: { PORT: '3000' }, body: '{"service":"catalog","status":"ok"}\n', user: P.user, run: () => P.broken ? { fail: ['catalog starting', 'Error: Cannot load native module "sharp": invalid ELF header (/app/node_modules/sharp/build/Release/sharp.node)', '    sharp.node was built for darwin-arm64, this machine is linux-x64'] } : !P.built ? { fail: ['Error: Cannot find module \'/app/dist/server.js\''] } : { listen: 3000, log: 'catalog listening on :3000' } };
  return { out: '', err: L.join('\n') + '\n', code: 0 };
}
function docker(c) {
  const D = c.h.docker; if (!D) return err('docker: command not found', 127); if (c.h.units.docker && !c.h.units.docker.active) return err('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'); const sock = c.fs.get('/var/run/docker.sock'); if (!c.root && !(sock ? c.sh.can(sock, 2) && c.sh.can(sock, 4) : c.sh.groups().includes('docker'))) return err('permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock');
  let [v, ...a] = c.args; if (v === 'container') v = a.shift(); if (v === 'compose') return compose(c, D, a); if (v === 'build' || (v === 'image' && a[0] === 'build') || (v === 'buildx' && a[0] === 'build')) return build(c, D, v === 'build' ? a : a.slice(1)); if (v === 'image' && a[0] === 'ls') v = 'images';
  const each = f => { let out = '', e = ''; for (const n of o._) { const x = D.get(n); if (!x) { e += `Error response from daemon: No such container: ${n}\n`; continue; } const r = f(x); if (r) e += r + '\n'; else out += n + '\n'; } return { out, err: e, code: e ? 1 : 0 }; };
  const o = opt(a, v === 'run' || v === 'create' ? 'p e name network restart v env publish net env-file h m memory' : v === 'logs' ? 'n tail' : /^(ps|ls|images|inspect)$/.test(v) ? 'f format' : 't time');
  switch (v) {
    case 'ps': case 'ls': return table([['CONTAINER ID', 'IMAGE', 'STATUS', 'PORTS', 'NAMES'], ...D.containers.filter(x => o.a || x.running || x.restarting).map(x => [x.id, x.image, state(c.w, x), x.ports.map(p => `0.0.0.0:${p[0]}->${p[1]}/tcp`).join(', '), x.name])]);
    case 'images': return table([['REPOSITORY', 'TAG', 'SIZE'], ...Object.entries(D.images).map(([k, i]) => [...(k.includes(':') ? k.split(':') : [k, 'latest']), i.size ?? '142MB'])]);
    case 'logs': { const x = D.get(o._[0] ?? ''); return x ? x.logs.slice(-(o.tail ?? o.n ?? 40)).join('\n') : err(`Error response from daemon: No such container: ${o._[0] ?? ''}`); }
    case 'inspect': { const x = D.get(o._[0] ?? ''); if (!x) return D.images[o._[0]] ? JSON.stringify([{ Config: { Env: Object.entries(D.images[o._[0]].env ?? {}).map(([k, z]) => `${k}=${z}`), ExposedPorts: D.images[o._[0]].expose ?? {} } }], null, 2) : err(`Error: No such object: ${o._[0]}`); return JSON.stringify([{ Id: x.id, Name: '/' + x.name, State: { Running: !!x.running, Restarting: !!x.restarting, ExitCode: x.exit }, RestartCount: x.restarts, HostConfig: { RestartPolicy: { Name: x.restart }, PortBindings: Object.fromEntries(x.ports.map(p => [p[1] + '/tcp', [{ HostPort: String(p[0]) }]])) }, Config: { Image: x.image, Env: Object.entries({ ...x.im.env, ...x.env }).map(([k, z]) => `${k}=${z}`), ExposedPorts: x.im.expose ?? {} }, NetworkSettings: { Networks: Object.fromEntries(x.nets.map(n => [n, {}])) } }], null, 2); }
    case 'run': case 'create': { const i = o._.shift(); if (!i) return err('"docker run" requires at least 1 argument.'); const env = {}; for (const e of [].concat(o.e ?? [], o.env ?? [])) { const k = e.indexOf('='); env[e.slice(0, k)] = e.slice(k + 1); } const ports = [].concat(o.p ?? [], o.publish ?? []).map(pport); if (ports.some(p => !p)) return err('docker: invalid containerPort. Use -p HOST:CONTAINER'); const net = o.network ?? o.net; if (net && !D.nets[net] && net !== 'host') return err(`docker: Error response from daemon: network ${net} not found.`); const name = o.name ?? 'quirky_' + ['hopper', 'curie', 'turing', 'noether'][D.n % 4]; const r = D.create({ name, image: i, env, ports, nets: [net ?? 'bridge'], restart: (o.restart ?? 'no').split(':')[0] }); return r ? err('docker: ' + r, 125) : D.get(name).id + D.get(name).id; }
    case 'rm': return each(x => (x.running || x.restarting) && !o.f ? `Error response from daemon: cannot remove container "/${x.name}": container is running: stop the container before removing or force remove` : void D.containers.splice(D.containers.indexOf(x), 1));
    case 'stop': case 'kill': return each(x => { x.running = x.restarting = false; x.stopped = true; x.exit = 137; }); case 'start': return each(x => { x.stopped = false; return x.running ? '' : D.start(x); }); case 'restart': return each(x => { x.running = false; x.stopped = false; return D.start(x); });
    case 'update': { const p = a.find(x => x.startsWith('--restart')); const r = p?.split('=')[1] ?? a[a.indexOf('--restart') + 1]; for (const n of o._) { const x = D.get(n); if (x) x.restart = r; } return o._.filter(n => D.get(n)).join('\n'); }
    case 'network': { const [k, ...r] = o._; if (k === 'ls') return table([['NAME', 'DRIVER'], ...Object.keys(D.nets).map(n => [n, 'bridge'])]); if (k === 'create') { D.nets[r[0]] = {}; return cid(r[0]); } if (k === 'connect') { const x = D.get(r[1]); if (!D.nets[r[0]] || !x) return err('Error response from daemon: network or container not found'); x.nets.push(r[0]); return ''; } if (k === 'disconnect') { const x = D.get(r[1]); if (x) x.nets = x.nets.filter(n => n !== r[0]); return ''; } if (k === 'inspect') return JSON.stringify([{ Name: r[0], Containers: D.containers.filter(x => x.nets.includes(r[0])).map(x => x.name) }], null, 2); if (k === 'rm') { delete D.nets[r[0]]; return r[0]; } return err('usage: docker network ls|create|connect|disconnect|inspect|rm'); }
    case 'exec': { const x = D.get(o._[0] ?? ''); if (!x) return err(`Error response from daemon: No such container: ${o._[0] ?? ''}`); if (!x.running) return err(`Error response from daemon: container ${x.id} is not running`); const q = o._.slice(1).join(' '); if (/^(env|printenv)/.test(q)) return Object.entries({ ...x.im.env, ...x.env }).map(([k, z]) => `${k}=${z}`).join('\n'); if (/^(getent|ping|nslookup)/.test(q)) return D.dns(x, q.split(' ').at(-1)) ? `172.18.0.3  ${q.split(' ').at(-1)}` : err(`${q.split(' ').at(-1)}: Name or service not known`); if (/redis-cli/.test(q)) return x.image.startsWith('redis') ? 'PONG' : err('redis-cli: not found', 127); return err(`docker exec: only env, getent hosts <name> and redis-cli ping are simulated inside containers`); }
    case 'stats': return table([['NAME', 'CPU %', 'MEM USAGE'], ...D.containers.filter(x => x.running).map(x => [x.name, '0.4%', '64MiB'])]); case 'port': { const x = D.get(o._[0] ?? ''); return x ? x.ports.map(p => `${p[1]}/tcp -> 0.0.0.0:${p[0]}`).join('\n') : err('No such container'); } case 'pull': return D.images[o._[0]] ? `${o._[0]}: Image is up to date` : err(`Error response from daemon: manifest for ${o._[0]} not found`);
    case 'version': return 'Client: Docker Engine - Community\n Version: 27.3.1'; case 'rename': { const x = D.get(o._[0]); if (x) x.name = o._[1]; return ''; }
  }
  return err(`docker: '${v ?? ''}' is not simulated here. Try ps, logs, inspect, run, rm, network, compose.`);
}
export const dockerCommands = { docker, 'docker-compose': c => c.h.docker ? docker({ ...c, args: ['compose', ...c.args] }) : err('docker-compose: command not found', 127) };
