// The cartoon: people, hands, furniture. Everything is drawn as SVG strings with one thick outline colour.
export const INK = '#2a1533';
const O = `stroke="${INK}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"`;

// A rounded arm, leg or finger with an outline.
export const limb = (d, color, w, cls = '') => `<g class="${cls}" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${d}" stroke="${INK}" stroke-width="${w + 9}"/><path d="${d}" stroke="${color}" stroke-width="${w}"/></g>`;
export const box = (x, y, w, h, fill, r = 8, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${O} ${extra}/>`;
const flat = (x, y, w, h, fill, r = 0, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`;

export const LOOKS = {
  you: { skin: '#e8a877', hair: '#3a2030', style: 'short', top: '#ffd84d', dark: '#e8b52a', legs: '#4a3a78' },
  sara: { skin: '#f6c7a4', hair: '#c4472f', style: 'long', top: '#3fb6a8', dark: '#2c8d83' },
  omar: { skin: '#b9774c', hair: '#2a1a22', style: 'bald', beard: true, top: '#f4efe6', dark: '#d8cdbb', tie: '#c4472f', glasses: true },
  jonas: { skin: '#fbd8bd', hair: '#f0b63e', style: 'messy', top: '#7a5cc9', dark: '#5c42a3', phones: true },
  mira: { skin: '#8d5637', hair: '#24141c', style: 'bun', top: '#ff7f6a', dark: '#dd5f4c' },
  lin: { skin: '#f3cba2', hair: '#23202f', style: 'bob', top: '#5b8def', dark: '#3f6cc4', glasses: true },
};
const HAIR = {
  short: ['', 'M-43-212C-50-262-20-272 4-268 38-270 50-240 43-208 38-222 30-232 18-236-4-228-26-232-34-232-40-224-42-218-43-212Z'],
  long: ['M-50-214C-58-280 58-280 50-214 50-180 60-150 52-128 30-116-30-116-52-128-60-150-50-180-50-214Z', 'M-43-206C-46-262 46-266 43-206 32-214 18-232 8-240-6-226-30-218-43-206Z'],
  bald: ['', 'M-44-196C-48-216-46-226-41-232-38-222-38-210-37-200ZM44-196C48-216 46-226 41-232 38-222 38-210 37-200Z'],
  messy: ['', 'M-45-204C-58-236-44-250-40-254-36-274-14-272-8-268 4-284 26-274 28-266 46-268 54-240 45-204 40-216 36-226 30-232 22-222 10-226 4-232-6-222-20-222-26-230-36-224-42-214-45-204Z'],
  bun: ['M-20-268a21 21 0 1 0 40 0 21 21 0 1 0-40 0Z', 'M-43-208C-46-264 46-264 43-208 34-230 18-240 0-240-18-240-34-230-43-208Z'],
  bob: ['M-50-212C-54-280 54-280 50-212 52-190 50-176 46-168L-46-168C-50-176-52-190-50-212Z', 'M-43-210C-42-262 42-262 43-210 40-222 36-228 32-230L-32-230C-38-226-42-218-43-210Z'],
};
const MOUTH = { ok: 'M-13-180Q0-170 13-180', happy: 'M-17-184Q0-160 17-184Z', sad: 'M-13-172Q0-184 13-172', worried: 'M-12-174q6-8 12 0t12 0' };
export function head(who, mood = 'ok') {
  const l = LOOKS[who], [back, front] = HAIR[l.style], h = l.hair;
  return `<g class="head"><g>${back && `<path d="${back}" fill="${h}" ${O}/>`}
    <circle cx="-42" cy="-202" r="10" fill="${l.skin}" ${O}/><circle cx="42" cy="-202" r="10" fill="${l.skin}" ${O}/>
    <path d="M-42-214C-42-254 42-254 42-214 42-180 26-158 0-158-26-158-42-180-42-214Z" fill="${l.skin}" ${O}/>
    ${l.beard ? `<path d="M-41-200C-38-170-24-154 0-154 24-154 38-170 41-200 34-190 24-190 14-192 6-196-6-196-14-192-24-190-34-190-41-200Z" fill="${h}"/>` : ''}
    <g class="eyes"><ellipse cx="-15" cy="-206" rx="4.6" ry="6.5" fill="${INK}"/><ellipse cx="17" cy="-206" rx="4.6" ry="6.5" fill="${INK}"/></g>
    <path d="${mood === 'sad' || mood === 'worried' ? 'M-24-219l14-5M26-219l-14-5' : 'M-23-221q8-5 15-1M25-221q-8-5-15-1'}" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>
    <path d="M1-202q6 8-1 10" fill="none" stroke="${INK}" stroke-width="3" stroke-linecap="round" opacity=".55"/>
    <path d="${MOUTH[mood]}" fill="${mood === 'happy' ? '#fff' : 'none'}" stroke="${l.beard ? '#f3d2c0' : INK}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${front}" fill="${h}" ${O}/>
    ${l.glasses ? `<g fill="#ffffff55" stroke="${INK}" stroke-width="4"><rect x="-31" y="-218" width="27" height="22" rx="8"/><rect x="4" y="-218" width="27" height="22" rx="8"/><path d="M-4-208h8"/></g>` : ''}
    ${l.phones ? `<path d="M-46-206C-50-282 50-282 46-206" fill="none" stroke="${INK}" stroke-width="13"/><path d="M-46-206C-50-282 50-282 46-206" fill="none" stroke="#ff7f6a" stroke-width="5"/>${box(-57, -218, 18, 34, '#ff7f6a', 8)}${box(39, -218, 18, 34, '#ff7f6a', 8)}` : ''}</g></g>`;
}
const torso = l => `<path d="M-20-160h40v18h-40Z" fill="${l.skin}" ${O}/><path d="M-44-128C-40-146-20-148 0-138 20-148 40-146 44-128L46-60C46-50-46-50-46-60Z" fill="${l.top}" ${O}/>${l.tie ? `<path d="M-7-138h14l-4 12 7 34-10 12-10-12 7-34Z" fill="${l.tie}" ${O} stroke-width="3.5"/>` : `<path d="M-18-143Q0-124 18-143" fill="none" stroke="${l.dark}" stroke-width="6" stroke-linecap="round"/>`}`;

// The player, standing at (0, 0).
export function player() {
  const l = LOOKS.you;
  return `<ellipse cx="0" cy="4" rx="58" ry="10" fill="${INK}" opacity=".18"/><g class="flip">
    <g class="leg a">${limb('M-18-62V-12', l.legs, 24)}<path d="M-34-10h30q12 0 12 14h-42Z" fill="#fff" ${O}/></g>
    <g class="leg b">${limb('M18-62V-12', l.legs, 24)}<path d="M2-10h30q12 0 12 14H2Z" fill="#fff" ${O}/></g>
    <g class="bob"><g class="arm a">${limb('M-42-122Q-60-96-54-70', l.dark, 20)}<circle cx="-54" cy="-62" r="11" fill="${l.skin}" ${O}/></g>
    ${torso(l)}<path d="M14-122h20v16H14Z" fill="#fff" stroke="${INK}" stroke-width="3.5"/><path d="M18-114h12" stroke="${INK}" stroke-width="3"/>
    <g class="arm b">${limb('M42-122Q60-96 54-70', l.dark, 20)}<circle cx="54" cy="-62" r="11" fill="${l.skin}" ${O}/></g>${head('you')}</g></g>`;
}
// A colleague behind a desk; (0, 0) is the floor under the chair.
export function seated(who, mood) {
  const l = LOOKS[who];
  return `<g transform="translate(0 -46)">${box(-46, -150, 92, 130, '#6b4a7d', 26)}${limb('M-42-122Q-62-92-40-66', l.dark, 20)}${limb('M42-122Q62-92 40-66', l.dark, 20)}${torso(l)}${head(who, mood)}</g>`;
}
export const face = (who, mood = 'ok') => `<svg class="face" viewBox="-62 -290 124 150" aria-hidden="true">${head(who, mood)}${`<path d="M-44-128C-40-146-20-148 0-138 20-148 40-146 44-128V-100H-44Z" fill="${LOOKS[who].top}" ${O}/>`}</svg>`;

export function desk(w, top = '#f6c66b', side = '#c98638') {
  return `${box(-w / 2 + 14, -96, 26, 96, side, 4)}${box(w / 2 - 40, -96, 26, 96, side, 4)}${box(-w / 2 + 34, -96, w - 68, 58, side, 4)}${box(-w / 2, -116, w, 24, top, 8)}`;
}
export const laptop = (x, col = '#efe7f7') => `<g transform="translate(${x} -116)">${box(-44, -58, 88, 54, col, 7)}<circle cx="0" cy="-32" r="7" fill="${INK}" opacity=".35"/>${box(-54, -8, 108, 9, '#cbb9dd', 4)}</g>`;
export const mug = (x, col) => `<g transform="translate(${x} -116)"><path d="M12-22h8q8 0 8 8t-8 8h-8" fill="none" ${O}/>${box(-12, -28, 26, 28, col, 5)}<path class="steam" d="M-4-38q-6-8 0-16M6-38q-6-8 0-16" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".7"/></g>`;
export const papers = x => `<g transform="translate(${x} -116)">${box(-26, -10, 52, 10, '#fff', 2)}${box(-22, -19, 50, 10, '#fff', 2)}</g>`;
export const plant = (x, y, s = 1) => `<g transform="translate(${x} ${y}) scale(${s})"><g class="sway" fill="#4fa37c" ${O}><path d="M0-50C-50-60-62-110-52-130-20-120-4-90 0-50Z"/><path d="M0-50C50-60 62-104 56-124 22-116 4-90 0-50Z"/><path d="M0-46C-24-90-16-140 0-160 18-138 22-90 0-46Z" fill="#6cc497"/></g><path d="M-30-54h60l-8 54h-44Z" fill="#e8715f" ${O}/></g>`;
export const lamp = x => `<g transform="translate(${x} 0)"><path d="M0 0V66" stroke="${INK}" stroke-width="5"/><path class="glow" d="M-70 104L-150 420H150L70 104Z" fill="#fff3b8" opacity=".13"/><path d="M-62 104Q-56 62 0 62T62 104Z" fill="#ffd84d" ${O}/><path d="M-20 106a20 12 0 0 0 40 0Z" fill="#fff8d6" ${O}/></g>`;
export function windowPane(x, y, w, h, night) {
  const sky = night ? '#1e1a45' : '#a9e0ef', b = night ? '#322b66' : '#7fb8d6', c = night ? '#ffd84d' : '#d5f1f6'; let s = '';
  for (let i = 0, bx = 0; bx < w - 20; i++) { const bw = 38 + (i * 37 % 34), bh = 50 + (i * 61 % 96); s += flat(x + bx, y + h - bh, Math.min(bw, w - bx), bh, i % 2 ? b : b + 'cc'); for (let k = 0; k < 3; k++) if ((i + k) % 3) s += flat(x + bx + 9, y + h - bh + 12 + k * 22, 8, 10, c) + flat(x + bx + 23, y + h - bh + 12 + k * 22, 8, 10, c, 0, `opacity="${(i * k) % 2 ? .4 : 1}"`); bx += bw; }
  return `<g>${flat(x, y, w, h, sky, 10)}${night ? `<circle cx="${x + w - 60}" cy="${y + 48}" r="22" fill="#fff3c9"/><circle cx="${x + w - 50}" cy="${y + 42}" r="20" fill="${sky}"/>` : `<g class="cloud" fill="#fff" opacity=".9"><ellipse cx="${x + 80}" cy="${y + 52}" rx="38" ry="14"/><ellipse cx="${x + 100}" cy="${y + 42}" rx="24" ry="15"/></g>`}${s}
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="none" stroke="${INK}" stroke-width="15"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="none" stroke="#fff4ec" stroke-width="7"/><path d="M${x + w / 2} ${y}V${y + h}" stroke="${INK}" stroke-width="13"/><path d="M${x + w / 2} ${y}V${y + h}" stroke="#fff4ec" stroke-width="6"/>${box(x - 14, y + h + 2, w + 28, 14, '#fff4ec', 5)}</g>`;
}
// One server in a rack. State: ok, warn, bad, off.
export function unit(x, y, w, name, state = 'ok', h = 34) {
  // One rack server: steel bezel, rack ears, drive bays with activity lights, a label and a status light.
  const led = { ok: '#6fe3b0', warn: '#ffd84d', bad: '#ff5d5d', off: '#55456b' }[state], on = state !== 'off', big = w >= 200;
  const n = Math.max(2, Math.min(big ? 8 : 3, Math.floor((w - (big ? 300 : 110)) / 30))), bw = big ? 34 : 15, gap = big ? 8 : 5, bx = x + (big ? 26 : 13);
  const bays = Array.from({ length: n }, (_, i) => { const X = bx + i * (bw + gap); return `<rect x="${X}" y="${y + 6}" width="${bw}" height="${h - 12}" rx="2" fill="#20243d" stroke="#151829" stroke-width="2"/><rect class="${on ? 'act' : ''}" style="animation-delay:-${(i * .37 + name.length * .11) % 1.3}s" x="${X + 3}" y="${y + h - 11}" width="${big ? 8 : 4}" height="3" rx="1" fill="${on ? '#7fd9ea' : '#3a3550'}"/>`; }).join('');
  return `<g class="srv"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#3a4068" stroke="${INK}" stroke-width="3"/><rect x="${x + 2}" y="${y + 2}" width="${w - 4}" height="3" rx="1.5" fill="#545b8c"/>
    <rect x="${x - 5}" y="${y + 3}" width="7" height="${h - 6}" rx="2" fill="#262a47"/><rect x="${x + w - 2}" y="${y + 3}" width="7" height="${h - 6}" rx="2" fill="#262a47"/>${bays}
    <text x="${x + w - (big ? 46 : 30)}" y="${y + h / 2 + 5}" text-anchor="end" class="tag">${name}</text>${on ? `<circle class="halo ${state}" cx="${x + w - (big ? 24 : 15)}" cy="${y + h / 2}" r="${big ? 14 : 10}" fill="${led}" opacity=".28"/>` : ''}<circle class="led ${state}" cx="${x + w - (big ? 24 : 15)}" cy="${y + h / 2}" r="${big ? 8 : 5.5}" fill="${led}" stroke="${INK}" stroke-width="2.5"/></g>`;
}

// ---- hands, close up ----
const SK = LOOKS.you.skin, SL = LOOKS.you.top, SD = '#c9824f';
const nail = (x, y, a = 0) => `<ellipse cx="${x}" cy="${y}" rx="8" ry="10" fill="#ffd9bf" stroke="${SD}" stroke-width="2.5" transform="rotate(${a} ${x} ${y})"/>`;
// Two hands on a keyboard, seen from above. Fingers carry data-f so that typing can move them.
export function typing() {
  const rows = [14, 14, 13, 12]; let k = '';
  rows.forEach((n, r) => { for (let i = 0; i < n; i++) k += `<rect class="key" data-k="${r}-${i}" x="${232 + r * 13 + i * 53}" y="${26 + r * 37}" width="46" height="31" rx="7" fill="${(r === 2 && i === n - 1) || (r === 0 && i === 0) ? '#ff7f6a' : '#fff4ec'}" stroke="${INK}" stroke-width="4"/>`; });
  k += `<rect class="key" data-k="space" x="420" y="174" width="330" height="31" rx="7" fill="#fff4ec" stroke="${INK}" stroke-width="4"/>`;
  const hand = m => `<g transform="translate(${m ? 742 : 438} 0) scale(${m ? -1 : 1} 1)">${limb('M-150 330L-52 214', SL, 96)}${limb('M-66 232L-40 204', SK, 62)}
    ${[[-64, 178, -92, 112], [-36, 160, -44, 82], [-6, 156, 4, 78], [22, 166, 44, 98]].map(([a, b, c, d], i) => `<g class="finger" data-f="${m ? 7 - i : i}">${limb(`M${a} ${b}L${c} ${d}`, SK, 27)}${nail(c, d - 2, (i - 1.5) * 10)}</g>`).join('')}
    <path d="M-88 190Q-84 148-30 146 36 144 44 186 46 236 0 252-60 262-88 190Z" fill="${SK}" ${O}/>
    <path d="M-62 160l-3-12M-34 152l-2-14M-6 152l1-14M20 162l5-12" stroke="${SK}" stroke-width="24"/>
    <g class="finger thumb" data-f="8">${limb('M24 214L78 186', SK, 28)}${nail(80, 184, 70)}</g></g>`;
  return `<svg class="typing" viewBox="180 0 820 262" preserveAspectRatio="xMidYMax meet" aria-hidden="true"><rect x="204" y="6" width="772" height="216" rx="20" fill="#8f7bb0" ${O}/>${k}${hand(false)}${hand(true)}</svg>`;
}
// A hand holding something between thumb and finger; the tip is at (0, 0).
export const pinch = item => `${limb('M610 1058L120 190', SL, 120)}${limb('M132 212L104 160', SK, 74)}${limb('M86 176L10 118Q-8 96 -4 60', SK, 32)}${item}
  <path d="M58 118Q92 74 142 104 178 134 158 190 128 226 86 198 44 166 58 118Z" fill="${SK}" ${O}/>
  ${limb('M140 118Q104 74 72 92', SK, 32)}${limb('M118 100Q74 46 44 68', SK, 32)}${limb('M94 98Q60 24 12 52', SK, 32)}${nail(14, 52, -60)}`;
export const pointing = () => `${limb('M610 1058L120 190', SL, 120)}${limb('M132 212L104 160', SK, 74)}${limb('M88 116L8 14', SK, 34)}${nail(6, 12, -38)}
  <path d="M58 118Q92 74 142 104 178 134 158 190 128 226 86 198 44 166 58 118Z" fill="${SK}" ${O}/>${limb('M148 128Q112 100 88 128', SK, 30)}${limb('M140 156Q104 128 82 154', SK, 30)}${limb('M126 182Q96 158 78 178', SK, 28)}`;
export const powerPlug = c => `<g><path d="M0 40Q-6 200-300 700" fill="none" stroke="${INK}" stroke-width="27"/><path d="M0 40Q-6 200-300 700" fill="none" stroke="${c}" stroke-width="17"/><path d="M-9-34v22M9-34v22" stroke="${INK}" stroke-width="9" stroke-linecap="round"/><path d="M-9-33v20M9-33v20" stroke="#ffd84d" stroke-width="4"/>${box(-23, -14, 46, 66, c, 9)}<path d="M-10 10h20M-10 22h20" stroke="${INK}" stroke-width="4" stroke-linecap="round"/></g>`;
export const netPlug = c => `<g><path d="M0 40Q-6 200-300 700" fill="none" stroke="${INK}" stroke-width="21"/><path d="M0 40Q-6 200-300 700" fill="none" stroke="${c}" stroke-width="12"/><path d="M-6-22h12v14H-6Z" fill="#fff" ${O} stroke-width="4"/>${box(-19, -14, 38, 48, '#dff3fa', 5)}<path d="M-10-10v14M-3-10v14M4-10v14M11-10v14" stroke="#e8a02e" stroke-width="3"/>${box(-14, 26, 28, 30, c, 6)}</g>`;
