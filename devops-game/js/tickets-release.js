// Release tickets: rollout strategies, readiness, canaries, blue-green and feature flags on the Kubernetes cluster.
// Same rules as the other ticket files: setup() breaks the world, goals() judge only the result.
import { file, dir } from './sim/fs.js';
import { Kube } from './sim/k8s.js';
import * as yaml from './sim/yaml.js';
import { goal, pct } from './kit.js';

// ---- helpers for this stage
const K8S = '/home/ops/k8s';
// Builds the cluster, lets every pod start, and makes the deployments look nine days old.
function cluster(w, images, deps, svcs) {
  const K = w.k8s = new Kube(w, images); K.svcs = svcs;
  for (const spec of deps) K.apply(spec);
  for (let i = 0; i < 240; i++) { w.time++; K.tick(); }
  for (const d of Object.values(K.deps)) d.at -= 86400 * 9;
  for (const p of K.pods) { p.at -= 86400 * 9; p.run -= 86400 * 9; }
  K.events = []; return K;
}
// A second revision, as if released some time ago, so rollout history and undo have something to show.
function rolled(K, w, name, next) { const d = K.deps[name]; K.apply({ ...d.spec, ...next, replicas: d.replicas, strategy: d.strategy }); for (let i = 0; i < 240; i++) { w.time++; K.tick(); } K.events = []; }
const svcDoc = (n, x) => ({ apiVersion: 'v1', kind: 'Service', metadata: { name: n }, spec: { type: x.type, selector: x.selector, ports: [{ port: x.port, targetPort: x.target }] } });
function manifest(w, name, docs) { const h = w.hosts.ws01; if (!h.fs.raw(K8S)) h.fs.put(K8S, dir({}, { o: 'ops' })); h.fs.put(`${K8S}/${name}`, file(docs.map(d => yaml.dump(d)).join('---\n'), { o: 'ops' })); }
const docs = (w, f) => { try { return yaml.parseAll(w.hosts.ws01.fs.read(`${K8S}/${f}`) ?? ''); } catch { return []; } };
const depDoc = (w, f, n) => docs(w, f).find(x => x?.kind === 'Deployment' && x.metadata?.name === n);
const ctr = y => y?.spec?.template?.spec?.containers?.[0];
const envOf = y => Object.fromEntries((ctr(y)?.env ?? []).map(e => [e.name, String(e.value)]));
// Calls fn after every simulated second of the player's own work, from the moment the ticket starts.
function watch(w, fn) { let last = w.time; w.onTick = () => { const dt = w.time - last; last = w.time; if (dt > 0) fn(dt); }; }
const ver = img => img.split(':')[1];
// Deterministic request logs: a line every few seconds, in the past, ending at the time the pod reads them.
function requests(p, up, o) {
  const seed = [...p.name].reduce((a, c) => a * 31 + c.charCodeAt(0) >>> 0, 7), n = Math.min(240, Math.floor(up / 6)), now = p.run + up;
  const at = i => new Date((now - (n - i) * 6 + (seed % 5)) * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  const mix = i => { let x = (seed ^ Math.imul(i + 1, 2654435761)) >>> 0; x = Math.imul(x ^ x >>> 15, 2246822507) >>> 0; x = Math.imul(x ^ x >>> 13, 3266489909) >>> 0; return (x ^ x >>> 16) % 1000; };
  return Array.from({ length: n }, (_, i) => o.line(i, at(i), mix(i))).flat();
}

// ---- checkout with a price cache that takes time to load
const priceCache = v => ({ mem: 180, port: 8080, boot: 6, warm: 18, paths: { '/healthz': 'live', '/ready': 'ready' },
  logs: (p, up) => [`checkout ${v} starting`, ...(up >= 6 ? ['listening on :8080', 'loading price cache (412,000 prices)'] : []), ...(up >= 24 ? ['price cache loaded in 18.0s, ready'] : [])] });
const CHECKOUT = { name: 'checkout', replicas: 4, image: 'northbeam/checkout:2.7.3', port: 8080, limit: '256Mi', request: '192Mi', env: { DB_HOST: 'db01.northbeam.test' }, labels: { app: 'checkout' }, ready: { path: '/ready', port: 8080 }, strategy: { type: 'Recreate' } };

// ---- search with a product index that takes 40 seconds to load
const index = v => ({ mem: 300, port: 9000, boot: 2, warm: 38, paths: { '/healthz': 'live', '/ready': 'ready' },
  logs: (p, up) => [`search ${v} starting`, ...(up >= 2 ? ['listening on :9000', 'loading product index (2.1 GB)'] : []), ...(up >= 40 ? ['index loaded in 38.2s, ready'] : [])] });
const SEARCH = { name: 'search', replicas: 6, image: 'northbeam/search:4.2.1', port: 9000, limit: '512Mi', request: '320Mi', env: {}, labels: { app: 'search' }, strategy: {} };

// ---- the checkout canary
const orders = (v, bad) => ({ mem: 150, port: 8080, boot: 0, warm: 0, err: () => bad ? .125 : .002,
  logs: (p, up) => [`checkout ${v} starting`, 'listening on :8080', ...requests(p, up, { line: (i, t, r) => {
    const voucher = i % 8 === 3, path = i % 3 ? 'POST /api/orders' : 'GET /api/cart';   // one order in eight uses a voucher
    if (path === 'GET /api/cart') return `${t} GET /api/cart 200 ${18 + r % 20}ms`;
    if (bad && voucher) return [`${t} POST /api/orders 500 ${30 + r % 15}ms`, `${t} TypeError: Cannot read properties of undefined (reading 'code')`, '    at applyVoucher (/app/dist/orders/vouchers.js:41:27)'];
    return `${t} POST /api/orders 201 ${150 + r % 90}ms`;
  } })] });

// ---- blue and green shop deployments
const shopImg = v => ({ mem: 120, port: 8080, boot: 0, warm: 0, err: () => 0,
  logs: (p, up) => [`shop ${v} starting`, `connected to database ${p.spec.env?.DB_HOST ?? '(none)'}/${p.spec.env?.DB_NAME ?? 'shop'}`, 'listening on :8080', ...requests(p, up, { line: (i, t, r) => r % 4 ? `${t} GET /product/${1100 + r % 300} 200 ${25 + r % 30}ms` : `${t} POST /checkout 201 ${140 + r % 60}ms order=${90410 + i}` })] });
const STAGING = 'db-staging.northbeam.test', PROD = 'db01.northbeam.test';
const blueDep = { name: 'shop-blue', replicas: 6, image: 'northbeam/shop:4.1.2', port: 8080, limit: '256Mi', request: '128Mi', env: { DB_HOST: PROD, DB_NAME: 'shop', LOG_LEVEL: 'info' }, labels: { app: 'shop', slot: 'blue' }, ready: { path: '/ready', port: 8080 }, strategy: {} };
const greenDep = { ...blueDep, name: 'shop-green', replicas: 2, image: 'northbeam/shop:4.2.0', env: { DB_HOST: STAGING, DB_NAME: 'shop', LOG_LEVEL: 'info' }, labels: { app: 'shop', slot: 'green' } };

// ---- the shop with feature flags
const flagged = v => ({ mem: 140, port: 8080, boot: 0, warm: 0, err: () => 0, ms: s => s.env?.FEATURE_RECOMMENDATIONS === 'true' ? 3600 : 140,
  logs: (p, up) => [`shop ${v} starting`, ...(v === '5.3.0' ? [`features: new_vat=${p.spec.env?.FEATURE_NEW_VAT ?? 'false'} recommendations=${p.spec.env?.FEATURE_RECOMMENDATIONS ?? 'false'}`] : []), 'listening on :8080',
    ...requests(p, up, { line: (i, t, r) => p.spec.env?.FEATURE_RECOMMENDATIONS === 'true' && v === '5.3.0' ? `${t} GET /product/${1100 + r % 300} 200 ${3480 + r % 260}ms (recommendations ${3390 + r % 210}ms)` : `${t} GET /product/${1100 + r % 300} 200 ${110 + r % 60}ms` })] });
const SHOP = { name: 'shop', replicas: 6, image: 'northbeam/shop:5.2.4', port: 8080, limit: '256Mi', request: '128Mi', env: { DB_HOST: PROD, LOG_LEVEL: 'info' }, labels: { app: 'shop' }, ready: { path: '/ready', port: 8080 }, strategy: {} };
const slow = (K, svc) => { const e = K.serve(svc).eps; return e.length ? Math.max(...e.map(p => K.images[p.spec.image]?.ms?.(p.spec) ?? 0)) : Infinity; };

export const RELEASES = [
  // ---------------- 10 Releases ----------------
  {
    id: 'recreate-outage', level: 10, title: 'Every checkout release stops payments', from: 'sara', prio: 'High', mins: 15,
    text: 'Every time the developers release checkout, nobody can pay for about half a minute. Jonas has checkout 2.8.0 ready and wants it out today. Please release it without customers noticing, and make sure later releases work the same way.',
    want: ['Checkout runs 2.8.0', 'Customers can still pay during a release'],
    hint: 'kubectl describe deployment checkout shows the StrategyType. With Recreate, Kubernetes deletes every old pod before it starts any new one. A RollingUpdate replaces pods a few at a time.',
    talk: { sara: 'It is the same every time: for about half a minute, nobody can pay. Then everything works again.', jonas: 'I set the strategy to Recreate last year, when old and new pods side by side broke the shopping cart. We fixed that in 2.6, so both versions can run at the same time now. The image is northbeam/checkout:2.8.0.', mira: 'Checkout needs at least three ready pods at busy times, so we run four. Release with kubectl as usual, and keep ~/k8s/checkout.yaml in step with the cluster.' },
    setup(w) { const K = cluster(w, { 'northbeam/checkout:2.7.3': priceCache('2.7.3'), 'northbeam/checkout:2.8.0': priceCache('2.8.0') }, [CHECKOUT], { checkout: { selector: { app: 'checkout' }, port: 80, target: 8080, type: 'ClusterIP' } }); w.rel = { gap: 0 }; },
    late(w) { const K = w.k8s; manifest(w, 'checkout.yaml', [K.toYaml(K.deps.checkout), svcDoc('checkout', K.svcs.checkout)]); watch(w, dt => { if (K.serve('checkout').eps.length < 3) w.rel.gap += dt; }); },
    goals(w) {
      const K = w.k8s, d = K.deps.checkout, eps = K.serve('checkout').eps, now = d && K.done('checkout') && d.spec.image === 'northbeam/checkout:2.8.0' && eps.length >= 4 && eps.every(p => p.spec.image.endsWith(':2.8.0'));
      const R = d ? K.release('checkout', 'checkout') : { done: false, min: 0 }, L = d ? K.limits(d) : {};
      return [goal(now, 'Checkout runs 2.8.0', !d ? 'The checkout deployment is gone' : d.spec.image !== 'northbeam/checkout:2.8.0' ? `Checkout still runs ${ver(d.spec.image)}` : 'The rollout of 2.8.0 is not finished yet. New pods need about 25 seconds'),
        goal(R.done && R.min >= 3, 'A release keeps checkout serving', !d ? 'The checkout deployment is gone' : L.recreate ? 'With Recreate, every release deletes all four pods first. Checkout has no ready pod for about 25 seconds while the new ones load their price cache' : !R.done ? 'A release does not finish' : `During a release, checkout drops to ${R.min} ready pods. Busy times need at least 3`)];
    },
    extras(w) {
      const K = w.k8s, y = depDoc(w, 'checkout.yaml', 'checkout'), st = y?.spec?.strategy;
      return [goal(w.rel.gap < 1, 'Customers could pay during your release', `Checkout had fewer than 3 ready pods for ${Math.round(w.rel.gap)} seconds while you worked`),
        goal(y && (st?.type ?? 'RollingUpdate') === 'RollingUpdate' && ctr(y)?.image === K.deps.checkout?.spec.image, 'The manifest matches the cluster', '~/k8s/checkout.yaml still has Recreate or the old image, so the next kubectl apply brings the outage back')];
    },
    review: 'The deployment used the Recreate strategy, so every release deleted all four pods before it started new ones. A new checkout pod needs about 25 seconds to load its price cache, and all that time checkout had no ready pod. A RollingUpdate with maxUnavailable: 0 and maxSurge: 1 starts one new pod, waits until its readiness probe passes, and only then removes an old one. A strategy change alone starts no rollout, because it is not part of the pod template.',
    ways: ['kubectl patch the strategy to RollingUpdate with maxSurge 1 and maxUnavailable 0, then kubectl set image deployment/checkout checkout=northbeam/checkout:2.8.0', 'Change strategy and image together in ~/k8s/checkout.yaml and kubectl apply it: this rollout already uses the new strategy', 'kubectl edit deployment checkout, then make the file match', 'The default RollingUpdate (25% each way) also keeps three of four pods ready', 'Releasing at night with Recreate only moves the outage to a quieter time'],
  },
  {
    id: 'cold-search', level: 10, title: 'Search fails for a minute after every release', from: 'jonas', prio: 'High', mins: 20,
    text: 'Every search release gives customers "search unavailable" for a while, even though the rollout finishes fine. Search 4.3.0 is ready to go out. Please release it, and make search releases clean from now on.',
    want: ['Search runs 4.3.0', 'A release causes no failed searches'],
    hint: 'kubectl describe deployment search shows whether it has a readiness probe. Without one, a pod counts as ready the moment its container starts. Then compare what /healthz and /ready mean for this app.',
    talk: { jonas: 'Each search pod loads the product index into memory when it starts, which takes about 40 seconds. The app has two endpoints on port 9000: /healthz says the process is alive, /ready says the index is loaded. The image is northbeam/search:4.3.0.', sara: 'Customers see "search unavailable" for a while, every release. On sale days that hurts.', mira: 'Six pods carry the traffic fine. Keep ~/k8s/search.yaml in step with the cluster.' },
    setup(w) { cluster(w, { 'northbeam/search:4.2.1': index('4.2.1'), 'northbeam/search:4.3.0': index('4.3.0') }, [SEARCH], { search: { selector: { app: 'search' }, port: 80, target: 9000, type: 'ClusterIP' } }); w.rel = { worst: 0 }; },
    late(w) { const K = w.k8s; manifest(w, 'search.yaml', [K.toYaml(K.deps.search), svcDoc('search', K.svcs.search)]); watch(w, () => { w.rel.worst = Math.max(w.rel.worst, K.serve('search').err); }); },
    goals(w) {
      const K = w.k8s, d = K.deps.search, s = K.serve('search'), now = d && K.done('search') && d.spec.image === 'northbeam/search:4.3.0' && s.eps.length >= 6 && s.err < .01;
      const R = d ? K.release('search', 'search') : { done: false }, pr = d?.spec.ready;
      const why = !d ? 'The search deployment is gone' : !R.done ? 'A release never finishes: new pods never pass their readiness probe' : !pr ? `Without a readiness probe, Kubernetes sends searches to new pods as soon as their container starts, while they still load the index. Up to ${pct(R.worst)} of searches fail during a release` : `The readiness probe on ${pr.path} passes before the index is loaded, so up to ${pct(R.worst)} of searches fail during a release`;
      return [goal(now, 'Search runs 4.3.0', !d ? 'The search deployment is gone' : d.spec.image !== 'northbeam/search:4.3.0' ? `Search still runs ${ver(d.spec.image)}` : 'The rollout of 4.3.0 is not finished, or some pods cannot answer yet'),
        goal(R.done && R.worst < .01, 'A release causes no failed searches', why)];
    },
    extras(w) {
      const K = w.k8s, d = K.deps.search?.spec, y = depDoc(w, 'search.yaml', 'search'), rp = ctr(y)?.readinessProbe?.httpGet;
      return [goal(d?.ready?.path === '/ready', 'The probe waits for the index, not for a timer', 'A fixed initialDelaySeconds works until the index grows. /ready answers 200 only once the index is loaded'),
        goal(w.rel.worst < .01, 'Your own release caused no failed searches', `Up to ${pct(w.rel.worst)} of searches failed while you worked`),
        goal(y && ctr(y)?.image === d?.image && rp?.path === d?.ready?.path && +rp?.port === d?.ready?.port, 'The manifest matches the cluster', '~/k8s/search.yaml does not have the same image and readiness probe as the cluster, so the next apply undoes your fix')];
    },
    review: 'Search had no readiness probe, so each new pod joined the service the moment its container started, and spent its first 40 seconds answering "index not loaded". A readiness probe on /ready keeps a pod out of the service until it can really answer. /healthz only tells whether the process runs, which is what a liveness probe is for. A liveness probe on /ready would do harm: it restarts pods that are still loading.',
    ways: ['Add readinessProbe: httpGet path /ready port 9000 to ~/k8s/search.yaml, set image 4.3.0 and kubectl apply', 'kubectl patch in the probe first, wait for that rollout, then kubectl set image', 'initialDelaySeconds: 45 on /healthz works today and breaks when the index grows', 'A liveness probe on /ready restarts pods every 30 seconds while they load, so they never get ready'],
  },
  {
    id: 'canary-call', level: 10, title: 'Promote the checkout canary?', from: 'jonas', prio: 'High', mins: 15,
    text: 'Checkout 3.0.0 has run as a canary for 40 minutes: one pod out of ten, behind the same service as the stable pods. If it is healthy, please roll 3.0.0 out to all pods. If it is not, take it out of traffic. I am off to the dentist.',
    want: ['Customers get a checkout that works', 'Checkout has its ten pods'],
    hint: 'kubectl get pods --show-labels shows which pods are canary and stable. kubectl logs -l track=canary --tail=200 and the same for track=stable show the requests each version served. Compare how often each answers 500.',
    talk: { jonas: 'The canary looks fine to me: Running, 1/1 READY, zero restarts. The stable pods are labelled track=stable, the canary track=canary, and the service selects both with app=checkout.', mira: 'You judge a canary by what customers get, not by whether the pod is running. Compare the two versions side by side. And checkout needs ten pods over lunch.', sara: 'Two customers wrote this morning that their voucher codes do not work. Maybe nothing, maybe something.' },
    setup(w) {
      cluster(w, { 'northbeam/checkout:2.9.4': orders('2.9.4', false), 'northbeam/checkout:3.0.0': orders('3.0.0', true) }, [
        { name: 'checkout', replicas: 9, image: 'northbeam/checkout:2.9.4', port: 8080, limit: '256Mi', request: '160Mi', env: { DB_HOST: PROD }, labels: { app: 'checkout', track: 'stable' }, ready: { path: '/ready', port: 8080 }, strategy: {} },
        { name: 'checkout-canary', replicas: 1, image: 'northbeam/checkout:3.0.0', port: 8080, limit: '256Mi', request: '160Mi', env: { DB_HOST: PROD }, labels: { app: 'checkout', track: 'canary' }, ready: { path: '/ready', port: 8080 }, strategy: {} },
      ], { checkout: { selector: { app: 'checkout' }, port: 80, target: 8080, type: 'ClusterIP' } });
      const K = w.k8s, d = K.deps['checkout-canary']; d.at = w.time; for (const p of K.podsOf(d)) { p.at = p.run = w.time; } for (let i = 0; i < 2400; i++) { w.time++; K.tick(); } w.rel = { spread: 0 };
    },
    late(w) { const K = w.k8s; manifest(w, 'checkout.yaml', [K.toYaml(K.deps.checkout), K.toYaml(K.deps['checkout-canary']), svcDoc('checkout', K.svcs.checkout)]); watch(w, dt => { if (K.serve('checkout').eps.filter(p => p.spec.image.endsWith(':3.0.0')).length > 1) w.rel.spread += dt; }); },
    goals(w) {
      const K = w.k8s, eps = K.serve('checkout').eps, bad = eps.filter(p => p.spec.image.endsWith(':3.0.0')).length, good = eps.filter(p => p.spec.image.endsWith(':2.9.4')).length;
      return [goal(!bad && eps.length, 'No customer gets 3.0.0', !eps.length ? 'The checkout service reaches no pods at all' : bad > 1 ? `3.0.0 now serves ${bad} pods, and it fails every order with a voucher, about one order in eight. 2.9.4 fails almost none` : 'The canary still gets about one checkout in ten, and 3.0.0 fails every order with a voucher, about one order in eight'),
        goal(good >= 10, 'Checkout has its ten pods', `Checkout has ${good} ready 2.9.4 pods. Lunchtime needs ten`)];
    },
    extras(w) {
      const K = w.k8s;
      return [goal(K.deps['checkout-canary'], 'Jonas can still look at 3.0.0', 'checkout-canary is deleted. Scaling it to 0 would have kept its settings for Jonas'),
        goal(w.rel.spread < 1, 'Only the canary\'s share of customers met the bug', 'You promoted 3.0.0 first, so for a while many more customers hit the voucher bug')];
    },
    review: 'The canary was Running and passed its readiness probe, so Kubernetes saw nothing wrong. Its logs told the real story: 3.0.0 failed every order with a voucher, about one order in eight, while 2.9.4 failed almost none. Promoting it would have given the bug to every customer. A canary is a test with real traffic, and you judge it by comparing error rate and latency with the stable version.',
    ways: ['kubectl scale deployment checkout-canary --replicas=0, then kubectl scale deployment checkout --replicas=10', 'kubectl delete deployment checkout-canary also takes it out, and throws its settings away', 'Changing the label of the canary pod by hand does not help: the ReplicaSet starts a new canary pod that the service selects again', 'kubectl set image on the stable deployment would have promoted the bug to everyone'],
  },
  {
    id: 'blue-green', level: 10, title: 'Switch the shop to the green release', from: 'mira', prio: 'High', mins: 20,
    text: 'Shop 4.2.0 has run in the green deployment since yesterday, next to blue (4.1.2), which serves customers. Jonas tested green and says it is fine. Please switch customers to green, and keep the way back open: if something goes wrong, we must be able to switch back in seconds.',
    want: ['Customers are served by 4.2.0', 'Orders go to the production database', 'You can switch back in seconds'],
    hint: 'Before you switch, compare the two deployments: kubectl set env deployment/shop-green --list, the same for shop-blue, and their ready pods. The switch itself is the selector of the service shop.',
    talk: { jonas: 'I tested green yesterday through the shop-preview service. Every page and every test order worked.', mira: 'In blue-green, the switch is just a change of the service selector, from slot=blue to slot=green. Keep blue running until we are sure, that is the whole point. The files are in ~/k8s.', omar: 'Yesterday I saw Jonas\'s test orders in the staging reports. At least they did not end up in my real numbers.' },
    setup(w) { const K = cluster(w, { 'northbeam/shop:4.1.2': shopImg('4.1.2'), 'northbeam/shop:4.2.0': shopImg('4.2.0') }, [blueDep, greenDep], { shop: { selector: { app: 'shop', slot: 'blue' }, port: 80, target: 8080, type: 'ClusterIP' }, 'shop-preview': { selector: { app: 'shop', slot: 'green' }, port: 80, target: 8080, type: 'ClusterIP' } });
      const g = K.deps['shop-green'], up = 86400 * 8 + 3600 * 4; g.at += up; for (const p of K.podsOf(g)) { p.at += up; p.run += up; }   // green went up yesterday
      w.rel = { staging: 0, thin: 0 }; },
    late(w) {
      const K = w.k8s; manifest(w, 'shop-blue.yaml', [K.toYaml(K.deps['shop-blue'])]); manifest(w, 'shop-green.yaml', [K.toYaml(K.deps['shop-green'])]); manifest(w, 'shop-service.yaml', [svcDoc('shop', K.svcs.shop), svcDoc('shop-preview', K.svcs['shop-preview'])]);
      watch(w, dt => { const e = K.serve('shop').eps; if (e.some(p => p.spec.env?.DB_HOST !== PROD)) w.rel.staging += dt; if (e.length < 6) w.rel.thin += dt; });
    },
    goals(w) {
      const K = w.k8s, eps = K.serve('shop').eps, green = eps.filter(p => p.spec.image.endsWith(':4.2.0')), g = K.deps['shop-green'], b = K.deps['shop-blue'], blueUp = b ? K.ready('shop-blue').filter(p => p.spec.image.endsWith(':4.1.2')).length : 0;
      const dbOk = g?.spec.env?.DB_HOST === PROD && eps.every(p => p.spec.env?.DB_HOST === PROD);
      return [goal(green.length >= 6 && green.length === eps.length, 'Customers are served by 4.2.0', !green.length ? 'The service shop still sends customers to blue' : green.length < eps.length ? 'Customers get a mix of blue and green' : `Only ${green.length} green pods serve customers. The shop needs six`),
        goal(dbOk, 'Orders go to the production database', 'shop-green has DB_HOST=db-staging.northbeam.test, so customer orders would land in the test database'),
        goal(blueUp >= 6, 'You can switch back in seconds', `shop-blue has ${blueUp} ready pods. Switching back would mean waiting for pods to start`)];
    },
    extras(w) {
      const K = w.k8s, y = depDoc(w, 'shop-green.yaml', 'shop-green'), sv = docs(w, 'shop-service.yaml').find(x => x?.kind === 'Service' && x.metadata?.name === 'shop');
      return [goal(w.rel.staging < 1, 'No customer order went to staging', `For ${Math.round(w.rel.staging)} seconds customers used pods that save orders in the staging database. Someone has to move those orders by hand`),
        goal(w.rel.thin < 1, 'The shop always had six pods', `For ${Math.round(w.rel.thin)} seconds fewer than six pods served customers`),
        goal(y && envOf(y).DB_HOST === PROD && (y.spec?.replicas ?? 1) >= 6 && sv?.spec?.selector?.slot === K.svcs.shop?.selector.slot, 'The manifests match the cluster', 'The files in ~/k8s still describe the old state, so the next kubectl apply undoes the switch or the fix')];
    },
    review: 'Green was tested against the staging database, and nobody set DB_HOST back. Its test orders looked fine because they really were saved, just in the wrong database. Green also ran only 2 pods, too few for real traffic. Blue-green is only safe when green equals blue apart from the version: the same settings and the same capacity. Keeping blue running makes the way back one selector change.',
    ways: ['kubectl set env deployment/shop-green DB_HOST=db01.northbeam.test, kubectl scale deployment shop-green --replicas=6, wait until ready, then kubectl patch service shop -p \'{"spec":{"selector":{"slot":"green"}}}\'', 'Fix shop-green.yaml, apply it, wait, then change the selector in shop-service.yaml and apply that', 'kubectl set selector service shop app=shop,slot=green once green is ready', 'Deleting blue after the switch removes the fast way back'],
  },
  {
    id: 'flag-off', level: 10, title: 'The shop is slow since 5.3.0, and finance needs it', from: 'sara', prio: 'Critical', mins: 15,
    text: 'Since this morning\'s release of shop 5.3.0, product pages take three to four seconds. Jonas says 5.3.0 has the new VAT rules that Omar needs, so going back to 5.2.4 is not an option. Please make the shop fast again without losing 5.3.0.',
    want: ['Pages are fast again', 'The shop still runs 5.3.0 with the new VAT rules'],
    hint: 'kubectl set env deployment/shop --list shows the settings and feature flags. kubectl logs deployment/shop shows how long each request takes, and what it waits for.',
    talk: { sara: 'Every product page takes three or four seconds since the release at 8:00. Customers leave.', jonas: 'The recommendations widget calls the new recommendations service, which the data team is still tuning. We built the widget behind a feature flag for exactly this case.', omar: 'The new VAT rules apply from Monday. If 5.3.0 goes away, our invoices are wrong.', mira: 'Our feature flags are environment variables on the deployment. Keep ~/k8s/shop.yaml in step with the cluster.' },
    setup(w) {
      const K = cluster(w, { 'northbeam/shop:5.2.4': flagged('5.2.4'), 'northbeam/shop:5.3.0': flagged('5.3.0') }, [SHOP], { shop: { selector: { app: 'shop' }, port: 80, target: 8080, type: 'ClusterIP' } });
      rolled(K, w, 'shop', { image: 'northbeam/shop:5.3.0', env: { ...SHOP.env, FEATURE_NEW_VAT: 'true', FEATURE_RECOMMENDATIONS: 'true' } }); for (let i = 0; i < 900; i++) { w.time++; K.tick(); } w.rel = { old: 0 };
      w.status = () => { const ms = slow(w.k8s, 'shop'); return ms < 1000 ? undefined : { title: 'Shop status', ok: false, big: 'Slow', small: ms === Infinity ? 'No ready pod' : `Pages take ${(ms / 1000).toFixed(1)} seconds` }; };
    },
    late(w) { const K = w.k8s; manifest(w, 'shop.yaml', [K.toYaml(K.deps.shop), svcDoc('shop', K.svcs.shop)]); watch(w, dt => { if (K.serve('shop').eps.some(p => !p.spec.image.endsWith(':5.3.0') || p.spec.env?.FEATURE_NEW_VAT !== 'true')) w.rel.old += dt; }); },
    goals(w) {
      const K = w.k8s, eps = K.serve('shop').eps, ms = slow(K, 'shop'), vat = eps.length && eps.every(p => p.spec.image.endsWith(':5.3.0') && p.spec.env?.FEATURE_NEW_VAT === 'true');
      return [goal(eps.length >= 6 && ms < 1000, 'Pages are fast again', !eps.length ? 'The shop service reaches no ready pod' : eps.length < 6 ? `Only ${eps.length} pods are ready` : 'Pages still take about 3.6 seconds: with FEATURE_RECOMMENDATIONS on, every product page waits for the recommendations service'),
        goal(vat, 'The shop runs 5.3.0 with the new VAT rules', eps.some(p => !p.spec.image.endsWith(':5.3.0')) ? 'The shop runs 5.2.4 again, with the old VAT rules' : 'FEATURE_NEW_VAT is not on, so the shop charges the old VAT rates')];
    },
    extras(w) {
      const y = depDoc(w, 'shop.yaml', 'shop'), e = envOf(y);
      return [goal(y && e.FEATURE_RECOMMENDATIONS !== 'true' && e.FEATURE_NEW_VAT === 'true' && ctr(y)?.image === 'northbeam/shop:5.3.0', 'The manifest matches the cluster', 'The next kubectl apply of ~/k8s/shop.yaml turns recommendations back on'),
        goal(w.rel.old < 1, 'Customers always got the new VAT rules', `For ${Math.round(w.rel.old)} seconds some pods ran without the new VAT rules`)];
    },
    review: 'Release 5.3.0 brought two changes: new VAT rules and a recommendations widget. The widget waited about 3.4 seconds for a slow service on every product page. Because it sat behind a feature flag, it could be switched off on its own while the VAT rules stayed. A rollback would have removed both. Feature flags separate deploying code from releasing features.',
    ways: ['kubectl set env deployment/shop FEATURE_RECOMMENDATIONS=false, and the same in ~/k8s/shop.yaml', 'Edit ~/k8s/shop.yaml and kubectl apply it', 'kubectl rollout undo is fast, and brings back the old VAT rules', 'A dedicated flag service switches features without new pods. Here a flag is an environment variable, so changing it starts a rolling update'],
  },
];
