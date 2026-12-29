// Solves every ticket in several independent ways, and checks that half-fixes are not accepted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../js/game.js';
import { TICKETS } from '../js/tickets.js';

const edit = (s, cmd, f) => { const r = s.run(cmd); assert.ok(r.edit, `${cmd} should open the editor: ${r.out}`); assert.equal(s.save(r.edit, f(r.edit.text)), ''); };
const go = (s, steps) => { const out = []; for (const c of steps) { if (typeof c === 'function') c(s); else if (Array.isArray(c)) edit(s, ...c); else out.push('> ' + c + '\n' + s.run(c).out); } return out.join(''); };
const POOL = '/etc/nginx/conf.d/shop.conf', APPLY = 'ssh lb01 sudo systemctl reload nginx';
const workers = n => `for h in web01 web02; do ssh $h "sudo sed -i s/WORKERS=4/WORKERS=${n}/ /etc/shop/shop.env; sudo systemctl restart shop"; done`;
const INDEX = 'ssh db01 "sudo -u postgres psql shop -c \'CREATE INDEX CONCURRENTLY ON products (category)\'"';
const NET = '/etc/netplan/01-netcfg.yaml';

// [name, steps, expected grade or null for any]
export const SOLVE = {
  'disk-full': [
    ['truncate and lower the level', ['ssh web01', 'sudo truncate -s 0 /var/log/shop/shop.log', 'sudo sed -i "s/LOG_LEVEL=debug/LOG_LEVEL=info/" /etc/shop/shop.env', 'sudo systemctl start shop'], 'A'],
    ['delete, edit in nano, start', ['ssh web01', 'sudo rm /var/log/shop/shop.log', ['sudo nano /etc/shop/shop.env', t => t.replace('debug', 'warn')], 'sudo systemctl start shop'], 'A'],
    ['bring back web02', ['ssh lb01', ['sudo vim ' + POOL, t => t.replace(' down', '')], 'sudo nginx -t && sudo nginx -s reload'], 'B'],
    ['grow the disk', ['ssh web01', 'sudo lvextend -r -l +100%FREE /dev/vg0/root', 'sudo systemctl start shop'], null],
    ['rotate every hour', ['ssh web01', 'sudo truncate -s 0 /var/log/shop/shop.log', 'sudo tee /etc/logrotate.d/shop <<EOF\n/var/log/shop/*.log {\n  size 500M\n  rotate 4\n  compress\n}\nEOF', 'echo "0 * * * * root /usr/sbin/logrotate /etc/logrotate.conf" | sudo tee -a /etc/crontab', 'sudo systemctl start shop'], 'A'],
    ['send the log nowhere', ['ssh web01', 'sudo sh -c "> /var/log/shop/shop.log"', 'sudo sed -i "s#^LOG_FILE=.*#LOG_FILE=/dev/null#" /etc/shop/shop.env', 'sudo systemctl restart shop'], 'A'],
  ],
  'night-export': [
    ['group', ['ssh files01', 'sudo chmod +x /opt/export/export.sh', 'sudo usermod -aG finance export', 'sudo chmod g+w /srv/reports'], 'A'],
    ['access list and bash in cron', ['ssh files01', 'sudo setfacl -m u:export:rwx /srv/reports', 'sudo sed -i "s#export /opt#export bash /opt#" /etc/cron.d/export'], 'A'],
    ['777', ['ssh files01', 'sudo chmod 777 /srv/reports /opt/export/export.sh'], 'C'],
    ['chown', ['ssh files01', 'sudo chmod 755 /opt/export/export.sh', 'sudo chown export:finance /srv/reports'], 'A'],
    ['run as root', ['ssh files01', 'sudo chmod 755 /opt/export/export.sh', 'sudo sed -i "s/ export / root /" /etc/cron.d/export'], 'A'],
  ],
  'wrong-name': [
    ['fix the record', ['ssh ns01', 'sudo sed -i "s/10.0.20.15/10.0.20.5/" /etc/bind/db.northbeam.test', 'sudo rndc reload'], 'A'],
    ['alias record', ['ssh ns01', ['sudo nano /etc/bind/db.northbeam.test', t => t.replace(/^shop .*$/m, 'shop IN CNAME lb01')], 'sudo systemctl restart bind9'], 'A'],
    ['second address, by hand', ['ssh lb01', 'sudo ip addr add 10.0.20.15/24 dev eno1'], 'B'],
    ['second address, saved', ['ssh lb01', ['sudo nano ' + NET, t => t.replace('- 10.0.20.5/24', '- 10.0.20.5/24\n        - 10.0.20.15/24')], 'sudo netplan apply'], 'A'],
  ],
  'db-blocked': [
    ['one host', ['ssh db01', 'sudo ufw allow from 10.0.20.13 to any port 5432'], 'A'],
    ['whole subnet', ['ssh db01', 'sudo ufw allow from 10.0.20.0/24 to any port 5432 proto tcp'], 'A'],
    ['iptables', ['ssh db01 sudo iptables -I INPUT -s 10.0.20.13 -p tcp --dport 5432 -j ACCEPT'], 'A'],
    ['firewall off', ['ssh db01 sudo ufw disable'], 'B'],
  ],
  'new-server': [
    ['port 18 and netplan', [s => s.install({ power: ['A', 'B'], port: 18 }), 'console web03', ['sudo nano ' + NET, t => t.replace('192.168.1.50/24', '10.0.20.13/24').replace('      nameservers', '      routes:\n        - to: default\n          via: 10.0.20.1\n      nameservers')], 'sudo netplan apply'], 'A'],
    ['wrong VLAN, fixed on the switch', [s => s.install({ power: ['A', 'A'], port: 14 }), 'ssh sw01', 'conf t', 'int gi1/0/14', 'switchport access vlan 20', 'end', 'exit', 'console web03', `sudo tee ${NET} <<EOF\nnetwork:\n  version: 2\n  ethernets:\n    eno1:\n      addresses: [10.0.20.13/24]\n      routes:\n        - to: default\n          via: 10.0.20.1\nEOF`, 'sudo netplan apply'], 'B'],
    ['DHCP reservation on a port that was shut', [s => s.install({ power: ['A', 'B'], port: 22 }), 'ssh sw01', 'conf t', 'int gi1/0/22', 'no shut', 'end', 'exit', 'ssh ns01', 'echo "host web03 { hardware ethernet 52:54:00:20:00:13; fixed-address 10.0.20.13; }" | sudo tee -a /etc/dhcp/dhcpd.conf', 'sudo systemctl restart isc-dhcp-server', 'exit', 'console web03', ['sudo nano ' + NET, () => 'network:\n  version: 2\n  ethernets:\n    eno1:\n      dhcp4: true\n'], 'sudo netplan apply'], 'A'],
  ],
  'patch-night': [
    ['rolling', ['ssh web02', 'sudo apt update', 'sudo apt upgrade -y', 'sudo systemctl enable shop', 'sudo reboot', 'sleep 40', 'ssh web01', 'sudo apt-get update && sudo apt-get -y dist-upgrade', 'sudo reboot', 'sleep 40'], 'A'],
    ['loop, starting the shop by hand', ['for h in web02 web01; do ssh $h "sudo apt update; sudo apt upgrade -y; sudo reboot"; sleep 45; ssh $h sudo systemctl start shop; done'], 'B'],
    ['both at once', ['for h in web01 web02; do ssh $h "sudo apt update && sudo apt full-upgrade -y; sudo reboot"; done', 'sleep 60', 'ssh web02 sudo systemctl enable --now shop'], 'B'],
  ],
  'flash-sale': [
    ['index and workers', [INDEX, workers(8)], 'B'],
    ['nginx deny and workers', [`ssh lb01 "sudo sed -i '/location/a deny 203.0.113.66;' ${POOL}"`, APPLY, workers(8)], null],
    ['rate limit and workers', ['ssh lb01', ['sudo nano ' + POOL, t => 'limit_req_zone $binary_remote_addr zone=perip:10m rate=10r/s;\n' + t.replace('location / {', 'location / {\n        limit_req zone=perip burst=20 nodelay;')], 'sudo systemctl reload nginx', 'exit', workers(8)], null],
    ['cache and index', ['ssh lb01', ['sudo nano ' + POOL, t => 'proxy_cache_path /var/cache/nginx keys_zone=shop:10m;\n' + t.replace('location / {', 'location / {\n        proxy_cache shop;\n        proxy_cache_valid 200 30s;')], 'sudo nginx -t', 'sudo nginx -s reload', 'exit', INDEX], null],
    ['firewall and third server', ['ssh lb01', 'sudo iptables -A INPUT -s 203.0.113.66 -j DROP', ['sudo nano ' + POOL, t => t.replace('server 10.0.20.12:8080;', 'server 10.0.20.12:8080;\n    server 10.0.20.13:8080;')], 'sudo nginx -s reload', 'exit', 'ssh web03 sudo systemctl enable --now shop'], null],
    ['bigger database and more workers', ['ssh hv01 sudo virsh setvcpus db01 12 --live', workers(16)], null],
    ['user agent block and index', ['ssh lb01', ['sudo nano ' + POOL, t => t.replace('location / {', 'location / {\n        if ($http_user_agent ~* "pricehound") { return 403; }')], 'sudo nginx -s reload', 'exit', INDEX], 'A'],
  ],
  'bad-commit': [
    ['revert', ['cd shop-config', 'git log --oneline', 'git revert HEAD~1', 'git push'], 'A'],
    ['fix forward', ['cd ~/shop-config', 'sed -i "s/^DB_HOST=.*/DB_HOST=10.0.20.21/" shop.env', 'git commit -am "Fix database host"', 'git push origin main'], 'A'],
    ['branch and merge', ['cd shop-config', 'git switch -c fix', ['nano shop.env', t => t.replace('db-primary.northbeam.test', 'db01.northbeam.test')], 'git add .', 'git commit -m fix', 'git switch main', 'git merge fix', 'git push'], 'A'],
    ['create the missing name', ['ssh ns01', 'echo "db-primary IN A 10.0.20.21" | sudo tee -a /etc/bind/db.northbeam.test', 'sudo rndc reload'], 'A'],
    ['restore the old file, add the good line again', ['cd shop-config', 'git checkout main~2 -- shop.env', 'printf "\\n# Payments\\nPAYMENT_TIMEOUT=8\\n" >> shop.env', 'git add shop.env', 'git commit -m "Restore settings"', 'git push'], 'A'],
  ],
  'crash-loop': [
    ['service name and port', ['ssh app01', 'cd /opt/reviews', 'sed -i "s/localhost/cache/; s/8080:80/8080:3000/" docker-compose.yml', 'docker compose up -d', 'sleep 5'], 'A'],
    ['PORT=80', ['ssh app01', 'cd /opt/reviews', ['nano docker-compose.yml', t => t.replace('redis://localhost:6379', 'redis://cache:6379\n      PORT: 80')], 'docker compose up -d'], 'A'],
    ['by hand', ['ssh app01', 'docker rm -f reviews-reviews-1', 'docker run -d --name reviews --network reviews_default --restart always -p 8080:3000 -e REDIS_URL=redis://cache:6379 northbeam/reviews:3.2'], 'B'],
  ],
  'status-page': [
    ['associate and allow', ['aws ec2 associate-route-table --route-table-id rtb-0pub1 --subnet-id subnet-0a11', 'aws ec2 authorize-security-group-ingress --group-id sg-0stat --protocol tcp --port 80 --cidr 0.0.0.0/0', 'curl -s status.northbeam.test'], 'A'],
    ['main table and the other group', ['aws ec2 create-route --route-table-id rtb-0prv7 --destination-cidr-block 0.0.0.0/0 --gateway-id igw-0a51c2', 'aws ec2 modify-instance-attribute --instance-id i-0b7e21 --groups sg-0stat sg-0web2'], 'B'],
    ['open everything', ['aws ec2 associate-route-table --route-table-id rtb-0pub1 --subnet-id subnet-0a11', 'aws ec2 authorize-security-group-ingress --group-id sg-0stat --protocol -1 --cidr 0.0.0.0/0'], 'B'],
  ],
  'open-bucket': [
    ['block public access', ['aws s3api put-public-access-block --bucket northbeam-invoices --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true'], 'B'],
    ['new policy', ['aws s3api get-bucket-policy --bucket northbeam-invoices | jq -r ".Policy | fromjson" > p.json', ['nano p.json', t => { const p = JSON.parse(t); p.Statement.shift(); return JSON.stringify(p); }], 'aws s3api put-bucket-policy --bucket northbeam-invoices --policy file://p.json'], 'B'],
  ],
  'plan-destroys-db': [
    ['moved block', ['cd infra', ['nano main.tf', t => t + '\nmoved {\n  from = aws_db_instance.orders\n  to   = aws_db_instance.main\n}\n'], 'sed -i "s/1/3/" variables.tf', 'terraform plan', 'terraform apply -auto-approve'], 'A'],
    ['state mv', ['cd infra', 'terraform state mv aws_db_instance.orders aws_db_instance.main', 'sed -i s/1/3/ variables.tf', 'echo yes | terraform apply'], 'A'],
    ['rename back', ['cd infra', 'sed -i \'s/"aws_db_instance" "main"/"aws_db_instance" "orders"/\' main.tf', 'sed -i s/1/3/ variables.tf', 'terraform apply --auto-approve'], 'A'],
    ['target', ['cd infra', 'terraform apply -target=aws_instance.web -var=web_count=3 -auto-approve'], 'C'],
  ],
  'stuck-rollout': [
    ['undo', ['kubectl rollout undo deployment/checkout', 'sleep 60', 'kubectl rollout status deploy checkout'], null],
    ['set resources', ['kubectl set resources deployment checkout --limits=memory=256Mi', 'sleep 60'], null],
    ['edit the file and apply', ['sed -i "s/128Mi/256Mi/" k8s/checkout.yaml', 'kubectl apply -f k8s/checkout.yaml', 'sleep 60'], 'A'],
    ['kubectl edit', [['kubectl edit deploy checkout', t => t.replace('2.5.0', '2.4.0')], 'sleep 60'], null],
  ],
  'night-page': [
    ['repair web02', ['ssh web02', 'sudo truncate -s0 /var/log/shop/shop.log', 'sudo sed -i s/debug/info/ /etc/shop/shop.env', 'sudo systemctl restart shop'], 'A'],
    ['web01 alone, with more workers', ['ssh lb01', `sudo sed -i "s/10.0.20.12:8080/& down/" ${POOL}`, 'sudo nginx -s reload', 'exit', 'ssh web01 "sudo sed -i s/WORKERS=3/WORKERS=10/ /etc/shop/shop.env; sudo systemctl restart shop"'], 'B'],
  ],
};
// The newer tickets of each stage are solved in more.test.js.
for (const t of TICKETS.filter(t => SOLVE[t.id])) {
  test(`${t.id} starts unsolved`, () => { const s = new Session(t.id); s.w.advance(30); assert.equal(s.judge().solved, false); });
  for (const [name, steps, grade] of SOLVE[t.id]) {
    test(`${t.id}: ${name}`, () => {
      const s = new Session(t.id), out = go(s, steps), j = s.judge();
      assert.ok(j.solved, j.goals.filter(g => !g.ok).map(g => g.fail).join('; ') + '\n' + out);
      if (grade) assert.equal(j.grade, grade, j.extras.filter(g => !g.ok).map(g => g.fail).join('; ') + '\n' + out);
      const again = Session.replay(t.id, JSON.parse(JSON.stringify(s.log)));
      assert.equal(again.judge().solved, true, 'a saved game replays to the same result');
    });
  }
}

