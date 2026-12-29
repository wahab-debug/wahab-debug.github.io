// Small YAML reader and writer: nested maps, lists, inline [] and {}, quoted strings, block text.
const scalar = s => {
  s = s.trim();
  if (/^".*"$/.test(s)) return s.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"');
  if (/^'.*'$/.test(s)) return s.slice(1, -1);
  if (s === '' || s === '~' || s === 'null') return null;
  if (/^(true|yes)$/.test(s)) return true;
  if (/^(false|no)$/.test(s)) return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return +s;
  if (s[0] === '[' && s.at(-1) === ']') return splitTop(s.slice(1, -1)).map(scalar);
  if (s[0] === '{' && s.at(-1) === '}') return Object.fromEntries(splitTop(s.slice(1, -1)).map(p => { const i = p.indexOf(':'); return [String(scalar(p.slice(0, i))), scalar(p.slice(i + 1))]; }));
  if (/^[[{]/.test(s)) throw new Error('unclosed bracket');
  return s;
};
const splitTop = s => {
  const out = []; let d = 0, q = '', cur = '';
  for (const ch of s) {
    if (q) { if (ch === q) q = ''; } else if (ch === '"' || ch === "'") q = ch;
    else if ('[{'.includes(ch)) d++; else if (']}'.includes(ch)) d--;
    if (ch === ',' && !d && !q) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
};
// Cuts a comment: a # at the start or after a space, outside quotes. Quotes only count where a value can start.
const strip = l => { let q = ''; for (let i = 0; i < l.length; i++) { const c = l[i]; if (q) { if (c === q) q = ''; continue; } if ((c === '"' || c === "'") && (i === 0 || /[\s:\[{,-]/.test(l[i - 1]))) { q = c; continue; } if (c === '#' && (i === 0 || /\s/.test(l[i - 1]))) return l.slice(0, i).trimEnd(); } return l.trimEnd(); };
const KEY = /^("[^"]*"|'[^']*'|[^\s"'[{][^:]*?):(?:\s+(.*))?$/;

export function parse(text) {
  const lines = [];
  text.split('\n').forEach((raw, i) => {
    if (/^\s*\t/.test(raw)) throw new Error(`line ${i + 1}: found a tab character where indentation is expected`);
    const s = strip(raw);
    if (s.trim() && s.trim() !== '---') lines.push({ ind: s.length - s.trimStart().length, s: s.trim(), n: i + 1, raw });
  });
  let i = 0;
  const node = ind => lines[i].s === '-' || lines[i].s.startsWith('- ') ? list(ind) : map(ind);
  const value = (v, ind, n) => {
    if (v === '|' || v === '|-') {
      const buf = [];
      while (lines[i] && lines[i].ind > ind) buf.push(lines[i++].raw.trim());
      return buf.join('\n');
    }
    if (v) { try { return scalar(v); } catch (e) { throw new Error(`line ${n}: ${e.message}`); } }
    const nx = lines[i];
    if (nx && (nx.ind > ind || (nx.ind === ind && nx.s.startsWith('-')))) return node(nx.ind);
    return null;
  };
  const map = ind => {
    const o = {};
    while (lines[i] && lines[i].ind === ind && !/^-(\s|$)/.test(lines[i].s)) {
      const { s, n } = lines[i], m = KEY.exec(s);
      if (!m) throw new Error(`line ${n}: could not find expected ':'`);
      i++;
      o[String(scalar(m[1]))] = value(m[2], ind, n);
    }
    if (lines[i] && lines[i].ind > ind) throw new Error(`line ${lines[i].n}: bad indentation of a mapping entry`);
    return o;
  };
  const list = ind => {
    const a = [];
    while (lines[i] && lines[i].ind === ind && /^-(\s|$)/.test(lines[i].s)) {
      const l = lines[i], rest = l.s.slice(1).trimStart();
      if (rest && KEY.test(rest) && !/^["'[{]/.test(rest)) {
        const add = l.s.length - rest.length;
        lines[i] = { ...l, ind: ind + add, s: rest };
        a.push(map(ind + add));
      } else { i++; a.push(value(rest, ind, l.n)); }
    }
    return a;
  };
  if (!lines.length) return null;
  const r = node(lines[0].ind);
  if (i < lines.length) throw new Error(`line ${lines[i].n}: bad indentation`);
  return r;
}
export const parseAll = t => t.split(/^---\s*$/m).filter(s => s.replace(/#.*$/gm, '').trim()).map(parse);

export function dump(v, ind = 0) {
  const pad = ' '.repeat(ind);
  const sc = x => typeof x === 'string' && (x === '' || /^[\d.]+$|[:#{}[\],&*]\s|^(true|false|null|yes|no)$|^[-*&?%@`"']/.test(x)) ? JSON.stringify(x) : String(x);
  const flat = x => x === null || typeof x !== 'object';
  if (flat(v)) return pad + sc(v) + '\n';
  if (Array.isArray(v)) return v.map(x => flat(x) ? `${pad}- ${sc(x)}\n` : `${pad}- ${dump(x, ind + 2).trimStart()}`).join('');
  return Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => flat(x) ? `${pad}${k}: ${sc(x)}\n`
    : !Object.keys(x).length ? `${pad}${k}: ${Array.isArray(x) ? '[]' : '{}'}\n` : `${pad}${k}:\n${dump(x, Array.isArray(x) ? ind : ind + 2)}`).join('');
}
