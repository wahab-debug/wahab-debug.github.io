// The release, end-to-end and AI tickets: each is solved in at least two independent ways,
// the usual half-fixes are not accepted, and a saved game replays to the same result.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../js/game.js';
import { RELEASES } from '../js/tickets-release.js';
import { E2E } from '../js/tickets-e2e.js';
import { AI } from '../js/tickets-ai.js';

const edit = (s, cmd, f) => { const r = s.run(cmd); assert.ok(r.edit, `${cmd} should open the editor: ${r.out}`); const t = f(r.edit.text); assert.notEqual(t, r.edit.text, `${cmd}: the edit changed nothing`); assert.equal(s.save(r.edit, t), ''); };
const go = (s, steps) => { const out = []; for (const c of steps) { if (typeof c === 'function') c(s); else if (Array.isArray(c)) edit(s, ...c); else { const r = s.run(c); out.push('> ' + c + '\n' + r.out); } } return out.join(''); };
export const NEW = [...RELEASES, ...E2E, ...AI];

// ---- 10 Releases
const CO = '~/k8s/checkout.yaml', SE = '~/k8s/search.yaml', SH = '~/k8s/shop.yaml';
const ROLLING = t => t.replace('    type: Recreate\n', '    type: RollingUpdate\n    rollingUpdate:\n      maxSurge: 1\n      maxUnavailable: 0\n');
const READY = (path, extra = '') => t => t.replace('        resources:', `        readinessProbe:\n          httpGet:\n            path: ${path}\n            port: 9000\n${extra}        resources:`);
const PATCH_ROLL = `kubectl patch deployment checkout -p '{"spec":{"strategy":{"type":"RollingUpdate","rollingUpdate":{"maxSurge":1,"maxUnavailable":0}}}}'`;
const PROBE = `kubectl patch deployment search -p '{"spec":{"template":{"spec":{"containers":[{"name":"search","readinessProbe":{"httpGet":{"path":"/ready","port":9000}}}]}}}}'`;

