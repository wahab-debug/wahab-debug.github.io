// Parses real nginx syntax into a tree, checks it, and extracts what the load model needs.
const KNOWN = new Set(`user worker_processes pid include events worker_connections http server listen server_name location
proxy_pass proxy_set_header upstream keepalive keepalive_timeout access_log error_log log_format sendfile tcp_nopush types_hash_max_size
default_type gzip gzip_types gzip_proxied gzip_comp_level gzip_vary gzip_min_length ssl_certificate ssl_certificate_key ssl_protocols root index return deny allow limit_req_zone limit_req
limit_req_status limit_conn_zone limit_conn proxy_cache_path proxy_cache proxy_cache_valid proxy_cache_key proxy_cache_use_stale
proxy_cache_lock proxy_cache_methods proxy_cache_bypass proxy_no_cache proxy_connect_timeout proxy_read_timeout proxy_send_timeout proxy_next_upstream
proxy_http_version proxy_buffering proxy_buffers proxy_ignore_headers add_header if set map least_conn ip_hash hash random zone multi_accept use worker_rlimit_nofile rewrite
expires try_files client_max_body_size server_tokens geo tcp_nodelay default stub_status error_page`.split(/\s+/));
const FREE = new Set(['map', 'geo', 'types']);

export function parse(text, name) {
  const toks = [];
  let line = 1;
  const re = /(\n)|\s+|#[^\n]*|([{};])|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|((?:[^\s{};"']|\$\{)+)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) line++;
    else if (m[2]) toks.push({ p: m[2], line });
    else if (m[3] !== undefined || m[4] !== undefined || m[5]) toks.push({ v: m[3] ?? m[4] ?? m[5], line });
  }
  let i = 0;
  const fail = (msg, l) => { throw new Error(`${msg} in ${name}:${l}`); };
  const block = top => {
    const out = [];
    while (i < toks.length) {
      if (toks[i].p === '}') { if (top) fail('unexpected "}"', toks[i].line); i++; return out; }
      const d = { name: toks[i].v, args: [], line: toks[i].line, file: name };
      if (!d.name) fail(`unexpected "${toks[i].p}"`, toks[i].line);
      i++;
      while (toks[i] && !toks[i].p) d.args.push(toks[i++].v);
      if (!toks[i]) fail('unexpected end of file, expecting ";" or "}"', line);
      if (toks[i].p === '}') fail('unexpected "}"', toks[i].line);
      if (toks[i++].p === '{') d.block = block(false);
      out.push(d);
    }
    if (!top) fail('unexpected end of file, expecting "}"', line);
    return out;
  };
  return block(true);
}

export function load(fs) {
  const expand = (nodes, free) => nodes.flatMap(d => {
    if (!free && !KNOWN.has(d.name)) throw new Error(`unknown directive "${d.name}" in ${d.file}:${d.line}`);
    if (d.name === 'include') {
      const p = fs.abs(d.args[0], '/etc/nginx');
      const [dp, pat] = fs.split(p);
      if (!pat.includes('*')) {
        const t = fs.read(p);
        if (t === undefined) throw new Error(`open() "${p}" failed (2: No such file or directory) in ${d.file}:${d.line}`);
        return p.endsWith('mime.types') ? [] : expand(parse(t, p));
      }
      const rx = new RegExp('^' + pat.replace(/\./g, '\\.').replace(/\*/g, '.*') + '$');
      return Object.keys(fs.get(dp)?.c ?? {}).filter(k => rx.test(k)).sort().flatMap(k => expand(parse(fs.read(dp + '/' + k) ?? '', dp + '/' + k)));
    }
    if (d.block) d.block = expand(d.block, FREE.has(d.name));
    return [d];
  });
  const main = fs.read('/etc/nginx/nginx.conf');
  if (main === undefined) throw new Error('open() "/etc/nginx/nginx.conf" failed (2: No such file or directory)');
  return summarise(expand(parse(main, '/etc/nginx/nginx.conf')));
}

const rate = s => { const m = /^rate=(\d+)r\/(s|m)$/.exec(s ?? ''); return m ? m[1] / (m[2] === 'm' ? 60 : 1) : undefined; };

