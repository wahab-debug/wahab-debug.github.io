// Interactive programs that take over the prompt: psql and the switch's command line.
import { sql } from './tools.js';
import { table } from './commands.js';

const short = (word, full, min) => word.length >= min && full.startsWith(word);
function ios(line, s, sh) {
  const P = sh.w.switch.ports, a = line.trim().toLowerCase().split(/\s+/), bad = "% Invalid input detected. Type ? for help.";
  if (!a[0]) return '';
  const port = t => { const m = /^(?:gi|gig\w*|g)?\s?(?:1\/0\/)?(\d+)$/.exec(t); return m && P[m[1]] ? +m[1] : null; };
  if (a[0] === '?') return s.ios === 'exec' ? '  show vlan brief\n  show interfaces status\n  show mac address-table\n  show running-config\n  configure terminal\n  exit' : s.ios === 'conf' ? '  interface gi1/0/<1-24>\n  end\n  exit' : '  switchport access vlan <id>\n  description <text>\n  shutdown\n  no shutdown\n  exit\n  end';
  if (a[0] === 'do') return ios(line.trim().slice(3), { ...s, ios: 'exec' }, sh);
  if (a[0] === 'end' || (short(a[0], 'exit', 2) && s.ios !== 'exec')) { s.ios = s.ios === 'if' && a[0] !== 'end' ? 'conf' : 'exec'; return ''; }
  if (s.ios === 'exec') {
    if (short(a[0], 'exit', 2) || short(a[0], 'quit', 1) || a[0] === 'logout') { sh.stack.pop(); return 'Connection to sw01 closed.'; }
    if (short(a[0], 'enable', 2) || /^(wr|write|copy)/.test(a[0]) || short(a[0], 'terminal', 4)) { if (a[0][0] === 'w' || a[0] === 'copy') { sh.w.switch.saved = JSON.stringify(P); return '[OK]'; } return ''; }
    if (short(a[0], 'configure', 4)) { s.ios = 'conf'; return 'Enter configuration commands, one per line. End with "end".'; }
    if (short(a[0], 'show', 2)) {
      const on = n => Object.values(sh.w.hosts).find(h => h.port === +n && (h.on || h.upAt));
      if (short(a[1] ?? '', 'vlan', 1)) { const v = { 1: 'default', 10: 'OFFICE', 20: 'SERVERS', 30: 'GUEST-WIFI' }; for (const p of Object.values(P)) v[p.vlan] ??= 'VLAN' + String(p.vlan).padStart(4, '0'); return table([['VLAN', 'Name', 'Status', 'Ports'], ...Object.entries(v).map(([k, n]) => [k, n, 'active', Object.entries(P).filter(([, p]) => p.vlan === +k).map(([i]) => 'Gi1/0/' + i).join(', ')])]); }
      if (short(a[1] ?? '', 'interfaces', 3) || short(a[1] ?? '', 'interface', 3)) return table([['Port', 'Name', 'Status', 'Vlan', 'Speed'], ...Object.entries(P).map(([i, p]) => ['Gi1/0/' + i, p.desc, !p.up ? 'disabled' : on(i) || +i === 11 ? 'connected' : 'notconnect', p.vlan, 'a-1000'])]);
      if (short(a[1] ?? '', 'mac', 3)) return table([['Vlan', 'Mac Address', 'Port'], ...Object.values(sh.w.hosts).filter(h => h.on && P[h.port]?.up).map(h => [P[h.port].vlan, h.mac.replace(/:/g, '').replace(/(....)(?=.)/g, '$1.'), 'Gi1/0/' + h.port])]);
      if (short(a[1] ?? '', 'running-config', 3)) return Object.entries(P).map(([i, p]) => `interface GigabitEthernet1/0/${i}\n${p.desc ? ` description ${p.desc}\n` : ''} switchport access vlan ${p.vlan}\n${p.up ? '' : ' shutdown\n'}!`).join('\n');
    }
    return bad;
  }
  if (short(a[0], 'interface', 3)) { const p = port(a.slice(1).join('')); if (!p) return bad; s.ios = 'if'; s.port = p; return ''; }
  if (s.ios === 'if') {
    const p = P[s.port];
    if (short(a[0], 'switchport', 2)) { if (short(a[1] ?? '', 'mode', 1)) return ''; const v = +a[3]; if (!short(a[1] ?? '', 'access', 2) || !short(a[2] ?? '', 'vlan', 1) || !(v >= 1 && v <= 4094)) return bad; p.vlan = v; return ''; }
    if (short(a[0], 'shutdown', 4)) { p.up = false; return ''; }
    if (a[0] === 'no' && short(a[1] ?? '', 'shutdown', 4)) { p.up = true; return '%LINK-3-UPDOWN: Interface GigabitEthernet1/0/' + s.port + ', changed state to up'; }
    if (short(a[0], 'description', 3)) { p.desc = line.trim().split(/\s+/).slice(1).join(' '); return ''; }
  }
  return bad;
}
export const modes = {
  ios: { prompt: s => 'sw01' + { exec: '#', conf: '(config)#', if: '(config-if)#' }[s.ios] + ' ', run: ios },
  psql: {
    prompt: s => s.buf ? 'shop-# ' : 'shop=# ',
    run: (line, s, sh) => {
      const t = line.trim();
      if (!s.buf && /^(\\q|exit|quit)$/.test(t)) { delete s.mode; return ''; }
      if (!s.buf && t === 'help') return 'Type SQL ending with a semicolon.\n\\dt tables, \\di indexes, \\d products one table, \\q quit';
      if (t.startsWith('\\') && !s.buf) return sql(sh.w, t, s.role);
      s.buf += (s.buf ? ' ' : '') + t;
      if (!s.buf || !t.endsWith(';')) return '';
      const q = s.buf; s.buf = ''; return sql(sh.w, q, s.role);
    },
  },
};
