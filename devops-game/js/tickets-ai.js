// AI in production: a GPU server with a self-hosted model, and services that call an AI provider's API.
// Same rules as the other ticket files: setup() breaks the world, goals() judge only the result.
import { file, dir, G, M } from './sim/fs.js';
import { Shell } from './sim/shell.js';
import { Docker, planBuild } from './sim/docker.js';
import * as yaml from './sim/yaml.js';
import { goal, onCopy, pct } from './kit.js';

const D = s => Date.parse(s) / 1000;
// A new server in the server VLAN, reachable by name from the workstation.
function server(w, name, ip, port, o = {}) {
  const h = w.add(name, ip, { port, cores: o.cores ?? 8, mem: o.mem ?? 32, disk: 40 * G, mounts: o.mounts, users: { ops: ['ops', 'adm', 'sudo', 'docker'], ...o.users } });
  Object.assign(w.switch.ports[port], { vlan: 20, desc: name }); w.hosts.ws01.fs.get('/etc/hosts').data += `${ip} ${name}\n`; return h;
}
function withDocker(h, images) { h.fs.put('/var/run', dir()); h.fs.put('/var/run/docker.sock', file('', { o: 'root', g: 'docker', m: '660', size: 0 })); h.fs.put('/var/lib/docker/volumes', dir()); h.unit('docker', { desc: 'Docker Application Container Engine' }); h.docker = new Docker(h.w, h, images); return h.docker; }
const steady = c => c && c.running && !c.restarting;
const answers = (w, h, port) => { const r = w.http(w.hosts.ws01, h.ip, port, '/health'); return r.code === 200; };