export const SOLVE = {
  'recreate-outage': [
    ['patch the strategy, then set the image', ['kubectl describe deployment checkout', PATCH_ROLL, 'kubectl set image deployment/checkout checkout=northbeam/checkout:2.8.0', 'kubectl rollout status deployment/checkout', ['nano ' + CO, t => ROLLING(t).replace('checkout:2.7.3', 'checkout:2.8.0')]], 'A'],
    ['strategy and image in one apply', [['nano ' + CO, t => ROLLING(t).replace('checkout:2.7.3', 'checkout:2.8.0')], 'kubectl apply -f ' + CO, 'kubectl rollout status deployment/checkout'], 'A'],
    ['default rolling update, file left behind', [`kubectl patch deployment checkout -p '{"spec":{"strategy":{"type":"RollingUpdate"}}}'`, 'kubectl set image deploy checkout checkout=northbeam/checkout:2.8.0', 'sleep 120'], 'B'],
    ['image first, then the strategy', ['kubectl set image deployment/checkout checkout=northbeam/checkout:2.8.0', 'kubectl rollout status deployment/checkout', PATCH_ROLL, ['nano ' + CO, t => ROLLING(t).replace('checkout:2.7.3', 'checkout:2.8.0')]], 'B'],
  ],
  'cold-search': [
    ['readiness on /ready in the file, one apply', ['kubectl describe deployment search', 'kubectl logs deployment/search', ['nano ' + SE, t => READY('/ready')(t).replace('search:4.2.1', 'search:4.3.0')], 'kubectl apply -f ' + SE, 'kubectl rollout status deployment/search', 'kubectl rollout status deployment/search'], 'A'],
    ['probe by patch first, then the image', [PROBE, 'kubectl rollout status deployment/search', 'kubectl rollout status deployment/search', 'kubectl set image deployment/search search=northbeam/search:4.3.0', 'sleep 300', ['nano ' + SE, t => READY('/ready')(t).replace('search:4.2.1', 'search:4.3.0')]], 'A'],
    ['/healthz with a long delay', [['nano ' + SE, t => READY('/healthz', '          initialDelaySeconds: 45\n')(t).replace('search:4.2.1', 'search:4.3.0')], 'kubectl apply -f ' + SE, 'sleep 400'], 'B'],
  ],
  'canary-call': [
    ['compare logs, scale the canary to 0', ['kubectl get pods --show-labels', 'kubectl logs -l track=canary --tail=200 | grep -c " 500 "', 'kubectl logs -l track=stable --tail=200 | grep -c " 500 "', 'kubectl scale deployment checkout-canary --replicas=0', 'kubectl scale deployment checkout --replicas=10', 'sleep 30'], 'A'],
    ['delete the canary', ['kubectl delete deployment checkout-canary', 'kubectl scale deploy/checkout --replicas=10', 'kubectl rollout status deploy/checkout'], 'B'],
  ],
  'blue-green': [
    ['fix green, scale it, then patch the service', ['kubectl set env deployment/shop-green --list', 'kubectl set env deployment/shop-blue --list', 'kubectl set env deployment/shop-green DB_HOST=db01.northbeam.test', 'kubectl scale deployment shop-green --replicas=6', 'kubectl rollout status deployment/shop-green', `kubectl patch service shop -p '{"spec":{"selector":{"slot":"green"}}}'`, ['nano ~/k8s/shop-green.yaml', t => t.replace('replicas: 2', 'replicas: 6').replace('db-staging.northbeam.test', 'db01.northbeam.test')], ['nano ~/k8s/shop-service.yaml', t => t.replace('slot: blue', 'slot: green')]], 'A'],
    ['fix the files and apply them in order', [['nano ~/k8s/shop-green.yaml', t => t.replace('replicas: 2', 'replicas: 6').replace('db-staging.northbeam.test', 'db01.northbeam.test')], 'kubectl apply -f ~/k8s/shop-green.yaml', 'kubectl rollout status deployment/shop-green', 'kubectl get deploy', ['nano ~/k8s/shop-service.yaml', t => t.replace('slot: blue', 'slot: green')], 'kubectl apply -f ~/k8s/shop-service.yaml'], 'A'],
    ['set selector, files left behind', ['kubectl set env deploy/shop-green DB_HOST=db01.northbeam.test', 'kubectl scale deploy shop-green --replicas=6', 'sleep 40', 'kubectl set selector service shop app=shop,slot=green'], 'B'],
  ],
  'flag-off': [
    ['flag off in the cluster and the file', ['kubectl set env deployment/shop --list', 'kubectl logs deployment/shop --tail=5', 'kubectl set env deployment/shop FEATURE_RECOMMENDATIONS=false', 'kubectl rollout status deployment/shop', ['nano ' + SH, t => t.replace(/(name: FEATURE_RECOMMENDATIONS\n\s+value: )"true"/, '$1"false"')]], 'A'],
    ['file and apply', [['nano ' + SH, t => t.replace(/(name: FEATURE_RECOMMENDATIONS\n\s+value: )"true"/, '$1"false"')], 'kubectl apply -f ' + SH, 'sleep 60'], 'A'],
    ['set env only', ['kubectl set env deploy/shop FEATURE_RECOMMENDATIONS=false', 'sleep 60'], 'B'],
  ],
};

