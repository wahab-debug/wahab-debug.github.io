// Build server tickets: the build agent ci01, its image builds and its nightly jobs.
// Same rules as the other ticket files: setup() breaks the world, goals() judge only the result.
import { file, dir, G, M } from './sim/fs.js';
import { Shell } from './sim/shell.js';
import { Docker, planBuild } from './sim/docker.js';
import { goal } from './kit.js';

const SOCK = '/var/run/docker.sock';
const agentUser = h => /^User=(\S+)/m.exec(h.fs.read('/etc/systemd/system/build-agent.service') ?? '')?.[1] ?? 'root';
// Can this user, with these groups, read and write the Docker socket?
function canUseDocker(h, user, groups, sock = h.fs.get(SOCK)) {
  if (user === 'root') return true; if (!sock) return false;
  const want = 6, a = sock.acl?.[user]; if (a !== undefined) return (a & want) === want;
  const m = sock.m.slice(-3), d = +(sock.o === user ? m[0] : groups.includes(sock.g) ? m[1] : m[2]); return (d & want) === want;
}
const freshSock = () => file('', { o: 'root', g: 'docker', m: '660', size: 0 });

// ---- ci01, the build agent. Pipelines send their jobs to the agent service, which runs as builder.
export function ci01(w, o = {}) {
  const h = w.add('ci01', '10.0.20.41', { port: 9, disk: o.disk ?? 40 * G, mounts: o.mounts, users: { ops: ['ops', 'adm', 'sudo', 'docker'], builder: o.builderGroups ?? ['builder', 'docker'] } });
  Object.assign(w.switch.ports[9], { vlan: 20, desc: 'ci01' }); w.hosts.ws01.fs.get('/etc/hosts').data += '10.0.20.41 ci01\n';
  h.fs.put('/var/run', dir()); h.fs.put(SOCK, freshSock());
  h.fs.put('/home/builder', dir({}, { o: 'builder' }));
  h.fs.put('/etc/systemd/system/build-agent.service', file('[Unit]\nDescription=Pipeline build agent\nAfter=network-online.target docker.service\n\n[Service]\nUser=builder\nWorkingDirectory=/home/builder\nExecStart=/opt/agent/run.sh\nRestart=always\n\n[Install]\nWantedBy=multi-user.target\n'));
  h.unit('docker', { desc: 'Docker Application Container Engine', check: () => { h.fs.put(SOCK, freshSock()); } });   // dockerd makes its socket again, root:docker 660
  h.docker = new Docker(w, h, {});
  const u = h.unit('build-agent', { desc: 'Pipeline build agent', check: () => {
    const user = agentUser(h); if (!h.users[user]) return `build-agent.service: Failed to determine user credentials: No such process`;
    u.ran = { user, groups: [...(user === 'root' ? ['root'] : h.users[user])] }; u.job = (u.job ?? 4470) + 1;
    h.say('build-agent', `Agent ci01 online, listening for jobs (running as ${user})`);
    h.say('build-agent', o.job?.(u) ?? (canUseDocker(h, user, u.ran.groups) ? `Job ${u.job} (catalog image): docker build finished, image pushed` : `Job ${u.job} (catalog image): permission denied while trying to connect to the Docker daemon socket at unix://${SOCK}`));
  } });
  u.ran = { user: 'builder', groups: [...h.users.builder] };
  h.onBoot = () => { h.fs.put(SOCK, freshSock()); };
  return h;
}
// Runs fn on a copy of ci01's files and clock, then puts everything back, so judging changes nothing.
const copyNode = n => n.t === 'd' ? { ...n, c: Object.fromEntries(Object.entries(n.c).map(([k, v]) => [k, copyNode(v)])) } : { ...n };
function trial(w, h, fn) {
  const keep = { root: copyNode(h.fs.root), held: [...h.fs.held], time: w.time, journal: [...h.journal], ok: h.dumpOk, calls: h.verifyCalls };
  try { return fn(); } finally { Object.assign(h.fs, { root: keep.root, held: keep.held }); Object.assign(w, { time: keep.time }); Object.assign(h, { journal: keep.journal, dumpOk: keep.ok, verifyCalls: keep.calls }); }
}