// ---- gpu01: one NVIDIA L4 (23034 MiB, about 22.03 GiB for CUDA programs)
const GPU_MIB = 23034, GPU_GIB = 22.03, GIB = 1024;
const gpuUse = Dk => Dk.containers.filter(c => c.running && c.gpus && c.gpuMiB).map(c => ({ c, pid: Dk.pidOf(c), mib: c.gpuMiB }));
function nvidiaSmi(c) {
  const Dk = c.h.docker, ps = gpuUse(Dk), used = ps.length ? ps.reduce((a, p) => a + p.mib, 0) + 10 : 1, o = c.args;
  const q = o.find(a => a.startsWith('--query-gpu=')), qa = o.find(a => a.startsWith('--query-compute-apps=')), csv = o.some(a => a.startsWith('--format=csv')), nh = o.some(a => /noheader/.test(a)), nu = o.some(a => /nounits/.test(a));
  if (o.includes('-L')) return 'GPU 0: NVIDIA L4 (UUID: GPU-3f6c2a9e-8d41-5b07-c1e2-9a4d7f60b183)';
  const unit = v => nu ? String(v) : `${v} MiB`;
  if (q) { if (!csv) return { err: '"--format" is required with "--query-gpu"', code: 2 }; const f = q.split('=')[1].split(','), val = { name: 'NVIDIA L4', 'memory.used': unit(used), 'memory.total': unit(GPU_MIB), 'memory.free': unit(GPU_MIB - used), 'utilization.gpu': nu ? '0' : '0 %', 'temperature.gpu': '44' }, head = { 'memory.used': 'memory.used [MiB]', 'memory.total': 'memory.total [MiB]', 'memory.free': 'memory.free [MiB]', 'utilization.gpu': 'utilization.gpu [%]' };
    if (f.some(k => !(k in val))) return { err: `Field "${f.find(k => !(k in val))}" is not a valid field to query.`, code: 2 }; return [...(nh ? [] : [f.map(k => head[k] ?? k).join(', ')]), f.map(k => val[k]).join(', ')].join('\n'); }
  if (qa) { if (!csv) return { err: '"--format" is required with "--query-compute-apps"', code: 2 }; const f = qa.split('=')[1].split(','), val = p => ({ pid: p.pid, process_name: 'python3', used_memory: unit(p.mib), name: 'python3' }), head = { used_memory: 'used_gpu_memory [MiB]' };
    return [...(nh ? [] : [f.map(k => head[k] ?? k).join(', ')]), ...ps.map(p => f.map(k => val(p)[k]).join(', '))].join('\n'); }
  const L = s => `|${s}|`, d = new Date(hostNow(c.h) * 1000), stamp = d.toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, (_, a, dd, m, y, t) => `${a} ${m} ${dd} ${t} ${y}`);
  return [stamp.padEnd(31), '+' + '-'.repeat(89) + '+', L(' NVIDIA-SMI 550.127.08             Driver Version: 550.127.08     CUDA Version: 12.4     '), '|' + '-'.repeat(41) + '+' + '-'.repeat(24) + '+' + '-'.repeat(22) + '+',
    L(' GPU  Name                 Persistence-M | Bus-Id          Disp.A | Volatile Uncorr. ECC '), L(' Fan  Temp   Perf          Pwr:Usage/Cap |           Memory-Usage | GPU-Util  Compute M. '), L('                                         |                        |               MIG M. '), '|' + '='.repeat(41) + '+' + '='.repeat(24) + '+' + '='.repeat(22) + '|',
    L('   0  NVIDIA L4                      On  |   00000000:00:1E.0 Off |                    0 '), L(` N/A   44C    P0             ${ps.length ? 27 : 16}W /   72W |${`${used}MiB /  ${GPU_MIB}MiB`.padStart(23)} |      0%      Default `), L('                                         |                        |                  N/A '), '+' + '-'.repeat(41) + '+' + '-'.repeat(24) + '+' + '-'.repeat(22) + '+', ' '.repeat(91),
    '+' + '-'.repeat(89) + '+', L(' Processes:'.padEnd(89)), L('  GPU   GI   CI        PID   Type   Process name                              GPU Memory '), L('        ID   ID                                                               Usage      '), '|' + '='.repeat(89) + '|',
    ...(ps.length ? ps.map(p => L(`    0   N/A  N/A  ${String(p.pid).padStart(8)}      C   ${'python3'.padEnd(40)}${(p.mib + 'MiB').padStart(12)} `)) : [L('  No running processes found'.padEnd(89))]), '+' + '-'.repeat(89) + '+'].join('\n');
}
const hostNow = h => h.w.time + (h.skew ?? 0);
function gpu01(w) {
  const h = server(w, 'gpu01', '10.0.20.51', 15, { cores: 16, mem: 64, mounts: [{ at: '/srv', dev: '/dev/nvme1n1p1', size: 500 * G }] });
  const Dk = withDocker(h, {}); Dk.gpu = true; h.cmds = { 'nvidia-smi': nvidiaSmi }; h.fs.put('/srv/models', dir()); h.fs.put('/opt/assistant', dir());
  h.health = () => { const c = h.docker.get('assistant'); return !c || c.restarting || !c.running ? 'bad' : h.w.time < (c.readyAt ?? 0) ? 'warn' : 'ok'; }; return h;
}
// The assistant: a model server for the support chat. Memory it needs on the GPU, in GiB.
const W_GIB = { bfloat16: 15.0, float16: 15.0, int8: 7.5 }, KV_GIB = ctx => 4.0 * ctx / 32768, OVER = 1.2;
const needGiB = e => (W_GIB[e.DTYPE ?? 'bfloat16'] ?? 15) + KV_GIB(+(e.MAX_CONTEXT ?? 32768)) + OVER;
const HUB = 'models--northbeam--support-8b', HF = '/root/.cache/huggingface';
const cacheDir = e => (e.HF_HUB_CACHE ?? `${e.HF_HOME ?? HF}/hub`).replace(/\/$/, '');
function haveModel(Dk, c, e) { const p = Dk.hostPath(c, cacheDir(e)); if (p === null) return { where: 'layer', ok: !!c.cached }; const n = Dk.h.fs.get(`${p}/${HUB}`); return { where: p, ok: !!n && Dk.h.fs.du(`${p}/${HUB}`) >= 14.9 * G }; }
function assistant(v, o = {}) {
  return { size: '9.21GB', env: { MODEL: 'northbeam/support-8b', DTYPE: 'bfloat16', MAX_CONTEXT: '32768' }, expose: { '8000/tcp': {} }, cmd: 'python3 -m assistant.serve', body: '{"status":"ok"}\n',
    run: (e, c, Dk) => {
      const w = Dk.w, head = [`assistant ${v} starting, model ${e.MODEL} (${e.DTYPE}, context ${e.MAX_CONTEXT} tokens)`];
      if (!c.gpus) return { fail: [...head, 'RuntimeError: Found no NVIDIA driver on your system. Please check that you have an NVIDIA GPU and installed a driver from http://www.nvidia.com/Download/index.aspx'] };
      if (c.loadedAt !== c.startAt) {   // a new start: find the model, download it if needed, then load it onto the GPU
        const m = haveModel(Dk, c, e), offline = /^(1|true|yes)$/i.test(e.HF_HUB_OFFLINE ?? e.TRANSFORMERS_OFFLINE ?? '');
        if (!m.ok && offline) return { fail: [...head, `OSError: We couldn't connect to 'https://huggingface.co' to load the files, and couldn't find them in the cached files.`, `Check your internet connection or see how to run the library in offline mode at 'https://huggingface.co/docs/transformers/installation#offline-mode'.`] };
        c.loadedAt = c.startAt; c.dl = m.ok ? 0 : o.dl ?? 384; c.where = m.where; c.readyAt = c.startAt + c.dl + 40; c.gpuMiB = 0;
      }
      if (w.time < c.startAt + c.dl) return { listen: 8000 };
      if (c.dl && !c.saved) { c.saved = true; if (c.where === 'layer') c.cached = true; else { Dk.h.fs.put(`${c.where}/${HUB}`, dir({ 'blobs': dir({ 'model-00001-of-00004.safetensors': file('', { size: 4.98e9 }), 'model-00002-of-00004.safetensors': file('', { size: 5.0e9 }), 'model-00003-of-00004.safetensors': file('', { size: 4.92e9 }), 'model-00004-of-00004.safetensors': file('', { size: 1.17e9 }) }) })); } }
      const free = GPU_GIB - gpuUse(Dk).filter(p => p.c !== c).reduce((a, p) => a + p.mib / GIB, 0) - .34, need = needGiB(e);
      if (need > free) { const others = gpuUse(Dk).filter(p => p.c !== c), mine = Math.max(.5, free - .18); c.gpuMiB = 0;
        return { fail: [...head, ...(c.dl ? [] : ['model found in cache, loading weights (4 shards)']), 'Loading checkpoint shards:  50%|█████     | 2/4', `torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 224.00 MiB. GPU 0 has a total capacity of ${GPU_GIB.toFixed(2)} GiB of which ${(free - mine).toFixed(2) * 1024 > 1024 ? (free - mine).toFixed(2) + ' GiB' : ((free - mine) * 1024).toFixed(2) + ' MiB'} is free. ${others.map(p => `Process ${p.pid} has ${(p.mib / GIB).toFixed(2)} GiB memory in use. `).join('')}Including non-PyTorch memory, this process has ${mine.toFixed(2)} GiB memory in use. Of the allocated memory ${(mine - .42).toFixed(2)} GiB is allocated by PyTorch, and 98.04 MiB is reserved by PyTorch but unallocated. If reserved but unallocated memory is large try setting PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True to avoid fragmentation.  See documentation for Memory Management  (https://pytorch.org/docs/stable/notes/cuda.html#environment-variables)`] }; }
      c.gpuMiB = Math.round(need * GIB); return { listen: 8000 };
    },
    logsOf: (c, Dk) => { const e = { ...c.im.env, ...c.env }, w = Dk.w, L = [...c.logs.filter(l => /OutOfMemory|NVIDIA driver|OSError|Check your/.test(l)).slice(-6)]; if (!c.running && !c.restarting) return L; if (c.restarting) return c.logs.slice(-8);
      const out = [`assistant ${v} starting, model ${e.MODEL} (${e.DTYPE}, context ${e.MAX_CONTEXT} tokens)`], t = w.time - c.startAt;
      if (c.dl) { out.push(`model not found in ${cacheDir(e)}, downloading 15.0 GiB from the model hub`); for (let p = 10; p <= 100 && t >= c.dl * p / 100; p += 10) out.push(`downloading: ${p}% (${(15 * p / 100).toFixed(1)} GiB of 15.0 GiB, 40.0 MB/s)`); if (t >= c.dl) out.push(`download finished in ${Math.floor(c.dl / 60)}m${String(c.dl % 60).padStart(2, '0')}s`); }
      else out.push(`model found in cache ${cacheDir(e)}`);
      if (t >= c.dl) out.push('loading weights (4 shards) onto cuda:0'); if (w.time >= c.readyAt) out.push(`model loaded, ${(c.gpuMiB / GIB).toFixed(1)} GiB on GPU`, 'Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C to quit)'); return out; } };
}
const backfill = { size: '6.84GB', env: { MODE: 'backfill' }, cmd: 'python3 -m embedder.backfill', body: '{"status":"idle"}\n',
  run: (e, c) => { c.gpuMiB = 9832; return { listen: undefined }; },
  logsOf: c => ['backfill: embedding all products into the search index', 'backfill: 1204331 of 1204331 products embedded, done', ...Array.from({ length: 6 }, () => 'idle, no new products, next check in 10 minutes')] };