const NOT_ENOUGH = {
  'image only, still Recreate': ['recreate-outage', ['kubectl set image deployment/checkout checkout=northbeam/checkout:2.8.0', 'sleep 120']],
  'rolling update that drops half the pods': ['recreate-outage', [`kubectl patch deployment checkout -p '{"spec":{"strategy":{"type":"RollingUpdate","rollingUpdate":{"maxSurge":0,"maxUnavailable":"50%"}}}}'`, 'kubectl set image deployment/checkout checkout=northbeam/checkout:2.8.0', 'sleep 120']],
  'strategy fixed, 2.8.0 never released': ['recreate-outage', [PATCH_ROLL]],
  'new image, no probe': ['cold-search', ['kubectl set image deployment/search search=northbeam/search:4.3.0', 'sleep 300']],
  'readiness on /healthz': ['cold-search', [['nano ' + SE, t => READY('/healthz')(t).replace('search:4.2.1', 'search:4.3.0')], 'kubectl apply -f ' + SE, 'sleep 300']],
  'liveness probe on /ready': ['cold-search', [['nano ' + SE, t => t.replace('search:4.2.1', 'search:4.3.0').replace('        resources:', '        livenessProbe:\n          httpGet:\n            path: /ready\n            port: 9000\n        resources:')], 'kubectl apply -f ' + SE, 'sleep 300']],
  'promoted the canary': ['canary-call', ['kubectl set image deployment/checkout checkout=northbeam/checkout:3.0.0', 'kubectl scale deployment checkout-canary --replicas=0', 'kubectl scale deployment checkout --replicas=10', 'sleep 120']],
  'canary out, nine pods left': ['canary-call', ['kubectl scale deployment checkout-canary --replicas=0', 'sleep 30']],
  'switched straight away': ['blue-green', [`kubectl patch svc shop -p '{"spec":{"selector":{"slot":"green"}}}'`]],
  'right database, too few pods': ['blue-green', ['kubectl set env deployment/shop-green DB_HOST=db01.northbeam.test', 'sleep 30', 'kubectl set selector service shop app=shop,slot=green']],
  'switched and deleted blue': ['blue-green', ['kubectl set env deployment/shop-green DB_HOST=db01.northbeam.test', 'kubectl scale deployment shop-green --replicas=6', 'sleep 40', 'kubectl set selector service shop app=shop,slot=green', 'kubectl delete deployment shop-blue']],
  'rolled back to 5.2.4': ['flag-off', ['kubectl rollout undo deployment/shop', 'sleep 60']],
  'flag set to an unquoted false': ['flag-off', [['nano ' + SH, t => t.replace(/(name: FEATURE_RECOMMENDATIONS\n\s+value: )"true"/, '$1false')], 'kubectl apply -f ' + SH, 'sleep 60']],
  'both flags off': ['flag-off', ['kubectl set env deployment/shop FEATURE_RECOMMENDATIONS=false FEATURE_NEW_VAT=false', 'sleep 60']],
};

