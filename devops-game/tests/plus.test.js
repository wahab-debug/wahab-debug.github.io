// The build server tickets (ci01): each is solved in at least two independent ways,
// and the usual half-fixes are not accepted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../js/game.js';
import { PLUS } from '../js/tickets-plus.js';

const edit = (s, cmd, f) => { const r = s.run(cmd); assert.ok(r.edit, `${cmd} should open the editor: ${r.out}`); assert.equal(s.save(r.edit, f(r.edit.text)), ''); };
const go = (s, steps) => { const out = []; for (const c of steps) { if (typeof c === 'function') c(s); else if (Array.isArray(c)) edit(s, ...c); else out.push('> ' + c + '\n' + s.run(c).out); } return out.join(''); };
const CHECK = '/usr/local/bin/backup-check.sh', CLEAN = 'sudo rm -rf /tmp/restore-test-*';
const GOOD = t => t.replace('COPY . .\nRUN npm ci\n', 'COPY package.json package-lock.json ./\nRUN npm ci\nCOPY . .\n');

export const SOLVE = {
  'agent-docker': [
    ['usermod and restart the agent', ['ssh ci01', 'sudo journalctl -u build-agent', 'ls -l /var/run/docker.sock', 'sudo usermod -aG docker builder', 'sudo systemctl restart build-agent', 'sudo journalctl -u build-agent | tail -2'], 'A'],
    ['gpasswd and reboot', ['ssh ci01 "sudo gpasswd -a builder docker; sudo reboot"', 'sleep 40'], 'A'],
    ['agent as root', ['ssh ci01', 'sudo sed -i s/User=builder/User=root/ /etc/systemd/system/build-agent.service', 'sudo systemctl daemon-reload', 'sudo systemctl restart build-agent'], 'B'],
  ],
  'slow-build': [
    ['package files first, .dockerignore, USER', ['ssh ci01', 'cd catalog', 'docker build -t catalog .', ['nano Dockerfile', t => GOOD(t).replace('CMD', 'USER node\nCMD')], 'printf "node_modules\\n.git\\n" > .dockerignore', 'docker build -t catalog .', 'echo "// small change" >> src/index.js', 'docker build -t catalog .'], 'A'],
    ['copy only src after the install', ['ssh ci01', 'cd catalog', ['vim Dockerfile', t => t.replace('COPY . .\nRUN npm ci\n', 'COPY package*.json ./\nRUN npm ci\nCOPY src ./src\n')]], 'C'],
    ['reorder, ignore node_modules only', ['ssh ci01', 'cd catalog', ['nano Dockerfile', GOOD], 'echo node_modules > .dockerignore'], 'C'],
  ],
  'tmp-full': [
    ['trap on EXIT', ['ssh ci01', 'df -h', 'sudo du -sh /tmp/*', CLEAN, `sudo sed -i 's#^WORK=.*#&\\ntrap "rm -rf $WORK" EXIT#' ${CHECK}`, 'cat ' + CHECK], 'A'],
    ['trap in nano', ['ssh ci01', CLEAN, ['sudo nano ' + CHECK, t => t.replace('set -e\n', 'set -e\ntrap \'rm -rf "$WORK"\' EXIT\n')]], 'A'],
    ['if and else', ['ssh ci01', CLEAN, ['sudo nano ' + CHECK, t => t.replace('verify-dump $WORK/orders-latest.dump\n', 'if verify-dump $WORK/orders-latest.dump; then\n  echo checked\nelse\n  rm -rf $WORK\n  exit 1\nfi\n')]], 'A'],
    ['cron clean-up', ['ssh ci01', CLEAN, 'echo "15 3 * * * root rm -rf /tmp/restore-test-*" | sudo tee /etc/cron.d/clean-restore-tests'], 'A'],
    ['hide the failure with || true', ['ssh ci01', CLEAN, `sudo sed -i 's#^verify-dump .*#& || true#' ${CHECK}`], 'B'],
  ],
};

test('every build server ticket has at least two tested solutions', () => { for (const t of PLUS) assert.ok((SOLVE[t.id] ?? []).length >= 2, t.id); });
for (const t of PLUS) {
  test(`${t.id} starts unsolved`, () => { const s = new Session(t.id); s.w.advance(30); assert.equal(s.judge().solved, false); });
  test(`${t.id}: judging changes nothing`, () => { const s = new Session(t.id), a = JSON.stringify(s.judge()); assert.equal(JSON.stringify(s.judge()), a); });
  for (const [name, steps, grade] of SOLVE[t.id] ?? []) {
    test(`${t.id}: ${name}`, () => {
      const s = new Session(t.id), out = go(s, steps), j = s.judge();
      assert.ok(j.solved, j.goals.filter(g => !g.ok).map(g => g.fail).join('; ') + '\n' + out);
      if (grade) assert.equal(j.grade, grade, j.extras.filter(g => !g.ok).map(g => g.fail).join('; ') + '\n' + out);
      assert.equal(s.judge().solved, true, 'judging twice gives the same result');
      const again = Session.replay(t.id, JSON.parse(JSON.stringify(s.log)));
      assert.equal(again.judge().solved, true, 'a saved game replays to the same result');
    });
  }
}

const NOT_ENOUGH = {
  'in the group, agent not restarted': ['agent-docker', ['ssh ci01 sudo usermod -aG docker builder']],
  'socket opened to everyone': ['agent-docker', ['ssh ci01 "sudo chmod 666 /var/run/docker.sock; sudo systemctl restart build-agent"']],
  'install moved first, laptop modules copied over it': ['slow-build', ['ssh ci01', 'cd catalog', ['nano Dockerfile', GOOD]]],
  'install left out': ['slow-build', ['ssh ci01', 'cd catalog', 'sed -i "/npm ci/d" Dockerfile', 'echo node_modules > .dockerignore']],
  'install before the package files are there': ['slow-build', ['ssh ci01', 'cd catalog', ['nano Dockerfile', t => t.replace('COPY . .\nRUN npm ci\n', 'RUN npm ci\nCOPY . .\n')], 'echo node_modules > .dockerignore']],
  'only cleaned up': ['tmp-full', ['ssh ci01', CLEAN]],
  'deleted all of /tmp, script unchanged': ['tmp-full', ['ssh ci01', 'sudo rm -rf /tmp/*']],
  'script fixed, disk still full': ['tmp-full', ['ssh ci01', ['sudo nano ' + CHECK, t => t.replace('set -e\n', 'set -e\ntrap \'rm -rf "$WORK"\' EXIT\n')]]],
  'check removed': ['tmp-full', ['ssh ci01', CLEAN, `sudo sed -i '/verify-dump/d' ${CHECK}`]],
};
for (const [name, [id, steps]] of Object.entries(NOT_ENOUGH)) test(`${id}, not enough: ${name}`, () => { const s = new Session(id), out = go(s, steps); assert.equal(s.judge().solved, false, out); });
