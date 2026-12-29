// Close-up of the rack: slide the server in, connect power and network, switch it on.
import * as A from './art.js';
const INK = A.INK;
const OUT = { A: [[132, 300], [132, 372], [132, 444]], B: [[1068, 300], [1068, 372], [1068, 444]] };
const PORTS = Array.from({ length: 24 }, (_, i) => ({ n: i + 1, x: 372 + Math.floor(i / 2) * 41, y: i % 2 ? 180 : 138 }));
const FREE = [14, 18, 22];
const TEXT = [
  ['Slide the server into the empty space', 'Click the empty space in the rack.'],
  ['Connect the first power supply', 'Strip A and strip B are two separate circuits. Click a free socket.'],
  ['Connect the second power supply', 'Same choice again. Click a free socket.'],
  ['Connect the network cable', 'Ports 14, 18 and 22 are free on the switch. You can change the port later, here or on the switch.'],
  ['Switch it on', 'Press the power button on web03.'],
];
export class Hands {
  constructor(root, { done, close, used }) {
    Object.assign(this, { root, done, used }); this.reset();
    root.innerHTML = `<div class="bar"><button type="button" class="btn ghost" data-a="close">Back to the office</button><div class="grow"><h2 tabindex="-1"></h2><p></p></div><button type="button" class="btn ghost" data-a="undo">Undo last step</button></div>
      <svg class="bench" viewBox="0 0 1200 760" preserveAspectRatio="xMidYMid meet" role="group" aria-label="The rack, close up"></svg>`;
    this.svg = root.querySelector('svg'); this.h = root.querySelector('h2'); this.p = root.querySelector('p');
    root.querySelector('[data-a=close]').onclick = close; root.querySelector('[data-a=undo]').onclick = () => this.undo();
    this.svg.addEventListener('pointermove', e => { const q = this.at(e); this.hand(q.x, q.y); });
    this.svg.addEventListener('click', e => { const t = e.target.closest('[data-t]'); if (t) this.use(t.dataset.t); });
    this.svg.addEventListener('keydown', e => { const t = e.target.closest?.('[data-t]'); if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); this.use(t.dataset.t); } });
    this.svg.addEventListener('focusin', e => { const b = e.target.closest('[data-t]')?.getBBox(); if (b) this.hand(b.x + b.width / 2, b.y + b.height / 2); });
  }
  reset() { this.s = { step: 0, power: [], port: 0, on: false }; }
  // Opens on what is already done, so a cable can be moved later.
  open(rack) { this.reset(); if (rack?.done) this.s = { step: 5, power: rack.power.map((c, i) => c + (rack.power.indexOf(c) === i ? 0 : 1)), port: rack.port, on: true }; this.draw(); this.h.focus(); }
  at(e) { const p = this.svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; return p.matrixTransform(this.svg.getScreenCTM().inverse()); }
  hand(x, y) { this.pos = [x, y]; this.g?.setAttribute('transform', `translate(${x} ${y})`); }
  use(t) {
    const s = this.s, [k, v] = t.split(':');
    if (k === 'slot' && s.step === 0) s.step = 1;
    else if (k === 'out' && (s.step === 1 || s.step === 2) && !s.power.includes(v)) { s.power.push(v); s.step++; }
    else if (k === 'port' && s.step === 3) { s.port = +v; s.step = s.on ? 5 : 4; if (s.on) this.finish(); }
    else if (k === 'btn' && s.step === 4) { s.on = true; s.step = 5; this.finish(); }
    else if (k === 'move' && s.step === 5) { s.port = 0; s.step = 3; }
    this.draw();
  }
  undo() { const s = this.s; if (s.on) { if (s.step === 5) { s.port = 0; s.step = 3; } } else if (s.step > 0) { s.step--; if (s.step === 3) s.port = 0; if (s.step === 1 || s.step === 2) s.power.length = s.step - 1; } this.draw(); }
  finish() { this.done({ power: this.s.power.map(p => p[0]), port: this.s.port }); }
  draw() {
    const s = this.s, [t, d] = TEXT[s.step] ?? ['web03 is running', `It is connected to switch port ${s.port}. Go back to your desk and open its console: console web03`];
    this.h.textContent = t; this.p.textContent = d; this.root.querySelector('[data-a=undo]').disabled = s.step === 0;
    this.root.querySelector('[data-a=undo]').textContent = s.step === 5 ? 'Move network cable' : 'Undo last step';
    const hot = (t, label, body, on) => on ? `<g class="hot" data-t="${t}" tabindex="0" role="button" aria-label="${label}">${body}</g>` : body;
    const cable = (x1, y1, x2, y2, c, sag = 60, w = 13) => { const p = `M${x1} ${y1}C${x1} ${y1 + sag} ${x2} ${y2 + sag} ${x2} ${y2}`; return `<path d="${p}" fill="none" stroke="${INK}" stroke-width="${w + 9}" stroke-linecap="round"/><path d="${p}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round"/>`; };
    const strip = k => { const x = OUT[k][0][0]; return `${A.box(x - 46, 176, 92, 420, k === 'A' ? '#ff7f6a' : '#5b8def', 14)}<circle cx="${x}" cy="220" r="27" fill="#fff4ec" stroke="${INK}" stroke-width="5"/><text x="${x}" y="231" text-anchor="middle" class="big">${k}</text>
      ${OUT[k].map(([x, y], i) => hot(`out:${k}${i}`, `Strip ${k}, socket ${i + 1}`, `${A.box(x - 29, y - 27, 58, 54, '#fff4ec', 12, 'class="ring"')}<path d="M${x - 9} ${y - 8}v16M${x + 9} ${y - 8}v16" stroke="${INK}" stroke-width="7" stroke-linecap="round"/>`, (s.step === 1 || s.step === 2) && !s.power.includes(k + i))).join('')}<text x="${x}" y="566" text-anchor="middle" class="lab">circuit ${k}</text>`; };
    const lit = s.on ? 'ok' : 'off', y3 = 430;
    this.svg.innerHTML = `<rect x="-600" y="-400" width="2400" height="1600" fill="#1d2240"/>${Array.from({ length: 26 }, (_, i) => `<path d="M${i * 120 - 400} -400V1200" stroke="#262c52" stroke-width="4"/>`).join('')}<path d="M-600 30H1800M-600 52H1800" stroke="#7a83b8" stroke-width="4" opacity=".6"/>
      ${A.box(230, 40, 740, 900, '#12152b', 14)}${A.box(268, 74, 664, 900, '#0a0c1c', 6)}
      ${[...Array(15)].map((_, i) => `<rect x="245" y="${96 + i * 46}" width="8" height="8" rx="1" fill="#262a47"/><rect x="947" y="${96 + i * 46}" width="8" height="8" rx="1" fill="#262a47"/>`).join('')}
      ${A.box(280, 92, 640, 126, '#2c4f8a', 8)}<text x="296" y="150" class="tag l">sw01</text>
      ${PORTS.map(p => { const free = FREE.includes(p.n) && p.n !== s.port; return hot(`port:${p.n}`, `Switch port ${p.n}`, `<rect class="ring" x="${p.x - 16}" y="${p.y - 15}" width="32" height="30" rx="5" fill="${free ? '#fff4ec' : '#2a1533'}" stroke="${INK}" stroke-width="4"/>${free ? `<text x="${p.x}" y="${p.y + 6}" text-anchor="middle" class="num">${p.n}</text>` : ''}`, free && s.step === 3); }).join('')}
      ${PORTS.filter(p => this.used().includes(p.n)).map((p, i) => cable(p.x, p.y, 300 + (i * 23) % 60, 262, ['#7bd8b0', '#7fd9ea', '#cdb8f5'][i % 3], 34, 8)).join('')}
      ${[['web01', 270], ['web02', 340]].map(([n, y]) => A.unit(280, y, 640, n, 'ok', 58)).join('')}
      ${s.step === 0 ? hot('slot:1', 'Empty space in the rack', `<rect class="ring" x="284" y="${y3}" width="632" height="72" rx="8" fill="#ffd84d22" stroke="#ffd84d" stroke-width="5" stroke-dasharray="16 12"/><text x="600" y="${y3 + 45}" text-anchor="middle" class="tag l">empty</text>`, true)
      : `<g class="${s.step === 1 ? 'slidein' : ''}">${A.box(280, y3, 640, 72, '#3a4068', 8)}${[...Array(6)].map((_, i) => `<rect x="${372 + i * 50}" y="${y3 + 16}" width="40" height="40" rx="5" fill="#20243d" stroke="${INK}" stroke-width="4"/>`).join('')}<text x="700" y="${y3 + 44}" class="tag l">web03</text>
        <circle class="led ${lit}" cx="800" cy="${y3 + 36}" r="8" fill="${s.on ? '#6fe3b0' : '#55456b'}" stroke="${INK}" stroke-width="4"/>
        ${hot('btn:1', 'Power button of web03', `<circle class="ring" cx="858" cy="${y3 + 36}" r="24" fill="${s.on ? '#7bd8b0' : '#ff7f6a'}" stroke="${INK}" stroke-width="5"/><path d="M850 ${y3 + 30}a11 11 0 1 0 16 0M858 ${y3 + 23}v13" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>`, s.step === 4)}</g>`}
      ${A.unit(280, 524, 640, 'db01', 'ok', 58)}${A.unit(280, 594, 640, 'lb01', 'ok', 58)}
      ${strip('A')}${strip('B')}
      ${s.power.map((p, i) => { const [x, y] = OUT[p[0]][p[1]]; return cable(330 + i * 26, y3 + 60, x, y + 14, '#3b2a55', 120) + `<g transform="translate(${x} ${y + 6}) scale(.8)">${A.box(-23, -20, 46, 44, '#3b2a55', 9)}</g>`; }).join('')}
      ${s.port ? (p => cable(630, y3 + 14, p.x, p.y + 8, '#ffd84d', 60, 10) + A.box(p.x - 11, p.y - 9, 22, 22, '#ffd84d', 4))(PORTS[s.port - 1]) : ''}
      <g class="hand" pointer-events="none"><g class="${s.step === 0 ? '' : 'in'}">${s.step === 0 ? this.carry() : s.step < 3 ? A.pinch(A.powerPlug('#3b2a55')) : s.step === 3 ? A.pinch(A.netPlug('#ffd84d')) : s.step === 4 ? A.pointing() : `<g transform="translate(60 60)">${A.pointing()}</g>`}</g></g>`;
    this.g = this.svg.querySelector('.hand'); this.hand(...(this.pos ?? [620, 600]));
  }
  // Both hands hold the server.
  carry() {
    const skin = A.LOOKS.you.skin, sl = A.LOOKS.you.top, arm = m => `<g transform="scale(${m} 1)">${A.limb('M360 1100L322 130', sl, 112)}${A.limb('M322 120L318 80', skin, 72)}<path d="M276 34q0-30 44-30 50 0 50 46 0 50-48 50-46 0-46-40Z" fill="${skin}" stroke="${INK}" stroke-width="5"/>${[-34, -10, 14].map((y, i) => A.limb(`M330 ${y + 24}L290 ${y + 20}`, skin, 22)).join('')}</g>`;
    return `<g transform="scale(.94)">${A.box(-320, -36, 640, 72, '#3a4068', 8)}${[...Array(6)].map((_, i) => `<rect x="${-228 + i * 50}" y="-20" width="40" height="40" rx="5" fill="#20243d" stroke="${INK}" stroke-width="4"/>`).join('')}<text x="100" y="8" class="tag l">web03</text><circle cx="258" cy="0" r="24" fill="#ff7f6a" stroke="${INK}" stroke-width="5"/>${arm(1)}${arm(-1)}</g>`;
  }
}