const RUN_SH = `#!/bin/bash\n# Starts the assistant. Model and settings come from these variables.\ndocker run -d --name assistant --gpus all -p 8000:8000 --restart unless-stopped \\\n  -e MODEL=northbeam/support-8b -e DTYPE=bfloat16 -e MAX_CONTEXT=32768 \\\n  northbeam/assistant:2.0\n`;
const DEPLOY_SH = `#!/bin/bash\n# Deploys an assistant version, for example: sudo /opt/assistant/deploy.sh 2.1\nset -e\nVERSION=$1\ndocker pull registry.northbeam.test/assistant:$VERSION\ndocker rm -f assistant\ndocker run -d --name assistant --gpus all -p 8000:8000 --restart unless-stopped \\\n  -e MODEL=northbeam/support-8b -e DTYPE=bfloat16 -e MAX_CONTEXT=32768 \\\n  registry.northbeam.test/assistant:$VERSION\n`;
const asst = h => h.docker.get('assistant');
const working = (w, h) => { const c = asst(h); return steady(c) && w.time >= (c.readyAt ?? Infinity) && c.gpuMiB > 0; };
// After a reboot of gpu01: the Docker daemon starts the containers again, then a minute passes.
function afterBoot(w) { const h = w.hosts.gpu01; return onCopy(w, ['gpu01'], () => { h.docker.boot(); for (let i = 0; i < 24; i++) { w.time += 5; h.docker.tick(5); } return working(w, h); }); }

// ---- bot01: the support bot and the summarizer, both calling the AI provider
function bot01(w) { const h = server(w, 'bot01', '10.0.20.52', 16, { cores: 4, mem: 8, users: { bot: ['bot'] } }); h.fs.put('/etc/support-bot', dir());
  h.health = () => { const u = h.units['support-bot']; return u && !u.active ? 'bad' : 'ok'; }; return h; }
const BOT_CFG = `# support-bot settings. Restart the service after a change.\nprovider:\n  url: https://api.provider.example/v1/messages\n  api_key_file: /etc/support-bot/api-key\n  model: provider-large\n  timeout_seconds: 60\nretry:\n  max_attempts: 8\n  delay_seconds: 0        # wait before the first retry\n  backoff: none           # none, linear or exponential\n  jitter: false           # random waits, so retries do not all fire at once\n  respect_retry_after: false\nworkers: 48               # chats handled at the same time\n`;
// The peak hour, second by second: chats arrive in bursts, the provider takes 2 requests a second with bursts up to 10.
export function peak(cfg, secs = 1800) {
  let seed = 12345; const rnd = () => (seed = Math.imul(seed ^ seed >>> 15, 2246822507) + 0x9e3779b9 >>> 0, (seed >>> 8) / 16777216);
  const R = cfg.retry ?? {}, max = Math.max(1, +(R.max_attempts ?? 1)), d0 = +(R.delay_seconds ?? 0), kind = R.backoff ?? 'none', jit = R.jitter === true, ra = R.respect_retry_after === true, W = +(cfg.workers ?? 48), LAT = 6, T = +(cfg.provider?.timeout_seconds ?? 60);
  let tokens = 10, carry = 0, sent = 0, busy = 0; const chats = [];
  for (let t = 0; t < secs; t++) {
    tokens = Math.min(10, tokens + 2); carry += t % 60 < 10 ? 4 : 1.2; while (carry >= 1) { carry--; chats.push({ t0: t, att: 0, next: t, st: 'q' }); }
    for (const c of chats) if (c.st === 'run' && c.done <= t) { c.st = 'ok'; busy--; }
    for (const c of chats) {
      if (c.st === 'q') { if (t - c.t0 > 60) c.st = 'fail'; else if (busy < W) { c.st = 'try'; busy++; } }
      while (c.st === 'try' && c.next <= t) {
        if (t - c.t0 > 60) { c.st = 'fail'; busy--; break; }
        c.att++; sent++; if (tokens >= 1 && T >= LAT) { tokens--; c.st = 'run'; c.done = t + LAT; c.ans = t + LAT - c.t0; break; } if (tokens >= 1) tokens--;
        if (c.att >= max) { c.st = 'fail'; busy--; break; }
        let dly = kind === 'linear' ? d0 * c.att : kind === 'exponential' ? d0 * 2 ** (c.att - 1) : d0; dly = Math.min(dly, 60); if (jit) dly *= rnd(); if (ra && T >= LAT) dly = Math.max(dly, Math.max(1, Math.ceil((1 - tokens) / 2))); c.next = t + dly;
      }
    }
  }
  const done = chats.filter(c => c.t0 < secs - 120), ok = done.filter(c => c.st === 'ok' || c.st === 'run'), ans = ok.map(c => c.ans).sort((a, b) => a - b);
  return { chats: done.length, ok: ok.length / done.length, p95: ans[Math.floor(ans.length * .95)] ?? Infinity, perChat: sent / chats.length };
}
// The running service read its settings when it started.
function cfgUnit(h, name, path, check) {
  return h.unit(name, { desc: name, check: () => { let y; try { y = yaml.parse(h.fs.read(path) ?? ''); } catch (e) { return `${name}: cannot parse ${path}: ${e.message}`; } const bad = check(y ?? {}); if (bad) return `${name}: ${path}: ${bad}`; h.units[name].cfg = y; } });
}
const botCheck = y => { const r = y.retry ?? {}; if (!/^(none|linear|exponential)$/.test(r.backoff ?? 'none')) return `retry.backoff must be none, linear or exponential, got "${r.backoff}"`; for (const k of ['max_attempts', 'delay_seconds']) if (r[k] !== undefined && !(typeof r[k] === 'number' && r[k] >= 0)) return `retry.${k} must be a number, got "${r[k]}"`; if (!(+(y.retry?.max_attempts ?? 1) >= 1)) return 'retry.max_attempts must be 1 or more'; if (y.workers !== undefined && !(Number.isInteger(y.workers) && y.workers >= 1)) return `workers must be a whole number above 0, got "${y.workers}"`; for (const k of ['jitter', 'respect_retry_after']) if (r[k] !== undefined && typeof r[k] !== 'boolean') return `retry.${k} must be true or false, got "${r[k]}"`; };
function botLogs(h, cfg) {
  const r = cfg.retry ?? {}, now = h.w.time, L = [];
  for (let i = 0; i < 4; i++) { const id = 88210 + i * 3, t = now - 900 + i * 61; L.push({ t, msg: `chat ${id}: provider returned 429 rate_limit_error (retry-after: ${1 + i % 3}s), attempt 1 of ${r.max_attempts ?? 1}, retrying ${r.delay_seconds ? `in ${r.delay_seconds}s` : 'now'}` }); for (let a = 2; a <= (r.max_attempts ?? 1); a++) L.push({ t, msg: `chat ${id}: provider returned 429 rate_limit_error (retry-after: ${1 + i % 3}s), attempt ${a} of ${r.max_attempts}${a < r.max_attempts ? ', retrying now' : ''}` }); L.push({ t, msg: `chat ${id}: giving up after ${r.max_attempts ?? 1} attempts, sent "Sorry, something went wrong" to the customer` }); }
  return L.map(x => ({ ...x, unit: 'support-bot' }));
}