// ---- the catalog code on ci01, for the slow build
const CAT = '/home/ops/catalog';
const DOCKERFILE = '# Catalog service image. Built by the pipeline on every push.\nFROM node:20-slim\nWORKDIR /app\nCOPY . .\nRUN npm ci\nRUN npm run build\nEXPOSE 3000\nCMD ["node", "dist/server.js"]\n';
const PKG = '{\n  "name": "catalog",\n  "version": "3.2.0",\n  "scripts": { "build": "tsc", "start": "node dist/server.js" },\n  "dependencies": { "express": "^4.21.2", "pg": "^8.13.1", "sharp": "^0.33.5" },\n  "devDependencies": { "typescript": "^5.7.2" }\n}\n';
const INDEX = 'import { start } from "./server.js";\n\nstart({ port: Number(process.env.PORT ?? 3000) });\n';
const plans = w => { const fs = w.hosts.ci01.fs, first = planBuild(fs, CAT, 'Dockerfile'); return { first, change: first.error ? first : planBuild(fs, CAT, 'Dockerfile', new Set(first.keys), { 'src/index.js': '\n// one changed line' }) }; };

// ---- the nightly backup check on ci01
const CHECK = '/usr/local/bin/backup-check.sh';
const CHECK_SH = '#!/bin/bash\n# Every night: copy last night\'s orders backup to a scratch folder and check that it restores.\nset -e\nWORK=/tmp/restore-test-$(date +%F)\nmkdir -p $WORK\ncp /srv/backups/orders-latest.dump $WORK/\nverify-dump $WORK/orders-latest.dump\necho "$(date +%F) backup OK" >> /var/log/backup-check.log\nrm -rf $WORK\n';
const DUMP = 2.4 * G, day = t => new Date(t * 1000).toISOString().slice(0, 10);
// Cron lines on ci01 that clean the scratch folders, so a cron clean-up counts as a fix too.
const cleanups = h => [['/etc/crontab', 6], ...Object.keys(h.fs.get('/etc/cron.d')?.c ?? {}).map(k => ['/etc/cron.d/' + k, 6]), ...Object.keys(h.fs.get('/var/spool/cron/crontabs')?.c ?? {}).map(k => ['/var/spool/cron/crontabs/' + k, 5])]
  .flatMap(([p, n]) => (h.fs.read(p) ?? '').split('\n').filter(l => l.trim() && !l.trim().startsWith('#') && /restore-test/.test(l) && !/backup-check\.sh/.test(l)).map(l => l.trim().split(/\s+/).slice(l.trim().startsWith('@') ? n - 4 : n).join(' ')));
function nights(w) {
  const h = w.hosts.ci01;
  return trial(w, h, () => {
    const sh = new Shell(w, 'ci01', 'root'), tmp = () => h.fs.du('/tmp'), before = tmp(), out = { codes: [], checked: 0 };
    for (let i = 1; i <= 3; i++) { w.time += 86400; const n = h.verifyCalls ?? 0; out.codes.push(sh.exec(CHECK).code); if ((h.verifyCalls ?? 0) > n) out.checked++; for (const c of cleanups(h)) sh.exec(c); }
    out.growth = tmp() - before; h.dumpOk = true; w.time += 86400;
    const log = () => h.fs.read('/var/log/backup-check.log') ?? '', l0 = log(), code = sh.exec(CHECK).code; for (const c of cleanups(h)) sh.exec(c);
    out.okNight = code === 0 && log().length > l0.length && log().includes(day(w.time) + ' backup OK'); out.growth2 = tmp() - before; return out;
  });
}