const NOT_ENOUGH = {
  'only restarting': ['disk-full', ['ssh web01 sudo systemctl restart shop']],
  'cleaning up without fixing the cause': ['disk-full', ['ssh web01', 'sudo truncate -s 0 /var/log/shop/shop.log', 'sudo systemctl start shop']],
  'only my own hosts file': ['wrong-name', ['echo "10.0.20.5 shop.northbeam.test" | sudo tee -a /etc/hosts']],
  'edited but not reloaded': ['wrong-name', ['ssh ns01 sudo sed -i s/20.15/20.5/ /etc/bind/db.northbeam.test']],
  'address lost after a restart': ['new-server', [s => s.install({ power: ['A', 'B'], port: 18 }), 'console web03', 'sudo ip addr add 10.0.20.13/24 dev eno1', 'sudo ip route add default via 10.0.20.1']],
  'only more web servers': ['flash-sale', ['ssh web03 sudo systemctl start shop', 'ssh lb01', `sudo sed -i "/20.12/a server 10.0.20.13:8080;" ${POOL}`, 'sudo nginx -s reload']],
  'so many workers that the database runs out of connections': ['flash-sale', [INDEX, workers(64)]],
  'blocking everyone': ['flash-sale', [`ssh lb01 "sudo sed -i '/location/a deny all;' ${POOL}"`, APPLY]],
  'only fixing the servers': ['bad-commit', ['for h in web01 web02; do ssh $h "sudo sed -i s/db-primary.northbeam.test/10.0.20.21/ /etc/shop/shop.env; sudo systemctl restart shop"; done']],
  'losing the good commit': ['bad-commit', ['cd shop-config', 'git revert HEAD~2..HEAD', 'git push']],
  'deleting the whole policy': ['open-bucket', ['aws s3api delete-bucket-policy --bucket northbeam-invoices']],
  'applying blindly': ['plan-destroys-db', ['cd infra', 'sed -i s/1/3/ variables.tf', 'terraform apply -auto-approve']],
  'deleting pods': ['stuck-rollout', ['kubectl delete pod $(kubectl get pods -l app=checkout -o name | sed s#pod/##)', 'sleep 60']],
  'only removing web02': ['night-page', ['ssh lb01', `sudo sed -i "s/10.0.20.12:8080/& down/" ${POOL}`, 'sudo nginx -s reload']],
};
for (const [name, [id, steps]] of Object.entries(NOT_ENOUGH)) test(`${id}, not enough: ${name}`, () => { const s = new Session(id), out = go(s, steps); assert.equal(s.judge().solved, false, out); });
