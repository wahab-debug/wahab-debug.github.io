// Ties the office, the desk, the rack and the ticket board together.
import { Session } from './game.js';
import { TICKETS, LEVELS, PEOPLE } from './tickets.js';
import { Office } from './ui/office.js';
import { Desk, ticketCard } from './ui/desk.js';
import { Hands } from './ui/hands.js';
import { health } from './ui/panels.js';
import { face } from './ui/art.js';
import { save, keep } from './ui/store.js';

const $ = s => document.querySelector(s), esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ICON = { yes: '<svg class="ic yes" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11"/><path d="M6.5 12.5l3.5 3.5 7.5-8"/></svg>', no: '<svg class="ic no" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11"/><path d="M8 8l8 8M16 8l-8 8"/></svg>' };
const best = (a, b) => [a, b].filter(Boolean).sort()[0];
const byId = id => TICKETS.find(t => t.id === id), ofLevel = n => TICKETS.filter(t => t.level === n);
const levelDone = n => ofLevel(n).every(t => save.grades[t.id]);
const numOf = t => ofLevel(t.level).indexOf(t) + 1;
const job = () => (LEVELS.find(l => !levelDone(l.n)) ?? { job: 'Head of platform' }).job;
const next = () => { const i = TICKETS.indexOf(ses.t); return [...TICKETS.slice(i + 1), ...TICKETS.slice(0, i)].find(t => !save.grades[t.id]); };

let ses, view = 'levels', office, desk, hands;

function load(id, fresh) {
  if (fresh) delete save.logs[id];
  const old = save.logs[id];
  try { ses = old ? Session.replay(id, old.log, old.hinted) : new Session(id); } catch (e) { console.error(e); ses = new Session(id); }
  ses.done = !!old?.done; save.cur = id; keep(); hud();
}
function changed() { if (ses.log.length || ses.hinted) save.logs[ses.t.id] = { log: ses.log, hinted: ses.hinted, done: ses.done }; keep(); }
function hud() { $('#job').textContent = job(); $('#now').innerHTML = `<span>Stage ${ses.t.level}, ${LEVELS[ses.t.level - 1].name} · Level ${numOf(ses.t)} of ${ofLevel(ses.t.level).length}</span><b>${esc(ses.t.title)}</b>`; }
function go(v) {
  view = v; for (const k of ['levels', 'office', 'desk', 'hands']) $('#' + k).hidden = k !== v; $('#hud').hidden = v !== 'office'; office.on = v === 'office'; office.keys.clear();
  if (v === 'office') { office.size(); office.refresh(); } if (v === 'desk') desk.open(); if (v === 'hands') hands.open(ses.w.rack); if (v === 'levels') levels();
}

// ---- the office ----
const units = () => ['web01', 'web02', 'web03', 'db01', 'lb01', 'hv01', 'ns01', 'files01', 'app01', 'ci01', 'gpu01', 'bot01'].map(n => ses.w.hosts[n]).filter(h => h && (h.name !== 'web03' || !ses.w.rack || ses.w.rack.done)).map(h => ({ name: h.name, state: health(ses.w, h) }));
const screen = () => { const own = ses.w.status?.(); if (own) return own; const m = ses.w.last, ok = m.fail < .01 && m.p95 < 1000, f = Math.round(m.fail * 100); return { title: 'Shop status', ok, big: ok ? 'All good' : m.fail >= .01 ? f + '% errors' : 'Slow', small: ok ? `${Math.round(m.legit + m.bot)} requests a second` : m.stop ? `Problem at: ${m.stop === 'web' ? 'web servers' : m.stop}` : '' }; };
const night = () => !!ses.t.night || ses.t.id === 'night-page';
function act(id) {
  const t = ses.t;
  if (id === 'desk') return go('desk');
  if (id === 'board') return go('levels');
  if (id === 'rack') {
    if (t.scene === 'rack') return go('hands');
    const odd = units().filter(u => u.state !== 'ok'); const say = { bad: 'a red light', warn: 'a yellow light', off: 'no light at all' };
    return office.say('rack', odd.length ? `Most lights are green. ${odd.map(u => `${u.name} has ${say[u.state]}`).join(', ')}.` : 'All lights are green. Nothing to do by hand here today.');
  }
  const more = ses.done ? null : { label: 'Read the ticket again', go: () => paper(false) };
  office.say(id, ses.done ? (id === t.from ? 'It works again. Thank you, that was quick!' : 'Nice work on that ticket. The board has more.') : t.talk[id] ?? 'I do not know much about this one. Did you ask the others?', id === t.from ? more : null);
}