export const PLUS = [
  // ---------------- 3 On-prem ----------------
  {
    id: 'agent-docker', level: 3, title: 'The new build agent fails every image build', from: 'jonas', prio: 'High', mins: 15,
    text: 'Mira set up a second build agent, ci01, so our pipelines wait less. Every job that lands on ci01 fails at the docker build step. Jobs on the old agent still pass. Please make ci01 able to build images, so we can keep it.',
    want: ['Image builds pass on ci01', 'They still pass after ci01 restarts'],
    hint: 'journalctl -u build-agent shows the error. Check which user the agent runs as, and which group may use /var/run/docker.sock. A running program keeps the groups it started with.',
    talk: { jonas: 'The agent says "permission denied" on the Docker socket. On my laptop I just use sudo for docker, but the pipeline cannot type a password.', mira: 'I installed the agent from the vendor\'s guide. It runs as its own user, builder, on purpose. I am not giving it root.', lin: 'ci01 is a plain Ubuntu server in the server VLAN. Nothing in the network is in the way.' },
    setup(w) {
      const h = ci01(w, { builderGroups: ['builder'] }), u = h.units['build-agent']; u.ran = { user: 'builder', groups: ['builder'] };
      for (const [k, t] of [[4466, 5400], [4468, 3100], [4470, 700]]) { h.journal.push({ t: w.time - t, unit: 'build-agent', msg: `Job ${k} (catalog image): permission denied while trying to connect to the Docker daemon socket at unix://${SOCK}` }); }
    },
    goals(w) {
      const h = w.hosts.ci01, u = h.units['build-agent'], now = u.active && canUseDocker(h, u.ran.user, u.ran.groups), user = agentUser(h);
      const later = u.enabled && !!h.users[user] && canUseDocker(h, user, user === 'root' ? ['root'] : h.users[user], freshSock());
      const why = !u.active ? 'The build agent is not running' : canUseDocker(h, u.ran.user, h.users[u.ran.user] ?? []) ? 'builder is in the right group now, but the running agent started before that and still has its old groups' : 'The agent still gets "permission denied" on the Docker socket';
      return [goal(now, 'Image builds pass on ci01', why), goal(later, 'They still pass after a restart', !u.enabled ? 'The build agent does not start when ci01 boots' : 'Docker makes its socket again when it restarts, root:docker 660. After a restart of ci01 the agent would lose access again')];
    },
    extras(w) {
      const h = w.hosts.ci01, s = h.fs.get(SOCK), user = agentUser(h);
      return [goal(user !== 'root', 'The agent does not run as root', 'The agent now runs as root, so any pipeline can change anything on ci01'), goal(!(s && +s.m.slice(-1) & 2), 'The Docker socket is not open to every user', 'Every user on ci01 can now control Docker, and with it the whole server'), goal(!(h.users.builder ?? []).includes('sudo'), 'builder has no sudo rights', 'builder is in the group sudo, more than it needs')];
    },
    review: 'Docker\'s socket belongs to root and the group docker. The agent runs as builder, which was not in that group. Adding builder to docker fixes it, but only for programs started afterwards, so the agent must restart. Changing the socket\'s mode works until Docker restarts.',
    ways: ['usermod -aG docker builder, then systemctl restart build-agent', 'gpasswd -a builder docker, then restart the agent or the server', 'chmod 666 on the socket works until Docker restarts, and opens Docker to every user', 'Running the agent as root works, and gives every pipeline root on ci01'],
  },
  // ---------------- 6 Containers ----------------
  {
    id: 'slow-build', level: 6, title: 'Every image build takes twelve minutes', from: 'jonas', prio: 'Normal', mins: 20,
    text: 'Each time I change one line in the catalog code, the image build takes about twelve minutes, and most of it is installing packages again. We build ten times a day. The code and the Dockerfile are in ~/catalog on ci01, and docker build shows the timings. Please make a one-line change build in under a minute, without breaking the image.',
    want: ['A one-line code change builds in under a minute', 'The image still builds and starts'],
    hint: 'Docker reuses a layer only when nothing it depends on changed. COPY . . changes with every edit, so every step after it runs again. Copy package.json and package-lock.json first, install, then copy the rest.',
    talk: { jonas: 'The packages only change about once a month. My code changes all day.', mira: 'Our image rules: run as a normal user, and never ship things the image does not need, like .git. The node image has a user called node.', sara: 'Jonas says he can fix the price bug in five minutes, but then I wait for the build. Twice I went for lunch.' },
    setup(w) {
      const h = ci01(w); const o = { o: 'ops' }, blob = (n, s) => file('', { ...o, size: s });
      h.fs.put(CAT, dir({ 'Dockerfile': file(DOCKERFILE, o), 'package.json': file(PKG, o), 'package-lock.json': file('{\n  "name": "catalog",\n  "lockfileVersion": 3\n}\n', { ...o, size: 310 * 1024 }), 'README.md': file('# catalog\n\nBuild: docker build -t catalog .\nRun: docker run -p 3000:3000 catalog\n', o),
        'src': dir({ 'index.js': file(INDEX, o), 'server.js': file('import express from "express";\n\nexport function start({ port }) {\n  express().get("/health", (q, r) => r.json({ status: "ok" })).listen(port);\n}\n', o), 'prices.js': file('export const price = p => Math.round(p.cents * 1.19) / 100;\n', o) }, o),
        'node_modules': dir({ '.package-lock.json': blob('', 300 * 1024), 'sharp': dir({ 'build': dir({ 'Release': dir({ 'sharp.node': blob('', 31 * M) }, o) }, o) }, o), '.cache': dir({ 'packs.bin': blob('', 610 * M) }, o) }, o),
        '.git': dir({ 'objects': dir({ 'pack': dir({ 'pack-5c1e.pack': blob('', 412 * M) }, o) }, o), 'HEAD': file('ref: refs/heads/main\n', o) }, o) }, o));
      // The pipeline built the version before Jonas's latest edit, so the next build shows the slow path.
      h.docker.cache = new Set(planBuild(h.fs, CAT, 'Dockerfile', new Set(), { 'src/index.js': 'before' }).keys);
    },
    goals(w) {
      const { first, change } = plans(w), m = Math.round(change.secs / 60);
      return [goal(!change.error && change.secs < 60, 'A one-line change builds in under a minute', change.error ? 'The Dockerfile does not build: ' + change.error : `A one-line change still takes about ${m} minute${m === 1 ? '' : 's'} to build`),
        goal(!first.error && first.built && !first.broken && first.cmd, 'The image still builds and starts', first.error ? 'The Dockerfile does not build: ' + first.error : first.broken ? 'The image would crash at start: COPY . . after npm ci copies the node_modules folder from the laptop over the one npm ci installed' : !first.built ? 'The image never runs npm run build, so dist/server.js is missing' : 'The image has no CMD, so it does not start the catalog')];
    },
    extras(w) {
      const { first } = plans(w);
      return [goal(first.ctxBytes < 50 * M, 'The build sends only what it needs', `Every build sends ${(first.ctxBytes / G).toFixed(1)} GB to Docker, node_modules and .git included. A .dockerignore keeps them out`), goal(!/^(root|0)?$/.test(first.user), 'The catalog does not run as root in the container', 'The catalog runs as root inside the container. Add USER node before CMD')];
    },
    review: 'Docker builds layer by layer and reuses a layer only while nothing before it changed. COPY . . changed with every edit, so npm ci ran every time. Copying the package files first keeps the install cached. Then .dockerignore must keep the laptop\'s node_modules out, or COPY . . overwrites the clean install.',
    ways: ['COPY package.json package-lock.json ./, RUN npm ci, then COPY . ., with node_modules and .git in .dockerignore', 'COPY package*.json ./ first, and copy only src after the install', 'Building without npm ci is fast and gives an image that cannot start'],
  },
  // ---------------- 13 On call ----------------
  {
    id: 'tmp-full', level: 13, night: true, title: '4 a.m.: no build can start on ci01', from: 'mira', prio: 'High', mins: 20,
    text: 'Pager alert: every pipeline job on ci01 fails with "no space left on device", and the release for the morning is waiting. It is 4 a.m. and you are on call. ci01 also runs the nightly backup check, which has been red all week. That part is known.',
    want: ['ci01 has free disk space again', 'A failed backup check no longer leaves files behind', 'The backup check still checks the backup'],
    hint: 'du -sh /tmp/* shows what is big. Then read the backup check script: with set -e it stops at the first failed command, and the line that cleans up never runs. trap \'...\' EXIT runs a command however a script ends.',
    talk: { mira: '"Zzz..." Her last message: "The database team knows the backup check fails since they moved the 2019 orders. They fix it this week. Do not turn the check off."', jonas: '"Zzz..." His status: "Release at 8, please do not touch the job folder in /tmp while a build runs."' },
    setup(w) {
      w.time -= 300 * 60; const h = ci01(w, { disk: 20 * G, mounts: [{ at: '/srv/backups', dev: 'backup01:/backups', size: 500 * G }], job: u => h.fs.full('/tmp') ? `Job ${u.job} (catalog image): mkdir /tmp/agent-job-${u.job}: no space left on device` : `Job ${u.job} (catalog image): docker build finished, image pushed` });
      h.fs.put('/srv/backups', dir({ 'orders-latest.dump': file('', { size: DUMP }) })); h.fs.put(CHECK, file(CHECK_SH, { m: '755' }));
      h.fs.put('/etc/cron.d/backup-check', file('# Nightly restore test of the orders backup\n30 2 * * * root /usr/local/bin/backup-check.sh\n'));
      h.dumpOk = false; h.verifyCalls = 0;
      h.cmds = { 'verify-dump': c => { const f = c.args[0]; if (!f || !c.fs.get(c.path(f))) return { err: `verify-dump: cannot open ${f ?? ''}: No such file or directory\n`, code: 2 }; c.h.verifyCalls = (c.h.verifyCalls ?? 0) + 1; return c.h.dumpOk ? { out: `verify-dump: restoring ${f}\nverify-dump: 214 tables restored, row counts match the backup\n`, code: 0 } : { out: `verify-dump: restoring ${f}\n`, err: 'verify-dump: table orders_2019: restored 0 rows, the backup has 48211\nverify-dump: FAILED\n', code: 1 }; } };
      const log = []; for (let i = 9; i >= 1; i--) { const t = w.time - i * 86400, d = day(t); if (i > 7) log.push(`${d} backup OK`); else h.fs.put(`/tmp/restore-test-${d}`, dir({ 'orders-latest.dump': file('', { size: DUMP }) })); }
      h.fs.put('/var/log/backup-check.log', file(log.join('\n') + '\n'));
      h.fs.put('/tmp/agent-job-4471', dir({ 'build.log': file('Step 3/7: RUN npm ci\n', { o: 'builder', size: 2 * M }) }, { o: 'builder' }));
      h.units['build-agent'].job = 4471; h.say('build-agent', 'Job 4472 (catalog image): mkdir /tmp/agent-job-4472: no space left on device');
    },
    goals(w) {
      const h = w.hosts.ci01, m = h.fs.mounts[0], use = h.fs.used(m) / m.size, n = nights(w);
      return [goal(use < .8, 'ci01 has free disk space again', `The disk of ci01 is still ${Math.round(use * 100)}% full`),
        goal(n.growth < 64 * M, 'A failed check no longer leaves files behind', `Each failed night still leaves about ${(n.growth / 3 / G).toFixed(1)} GB in /tmp`),
        goal(n.checked === 3 && n.okNight && n.growth2 < 64 * M, 'The backup check still checks the backup', n.checked < 3 ? 'The script does not get as far as checking the backup every night' : !n.okNight ? 'When the backup is fine again, the script no longer logs "backup OK"' : 'A good night now leaves files behind')];
    },
    extras(w) {
      const h = w.hosts.ci01, n = nights(w);
      return [goal(n.codes.every(c => c !== 0), 'A failed check still shows as failed', 'The script now ends with success even when the backup is broken, so nobody would notice a bad backup'), goal(!!h.fs.get('/tmp/agent-job-4471/build.log'), 'The running build kept its files', 'The folder of the running build job in /tmp was deleted too')];
    },
    review: 'The script stopped at the failed check because of set -e, so its last line, rm -rf $WORK, never ran. Every red night left a 2.4 GB copy of the backup in /tmp until the disk was full. A trap on EXIT cleans up on every path and keeps the failure visible.',
    ways: ['Delete the old /tmp/restore-test-* folders, add trap \'rm -rf "$WORK"\' EXIT after WORK=', 'Wrap the check in if verify-dump ...; then ...; else rm -rf $WORK; exit 1; fi', 'A cron job that deletes old restore-test folders also works', 'verify-dump ... || true cleans up and hides every failed backup', 'rm -rf /tmp/* frees the space, and the running build\'s files with it'],
  },
];
