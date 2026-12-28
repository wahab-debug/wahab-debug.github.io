// The office floor: a wide room seen from the side. The player walks, talks to people and uses things.
import * as A from './art.js';
import { PEOPLE } from '../tickets.js';

const H = 720, FLOOR = 566, WORLD = 2970, INK = A.INK;
const DESKS = { sara: 640, omar: 965, jonas: 1690, mira: 2010, lin: 2475 };
export const SPOTS = [
  { id: 'board', x: 250, label: 'Ticket board' },
  { id: 'sara', x: DESKS.sara, label: 'Talk to Sara' }, { id: 'omar', x: DESKS.omar, label: 'Talk to Omar' },
  { id: 'desk', x: 1325, label: 'Sit down and work' },
  { id: 'jonas', x: DESKS.jonas, label: 'Talk to Jonas' }, { id: 'mira', x: DESKS.mira, label: 'Talk to Mira' },
  { id: 'lin', x: DESKS.lin, label: 'Talk to Lin' }, { id: 'rack', x: 2775, label: 'Look at the rack' },
];
const calm = matchMedia('(prefers-reduced-motion: reduce)');

export class Office {
  // hooks: { mood(who), units() -> [{name,state}], screen() -> {ok, fail, p95}, night(), install(), act(id), grades() }
  constructor(root, hooks) {
    this.root = root; this.k = hooks; this.x = 1130; this.keys = new Set(); this.dir = 1; this.vx = 0; this.on = true;
    root.innerHTML = `<svg class="room" preserveAspectRatio="xMidYMax meet" role="group" aria-label="The office"></svg><div class="prompt" hidden></div><div class="bubble" role="status" hidden></div>`;
    [this.svg, this.tip, this.bub] = root.children;
    this.draw(); this.size();
    addEventListener('resize', () => this.size());
    addEventListener('keydown', e => this.key(e, true)); addEventListener('keyup', e => this.key(e, false)); addEventListener('blur', () => this.keys.clear());
    this.svg.addEventListener('click', e => {
      const h = e.target.closest('[data-spot]'); if (h) return this.go(h.dataset.spot);
      const p = this.svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const q = p.matrixTransform(this.svg.getScreenCTM().inverse());
      this.goal = { x: Math.max(60, Math.min(WORLD - 70, q.x + this.cam)) }; this.hush();
    });
    this.tip.addEventListener('click', () => this.near && this.act(this.near.id));
    let last = 0; const loop = t => { if (this.on) this.step(Math.min(.05, (t - last) / 1000)); last = t; requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  }
  key(e, down) {
    if (!this.on || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.closest?.('dialog')) return;
    const k = { ArrowLeft: 'l', a: 'l', A: 'l', ArrowRight: 'r', d: 'r', D: 'r' }[e.key];
    if (k) { e.preventDefault(); if (down) { this.keys.add(k); this.goal = null; } else this.keys.delete(k); return; }
    if (!down || e.repeat) return;
    if ((e.key === 'e' || e.key === 'E' || (e.key === 'Enter' && !e.target.closest?.('button,[data-spot]'))) && this.near) { e.preventDefault(); this.act(this.near.id); }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('[data-spot]')) { e.preventDefault(); this.go(e.target.closest('[data-spot]').dataset.spot); }
    if (e.key === 'Escape') this.hush();
  }
  go(id) { const s = SPOTS.find(s => s.id === id); this.hush(); this.goal = { x: s.x + (this.x < s.x ? -1 : 1) * (id === 'desk' || id === 'board' ? 0 : id === 'rack' ? 125 : 96), id }; }
  act(id) { this.goal = null; this.keys.clear(); this.k.act(id); }
  size() { const r = this.root.getBoundingClientRect(); if (!r.height) return; this.W = Math.max(330, Math.min(1900, H * r.width / r.height)); this.svg.setAttribute('viewBox', `0 0 ${this.W} ${H}`); this.scale = r.height / H; this.place(); }
  step(dt) {
    let v = (this.keys.has('r') ? 1 : 0) - (this.keys.has('l') ? 1 : 0);
    if (!v && this.goal) { const d = this.goal.x - this.x; if (Math.abs(d) < 8 || calm.matches) { const g = this.goal; this.x = g.x; this.goal = null; if (g.id) this.act(g.id); this.place(); } else v = Math.sign(d); }
    if (!v && !this.vx) return;
    this.vx = v; if (v) { this.dir = v; this.hush(); this.x = Math.max(60, Math.min(WORLD - 70, this.x + v * 430 * dt)); }
    this.me.classList.toggle('walk', !!v); this.place();
  }
  place() {
    if (!this.W) return;
    this.cam = Math.max(0, Math.min(WORLD - this.W, this.x - this.W / 2));
    this.cama.setAttribute('transform', `translate(${-this.cam} 0)`); this.far.setAttribute('transform', `translate(${this.cam * .25} 0)`);
    this.me.setAttribute('transform', `translate(${this.x} 664) scale(${this.dir * 1.08} 1.08)`);
    const n = SPOTS.filter(s => Math.abs(s.x - this.x) < 130 && !(this.k.night() && PEOPLE[s.id])).sort((a, b) => Math.abs(a.x - this.x) - Math.abs(b.x - this.x))[0];
    if (n !== this.near) { this.near = n; this.tip.hidden = !n; if (n) this.tip.innerHTML = `<button type="button"><kbd>E</kbd>${n.id === 'rack' && this.k.install() ? 'Install the new server' : n.label}</button>`; }
    if (n) this.pin(this.tip, n.x, 700); if (this.said) this.pin(this.bub, this.said.x, this.said.y);
  }
  pin(el, x, y) { const w = this.root.clientWidth, half = el.offsetWidth / 2 + 10; el.style.left = Math.max(half, Math.min(w - half, (x - this.cam) * this.scale)) + 'px'; el.style.bottom = (H - y) * this.scale + 'px'; }
  say(id, text, more) {
    const s = SPOTS.find(s => s.id === id), p = PEOPLE[id]; this.said = { x: s.x, y: p ? 262 : 250 };
    this.bub.innerHTML = (p ? `<b>${p.name}<span>${p.role}</span></b>` : '') + `<p></p>${more ? `<button type="button" class="btn small">${more.label}</button>` : ''}`; this.bub.querySelector('p').textContent = text;
    if (more) this.bub.querySelector('button').onclick = more.go;
    this.bub.hidden = false; this.place(); this.bub.classList.remove('pop'); void this.bub.offsetWidth; this.bub.classList.add('pop');
  }
  hush() { if (this.said && this.bub) { this.said = null; this.bub.hidden = true; } }
  draw() {
    const night = this.k.night(), wall = night ? '#6d4570' : '#f0a39a', wall2 = night ? '#59375f' : '#e58c86', floor = night ? '#4a3057' : '#c97f6a', floor2 = night ? '#3f2849' : '#b96d5b';
    const spot = (id, body) => `<g class="spot" data-spot="${id}" tabindex="0" role="button" aria-label="${SPOTS.find(s => s.id === id).label}">${body}</g>`;
    const person = (id, extra) => spot(id, `<g transform="translate(${DESKS[id]} ${FLOOR + 26})">${night ? `<g transform="translate(0 -46)">${A.box(-46, -150, 92, 130, '#6b4a7d', 26)}</g>` : A.seated(id, this.k.mood(id))}<g transform="scale(1.02)">${extra}</g></g>`);
    this.night = night;
    this.svg.innerHTML = `<g class="cam">
      <rect x="-400" y="-10" width="2690" height="${FLOOR + 12}" fill="${wall}"/><rect x="-400" y="${FLOOR - 150}" width="2690" height="152" fill="${wall2}"/><path d="M-400 ${FLOOR - 150}H2290" stroke="${INK}" stroke-width="5"/>
      ${Array.from({ length: 27 }, (_, i) => `<path d="M${i * 86} ${FLOOR - 134}v118" stroke="${wall}" stroke-width="5" stroke-linecap="round" opacity=".55"/>`).join('')}
      <rect x="-400" y="${FLOOR}" width="4000" height="200" fill="${floor}"/><path d="M-400 ${FLOOR}H3600" stroke="${INK}" stroke-width="6"/>
      ${Array.from({ length: 24 }, (_, i) => `<path d="M${i * 134 - 40} ${FLOOR + 4}l-60 160" stroke="${floor2}" stroke-width="5"/>`).join('')}
      <ellipse cx="1325" cy="668" rx="330" ry="40" fill="${night ? '#5e3f6e' : '#7a5cc9'}" stroke="${INK}" stroke-width="5"/><ellipse cx="1325" cy="668" rx="296" ry="31" fill="none" stroke="#ffd84d" stroke-width="4" stroke-dasharray="14 12" opacity=".8"/>
      <g class="far"></g>
      ${A.windowPane(470, 120, 330, 220, night)}${A.windowPane(860, 120, 220, 220, night)}${A.windowPane(1580, 120, 240, 220, night)}
      ${[452, 832, 1500, 1866].map(A.lamp).join('')}
      ${spot('board', this.board())}
      <g transform="translate(1325 0)">${this.screen()}</g>
      ${A.plant(455, FLOOR + 20, 1.1)}${A.plant(1500, FLOOR + 20, .9)}${A.plant(2165, FLOOR + 20, .95)}
      ${this.coffee(40)}
      ${this.whiteboard(1880)}
      ${person('sara', A.desk(230) + A.laptop(-58, '#ffd9d2') + A.mug(76, '#ffd84d') + A.papers(28))}
      ${person('omar', A.desk(230) + A.laptop(-58, '#d8cdbb') + A.papers(34) + A.papers(80))}
      ${person('jonas', A.desk(240) + A.laptop(-66, '#d6caef') + A.mug(24, '#3fb6a8') + A.mug(58, '#ff7f6a') + A.mug(92, '#fff'))}
      ${person('mira', A.desk(220) + A.laptop(-54, '#ffd0c8') + A.papers(60))}
      ${spot('desk', this.mydesk())}
      ${this.server(person)}
      <g class="me">${A.player()}</g>
      ${night ? '<rect x="-400" y="-10" width="4200" height="760" fill="#1a0f33" opacity=".36" pointer-events="none"/><path d="M1240 420L1080 620H1570L1410 420Z" fill="#bfe9ff" opacity=".14" pointer-events="none"/>' : ''}</g>`;
    this.cama = this.svg.firstElementChild; this.me = this.svg.querySelector('.me'); this.far = this.svg.querySelector('.far'); this.sig = this.state(); this.near = null; this.hush();
    if (this.W) this.place();
  }
  state() { return JSON.stringify([this.k.night(), Object.keys(PEOPLE).map(this.k.mood), this.k.units(), this.k.screen(), this.k.grades()]); }
  refresh() { if (this.state() !== this.sig) { const f = document.activeElement?.dataset?.spot, said = this.said, on = this.bub.hidden; this.draw(); if (f) this.svg.querySelector(`[data-spot=${f}]`)?.focus(); if (said) { this.said = said; this.bub.hidden = on; this.place(); } } }
  enter() { this.x = 1130; this.dir = 1; this.goal = null; this.draw(); }
  board() {
    const g = this.k.grades(), cols = ['#ffd84d', '#7fd9ea', '#ff9d8c', '#a6e3b5', '#cdb8f5'];
    return `<g transform="translate(250 0)">${A.box(-150, 150, 300, 214, '#d99a5b', 10)}<rect x="-136" y="164" width="272" height="186" rx="4" fill="#efbd83"/>
      ${g.map((x, i) => `<g transform="translate(${-108 + i % 5 * 54} ${206 + Math.floor(i / 5) * 84}) rotate(${(i * 7 % 9) - 4})"><rect x="-21" y="-25" width="42" height="54" rx="3" fill="${cols[i % 5]}" stroke="${INK}" stroke-width="3.5"/><circle cy="-25" r="5" fill="#e5484d" stroke="${INK}" stroke-width="2.5"/><text y="${x ? 13 : 12}" text-anchor="middle" class="pin">${x || i + 1}</text>${x ? '<path d="M-12 21h24" stroke="#2a1533" stroke-width="3"/>' : ''}</g>`).join('')}
      <g>${A.box(-66, 120, 132, 38, '#fff4ec', 8)}<text y="146" text-anchor="middle" class="sign">Tickets</text></g></g>`;
  }
  screen() {
    const s = this.k.screen(), c = s.ok ? '#7bd8b0' : '#ff7f6a';
    return `<g>${A.box(-130, 118, 260, 172, INK, 14)}<rect x="-118" y="130" width="236" height="148" rx="8" fill="#3b2146"/><text x="-100" y="160" class="wall" style="fill:#d9c7e6">${s.title}</text><circle class="${s.ok ? '' : 'led bad'}" cx="96" cy="154" r="9" fill="${c}"/><text x="-100" y="212" class="wall big" style="fill:${c}">${s.big}</text><text x="-100" y="240" class="wall small" style="fill:#d9c7e6">${s.small}</text><path d="${s.ok ? 'M-100 262h60l8-6 8 6h64l8-6 8 6h44' : 'M-100 262h34l10-12 12 14 12-16 14 14h28l10-14 12 14 14-12 12 12h30'}" fill="none" stroke="${c}" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/></g>`;
  }
  mydesk() {
    return `<g transform="translate(1325 ${FLOOR + 26})">${A.desk(330, '#ffd84d', '#c98638')}<g transform="translate(0 -116)">${A.box(-14, -34, 28, 34, '#8f7bb0', 3)}${A.box(-46, -8, 92, 10, '#8f7bb0', 4)}${A.box(-84, -140, 168, 108, '#8f7bb0', 10)}<rect x="-72" y="-128" width="144" height="84" rx="5" fill="${INK}"/><path class="code" d="M-60-112h40M-60-98h70M-60-84h28M-60-70h54" stroke="#7bd8b0" stroke-width="5" stroke-linecap="round"/><rect class="caret" x="4" y="-74" width="7" height="11" fill="#ffd84d"/></g>${A.mug(118, '#ff7f6a')}${A.papers(-122)}
      <path d="M0-6V26M-34 34L0 22 34 34" fill="none" stroke="${INK}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>${A.box(-46, -20, 92, 20, '#ff7f6a', 9)}${A.box(-40, -104, 80, 74, '#ff7f6a', 18)}<path d="M-20-84h40" stroke="#dd5f4c" stroke-width="7" stroke-linecap="round"/></g>`;
  }
  coffee(x) { return `<g transform="translate(${x} ${FLOOR + 14})">${A.box(-70, -120, 150, 120, '#e8715f', 8)}${A.box(-78, -134, 166, 18, '#fff4ec', 6)}<path d="M4-112V-8" stroke="${INK}" stroke-width="4"/>${A.box(-44, -226, 82, 92, '#4b3a66', 8)}${A.box(-30, -186, 54, 52, '#2f2345', 5)}${A.box(-14, -160, 24, 26, '#fff', 4)}<circle cx="-22" cy="-207" r="6" fill="#7bd8b0"/><circle cx="-2" cy="-207" r="6" fill="#ffd84d"/></g>`; }
  whiteboard(x) { return `<g transform="translate(${x + 130} 0)">${A.box(-120, 150, 250, 165, '#fffaf5', 8)}<g fill="none" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><path d="M-90 190h52v34h-52Z" stroke="#5b8def"/><path d="M-34 208h42m-10-9 11 9-11 9" stroke="${INK}"/><path d="M16 190h52v34H16Z" stroke="#3fb6a8"/><path d="M42 230v24m-9-10 9 11 9-11" stroke="${INK}"/><path d="M14 262q28-14 56 0v26q-28 12-56 0Z" stroke="#ff7f6a"/><path d="M-94 262h64M-94 280h44" stroke="#cdb8f5"/></g></g>`; }
  server(person) {
    const u = this.k.units(), rack = (x, list) => `<g transform="translate(${x} 0)">${A.box(-92, 150, 184, FLOOR - 128, '#3a2d5c', 8)}${A.box(-78, 166, 156, FLOOR - 166, '#221740', 5)}${list.map((n, i) => n ? A.unit(-72, 176 + i * 40, 144, n.name, n.state) : `<rect x="-72" y="${176 + i * 40}" width="144" height="34" rx="5" fill="none" stroke="#4a3b74" stroke-width="3" stroke-dasharray="7 7"/>`).join('')}</g>`;
    const slots = Array.from({ length: 9 }, (_, i) => u[i]);
    return `<g><rect x="2290" y="-10" width="1200" height="${FLOOR + 12}" fill="#353a76"/><path d="M2290 90H3400M2290 ${FLOOR - 90}H3400" stroke="#2a2d60" stroke-width="6"/>${Array.from({ length: 12 }, (_, i) => `<path d="M${2350 + i * 62} 0V${FLOOR}" stroke="#2a2d60" stroke-width="4" opacity=".6"/>`).join('')}
      <rect x="2290" y="${FLOOR}" width="1200" height="200" fill="#5a60a3"/>${Array.from({ length: 12 }, (_, i) => `<path d="M${2354 + i * 86} ${FLOOR + 3}l-60 160" stroke="#474c8a" stroke-width="4"/>`).join('')}<path d="M2290 ${FLOOR + 62}H3400" stroke="#474c8a" stroke-width="4"/><path d="M2290 ${FLOOR}H3400" stroke="${INK}" stroke-width="6"/>
      <g transform="translate(2470 0)"><path d="M-180 60H960" stroke="${INK}" stroke-width="25"/><path d="M-180 60H960" stroke="#8b92d6" stroke-width="15"/>${['#ff7f6a', '#ffd84d', '#7bd8b0'].map((c, i) => `<path d="M${210 + i * 26} 68q0 50 ${20 + i * 6} 82" fill="none" stroke="${INK}" stroke-width="13"/><path d="M${210 + i * 26} 68q0 50 ${20 + i * 6} 82" fill="none" stroke="${c}" stroke-width="6"/>`).join('')}</g>
      <g transform="translate(2255 0)">${A.box(-28, -20, 56, FLOOR + 22, '#fff4ec', 4)}<g>${A.box(-24, 214, 48, FLOOR - 214, '#8fd3e6', 4)}<path d="M-12 ${FLOOR - 170}v40" stroke="${INK}" stroke-width="7" stroke-linecap="round"/></g>${A.box(-78, 140, 156, 46, '#ffd84d', 8)}<text y="170" text-anchor="middle" class="sign">Server room</text></g>
      ${person('lin', A.desk(210, '#aeb4ea', '#6d74c0') + A.laptop(-50, '#cfe0ff') + A.mug(66, '#7fd9ea'))}
      <g class="spot" data-spot="rack" tabindex="0" role="button" aria-label="Look at the rack">${rack(2775, slots)}</g></g>`;
  }
}