// ---- the leaked key: images built from ~/support-bot on bot01
const SB = '/home/ops/support-bot', BASE = 'registry.northbeam.test/base/python';
const BASES = { [`${BASE}:3.12`]: { repo: BASE, py: '3.12', digest: 'sha256:4e8a03b6f19c72d5a0e6b3c18f7d24a95e0c61b8d3f7a2c49e15b06d8a3f7c21', env: { PYTHON_VERSION: '3.12.8' } } };
const OLD_KEY = 'nbk_live_8Hq2vT6mXr9pL3zW7cK1dN5bF0yS4aJe', NEW_KEY = 'nbk_live_Zc4tR8wQ1mP6xV3nB9hL2sK7dF5gJ0yA';
const SB_DOCKERFILE = `FROM ${BASE}:3.12\nWORKDIR /app\nCOPY requirements.txt .\nRUN pip install --no-cache-dir -r requirements.txt\nCOPY . .\nENV PROVIDER_API_KEY=${OLD_KEY}\nCMD ["python", "-m", "support_bot"]\n`;
const keyIn = s => /nbk_live_[A-Za-z0-9]+/.exec(s ?? '')?.[0];
function keyCli(w) {
  return c => {
    const K = w.keys, [v, a] = c.args, used = k => k.status === 'active' && w.lastUse?.[k.secret] ? new Date(w.lastUse[k.secret] * 1000).toISOString().slice(0, 16).replace('T', ' ') : k.used, row = k => [k.id.padEnd(12), k.name.padEnd(13), k.created.padEnd(12), (used(k) ?? '-').padEnd(18), k.status].join(' ');
    if (!v || v === 'list') return ['KEY ID       NAME          CREATED      LAST USED          STATUS', ...K.map(row)].join('\n');
    if (v === 'create') { if (!a) return { err: 'usage: aikeys create NAME', code: 2 }; const id = 'key-' + ['91d0e4', 'a4c27f', 'b83e10'][K.length - 1] ?? 'c0ffee', k = { id, name: a, created: '2027-01-11', status: 'active', secret: K.length === 1 ? NEW_KEY : NEW_KEY.slice(0, -4) + 'Q' + K.length + 'xT' }; K.push(k); return `Created ${id} for ${a}.\nSecret (shown only now, store it safely):\n${k.secret}`; }
    if (v === 'revoke') { const k = K.find(x => x.id === a); if (!k) return { err: `aikeys: no key with id "${a ?? ''}"`, code: 1 }; k.status = 'revoked'; return `Revoked ${k.id} (${k.name}). Requests with this key now get 401 authentication_error.`; }
    return { err: 'usage: aikeys list | aikeys create NAME | aikeys revoke KEY_ID   (Northbeam\'s wrapper around the AI provider\'s key console)', code: 2 };
  };
}
const keyOk = (w, s) => w.keys.some(k => k.secret === s && k.status === 'active');
function botImage(w, envKey) { return (P, tag) => ({ size: '187MB', env: { ...P.env }, hist: [...P.hist], age: '1 minute ago', cmd: 'python -m support_bot', body: '{"status":"ok"}\n', run: (e, c) => { const v = String(tag).split(':')[1] ?? 'latest'; if (!e.PROVIDER_API_KEY) return { fail: [`support-bot ${v} starting`, 'KeyError: PROVIDER_API_KEY is not set'] }; (w.lastUse ??= {})[e.PROVIDER_API_KEY] = w.time; return { listen: 8080, log: `support-bot ${v} starting, provider key ` + e.PROVIDER_API_KEY.slice(0, 12) + '...' }; } }); }
const botRuns = w => { const c = w.hosts.bot01.docker.get('support-bot'), e = c && { ...c.im.env, ...c.env }; return steady(c) && keyOk(w, e.PROVIDER_API_KEY); };

