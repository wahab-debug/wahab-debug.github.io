// Creates a ticket's world, replays saved steps, and judges the result.
import { World } from './sim/world.js';
import { Shell } from './sim/shell.js';
import * as yaml from './sim/yaml.js';
import { TICKETS } from './tickets.js';

export class Session {
  constructor(id) {
    this.t = TICKETS.find(t => t.id === id); this.w = new World(); this.log = [];
    this.t.setup(this.w); this.t.late?.(this.w, yaml);
    // From here on, a file written on a server gets that server's time as its modification time.
    for (const h of Object.values(this.w.hosts)) { h.fs.clock = () => this.w.time + (h.skew ?? 0); for (const j of h.journal) { j.pid ??= h.units[j.unit]?.pid; j.sk ??= h.skew ?? 0; } }   // log lines keep the process and the clock they were written with
    this.sh = new Shell(this.w); this.w.last = this.w.measure();
    this.t0 = this.w.time;
  }
  rec(e) { this.log.push({ at: Math.round(this.w.time - this.t0), ...e }); }
  run(line) { this.rec({ c: line }); return this.sh.run(line); }
  save(edit, text) { this.rec({ e: edit, x: text }); const r = this.sh.save(edit, text); this.w.last = this.w.measure(); return r; }
  // The server room: power feeds and a switch port for web03.
  install({ power, port }) {
    this.rec({ i: { power, port } }); const h = this.w.hosts.web03, first = !h.on;
    Object.assign(this.w.rack, { done: true, power, port }); h.port = port;
    if (first) { h.on = true; h.bootAt = this.w.time; h.netFromFile(); }   // moving a cable later does not restart the server
    this.w.last = this.w.measure();
  }
  judge() {
    const mk = (host, user) => new Shell(this.w, host, user);
    const goals = this.t.goals(this.w, mk), extras = this.t.extras(this.w, mk, yaml), solved = goals.every(g => g.ok), missed = extras.filter(e => !e.ok).length;
    this.w.last = this.w.measure();
    return { solved, goals, extras, grade: !solved ? null : ['A', 'B', 'C'][Math.min(2, missed + (this.hinted ? 1 : 0))] };
  }
  static replay(id, log, hinted) {
    const s = new Session(id); s.hinted = hinted; let shown = [];
    for (const e of log) { const gap = e.at - (s.w.time - s.t0); if (gap > 0) s.w.advance(gap); if (e.c !== undefined) { const p = s.sh.prompt(), r = s.sh.run(e.c); shown = r.clear ? [] : [...shown, { p, c: e.c, out: r.out }]; } else if (e.e) s.sh.save(e.e, e.x); else if (e.i) { const l = s.log; s.install(e.i); s.log = l; s.log.pop(); } }
    s.log = [...log]; s.shown = shown; s.w.last = s.w.measure(); return s;
  }
}