function summarise(tree) {
  const http = tree.find(d => d.name === 'http')?.block ?? [];
  const at = d => ` in ${d.file}:${d.line}`;
  const ups = {}, zones = {}, caches = {};
  for (const d of http) {
    if (d.name === 'upstream') {
      ups[d.args[0]] = d.block.filter(x => x.name === 'server').map(x => ({
        addr: x.args[0].replace(/^([^:]+)$/, '$1:80'), down: x.args.includes('down'), backup: x.args.includes('backup'),
        weight: +(x.args.find(a => a.startsWith('weight='))?.slice(7) ?? 1) }));
      if (!ups[d.args[0]].length) throw new Error(`no servers are inside upstream${at(d)}`);
    }
    if (d.name === 'limit_req_zone') {
      const z = d.args.find(a => a.startsWith('zone='))?.slice(5).split(':')[0], r = rate(d.args.find(a => a.startsWith('rate=')));
      if (!z || r === undefined) throw new Error(`invalid parameters in "limit_req_zone" directive${at(d)}`);
      zones[z] = { rate: r, key: d.args[0] };
    }
    if (d.name === 'proxy_cache_path') {
      const z = d.args.find(a => a.startsWith('keys_zone='))?.slice(10).split(':')[0];
      if (!z) throw new Error(`"proxy_cache_path" must have "keys_zone" parameter${at(d)}`);
      caches[z] = d.args[0];
    }
  }
  const servers = http.filter(d => d.name === 'server').map(s => {
    const outer = [...http.filter(d => d.name !== 'server' && d.name !== 'upstream'), ...s.block.filter(d => d.name !== 'location')];
    const locs = s.block.filter(d => d.name === 'location').map(l => {
      const seen = n => { const own = l.block.filter(d => d.name === n); return own.length ? own : outer.filter(d => d.name === n); };
      const access = l.block.some(d => /^(deny|allow)$/.test(d.name)) ? l.block : s.block.some(d => /^(deny|allow)$/.test(d.name)) ? s.block : http;
      const zoneArg = d => d.args.find(a => a.startsWith('zone='))?.slice(5);
      for (const d of seen('limit_req')) if (!zones[zoneArg(d)]) throw new Error(`zero size shared memory zone "${zoneArg(d)}"${at(d)}`);
      const cache = seen('proxy_cache').at(-1)?.args[0];
      if (cache && cache !== 'off' && !caches[cache]) throw new Error(`"proxy_cache" zone "${cache}" is unknown${at(l)}`);
      const uaBlock = [...s.block, ...l.block].filter(d => d.name === 'if' && d.block.some(x => x.name === 'return' && /^4/.test(x.args[0])))
        .map(d => d.args.join(' ').replace(/^\(|\)$/g, '').trim()).map(c => /^\$(http_user_agent|remote_addr)\s*(~\*?|=)\s*(.+)$/.exec(c)).filter(Boolean)
        .map(c => ({ on: c[1], op: c[2], val: c[3].replace(/^"|"$/g, '') }));
      return {
        mod: l.args.length > 1 ? l.args[0] : '', path: l.args.at(-1),
        pass: l.block.find(d => d.name === 'proxy_pass')?.args[0], ret: l.block.find(d => d.name === 'return')?.args,
        access: access.filter(d => /^(deny|allow)$/.test(d.name)).map(d => ({ act: d.name, who: d.args[0] })),
        limits: seen('limit_req').map(d => zones[zoneArg(d)]), cache: cache && cache !== 'off' ? cache : null,
        cacheValid: seen('proxy_cache_valid').length > 0, block: uaBlock };
    });
    return { listen: s.block.filter(d => d.name === 'listen').map(d => +d.args[0].split(':').pop()), locs };
  });
  for (const s of servers) for (const l of s.locs) if (l.pass) {
    const h = l.pass.replace(/^https?:\/\//, '').split('/')[0];
    if (!ups[h] && !/^[\d.]+(:\d+)?$/.test(h)) throw new Error(`host not found in upstream "${h}"`);
    if (!ups[h]) ups[h] = [{ addr: h.includes(':') ? h : h + ':80', weight: 1 }];
    l.up = h;
  }
  return { ups, servers };
}

export function pick(conf, path) {
  const s = conf.servers.find(s => s.locs.length);
  if (!s) return;
  const exact = s.locs.find(l => l.mod === '=' && l.path === path);
  if (exact) return exact;
  const pre = s.locs.filter(l => !/[~=]/.test(l.mod) && path.startsWith(l.path)).sort((a, b) => b.path.length - a.path.length)[0];
  if (pre?.mod === '^~') return pre;
  const rx = s.locs.find(l => /^~/.test(l.mod) && new RegExp(l.path, l.mod === '~*' ? 'i' : '').test(path));
  return rx ?? pre;
}