// ---- the summarizer: tokens and money
const SUM_CFG = `# Summarizer settings: one summary per support ticket. Restart the service after a change.\nmodel: provider-large\nmax_output_tokens: 4096\nhistory:\n  include: all            # all, or last\n  last_messages: 20       # used when include is last\nattach_logs: true         # true, false or refunds: add the customer's order log to the request\nprompt_caching: false     # reuse the fixed instructions between requests\n`;
const PRICE = { in: 3, out: 15, cached: .3 }, TICKETS_MONTH = 30000, SYS = 2000, PER_MSG = 300, AVG_MSGS = 60, LOG = 7000, REFUNDS = .08, OUT = 400;
export function bill(y) {
  const h = y.history ?? {}, msgs = (h.include ?? 'all') === 'all' ? AVG_MSGS : Math.min(+(h.last_messages ?? 20), AVG_MSGS), logs = y.attach_logs === true ? 1 : y.attach_logs === 'refunds' ? REFUNDS : 0;
  const sys = y.prompt_caching === true ? SYS * PRICE.cached / PRICE.in : SYS, input = sys + msgs * PER_MSG + logs * LOG, out = Math.min(OUT, +(y.max_output_tokens ?? 4096));
  return { input: SYS + msgs * PER_MSG + logs * LOG, perMonth: TICKETS_MONTH * (input * PRICE.in + out * PRICE.out) / 1e6, msgs, logs, cut: +(y.max_output_tokens ?? 4096) < 1000 };
}
const sumCheck = y => { const h = y.history ?? {}; if (!/^(all|last)$/.test(h.include ?? 'all')) return `history.include must be all or last, got "${h.include}"`; if (h.last_messages !== undefined && !(Number.isInteger(h.last_messages) && h.last_messages >= 1)) return `history.last_messages must be a whole number above 0`; if (![true, false, 'refunds'].includes(y.attach_logs ?? false)) return `attach_logs must be true, false or refunds, got "${y.attach_logs}"`; if (!(Number.isInteger(y.max_output_tokens ?? 4096) && (y.max_output_tokens ?? 4096) >= 1)) return 'max_output_tokens must be a whole number above 0'; if (y.prompt_caching !== undefined && typeof y.prompt_caching !== 'boolean') return 'prompt_caching must be true or false'; };
// One line per ticket summary, about every 86 seconds (30,000 tickets a month), with the settings the service runs with.
function sumLogs(h, y, from, n, pid) {
  const b = bill(y), out = [];
  for (let k = 0; k < n; k++) { const i = (h.sumN = (h.sumN ?? 0) + 1), refund = i % 12 === 5, logs = y.attach_logs === true || (y.attach_logs === 'refunds' && refund) ? LOG - 300 + i * 70 % 600 : 0, hist = b.msgs * PER_MSG + (i * 137 % 900) - 450, inp = SYS + Math.max(600, hist) + logs, o = Math.min(+(y.max_output_tokens ?? 4096), 300 + i * 41 % 400);
    out.push({ t: from + k * 86 + i * 17 % 23, unit: 'summarizer', ...(pid ? { pid } : {}), msg: `ticket ${77120 + i * 3}${refund ? ' (refund)' : ''}: input_tokens=${inp} (instructions ${SYS}${y.prompt_caching === true ? ' cached' : ''}, history ${Math.max(600, hist)}, order_log ${logs}) output_tokens=${o} stop_reason=${o >= +(y.max_output_tokens ?? 4096) ? 'max_tokens' : 'end_turn'}` }); }
  return out;
}