// ---- dialogs ----
const dlg = $('#dlg');
function show(html, cls) { dlg.className = cls; dlg.innerHTML = html; if (!dlg.open) dlg.showModal(); dlg.scrollTop = 0; }
dlg.addEventListener('click', e => {
  if (e.target === dlg) { const r = dlg.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlg.close(); return; }
  const b = e.target.closest('[data-go]'); if (!b) return; const [k, v] = b.dataset.go.split(':'); dlg.close();
  if (k === 'close') { if (view === 'levels') levels(); return; }
  if (k === 'ticket') { load(v); office.enter(); go('office'); paper(!save.logs[v]); }
  if (k === 'again') { load(v, true); office.enter(); go('office'); paper(true); }
  if (k === 'desk') go('desk'); if (k === 'board') go('levels'); if (k === 'office') go('office'); if (k === 'paper') paper(true);
});
function welcome() {
  show(`<div class="pad"><p class="kick">Northbeam, an online shop</p><h2>It is your first day</h2><p>You are the new trainee in the operations team. People bring you tickets. You sit down, connect to the servers and fix the problem yourself, with real commands.</p>
    <ul class="how"><li><b>Walk</b><span>Arrow keys or A and D, or click where you want to go.</span></li><li><b>Talk</b><span>Colleagues know things that the ticket does not say. Press E next to them, or click them.</span></li><li><b>Work</b><span>Sit at your desk for the terminal. Any fix that really works counts.</span></li><li><b>Levels</b><span>Five or more levels in each of thirteen stages, from Linux to on call. Every level is open, so start where you like.</span></li></ul>
    <div class="acts"><button type="button" class="btn primary" data-go="close">Got it</button></div></div>`, 'card'); save.seen = true; keep();
}
function paper(isNew) { show(`${ticketCard(ses.t)}<div class="acts pad"><button type="button" class="btn primary" data-go="desk">Go to my desk</button><button type="button" class="btn ghost" data-go="office">${isNew ? 'Ask around first' : 'Close'}</button></div>`, 'paper'); }
// ---- the first screen: every stage and its levels
const PRIO = { Critical: 'p1', High: 'p2', Normal: 'p3' };
function levels() {
  const root = $('#levels'), solved = TICKETS.filter(t => save.grades[t.id]).length, cur = byId(save.cur), started = cur && (save.logs[cur.id] || save.grades[cur.id]);
  const ring = (n, of) => { const r = 15, c = 2 * Math.PI * r; return `<svg class="prog" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="${r}"/>${n ? `<circle cx="20" cy="20" r="${r}" class="on" stroke-dasharray="${c * n / of} ${c}"/>` : ''}</svg>`; };
  root.innerHTML = `<header class="lhead"><div class="brand"><svg viewBox="0 0 48 48" aria-hidden="true"><rect x="5" y="7" width="38" height="10" rx="3"/><rect x="5" y="20" width="38" height="10" rx="3"/><rect x="5" y="33" width="38" height="10" rx="3"/><circle cx="36" cy="12" r="2.6" class="g"/><circle cx="36" cy="25" r="2.6" class="g"/><circle cx="36" cy="38" r="2.6" class="y"/></svg><div><p class="kick">Northbeam operations</p><h2>Choose a level</h2></div></div>
    <div class="lstat"><div><b>${solved}<small> / ${TICKETS.length}</small></b><span>levels solved</span></div><div><b class="job">${esc(job())}</b><span>your job title</span></div></div>
    <div class="lacts">${started && !save.grades[cur.id] ? `<button type="button" class="btn primary" data-pick="${cur.id}">Continue: ${esc(cur.title)}</button>` : ''}<button type="button" class="btn ghost" data-pick="help">How to play</button></div></header>
    ${save.seen ? '' : `<div class="intro"><p><b>New here?</b> You are the new engineer in a small online shop. Each level is one ticket: talk to colleagues, sit at your desk and fix it with real commands. Any fix that really works counts.</p><button type="button" class="btn small" data-pick="seen">Got it</button></div>`}
    <div class="stages">${LEVELS.map(l => { const ts = ofLevel(l.n), done = ts.filter(t => save.grades[t.id]).length; return `<section class="stage${done === ts.length ? ' done' : ''}"><header>${ring(done, ts.length)}<div><small>Stage ${l.n}</small><h3>${l.name}</h3></div><span class="role">${done === ts.length ? 'Done: ' : ''}${esc(l.job)}</span></header>
      <ol>${ts.map((t, i) => { const g = save.grades[t.id], going = !g && save.logs[t.id]; return `<li><button type="button" class="lvl${t === cur ? ' cur' : ''}${g ? ' won' : ''}" data-pick="${t.id}"><i>${l.n}.${i + 1}</i><span><b>${esc(t.title)}</b><small><em class="${PRIO[t.prio]}">${t.prio}</em> · ${PEOPLE[t.from].name} · ${t.mins} min${going ? ' · started' : ''}${t.night ? ' · night shift' : ''}</small></span>${g ? `<em class="grade g${g}" aria-label="Grade ${g}">${g}</em>` : '<em class="grade none" aria-hidden="true"></em>'}</button></li>`; }).join('')}</ol></section>`; }).join('')}</div>`;
  root.scrollTop = 0;
}
$('#levels').addEventListener('click', e => {
  const b = e.target.closest('[data-pick]'); if (!b) return; const v = b.dataset.pick;
  if (v === 'help') return welcome(); if (v === 'seen') { save.seen = true; keep(); return levels(); }
  load(v); office.enter(); go('office'); paper(!save.logs[v]);
});
function check() {
  const r = ses.judge(), t = ses.t, list = (xs, bad) => `<ul class="checks">${xs.map(g => `<li>${ICON[g.ok ? 'yes' : 'no']}<span>${esc(g.label)}${g.ok ? '' : `<small>${esc(g.fail)}</small>`}</span></li>`).join('')}</ul>`;
  if (!r.solved) return show(`<div class="pad"><div class="who">${face(t.from, 'worried')}<div><h2>Not solved yet</h2><p>${r.goals.filter(g => g.ok).length} of ${r.goals.length} done.</p></div></div>${list(r.goals)}<div class="acts"><button type="button" class="btn primary" data-go="desk">Keep working</button></div></div>`, 'card');
  const was = job(); save.grades[t.id] = best(save.grades[t.id], r.grade); ses.done = true; changed(); hud(); const up = job() !== was, n = next();
  show(`<div class="pad"><div class="who">${face(t.from, 'happy')}<div><h2>Ticket solved</h2><p>${up ? `You have a new job title: ${job()}.` : `${PEOPLE[t.from].name} can get on with the day.`}</p></div><em class="stamp g${r.grade}" aria-label="Grade ${r.grade}">${r.grade}</em></div>
    ${list([...r.goals, ...r.extras])}${ses.hinted ? '<p class="note">The hint cost you one grade step.</p>' : ''}
    <h3>What happened</h3><p>${esc(t.review)}</p><h3>Ways to solve it</h3><ul class="ways">${t.ways.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>
    <div class="acts pad stick">${n ? `<button type="button" class="btn primary" data-go="ticket:${n.id}">Next level</button>` : ''}<button type="button" class="btn ${n ? 'ghost' : 'primary'}" data-go="board">All levels</button>${r.grade === 'A' ? '' : '<button type="button" class="btn ghost" data-go="desk">Improve it</button>'}<button type="button" class="btn ghost" data-go="again:${t.id}">Solve it another way</button></div>`, 'card');
}

// ---- start ----
load(byId(save.cur) ? save.cur : TICKETS[0].id);
office = new Office($('#office'), { mood: who => ses.t.from === who ? ses.done ? 'happy' : 'worried' : 'ok', units, screen, night, install: () => ses.t.scene === 'rack' && !ses.w.rack.done, act, grades: () => LEVELS.map(l => { const g = ofLevel(l.n).map(t => save.grades[t.id]); return g.every(Boolean) ? g.sort().at(-1) : ''; }) });
desk = new Desk($('#desk'), { session: () => ses, close: () => go('office'), check, changed, again: () => { load(ses.t.id, true); office.draw(); desk.open(); } });
hands = new Hands($('#hands'), { close: () => go('office'), done: x => { ses.install(x); changed(); office.refresh(); }, used: () => Object.values(ses.w.hosts).filter(h => h.port && h.name !== 'web03').map(h => h.port) });
$('#now').onclick = () => paper(false); $('#tickets').onclick = () => go('levels'); $('#help').onclick = welcome;
go('levels');
setInterval(() => { if (document.hidden || dlg.open || view === 'levels') return; ses.w.tick(1); if (view === 'desk') desk.tick(); if (view === 'office') office.refresh(); }, 1000);
