// The workstation: a terminal, a small text editor and the side panels.
import { typing, face } from './art.js';
import { PEOPLE } from '../tickets.js';
import { KIND_OF } from './kinds.js';
import { mapView, loadView } from './panels.js';
import { save, keep } from './store.js';

const FINGER = Object.fromEntries(['`1qaz', '2wsx', '3edc', '45rtfgvb', '67yuhjnm', '8ik,', '9ol.', "0p;/-['=]\\"].flatMap((k, i) => [...k].map(c => [c, i])));
const ROWS = ['`1234567890-=\\', 'qwertyuiop[]\\\\', "asdfghjkl;'\\\\", 'zxcvbnm,./\\\\'];
const calm = matchMedia('(prefers-reduced-motion: reduce)');

export class Desk {
  constructor(root, k) {   // hooks: session(), close(), check(), again()
    this.root = root; this.k = k; this.hist = []; this.buf = []; this.hi = null; this.tab = 'ticket';
    root.innerHTML = `<div class="bar"><button type="button" class="btn ghost" data-a="close">Leave the desk</button><h2 class="grow"></h2><span class="clock" aria-label="Office time"></span><button type="button" class="btn primary" data-a="check">Check my work</button></div>
      <div class="tabs" role="tablist" aria-label="Desk"><button type="button" role="tab" data-tab="term" class="only-small">Terminal</button><button type="button" role="tab" data-tab="ticket">Ticket</button><button type="button" role="tab" data-tab="map">Map</button><button type="button" role="tab" data-tab="load">Load</button><button type="button" role="tab" data-tab="notes">Notes</button></div>
      <div class="term"><div class="out" role="log" aria-label="Terminal output" tabindex="0"></div><div class="edit" hidden><div class="ebar"><b></b><span>Ctrl+S saves and closes</span></div><textarea spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="File contents"></textarea><p class="eerr" role="alert"></p><div class="ebtn"><button type="button" class="btn small primary" data-a="save">Save and close</button><button type="button" class="btn small ghost" data-a="drop">Close without saving</button></div></div></div>
      <div class="side" role="tabpanel"></div><div class="hands">${typing()}</div>`;
    const q = s => root.querySelector(s); this.out = q('.out'); this.side = q('.side'); this.ed = q('.edit'); this.ta = q('textarea'); this.handsEl = q('.hands');
    this.out.innerHTML = '<div class="hist"></div><div class="line"><label for="cmd"></label><input id="cmd" type="text" spellcheck="false" autocapitalize="off" autocorrect="off" autocomplete="off" enterkeyhint="go" aria-label="Command"></div>';
    this.histEl = q('.hist'); this.ps = q('label'); this.in = q('input');
    root.addEventListener('click', e => { const a = e.target.closest('[data-a]')?.dataset.a, t = e.target.closest('[data-tab]')?.dataset.tab; if (t) { this.show(t); if (e.detail && innerWidth > 900 && t !== 'notes') (this.edit ? this.ta : this.in).focus({ preventScroll: true }); } if (a === 'close') k.close(); if (a === 'check') k.check(); if (a === 'save') this.done(true); if (a === 'drop') this.done(false); if (a === 'again') k.again(); if (a === 'hint') this.hint(); });
    this.out.addEventListener('mouseup', () => { if (!String(getSelection())) this.in.focus({ preventScroll: true }); });
    this.in.addEventListener('keydown', e => this.key(e)); this.in.addEventListener('paste', e => this.paste(e));
    this.ta.addEventListener('keydown', e => { this.press(e.key); if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); this.done(true); } if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); this.ta.setRangeText('  ', this.ta.selectionStart, this.ta.selectionEnd, 'end'); } });
  }
  get s() { return this.k.session(); }
  open() {
    const s = this.s; this.root.querySelector('h2').textContent = s.t.title;
    const none = KIND_OF(s.t.id) === 'none', load = KIND_OF(s.t.id) === 'shop'; this.root.querySelector('[data-tab=map]').hidden = none; this.root.querySelector('[data-tab=load]').hidden = !load;
    if (this.last !== s) { this.last = s; this.hist = []; this.buf = []; this.hi = null; this.ed.hidden = true; this.edit = null; this.histEl.textContent = ''; this.print('Northbeam workstation. Type help to see what is here.\n', 'dim'); for (const x of s.shown ?? []) this.echo(x.p, x.c, x.out); this.tab = 'ticket'; }
    this.show(this.tab); this.prompt(); this.tick(); setTimeout(() => (this.edit ? this.ta : this.in).focus({ preventScroll: true }), 30);
  }
  show(t) {
    this.tab = t; this.root.dataset.tab = t;
    for (const b of this.root.querySelectorAll('[role=tab]')) b.setAttribute('aria-selected', b.dataset.tab === t);
    if (t !== 'term') this.panel(true); else this.in.focus();
  }
  panel(force) {
    const s = this.s, t = this.tab; if (!s) return;
    if (t === 'map' || t === 'load') { const h = t === 'map' ? mapView(s, calm.matches) : loadView(s, this.hist), key = h; if (force || key !== this.shown) { this.shown = key; const y = this.side.scrollTop; this.side.innerHTML = h; this.side.scrollTop = y; } return; }
    if (!force) return; this.shown = null;
    if (t === 'notes') {
      this.side.innerHTML = `<h3>Hint</h3><div class="hint">${s.t.hint ? s.hinted ? '<p></p>' : '<p class="note">There is one hint for this ticket. Using it lowers your grade by one step.</p><button type="button" class="btn small" data-a="hint">Show the hint</button>' : '<p class="note">No hint for this one. Your colleagues may know something: leave the desk and ask them.</p>'}</div><h3><label for="mine">My notes</label></h3><textarea id="mine" spellcheck="false" placeholder="Commands to remember, things you found"></textarea><h3>Start over</h3><p class="note">Puts this ticket back to how it was when it arrived.</p><button type="button" class="btn small ghost" data-a="again">Restart this ticket</button>`;
      if (s.hinted && s.t.hint) this.side.querySelector('.hint p').textContent = s.t.hint;
      const n = this.side.querySelector('#mine'); n.value = save.notes; n.oninput = () => { save.notes = n.value; keep(); };
    } else this.side.innerHTML = ticketCard(s.t);
  }
  hint() { this.s.hinted = true; this.k.changed(); this.panel(true); }
  tick() { const s = this.s; if (!s) return; this.hist.push({ fail: s.w.last.fail }); if (this.hist.length > 90) this.hist.shift(); this.root.querySelector('.clock').textContent = s.w.clock(); this.panel(); }
  prompt() { this.ps.textContent = this.buf.length ? '> ' : this.s.sh.prompt(); }
  print(t, cls) { if (!t) return; const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = t.replace(/\n$/, ''); this.histEl.append(d); while (this.histEl.childElementCount > 500) this.histEl.firstChild.remove(); }
  echo(p, c, out) { const d = document.createElement('div'), b = document.createElement('b'); b.textContent = p; d.append(b, c); this.histEl.append(d); this.print(out); }
  scroll() { this.out.scrollTop = this.out.scrollHeight; }
  key(e) {
    const v = this.in.value, H = this.s.sh.history; this.press(e.key);
    if (e.ctrlKey && !e.altKey && !e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'c' && !String(getSelection())) { e.preventDefault(); this.echo(this.ps.textContent, v + '^C', ''); this.buf = []; this.in.value = ''; this.prompt(); this.scroll(); }
      if (k === 'l') { e.preventDefault(); this.histEl.textContent = ''; }
      if (k === 'd' && !v) { e.preventDefault(); if (this.s.sh.stack.length > 1) this.enter(this.s.sh.mode === 'psql' ? '\\q' : 'exit'); }
      if (k === 'u') { e.preventDefault(); this.in.value = v.slice(this.in.selectionStart); this.in.setSelectionRange(0, 0); }
      return;
    }
    if (e.key === 'Enter') { e.preventDefault(); this.in.value = ''; this.enter(v); }
    else if (e.key === 'Tab' && !e.shiftKey && v) { e.preventDefault(); this.complete(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); if (!H.length) return; if (this.hi === null) { if (e.key === 'ArrowDown') return; this.hi = H.length; this.draft = v; } this.hi = Math.max(0, this.hi + (e.key === 'ArrowUp' ? -1 : 1)); if (this.hi >= H.length) { this.hi = null; this.in.value = this.draft; } else this.in.value = H[this.hi]; }
    else if (e.key.length === 1) this.hi = null;
  }
  complete() {
    const i = this.in.selectionStart, v = this.in.value, r = this.s.sh.complete(v.slice(0, i)); if (!r.opts.length) return;
    if (r.pre.length > r.word.length) { this.in.value = v.slice(0, i - r.word.length) + r.pre + v.slice(i); const n = i - r.word.length + r.pre.length; this.in.setSelectionRange(n, n); }
    else if (r.opts.length > 1) { this.echo(this.ps.textContent, v, r.opts.slice(0, 80).map(o => o.replace(/^.*\/(?=.)/, '')).join('  ')); this.scroll(); }
  }
  paste(e) {
    const t = e.clipboardData.getData('text').replace(/\r/g, ''); if (!t.includes('\n')) return; e.preventDefault();
    const L = (this.in.value + t).split('\n'); this.in.value = ''; const rest = L.pop(); for (const l of L) { if (this.edit) break; this.enter(l); } if (!this.edit) this.in.value = rest;
  }
  enter(line) {
    this.hi = null; const p = this.ps.textContent; this.buf.push(line); const all = this.buf.join('\n');
    if (this.s.sh.incomplete(all) && this.buf.length < 200) { this.echo(p, line, ''); this.prompt(); return this.scroll(); }
    this.buf = []; let r; try { r = this.s.run(all); } catch (x) { console.error(x); r = { out: 'The simulator could not run this command. Try writing it another way.\n' }; }
    if (r.clear) { this.histEl.textContent = ''; if (r.out) this.print(r.out); } else this.echo(p, line, r.out);
    if (r.edit) this.nano(r.edit); this.prompt(); this.scroll(); this.k.changed(); this.tick();
  }
  nano(ed) { this.edit = ed; this.ed.hidden = false; this.ed.querySelector('b').textContent = ed.path ?? ed.name ?? 'edit'; this.ta.value = ed.text; this.ta.scrollTop = 0; this.ed.querySelector('.eerr').textContent = ''; this.ta.focus(); this.ta.setSelectionRange(0, 0); }
  done(yes) {
    if (!this.edit) return; if (yes) { let t = this.ta.value; if (t && !t.endsWith('\n')) t += '\n'; const r = this.s.save(this.edit, t); if (r) { this.ed.querySelector('.eerr').textContent = r; return; } }
    this.edit = null; this.ed.hidden = true; this.k.changed(); this.in.focus(); this.scroll();
  }
  press(key) {
    if (calm.matches || !this.handsEl.offsetHeight) return; const c = key.toLowerCase(), f = key === ' ' ? 8 : key === 'Enter' || key === 'Backspace' ? 7 : FINGER[c]; if (f === undefined) return;
    const r = ROWS.findIndex(x => x.includes(c)), id = key === ' ' ? 'space' : key === 'Enter' ? '2-12' : key === 'Backspace' ? '0-13' : r < 0 ? null : `${r}-${ROWS[r].indexOf(c)}`;
    for (const el of [this.handsEl.querySelector(`[data-f="${f}"]`), id && this.handsEl.querySelector(`[data-k="${id}"]`)]) if (el) { el.classList.add('down'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('down'), 110); }
  }
}
export function ticketCard(t) {
  const e = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;'), p = PEOPLE[t.from];
  return `<article class="ticket"><header>${face(t.from, 'worried')}<div><b>${p.name}</b><span>${p.role}</span></div><em class="prio ${t.prio.toLowerCase()}">${t.prio}</em></header><h3>${e(t.title)}</h3><p>${e(t.text)}</p><h4>Done when</h4><ul>${t.want.map(x => `<li>${e(x)}</li>`).join('')}</ul></article>`;
}
