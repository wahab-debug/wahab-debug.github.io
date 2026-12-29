// The office floor: a wide room seen from the side. The player walks, talks to people and uses things.
import * as A from './art.js';
import { PEOPLE } from '../tickets.js';

const H = 720, FLOOR = 566, WORLD = 2970, INK = A.INK;
const DESKS = { sara: 640, omar: 965, jonas: 1690, mira: 2010, lin: 2450 };
export const SPOTS = [
  { id: 'board', x: 250, label: 'See all levels' },
  { id: 'sara', x: DESKS.sara, label: 'Talk to Sara' }, { id: 'omar', x: DESKS.omar, label: 'Talk to Omar' },
  { id: 'desk', x: 1325, label: 'Sit down and work' },
  { id: 'jonas', x: DESKS.jonas, label: 'Talk to Jonas' }, { id: 'mira', x: DESKS.mira, label: 'Talk to Mira' },
  { id: 'lin', x: DESKS.lin, label: 'Talk to Lin' }, { id: 'rack', x: 2790, label: 'Look at the rack' },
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
  // The server room: a cool, tidy machine room with three cabinets. The middle one holds the servers of this ticket.
  server(person) {
    const u = this.k.units(), sc = this.k.screen(), night = this.k.night(), F = FLOOR, T = 150;
    const wall = '#1d2240', seam = '#262c52', tray = '#7a83b8';
    // A cabinet: frame, rails, a label plate on top, a glass door highlight and feet.
    const cab = (x, w, label, body) => `<g transform="translate(${x} 0)">
      <rect x="${-w / 2 - 6}" y="${T - 16}" width="${w + 12}" height="${F - T + 16}" rx="7" fill="#12152b" stroke="${INK}" stroke-width="5"/>
      <rect x="${-w / 2}" y="${T}" width="${w}" height="${F - T - 8}" rx="3" fill="#0a0c1c"/>
      ${[-w / 2 + 4, w / 2 - 8].map(rx => `<rect x="${rx}" y="${T + 4}" width="4" height="${F - T - 16}" fill="#262a47"/>${Array.from({ length: 16 }, (_, i) => `<rect x="${rx + 1}" y="${T + 10 + i * 24}" width="2" height="4" fill="#0a0c1c"/>`).join('')}`).join('')}
      <rect x="${-(label.length * 4.6 + 10)}" y="${T - 36}" width="${label.length * 9.2 + 20}" height="24" rx="4" fill="#e9ecff" stroke="${INK}" stroke-width="3"/><text y="${T - 19}" text-anchor="middle" class="plate">${label}</text>
      ${body}
      <path d="M${-w / 2 + 10} ${T + 6}L${-w / 2 + 46} ${T + 6}L${-w / 2 + 10} ${T + 120}Z" fill="#ffffff" opacity=".05" pointer-events="none"/>
      <rect x="${-w / 2 - 2}" y="${F - 8}" width="14" height="10" fill="${INK}"/><rect x="${w / 2 - 12}" y="${F - 8}" width="14" height="10" fill="${INK}"/></g>`;
    const blank = (x, y, w, h = 34) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="#1b1f38" stroke="#262b4a" stroke-width="2"/>${Array.from({ length: Math.floor(w / 12) - 1 }, (_, i) => `<circle cx="${x + 10 + i * 12}" cy="${y + h / 2}" r="1.6" fill="#2f3556"/>`).join('')}`;
    const lit = [1, 2, 3, 5, 6, 7, 10, 11, 12, 18];
    const sw = (x, y, w) => `<rect x="${x}" y="${y}" width="${w}" height="44" rx="4" fill="#2c4f8a" stroke="${INK}" stroke-width="3"/><text x="${x + 8}" y="${y + 16}" class="tag sm">sw01</text>${Array.from({ length: 24 }, (_, i) => { const px = x + 8 + Math.floor(i / 2) * ((w - 16) / 12), py = y + (i % 2 ? 31 : 21); return `<rect x="${px}" y="${py}" width="${(w - 16) / 12 - 2}" height="8" rx="1" fill="#0e1326"/>${lit.includes(i + 1) ? `<rect class="act" style="animation-delay:-${(i * .29) % 1.1}s" x="${px + 1}" y="${py - 3}" width="3" height="2" fill="#7bd8b0"/>` : ''}`; }).join('')}`;
    const patch = (x, y, w, cols) => `<rect x="${x}" y="${y}" width="${w}" height="26" rx="3" fill="#2a2e4c" stroke="${INK}" stroke-width="3"/>${Array.from({ length: 12 }, (_, i) => `<rect x="${x + 8 + i * ((w - 16) / 12)}" y="${y + 9}" width="${(w - 16) / 12 - 3}" height="8" rx="1" fill="#0e1326"/>`).join('')}${cols.map((c, i) => `<path d="M${x + 12 + i * 17} ${y + 22}q4 18 ${12 + i * 3} 26" fill="none" stroke="${c}" stroke-width="4" stroke-linecap="round"/>`).join('')}`;
    const ups = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#2a2e4c" stroke="${INK}" stroke-width="3"/><rect x="${x + 10}" y="${y + 10}" width="${w - 20}" height="28" rx="3" fill="#0b2a2a" stroke="#152f3a" stroke-width="2"/><text x="${x + 16}" y="${y + 29}" class="lcd">UPS 100%</text>${[0, 1, 2, 3, 4].map(i => `<rect x="${x + 12 + i * ((w - 24) / 5)}" y="${y + 48}" width="${(w - 24) / 5 - 4}" height="8" rx="1" fill="#7bd8b0"/>`).join('')}`;
    const slots = Array.from({ length: 9 }, (_, i) => u[i]), W2 = 156;
    const compute = slots.map((n, i) => n ? A.unit(-W2 / 2 + 6, T + 10 + i * 40, W2 - 12, n.name, n.state) : blank(-W2 / 2 + 6, T + 10 + i * 40, W2 - 12)).join('');
    const hot = slots.filter(n => n && n.state !== 'ok' && n.state !== 'off').length;
    return `<g class="sroom">
      <rect x="2290" y="-10" width="1200" height="${F + 12}" fill="${wall}"/><rect x="2290" y="-10" width="1200" height="78" fill="#151935"/>
      ${Array.from({ length: 10 }, (_, i) => `<path d="M${2370 + i * 120} 68V${F}" stroke="${seam}" stroke-width="3"/>`).join('')}<path d="M2290 ${F - 120}H3400" stroke="${seam}" stroke-width="3"/>
      ${[2420, 2640, 2860].map(x => `<rect x="${x - 70}" y="62" width="140" height="8" rx="4" fill="${night ? '#8aa0d8' : '#e6f1ff'}"/><path d="M${x - 66} 70L${x - 150} ${F}H${x + 150}L${x + 66} 70Z" fill="#cfe6ff" opacity="${night ? '.035' : '.05'}" pointer-events="none"/>`).join('')}
      <g><path d="M2300 104H3400M2300 126H3400" stroke="${INK}" stroke-width="9"/><path d="M2300 104H3400M2300 126H3400" stroke="${tray}" stroke-width="4"/>${Array.from({ length: 44 }, (_, i) => `<path d="M${2310 + i * 26} 104V126" stroke="${tray}" stroke-width="3"/>`).join('')}
        ${[['#5b8def', 0], ['#7bd8b0', 7], ['#ffd84d', 14]].map(([c, d]) => `<path d="M2300 ${112 + d / 3}H3400" stroke="${c}" stroke-width="4" opacity=".9"/>`).join('')}
        ${[[2610, '#5b8def'], [2626, '#7bd8b0'], [2770, '#5b8def'], [2786, '#ffd84d'], [2802, '#7bd8b0']].map(([x, c]) => `<path d="M${x} 126V${T - 16}" stroke="${INK}" stroke-width="9"/><path d="M${x} 126V${T - 16}" stroke="${c}" stroke-width="4"/>`).join('')}</g>
      <g transform="translate(2450 0)">${A.box(-120, 158, 240, 132, '#0d1024', 10)}<rect x="-108" y="170" width="216" height="108" rx="5" fill="#141938"/>
        <text x="-96" y="190" class="tag sm">NOC · 21.4 °C · 45% RH</text><circle cx="94" cy="186" r="6" fill="${sc.ok ? '#7bd8b0' : '#ff7f6a'}" class="${sc.ok ? '' : 'led bad'}"/>
        <path d="${sc.ok ? 'M-96 238l22-6 20 4 22-14 20 8 22-10 20 6 22-8 22 4 20-6' : 'M-96 240l22-4 20 2 22-30 20 26 22-36 20 30 22-22 22 18 20-10'}" fill="none" stroke="${sc.ok ? '#7bd8b0' : '#ff7f6a'}" stroke-width="3" stroke-linejoin="round"/>
        ${[0, 1, 2].map(i => `<rect x="${-96 + i * 66}" y="252" width="58" height="16" rx="3" fill="${i === 1 && hot ? '#ff7f6a55' : '#7bd8b033'}"/><rect x="${-92 + i * 66}" y="258" width="${[40, 28, 34][i]}" height="4" rx="2" fill="${i === 1 && hot ? '#ff7f6a' : '#7bd8b0'}"/>`).join('')}</g>
      <rect x="2290" y="${F}" width="1200" height="200" fill="#2a3058"/>
      ${Array.from({ length: 18 }, (_, i) => `<path d="M${2300 + i * 72} ${F + 3}l-38 160" stroke="#222849" stroke-width="3"/>`).join('')}<path d="M2290 ${F + 54}H3400M2290 ${F + 118}H3400" stroke="#222849" stroke-width="3"/>
      ${[2632, 2704, 2776, 2848, 2920].map(x => `<g transform="translate(${x} ${F + 6})"><path d="M0 0H70L58 46H-12Z" fill="#323a6a"/>${Array.from({ length: 4 }, (_, r) => Array.from({ length: 7 }, (_, c) => `<circle cx="${4 + c * 9 - r * 2.6}" cy="${8 + r * 10}" r="1.8" fill="#1b2042"/>`).join('')).join('')}</g>`).join('')}
      <path d="M2580 ${F}L2540 ${F + 150}H3000L2990 ${F}Z" fill="#7fd9ea" opacity=".05" pointer-events="none"/><path d="M2290 ${F}H3400" stroke="${INK}" stroke-width="6"/>
      <g transform="translate(2255 0)">${A.box(-30, 112, 60, F - 110, '#c4cae6', 4)}<rect x="-22" y="122" width="44" height="${F - 132}" rx="3" fill="#aab2d6"/><rect x="-14" y="150" width="28" height="44" rx="3" fill="#8fd3e6" stroke="${INK}" stroke-width="3"/><path d="M-12 ${F - 210}v44" stroke="${INK}" stroke-width="7" stroke-linecap="round"/>
        <g transform="translate(44 300)">${A.box(-12, 0, 24, 38, '#262a47', 5)}<circle cy="12" r="4" fill="#7bd8b0"/><rect x="-7" y="22" width="14" height="8" rx="2" fill="#11142a"/></g>
        ${A.box(-90, 40, 180, 56, '#ffd84d', 8)}<text y="66" text-anchor="middle" class="sign">Server room</text><text y="86" text-anchor="middle" class="plate sm">Staff with a badge only</text></g>
      ${person('lin', A.desk(210, '#aeb4ea', '#6d74c0') + A.laptop(-50, '#cfe0ff') + A.mug(66, '#7fd9ea'))}
      ${cab(2630, 120, 'R01 NET', patch(-52, T + 12, 104, ['#5b8def', '#7bd8b0', '#5b8def', '#ffd84d']) + sw(-52, T + 52, 104) + patch(-52, T + 110, 104, ['#7bd8b0', '#5b8def']) + `<rect x="-52" y="${T + 150}" width="104" height="34" rx="4" fill="#5a2b3d" stroke="${INK}" stroke-width="3"/><text x="-44" y="${T + 172}" class="tag sm">fw01</text><circle class="led ok" cx="40" cy="${T + 167}" r="5" fill="#6fe3b0" stroke="${INK}" stroke-width="2.5"/>` + [T + 196, T + 236, T + 276, T + 316, T + 356].map(y => blank(-52, y, 104)).join(''))}
      <g class="spot" data-spot="rack" tabindex="0" role="button" aria-label="Look at the rack">${cab(2790, W2, 'R02 SERVERS', compute)}</g>
      ${cab(2945, 110, 'R03 POWER', ups(-48, T + 12, 96, 66) + ups(-48, T + 86, 96, 66) + [T + 162, T + 202, T + 242, T + 282, T + 322, T + 362].map(y => blank(-48, y, 96)).join(''))}</g>`;
  }
}