export const AI = [
  // ---------------- 12 AI in production ----------------
  {
    id: 'gpu-full', level: 12, title: 'The new assistant model keeps crashing', from: 'jonas', prio: 'Critical', mins: 20,
    text: 'I deployed assistant 2.0 with the bigger support model on gpu01 this morning. The container starts, crashes and starts again, over and over. On my test machine it ran fine. The support team needs the assistant back before lunch.',
    want: ['The assistant answers on gpu01', 'It still works after gpu01 restarts'],
    hint: 'docker logs assistant shows the error. nvidia-smi shows who uses the GPU\'s memory, and docker top <container> shows which container a process belongs to.',
    talk: { jonas: 'My test machine has the same GPU, an L4 with 24 GB. The start script is /opt/assistant/run.sh. The support team needs the long context, so please keep the settings as they are.', mira: 'The data team ran a one-off backfill last week: embeddings for every product, on gpu01. Their nightly job on the data server handles new products now.', sara: 'The support chat shows "assistant unavailable". The team answers by hand, which is slow.' },
    setup(w) {
      const h = gpu01(w), Dk = h.docker; Object.assign(Dk.images, { 'northbeam/assistant:2.0': assistant('2.0'), 'northbeam/embedder:1.3': backfill });
      h.fs.put('/opt/assistant/run.sh', file(RUN_SH, { m: '755' }));
      Dk.create({ name: 'embed-backfill', image: 'northbeam/embedder:1.3', env: {}, ports: [], gpus: true, restart: 'always', vols: [] }); const b = Dk.get('embed-backfill'); b.startAt = b.created = w.time - 6 * 86400;
      w.time -= 0; Dk.create({ name: 'assistant', image: 'northbeam/assistant:2.0', env: { MODEL: 'northbeam/support-8b', DTYPE: 'bfloat16', MAX_CONTEXT: '32768' }, ports: [[8000, 8000]], gpus: true, restart: 'unless-stopped', vols: [], cached: true });
      for (let i = 0; i < 30; i++) { w.time++; Dk.tick(1); }
    },
    goals(w) {
      const h = w.hosts.gpu01, c = asst(h);
      return [goal(working(w, h) && answers(w, h, 8000), 'The assistant answers on gpu01', !c ? 'There is no assistant container' : !c.gpus ? 'The assistant container has no GPU. It needs --gpus all' : c.restarting || !c.running ? 'The assistant still crashes: the GPU does not have enough free memory for the model' : c.dl && w.time < c.startAt + c.dl ? 'The assistant is still downloading its model. A new container has an empty model cache' : 'The assistant is still loading its model. That takes about 40 seconds'),
        goal(working(w, h) && afterBoot(w), 'It still works after gpu01 restarts', 'After a restart of gpu01, Docker starts embed-backfill again (restart policy always), it takes 9.6 GiB of GPU memory, and the assistant crashes again')];
    },
    extras(w) {
      const c = asst(w.hosts.gpu01), e = c ? { ...c.im.env, ...c.env } : {};
      return [goal(c && (e.DTYPE === 'bfloat16' || e.DTYPE === 'float16') && +e.MAX_CONTEXT >= 32768, 'The assistant runs the full model and context', e.DTYPE === 'int8' ? 'The assistant now runs in 8-bit, so its answers are a little worse' : 'The assistant now has a shorter context, so long support chats get cut off'),
        goal(c && c.restart !== 'no', 'The assistant restarts by itself after a crash', 'The assistant container has no restart policy now')];
    },
    review: 'The data team\'s finished backfill was still running, idle, and held 9.6 GiB of GPU memory, because PyTorch keeps the memory it has used. The new model needs about 20 GiB, so it ran out of memory while loading. Stopping the backfill frees the GPU, but its restart policy "always" brings it back when Docker restarts, even after docker stop. Removing it, or setting its restart policy to no, keeps it away.',
    ways: ['docker rm -f embed-backfill: the assistant\'s own restart policy brings it up a moment later', 'docker update --restart no embed-backfill, then docker stop embed-backfill, if the data team might still want its logs', 'Running the model in 8-bit with a shorter context fits next to the backfill, with worse answers', 'docker stop alone works until the next reboot'],
  },
  {
    id: 'model-download', level: 12, title: 'Every assistant deploy takes seven minutes', from: 'jonas', prio: 'High', mins: 20,
    text: 'Each time we deploy a new assistant version with /opt/assistant/deploy.sh on gpu01, the support chat is down for about seven minutes. Most of that time the container downloads the model, the same 15 GB every time. Please make deploys fast. Version 2.1 is waiting to go out.',
    want: ['Assistant 2.1 answers', 'A deploy answers within a minute'],
    hint: 'docker logs assistant shows where the model goes. A container\'s own files are thrown away when it is removed. A volume or a folder of gpu01 mounted at that path stays.',
    talk: { jonas: 'The model files never change between our versions, only the code does. The model comes from the model hub, the same files every time.', mira: 'gpu01 has a 500 GB data disk at /srv, and /srv/models was set up for exactly this. Deploys always run deploy.sh as root.', lin: 'The model hub is on the internet. When it is slow or down, a deploy waits for it.' },
    setup(w) {
      const h = gpu01(w), Dk = h.docker; for (const v of ['2.0', '2.1', '2.2']) Dk.images[`registry.northbeam.test/assistant:${v}`] = assistant(v);
      h.fs.put('/opt/assistant/deploy.sh', file(DEPLOY_SH, { m: '755' }));
      Dk.create({ name: 'assistant', image: 'registry.northbeam.test/assistant:2.0', env: { MODEL: 'northbeam/support-8b', DTYPE: 'bfloat16', MAX_CONTEXT: '32768' }, ports: [[8000, 8000]], gpus: true, restart: 'unless-stopped', vols: [], cached: true });
      const c = asst(h); c.startAt = c.created = w.time - 3 * 86400; c.loadedAt = undefined; Dk.probe(c);
    },
    goals(w) {
      const h = w.hosts.gpu01, R = onCopy(w, ['gpu01'], () => {
        const sh = new Shell(w, 'gpu01', 'root'), wait = () => { const t0 = w.time; for (let i = 0; i < 200 && !working(w, h); i++) { w.time += 5; h.docker.tick(5); } return working(w, h) ? w.time - t0 : Infinity; };
        sh.exec('/opt/assistant/deploy.sh 2.1'); const first = wait(); sh.exec('/opt/assistant/deploy.sh 2.2'); return { first, second: wait(), c: asst(h) };
      });
      const live = asst(h)?.image === 'registry.northbeam.test/assistant:2.1';
      return [goal(working(w, h) && live, 'Assistant 2.1 answers', !asst(h) ? 'There is no assistant container' : !live ? `The assistant still runs ${asst(h).image.split(':').pop()}, and 2.1 is waiting to go out` : 'The assistant is not answering yet: it is still downloading or loading its model, or it failed to start'),
        goal(R.second <= 60, 'A deploy answers within a minute', R.second === Infinity ? 'A deploy with deploy.sh does not bring the assistant back' : `A deploy still takes about ${Math.round(R.second / 60)} minutes: the new container starts without the model and downloads 15 GB again`)];
    },
    extras(w) {
      const h = w.hosts.gpu01, c = onCopy(w, ['gpu01'], () => { new Shell(w, 'gpu01', 'root').exec('/opt/assistant/deploy.sh 2.1'); const x = asst(h); return x && { ...x.im.env, ...x.env }; });
      return [goal(c && /^(1|true|yes)$/i.test(c.HF_HUB_OFFLINE ?? c.TRANSFORMERS_OFFLINE ?? ''), 'A model hub outage cannot stop a deploy', 'Each deploy still asks the model hub on the internet. HF_HUB_OFFLINE=1 makes the container use only the cached files')];
    },
    review: 'The container kept the model in its own writable layer, at /root/.cache/huggingface. deploy.sh removes the old container, so every deploy started empty and downloaded 15 GB again. Mounting /srv/models (or a named volume) at the cache path keeps the files on gpu01 between containers, and the next start only loads them onto the GPU. Once the cache is filled, HF_HUB_OFFLINE=1 stops deploys from depending on the model hub at all.',
    ways: ['Add -v /srv/models:/root/.cache/huggingface to docker run in deploy.sh, then deploy once to fill the cache', 'Add -e HF_HOME=/models -v /srv/models:/models, which moves the cache to a folder you choose', 'A named volume, -v hf-cache:/root/.cache/huggingface, also survives the container', 'After the first download, -e HF_HUB_OFFLINE=1 keeps deploys working when the model hub is down'],
  },
  {
    id: 'retry-storm', level: 12, title: 'The support bot fails customers at busy times', from: 'mira', prio: 'High', mins: 20,
    text: 'Since the morning rush started at 8, the support bot answers about one chat in eight with "Sorry, something went wrong". The AI provider says our rate limit is enough for our traffic, but that at peak we send far more requests than we have chats. Please make the bot reliable at busy times. It runs on bot01.',
    want: ['Chats get answers at peak time', 'Nobody waits too long for an answer'],
    hint: 'journalctl -u support-bot on bot01 shows what happens after a 429. The settings are in /etc/support-bot/config.yaml. Look at how fast the retries come.',
    talk: { mira: 'Our limit with the provider is 120 requests a minute. The provider\'s documentation says it also refuses short bursts above 2 requests a second, and that every 429 answer carries a retry-after header that says how many seconds to wait.', sara: 'Chats come in waves: when the newsletter goes out, or a delivery is late, ten people write within a few seconds.', jonas: 'An answer from the model takes about 6 seconds. Customers give up after about a minute.' },
    setup(w) {
      const h = bot01(w); h.fs.put('/etc/support-bot/config.yaml', file(BOT_CFG)); h.fs.put('/etc/support-bot/api-key', file(NEW_KEY + '\n', { o: 'bot', m: '600' }));
      cfgUnit(h, 'support-bot', '/etc/support-bot/config.yaml', botCheck).check(); h.journal.push(...botLogs(h, h.units['support-bot'].cfg));
    },
    goals(w) {
      const u = w.hosts.bot01.units['support-bot'], r = u?.active ? peak(u.cfg) : { ok: 0, p95: Infinity }, f = yaml.parse(w.hosts.bot01.fs.read('/etc/support-bot/config.yaml') ?? '') ?? {}, stale = u?.active && JSON.stringify(f) !== JSON.stringify(u.cfg);
      return [goal(r.ok >= .99, 'Chats get answers at peak time', !u?.active ? 'support-bot is not running' : `${pct(1 - r.ok)} of chats at peak still end with "Sorry"${stale ? '. The running bot still has its old settings: it reads config.yaml only when it starts' : r.perChat > 1 && !u.cfg.retry?.delay_seconds && !u.cfg.retry?.respect_retry_after ? ': all retries go out at the same moment, while the provider still refuses' : ': the retries end before the burst is over'}`),
        goal(r.p95 <= 30, 'Nobody waits too long for an answer', r.p95 === Infinity ? 'Almost no chat gets an answer' : `The slowest chats wait ${Math.round(r.p95)} seconds for an answer`)];
    },
    extras(w) {
      const c = w.hosts.bot01.units['support-bot']?.cfg?.retry ?? {};
      return [goal(c.respect_retry_after === true, 'The bot waits as long as the provider asks', 'The bot ignores the retry-after header, so it may ask again before the provider will answer'),
        goal(c.jitter === true && (c.delay_seconds ?? 0) > 0, 'Retries are spread out', 'Without jitter, every chat that failed in the same second retries in the same second again')];
    },
    review: 'Every 429 was retried at once, eight times in a row, while the provider was still refusing, so a short burst of chats used up all its attempts within a second. The provider allows 2 requests a second with short bursts, which is enough on average, but not for a wave of chats. Retries need to wait: honour retry-after, back off exponentially, and add jitter so the waiting chats do not all come back in the same second.',
    ways: ['retry: delay_seconds 1, backoff exponential, max_attempts 6, jitter true, respect_retry_after true, then sudo systemctl restart support-bot', 'respect_retry_after: true alone already stops the instant retries', 'Linear backoff with enough attempts also outlasts a burst', 'More max_attempts with no delay only sends more requests that the provider refuses'],
  },
  {
    id: 'key-in-image', level: 12, title: 'Our AI key is inside the support bot image', from: 'mira', prio: 'Critical', mins: 25,
    text: 'The image scanner flagged support-bot:3.1: it contains our AI provider API key. Everyone in the company can pull images from our registry. Please get the key out of the image, make sure the leaked key cannot be used anymore, and keep the support bot running. The code is in ~/support-bot on bot01.',
    want: ['The leaked key no longer works', 'The support bot still answers chats', 'New images contain no key'],
    hint: 'docker history --no-trunc support-bot:3.1 shows how the key got in. aikeys on bot01 manages our provider keys. A container can get its secrets at start time with --env-file.',
    talk: { mira: 'aikeys is our small wrapper around the provider\'s key console: aikeys list, aikeys create NAME, aikeys revoke KEY_ID. A key only shows its secret once, when you create it.', jonas: 'I put the key into the Dockerfile with ENV because the bot could not find it otherwise. The container is called support-bot and runs with --restart unless-stopped.', lin: 'The registry keeps every image layer, including old ones. Deleting a tag does not delete what people already pulled.' },
    setup(w) {
      const h = bot01(w), Dk = withDocker(h, {}); Dk.bases = BASES; Dk.makeImage = botImage(w);
      w.keys = [{ id: 'key-7f3a2c', name: 'support-bot', created: '2026-09-14', used: '2027-01-11 08:41', status: 'active', secret: OLD_KEY }];
      h.cmds = { aikeys: keyCli(w) }; w.hosts.ws01.cmds = { aikeys: keyCli(w) };
      h.fs.put(SB, dir({ Dockerfile: file(SB_DOCKERFILE, { o: 'ops' }), 'requirements.txt': file('httpx==0.28.1\npyyaml==6.0.2\n', { o: 'ops' }), '.dockerignore': file('.git\n__pycache__\n', { o: 'ops' }), support_bot: dir({ '__init__.py': file('', { o: 'ops' }), '__main__.py': file('import os\n\nfrom .bot import run\n\nrun(api_key=os.environ["PROVIDER_API_KEY"])\n', { o: 'ops' }) }, { o: 'ops' }) }, { o: 'ops' }));
      const P = planBuild(h.fs, SB, 'Dockerfile', new Set(), {}, { bases: BASES }), im = Dk.makeImage(P, 'support-bot:3.1'); im.age = '3 weeks ago'; Dk.images['support-bot:3.1'] = im; Dk.cache = new Set(P.keys);
      Dk.create({ name: 'support-bot', image: 'support-bot:3.1', env: {}, ports: [[8080, 8080]], restart: 'unless-stopped', vols: [] }); { const sb = Dk.get('support-bot'); sb.created = sb.startAt = w.time - 19 * 86400 - 4000; } w.down = 0;
    },
    late(w) { let last = w.time; w.onTick = () => { const dt = w.time - last; last = w.time; if (dt > 0 && !botRuns(w)) w.down += dt; }; },
    goals(w) {
      const h = w.hosts.bot01, c = h.docker.get('support-bot'), im = c && h.docker.images[c.image.includes(':') ? c.image : c.image + ':latest'], P = planBuild(h.fs, SB, 'Dockerfile', new Set(), {}, { bases: BASES });
      const inImg = im && (keyIn(JSON.stringify(im.env)) || keyIn((im.hist ?? []).join('\n'))), inDf = keyIn(h.fs.read(SB + '/Dockerfile'));
      return [goal(w.keys.find(k => k.secret === OLD_KEY)?.status === 'revoked', 'The leaked key no longer works', 'The leaked key is still active, so anyone who pulled support-bot:3.1 can use it'),
        goal(botRuns(w), 'The support bot still answers chats', !steady(c) ? 'The support-bot container is not running' : 'The support bot runs with a key that does not work, so every chat fails with 401'),
        goal(!inImg && !inDf && !keyIn(JSON.stringify(P.env)), 'New images contain no key', inDf ? 'The Dockerfile still has the key in it, so every new image contains it' : 'The running image still has a key in its settings, visible to anyone with docker history')];
    },
    extras(w) {
      const h = w.hosts.bot01, c = h.docker.get('support-bot'), files = (c?.envFiles ?? []).map(p => h.fs.get(p)).filter(Boolean);
      return [goal(c && !(c.cmdEnv ?? []).some(x => /PROVIDER_API_KEY=/.test(x)) && files.length && files.every(n => !(+n.m.slice(-1) & 4)), 'The key comes from a file only root can read', (c?.cmdEnv ?? []).some(x => /PROVIDER_API_KEY=/.test(x)) ? 'The key was typed on the command line, so it is in the shell history' : 'The file with the key can be read by every user on bot01'),
        goal(w.down <= 60, 'The bot kept answering while you rotated the key', `The support bot was down for ${Math.round(w.down)} seconds. Creating the new key and starting the new container before revoking the old key avoids that`)];
    },
    review: 'ENV in a Dockerfile stores the value in the image itself, where docker history and docker inspect show it to anyone who can pull the image. Removing the line only fixes new images: the old ones are still in the registry and on laptops. So the leaked key must be revoked, and the bot gets a new key at start time from a file that only root can read. Create and deploy the new key first, then revoke the old one, and the bot never stops.',
    ways: ['aikeys create support-bot, write the secret to /etc/support-bot/secret.env (chmod 600), remove ENV from the Dockerfile, build 3.2, run it with --env-file, then aikeys revoke key-7f3a2c', 'The same with -e PROVIDER_API_KEY=... on the command line, which leaves the key in the shell history', 'Revoking first is safe, and takes the bot down until the new container runs'],
  },
  {
    id: 'token-bill', level: 12, title: 'The AI bill for ticket summaries tripled', from: 'omar', prio: 'Normal', mins: 15,
    text: 'The AI provider bill for our ticket summaries was about 900 euros a month. This month it is heading for 2,600, and we do not have more tickets. Please bring it back under 1,000 a month, without making the summaries worse. The summarizer runs on bot01.',
    want: ['The summaries cost less than 1,000 euros a month', 'The summaries are as good as before'],
    hint: 'journalctl -u summarizer shows how many tokens each summary uses, and where they come from. The settings are in /etc/summarizer/config.yaml, and the service reads them when it starts.',
    talk: { omar: 'The provider charges 3 euros per million input tokens and 15 per million output tokens. We summarize about 30,000 tickets a month.', jonas: 'On the 3rd I changed two things: the whole conversation instead of the last 20 messages, and the customer\'s order log, because the support team wanted better refund summaries.', sara: 'For refunds the order log really helps. For everything else the last 10 or 20 messages are all we need. Summaries must never stop in the middle.', mira: 'The fixed instructions are the same 2,000 tokens in every request. The provider gives 90% off input that it can reuse from its prompt cache.' },
    setup(w) {
      const h = bot01(w); h.fs.put('/etc/summarizer', dir({ 'config.yaml': file(SUM_CFG) }));
      cfgUnit(h, 'summarizer', '/etc/summarizer/config.yaml', sumCheck).check(); h.journal.push(...sumLogs(h, h.units.summarizer.cfg, h.w.time - 8 * 86, 8));
      const u = h.units.summarizer, orig = u.check; u.check = () => { const e = orig(); if (!e) { h.journal = h.journal.filter(x => !(x.unit === 'summarizer' && x.t > h.w.time)); h.journal.push(...sumLogs(h, u.cfg, h.w.time + 25, 120, u.pid + 211)); } return e; }; const st = h.stop.bind(h); h.stop = n => { if (n === 'summarizer') h.journal = h.journal.filter(x => !(x.unit === 'summarizer' && x.t > h.w.time)); return st(n); };
    },
    goals(w) {
      const u = w.hosts.bot01.units.summarizer, y = u?.active ? u.cfg : null, b = y && bill(y), f = yaml.parse(w.hosts.bot01.fs.read('/etc/summarizer/config.yaml') ?? '') ?? {}, stale = y && JSON.stringify(f) !== JSON.stringify(y);
      const good = y && !b.cut && b.msgs >= 10 && b.logs > 0;
      return [goal(b && b.perMonth < 1000, 'The summaries cost less than 1,000 euros a month', !y ? 'The summarizer is not running' : `The summaries still cost about ${Math.round(b.perMonth / 10) * 10} euros a month${stale ? '. The running service still has its old settings: it reads config.yaml only when it starts' : ''}`),
        goal(good, 'The summaries are as good as before', !y ? 'The summarizer is not running' : b.cut ? `max_output_tokens ${y.max_output_tokens} cuts long summaries off in the middle (stop_reason max_tokens). Most summaries need about 400 tokens, long ones up to 900` : b.msgs < 10 ? 'With fewer than 10 messages, summaries miss what the ticket is about' : 'Without the order log, refund summaries miss what was ordered and paid')];
    },
    extras(w) { const y = w.hosts.bot01.units.summarizer?.cfg; return [goal(y?.prompt_caching === true, 'The fixed instructions come from the prompt cache', 'Every request pays full price for the same 2,000 tokens of instructions'), goal(y?.attach_logs === 'refunds', 'Only refund tickets carry the order log', 'Every ticket carries the order log, though only refunds need it')]; },
    review: 'On the 3rd, every request started to carry the whole conversation and the customer\'s full order log: about 27,000 input tokens instead of 8,000. Input tokens were most of the bill, so it tripled. The last 20 messages and the order log for refund tickets only keep the summaries as good, at about 950 euros a month, and caching the fixed instructions saves another 160. A smaller max_output_tokens would barely help, because the model stops on its own after about 400 tokens, and it would cut long summaries off.',
    ways: ['history.include: last with last_messages: 20, attach_logs: refunds, prompt_caching: true, then sudo systemctl restart summarizer', 'last_messages between 10 and 20 keeps the summaries good and the bill low', 'attach_logs: false is cheaper, and makes refund summaries worse', 'Lowering max_output_tokens saves little and cuts summaries off'],
  },
];