// ---- 11 End to end
const LIVE = '/etc/letsencrypt/live/shop.northbeam.test', RCONF = '/etc/letsencrypt/renewal/shop.northbeam.test.conf', HOOK = '/etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh';
const ENV = '/etc/shop/shop.env', NEWPW = 'R7nB3qZ6tL1yD5cF', CHR = '/etc/chrony/chrony.conf';
const both = cmd => `for h in web01 web02; do ssh $h "${cmd}"; done`;
Object.assign(SOLVE, {
  'cert-expired': [
    ['reload now, deploy hook script', ['curl -sI https://shop.northbeam.test', 'ssh lb01', 'sudo certbot certificates', `openssl x509 -in ${LIVE}/cert.pem -noout -enddate`, 'openssl s_client -connect shop.northbeam.test:443 </dev/null 2>/dev/null | openssl x509 -noout -enddate', 'sudo nginx -t', 'sudo systemctl reload nginx', `printf '#!/bin/sh\\nsystemctl reload nginx\\n' | sudo tee ${HOOK}`, `sudo chmod 755 ${HOOK}`, 'sudo certbot renew --dry-run'], 'A'],
    ['nginx -s reload, renew_hook in the renewal file', ['ssh lb01', 'sudo nginx -s reload', ['sudo nano ' + RCONF, t => t.replace('[renewalparams]\n', '[renewalparams]\nrenew_hook = systemctl reload nginx\n')]], 'A'],
    ['forced renewal with a deploy hook', ['ssh lb01', 'sudo certbot renew --force-renewal --deploy-hook "systemctl reload nginx"', 'curl -sI https://shop.northbeam.test'], 'B'],
    ['reload now, reload every night', ['ssh lb01', 'sudo systemctl reload nginx', 'echo "30 4 * * * root systemctl reload nginx" | sudo tee /etc/cron.d/reload-nginx'], 'B'],
  ],
  'stale-secret': [
    ['copy the new password to web02', ['cat ~/ansible/rotate-db-password.log', 'ssh web02 sudo journalctl -u shop -n 5', 'ssh web01 sudo grep DB_PASSWORD ' + ENV, `ssh web02 "sudo sed -i s/^DB_PASSWORD=.*/DB_PASSWORD=${NEWPW}/ ${ENV}; sudo systemctl restart shop"`, 'curl -s http://shop.northbeam.test/'], 'A'],
    ['whole file from web01, kept its permissions', [`ssh web01 sudo cat ${ENV} | ssh web02 sudo tee ${ENV}`, 'ssh web02 sudo systemctl restart shop'], 'A'],
    ['in nano, with another change too', ['ssh web02', ['sudo nano ' + ENV, t => t.replace(/^DB_PASSWORD=.*$/m, 'DB_PASSWORD=' + NEWPW).replace('LOG_LEVEL=info', 'LOG_LEVEL=warn')], 'sudo systemctl restart shop'], 'B'],
  ],
  'floating-base': [
    ['pin the base image to 3.12', ['ssh ci01', 'cd pricing', 'docker build -t pricing .', 'docker images', "sed -i 's#base/python:latest#base/python:3.12#' Dockerfile", 'docker build -t pricing .'], 'A'],
    ['move to 3.13 on purpose', ['ssh ci01', 'cd pricing', 'sed -i s/numpy==1.26.4/numpy==2.1.3/ requirements.txt', 'sed -i s/np.float_/np.float64/ pricing/rounding.py', "sed -i 's#python:latest#python:3.13#' Dockerfile", 'docker build -t pricing:2 .'], 'A'],
    ['pin the digest of 3.12', ['ssh ci01', 'docker image inspect registry.northbeam.test/base/python:3.12', ['nano pricing/Dockerfile', t => t.replace('base/python:latest', 'base/python@sha256:4e8a03b6f19c72d5a0e6b3c18f7d24a95e0c61b8d3f7a2c49e15b06d8a3f7c21')]], 'A'],
    ['3.13 with an unpinned numpy', ['ssh ci01', 'cd pricing', 'sed -i s/numpy==1.26.4/numpy/ requirements.txt', 'sed -i s/np.float_/np.float64/ pricing/rounding.py', "sed -i 's#python:latest#python:3.13#' Dockerfile"], 'B'],
  ],
  'clock-drift': [
    ['point chrony at ns01 and restart it', [both('date'), 'ssh web02', 'timedatectl', 'chronyc sources', `sudo sed -i s/10.0.10.9/10.0.10.2/ ${CHR}`, 'sudo systemctl restart chrony', 'sleep 5', 'timedatectl', 'chronyc tracking'], 'A'],
    ['nano, restart, makestep', ['ssh web02', ['sudo nano ' + CHR, t => t.replace('server 10.0.10.9 iburst', 'server ns01.northbeam.test iburst')], 'sudo systemctl restart chronyd', 'sudo chronyc makestep', 'date'], 'A'],
    ['fixed, but chrony left disabled', ['ssh web02', `sudo sed -i s/10.0.10.9/10.0.10.2/ ${CHR}`, 'sudo systemctl restart chrony', 'sudo systemctl disable chrony', 'sleep 5'], 'B'],
  ],
  'slow-provider': [
    ['timeout and a limit on both servers', ['ssh web01 sudo journalctl -u shop -n 5', 'curl -w "%{time_total}\\n" -o /dev/null -s https://api.payments.example/v2/health', both(`sudo sed -i -e s/^PAYMENT_TIMEOUT=60/PAYMENT_TIMEOUT=3/ -e 's/^# PAYMENT_MAX_CONCURRENT=.*/PAYMENT_MAX_CONCURRENT=2/' ${ENV}; sudo systemctl restart shop`)], 'A'],
    ['timeout only', [both(`sudo sed -i s/^PAYMENT_TIMEOUT=60/PAYMENT_TIMEOUT=3/ ${ENV}; sudo systemctl restart shop`)], 'B'],
    ['limit only, in nano', [`ssh web01`, ['sudo nano ' + ENV, t => t.replace(/^# PAYMENT_MAX_CONCURRENT=.*$/m, 'PAYMENT_MAX_CONCURRENT=2')], 'sudo systemctl restart shop', 'exit', 'ssh web02', ['sudo nano ' + ENV, t => t.replace(/^# PAYMENT_MAX_CONCURRENT=.*$/m, 'PAYMENT_MAX_CONCURRENT=2')], 'sudo systemctl restart shop'], 'A'],
  ],
});
Object.assign(NOT_ENOUGH, {
  'reload only, no hook': ['cert-expired', ['ssh lb01 sudo systemctl reload nginx']],
  'hook only, old certificate still served': ['cert-expired', ['ssh lb01', `printf '#!/bin/sh\\nsystemctl reload nginx\\n' | sudo tee ${HOOK}`, `sudo chmod 755 ${HOOK}`]],
  'hook script not executable': ['cert-expired', ['ssh lb01', 'sudo systemctl reload nginx', `echo "systemctl reload nginx" | sudo tee ${HOOK}`]],
  'web02 out of the pool': ['stale-secret', ['ssh lb01', 'sudo sed -i "s/10.0.20.12:8080/& down/" /etc/nginx/conf.d/shop.conf', 'sudo nginx -s reload']],
  'restarted, still the old password': ['stale-secret', ['ssh web02 sudo systemctl restart shop']],
  'password changed, shop not restarted': ['stale-secret', [`ssh web02 sudo sed -i s/^DB_PASSWORD=.*/DB_PASSWORD=${NEWPW}/ ${ENV}`]],
  'numpy upgraded, old code': ['floating-base', ['ssh ci01', 'cd pricing', 'sed -i s/numpy==1.26.4/numpy==2.1.3/ requirements.txt']],
  'builds, still on latest': ['floating-base', ['ssh ci01', 'cd pricing', 'sed -i s/numpy==1.26.4/numpy==2.1.3/ requirements.txt', 'sed -i s/np.float_/np.float64/ pricing/rounding.py']],
  'base image from Docker Hub': ['floating-base', ['ssh ci01', 'cd pricing', "sed -i 's#registry.northbeam.test/base/python:latest#python:3.12-slim#' Dockerfile"]],
  'date -s by hand': ['clock-drift', ['ssh web02', `sudo date -s "$(ssh web01 date +%FT%TZ)"`]],
  'makestep without a time source': ['clock-drift', ['ssh web02 sudo chronyc makestep']],
  'file fixed, chrony not restarted': ['clock-drift', [`ssh web02 sudo sed -i s/10.0.10.9/10.0.10.2/ ${CHR}`]],
  'more workers only': ['slow-provider', [both(`sudo sed -i s/^WORKERS=4/WORKERS=27/ ${ENV}; sudo systemctl restart shop`)]],
  'a timeout shorter than normal payments': ['slow-provider', [both(`sudo sed -i s/^PAYMENT_TIMEOUT=60/PAYMENT_TIMEOUT=0.5/ ${ENV}; sudo systemctl restart shop`)]],
  'timeout on web01 only': ['slow-provider', [`ssh web01 "sudo sed -i s/^PAYMENT_TIMEOUT=60/PAYMENT_TIMEOUT=3/ ${ENV}; sudo systemctl restart shop"`]],
  'settings changed, shop not restarted': ['slow-provider', [both(`sudo sed -i s/^PAYMENT_TIMEOUT=60/PAYMENT_TIMEOUT=3/ ${ENV}`)]],
});

// ---- 12 AI in production
const RUN = (o = '') => `docker run -d --name assistant --gpus all -p 8000:8000 --restart unless-stopped -e MODEL=northbeam/support-8b ${o} northbeam/assistant:2.0`;
const DEP = '/opt/assistant/deploy.sh', BOTCFG = '/etc/support-bot/config.yaml', SUMCFG = '/etc/summarizer/config.yaml';
const NEWKEY = 'nbk_live_Zc4tR8wQ1mP6xV3nB9hL2sK7dF5gJ0yA', SEC = '/etc/support-bot/secret.env';
const KEYRUN = `sudo docker run -d --name support-bot --restart unless-stopped -p 8080:8080 --env-file ${SEC} support-bot:3.2`;
const retry = o => t => t.replace(/max_attempts: \d+/, `max_attempts: ${o.max ?? 8}`).replace(/delay_seconds: [\d.]+/, `delay_seconds: ${o.delay ?? 0}`).replace(/backoff: \w+/, `backoff: ${o.backoff ?? 'none'}`).replace(/jitter: \w+/, `jitter: ${o.jitter ?? false}`).replace(/respect_retry_after: \w+/, `respect_retry_after: ${o.ra ?? false}`);
const summ = o => t => t.replace(/include: \w+/, `include: ${o.include ?? 'all'}`).replace(/last_messages: \d+/, `last_messages: ${o.last ?? 20}`).replace(/attach_logs: \w+/, `attach_logs: ${o.logs ?? 'true'}`).replace(/prompt_caching: \w+/, `prompt_caching: ${o.cache ?? false}`).replace(/max_output_tokens: \d+/, `max_output_tokens: ${o.out ?? 4096}`);
Object.assign(SOLVE, {
  'gpu-full': [
    ['remove the idle backfill', ['ssh gpu01', 'docker ps', 'docker logs --tail 5 assistant', 'nvidia-smi', 'docker top embed-backfill', 'docker logs embed-backfill', 'docker rm -f embed-backfill', 'sleep 60', 'nvidia-smi --query-gpu=memory.used,memory.total --format=csv', 'curl -s localhost:8000/health'], 'A'],
    ['no restart policy, then stop', ['ssh gpu01', 'docker update --restart no embed-backfill', 'docker stop embed-backfill', 'sleep 60'], 'A'],
    ['8-bit and a short context next to the backfill', ['ssh gpu01', 'docker rm -f assistant', RUN('-e DTYPE=int8 -e MAX_CONTEXT=8192'), 'sleep 480'], 'B'],
  ],
  'model-download': [
    ['mount /srv/models, deploy, then go offline', ['ssh gpu01', 'docker logs assistant', 'cat ' + DEP, `sudo sed -i 's#--restart unless-stopped#--restart unless-stopped -v /srv/models:/root/.cache/huggingface#' ${DEP}`, 'sudo ' + DEP + ' 2.1', 'sleep 480', `sudo sed -i 's#-e MODEL=#-e HF_HUB_OFFLINE=1 -e MODEL=#' ${DEP}`, 'curl -s localhost:8000/health'], 'A'],
    ['named volume and HF_HOME', ['ssh gpu01', ['sudo nano ' + DEP, t => t.replace('--restart unless-stopped', '--restart unless-stopped -v hf-cache:/models -e HF_HOME=/models')], 'sudo ' + DEP + ' 2.1', 'sleep 480', 'docker volume ls'], 'B'],
  ],
  'retry-storm': [
    ['backoff, jitter and retry-after', ['ssh bot01', 'sudo journalctl -u support-bot -n 20', 'cat ' + BOTCFG, ['sudo nano ' + BOTCFG, retry({ max: 6, delay: 1, backoff: 'exponential', jitter: true, ra: true })], 'sudo systemctl restart support-bot'], 'A'],
    ['honour retry-after only', ['ssh bot01', `sudo sed -i 's/respect_retry_after: false/respect_retry_after: true/' ${BOTCFG}`, 'sudo systemctl restart support-bot'], 'B'],
    ['linear backoff', ['ssh bot01', ['sudo nano ' + BOTCFG, retry({ max: 6, delay: 2, backoff: 'linear' })], 'sudo systemctl restart support-bot'], 'C'],
  ],
  'key-in-image': [
    ['new key, image without it, then revoke', ['ssh bot01', 'docker history --no-trunc support-bot:3.1', 'aikeys list', 'aikeys create support-bot', `echo PROVIDER_API_KEY=${NEWKEY} | sudo tee ${SEC} > /dev/null`, `sudo chmod 600 ${SEC}`, 'cd support-bot', "sed -i '/^ENV PROVIDER_API_KEY/d' Dockerfile", 'docker build -t support-bot:3.2 .', 'docker rm -f support-bot', KEYRUN, 'docker ps', 'aikeys revoke key-7f3a2c'], 'A'],
    ['key on the command line', ['ssh bot01', 'aikeys create support-bot', 'cd support-bot', ['nano Dockerfile', t => t.replace(/^ENV PROVIDER_API_KEY=.*\n/m, '')], 'docker build -t support-bot:3.2 .', 'docker rm -f support-bot', `docker run -d --name support-bot --restart unless-stopped -p 8080:8080 -e PROVIDER_API_KEY=${NEWKEY} support-bot:3.2`, 'aikeys revoke key-7f3a2c'], 'B'],
    ['revoke first', ['ssh bot01', 'aikeys revoke key-7f3a2c', 'sleep 120', 'aikeys create support-bot', `echo PROVIDER_API_KEY=${NEWKEY} | sudo tee ${SEC}`, `sudo chmod 600 ${SEC}`, "sed -i '/^ENV PROVIDER_API_KEY/d' support-bot/Dockerfile", 'docker build -t support-bot:3.2 support-bot', 'docker rm -f support-bot', KEYRUN], 'B'],
  ],
  'token-bill': [
    ['last 20, order log for refunds, cache', ['ssh bot01', 'sudo journalctl -u summarizer -n 10', 'cat ' + SUMCFG, ['sudo nano ' + SUMCFG, summ({ include: 'last', last: 20, logs: 'refunds', cache: true })], 'sudo systemctl restart summarizer', 'sudo journalctl -u summarizer -n 2'], 'A'],
    ['last 15 and refunds, no cache', ['ssh bot01', `sudo sed -i -e 's/include: all/include: last/' -e 's/last_messages: 20/last_messages: 15/' -e 's/attach_logs: true/attach_logs: refunds/' ${SUMCFG}`, 'sudo systemctl restart summarizer'], 'B'],
  ],
});
Object.assign(NOT_ENOUGH, {
  'backfill only stopped': ['gpu-full', ['ssh gpu01 docker stop embed-backfill', 'sleep 60']],
  'assistant restarted without a GPU': ['gpu-full', ['ssh gpu01', 'docker rm -f embed-backfill assistant', 'docker run -d --name assistant -p 8000:8000 --restart unless-stopped northbeam/assistant:2.0', 'sleep 60']],
  'deployed again, nothing changed': ['model-download', ['ssh gpu01', 'sudo ' + DEP + ' 2.1', 'sleep 480']],
  'offline before the cache is filled': ['model-download', ['ssh gpu01', `sudo sed -i 's#--restart unless-stopped#--restart unless-stopped -v /srv/models:/root/.cache/huggingface -e HF_HUB_OFFLINE=1#' ${DEP}`, 'sudo ' + DEP + ' 2.1', 'sleep 480']],
  'more attempts, still instant': ['retry-storm', ['ssh bot01', `sudo sed -i 's/max_attempts: 8/max_attempts: 20/' ${BOTCFG}`, 'sudo systemctl restart support-bot']],
  'good settings, bot not restarted': ['retry-storm', ['ssh bot01', ['sudo nano ' + BOTCFG, retry({ max: 6, delay: 1, backoff: 'exponential', jitter: true, ra: true })]]],
  'too few retries': ['retry-storm', ['ssh bot01', ['sudo nano ' + BOTCFG, retry({ max: 3, delay: 1, backoff: 'exponential', jitter: true })], 'sudo systemctl restart support-bot']],
  'only revoked': ['key-in-image', ['ssh bot01 aikeys revoke key-7f3a2c']],
  'new image and key, old key still active': ['key-in-image', ['ssh bot01', 'aikeys create support-bot', `echo PROVIDER_API_KEY=${NEWKEY} | sudo tee ${SEC}`, `sudo chmod 600 ${SEC}`, "sed -i '/^ENV PROVIDER_API_KEY/d' support-bot/Dockerfile", 'docker build -t support-bot:3.2 support-bot', 'docker rm -f support-bot', KEYRUN]],
  'key moved to an ARG in the Dockerfile': ['key-in-image', ['ssh bot01', 'aikeys create support-bot', 'cd support-bot', `sed -i 's/^ENV PROVIDER_API_KEY=.*/ARG PROVIDER_API_KEY=${NEWKEY}/' Dockerfile`, 'docker build -t support-bot:3.2 .', 'docker rm -f support-bot', `docker run -d --name support-bot --restart unless-stopped -p 8080:8080 -e PROVIDER_API_KEY=${NEWKEY} support-bot:3.2`, 'aikeys revoke key-7f3a2c']],
  'shorter output only': ['token-bill', ['ssh bot01', `sudo sed -i 's/max_output_tokens: 4096/max_output_tokens: 300/' ${SUMCFG}`, 'sudo systemctl restart summarizer']],
  'no order logs at all': ['token-bill', ['ssh bot01', ['sudo nano ' + SUMCFG, summ({ include: 'last', last: 20, logs: 'false', cache: true })], 'sudo systemctl restart summarizer']],
  'cheap settings, not restarted': ['token-bill', ['ssh bot01', ['sudo nano ' + SUMCFG, summ({ include: 'last', last: 20, logs: 'refunds', cache: true })]]],
});

test('every new ticket has at least two tested solutions', () => { for (const t of NEW) assert.ok((SOLVE[t.id] ?? []).length >= 2, t.id); });
for (const t of NEW) {
  test(`${t.id} starts unsolved`, () => { const s = new Session(t.id); s.w.advance(30); assert.equal(s.judge().solved, false); });
  test(`${t.id}: judging changes nothing`, () => { const s = new Session(t.id), a = JSON.stringify(s.judge()); assert.equal(JSON.stringify(s.judge()), a); });
  for (const [name, steps, grade] of SOLVE[t.id] ?? []) {
    test(`${t.id}: ${name}`, () => {
      const s = new Session(t.id), out = go(s, steps), j = s.judge();
      assert.ok(j.solved, j.goals.filter(g => !g.ok).map(g => g.fail).join('; ') + '\n' + out);
      if (grade) assert.equal(j.grade, grade, j.extras.filter(g => !g.ok).map(g => g.fail).join('; ') + '\n' + out);
      assert.equal(s.judge().solved, true, 'judging twice gives the same result');
      const again = Session.replay(t.id, JSON.parse(JSON.stringify(s.log)));
      assert.equal(again.judge().solved, true, 'a saved game replays to the same result');
      if (grade) assert.equal(again.judge().grade, grade, 'a saved game replays to the same grade');
    });
  }
}
for (const [name, [id, steps]] of Object.entries(NOT_ENOUGH)) test(`${id}, not enough: ${name}`, () => { const s = new Session(id), out = go(s, steps); assert.equal(s.judge().solved, false, out); });
