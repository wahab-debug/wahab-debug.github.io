// The newer tickets of every stage: each is solved in at least two independent ways,
// and the usual half-fixes are not accepted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../js/game.js';
import { TICKETS, LEVELS } from '../js/tickets.js';
import { RELEASES } from '../js/tickets-release.js';
import { E2E } from '../js/tickets-e2e.js';
import { AI } from '../js/tickets-ai.js';
import { MORE } from '../js/tickets-more.js';
import { PLUS } from '../js/tickets-plus.js';

const edit = (s, cmd, f) => { const r = s.run(cmd); assert.ok(r.edit, `${cmd} should open the editor: ${r.out}`); assert.equal(s.save(r.edit, f(r.edit.text)), ''); };
const go = (s, steps) => { const out = []; for (const c of steps) { if (typeof c === 'function') c(s); else if (Array.isArray(c)) edit(s, ...c); else out.push('> ' + c + '\n' + s.run(c).out); } return out.join(''); };
const POOL = '/etc/nginx/conf.d/shop.conf', ENV = '/etc/shop/shop.env', NET = '/etc/netplan/01-netcfg.yaml';
const both = cmd => `for h in web01 web02; do ssh $h "${cmd}"; done`;
const PSQL = q => `ssh db01 "sudo -u postgres psql shop -c \\"${q}\\""`;
const KEY = 'cat priya.pub | ssh $h "sudo tee /home/priya/.ssh/authorized_keys"';
const POLICY = '{"Version":"2012-10-17","Statement":[{"Sid":"PublicPictures","Effect":"Allow","Principal":"*","Action":"s3:GetObject","Resource":"arn:aws:s3:::northbeam-media/*"}]}';
const PGCONF = '/etc/postgresql/16/main/postgresql.conf', PGLOG = '/var/log/postgresql/postgresql-16-main.log', ZONE = '/etc/bind/db.northbeam.test';

// [name, steps, expected grade or null for any]
export const SOLVE = {
  // 1 Linux
  'env-perms': [
    ['group read', [both('sudo chown root:shop ' + ENV + '; sudo chmod 640 ' + ENV + '; sudo systemctl restart shop')], 'A'],
    ['access list', [both('sudo setfacl -m u:shop:r ' + ENV + ' && sudo systemctl start shop')], 'A'],
    ['readable by all', [both('sudo chmod 644 ' + ENV + '; sudo systemctl start shop')], 'B'],
    ['run as root', ['ssh web01', 'sudo sed -i s/User=shop/User=root/ /etc/systemd/system/shop.service', 'sudo systemctl daemon-reload', 'sudo systemctl restart shop', 'exit', 'ssh web02', ['sudo systemctl edit shop', t => t.replace('User=shop', 'User=root')], 'sudo systemctl restart shop'], 'B'],
  ],
  'ghost-disk': [
    ['restart, lower the level, restart', ['ssh web02', 'sudo lsof +L1', 'sudo systemctl restart shop', 'sudo sed -i s/LOG_LEVEL=debug/LOG_LEVEL=info/ ' + ENV, 'sudo systemctl restart shop'], 'A'],
    ['stop, edit in nano, start', ['ssh web02', 'sudo systemctl stop shop', ['sudo nano ' + ENV, t => t.replace('debug', 'warn')], 'sudo systemctl start shop'], 'A'],
    ['reboot the server', ['ssh web02', 'sudo reboot', 'sleep 40', 'ssh web02 "sudo sed -i s/LOG_LEVEL=debug/LOG_LEVEL=info/ /etc/shop/shop.env; sudo systemctl restart shop"'], 'B'],
  ],
  'new-colleague': [
    ['useradd, tee and chown', [`for h in web01 web02; do ssh $h "sudo useradd -m -G adm priya; sudo mkdir -p /home/priya/.ssh"; ${KEY}; ssh $h "sudo chown -R priya:priya /home/priya/.ssh; sudo chmod 700 /home/priya/.ssh; sudo chmod 600 /home/priya/.ssh/authorized_keys"; done`], 'A'],
    ['adduser by hand, key pasted', ['ssh web01', 'sudo adduser priya', 'sudo adduser priya adm', 'sudo mkdir /home/priya/.ssh', 'echo "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK7pr1yaSh4hN0rthb3amKey priya@laptop" | sudo tee /home/priya/.ssh/authorized_keys', 'sudo chmod 600 /home/priya/.ssh/authorized_keys', 'exit', 'ssh web02 "sudo useradd -m priya; sudo usermod -aG adm priya; sudo mkdir -p /home/priya/.ssh"', 'cat priya.pub | ssh web02 "sudo tee /home/priya/.ssh/authorized_keys"', 'ssh web02 sudo chmod 600 /home/priya/.ssh/authorized_keys'], 'A'],
    ['key file left readable', [`for h in web01 web02; do ssh $h "sudo useradd -m -G adm priya; sudo mkdir -p /home/priya/.ssh"; ${KEY}; done`], 'B'],
  ],
  // 2 Networking
  'moved-cable': [
    ['fix the VLAN, label, save', ['ssh sw01', 'show mac address-table', 'conf t', 'int gi1/0/14', 'switchport access vlan 20', 'description web02', 'end', 'write memory', 'exit'], 'A'],
    ['fix the VLAN only', ['ssh sw01', 'configure terminal', 'interface GigabitEthernet1/0/14', 'switchport access vlan 20', 'end', 'exit'], 'C'],
  ],
  'lost-gateway': [
    ['console and netplan', ['console web02', ['sudo nano ' + NET, t => t.replace('      nameservers', '      routes:\n        - to: default\n          via: 10.0.20.1\n      nameservers')], 'sudo netplan apply', 'exit'], 'A'],
    ['route now, gateway4 saved', ['console web02', 'sudo ip route add default via 10.0.20.1', 'sudo sed -i "s#        - 10.0.20.12/24#        - 10.0.20.12/24\\n      gateway4: 10.0.20.1#" ' + NET], 'A'],
  ],
  'lb-firewall': [
    ['replace the wrong rule', ['ssh lb01', 'sudo ufw status numbered', 'sudo ufw delete 2', 'sudo ufw allow 80/tcp', 'sudo ufw deny 8080/tcp'], 'A'],
    ['insert above it', ['ssh lb01 sudo ufw insert 1 allow 80/tcp'], 'A'],
    ['iptables', ['ssh lb01 sudo iptables -I INPUT -p tcp --dport 80 -j ACCEPT'], 'B'],
  ],
  // 3 On-prem
  'crowded-host': [
    ['shrink the test runner', ['ssh hv01', 'sudo virsh list', 'sudo virsh setvcpus ci01 14', 'sudo virsh setvcpus web01 4 --live', 'sudo virsh setvcpus web02 4 --live'], 'A'],
    ['stop the test runner', ['ssh hv01', 'sudo virsh shutdown ci01', 'sudo virsh setvcpus web01 4', 'sudo virsh setvcpus web02 4'], 'B'],
  ],
  'grow-files': [
    ['lvextend -r', ['ssh files01', 'sudo vgs', 'sudo lvextend -r -L +60G /dev/vg0/root', 'df -h'], 'A'],
    ['lvextend, then resize2fs', ['ssh files01', 'sudo lvextend -L +50G /dev/vg0/root', 'sudo resize2fs /dev/mapper/vg0-root'], 'A'],
    ['all of it', ['ssh files01 sudo lvextend -r -l +100%FREE /dev/vg0/root'], 'B'],
  ],
  'patch-db': [
    ['snapshot, patch, enable', ['ssh hv01 sudo virsh snapshot-create-as db01 pre-patch', 'ssh db01', 'sudo apt update', 'sudo apt upgrade -y', 'sudo systemctl enable postgresql', 'sudo reboot', 'sleep 40'], 'A'],
    ['patch, start by hand afterwards', ['ssh hv01 "sudo virsh snapshot-create-as db01 before-update"', 'ssh db01 "sudo apt-get update && sudo apt-get -y dist-upgrade && sudo reboot"', 'sleep 40', 'ssh db01 sudo systemctl start postgresql'], 'B'],
  ],
  // 4 Web and load
  'slow-search': [
    ['index, concurrently', [PSQL('CREATE INDEX CONCURRENTLY ON products (category)')], 'A'],
    ['index on two columns, in psql', ['ssh db01', 'sudo -u postgres psql shop', 'EXPLAIN SELECT * FROM products WHERE category = \'shoes\';', 'CREATE INDEX CONCURRENTLY products_cat_price ON products (category, price);', '\\q'], 'A'],
    ['more vCPUs', ['ssh hv01 sudo virsh setvcpus db01 8'], 'B'],
  ],
  'port-change': [
    ['move the upstream', [`ssh lb01 "sudo sed -i s/:8080/:8081/ ${POOL} && sudo nginx -t && sudo systemctl reload nginx"`], 'A'],
    ['edit in nano', ['ssh lb01', ['sudo nano ' + POOL, t => t.replaceAll('8080', '8081')], 'sudo nginx -s reload'], 'A'],
    ['port back', [both('sudo sed -i s/PORT=8081/PORT=8080/ /etc/shop/shop.env; sudo systemctl restart shop')], 'B'],
  ],
  'db-connections': [
    ['fewer workers', [both('sudo sed -i s/WORKERS=40/WORKERS=20/ /etc/shop/shop.env; sudo systemctl restart shop')], 'A'],
    ['more connections', [PSQL('ALTER SYSTEM SET max_connections = 200'), 'ssh db01 sudo systemctl restart postgresql'], 'A'],
    ['one server only', ['ssh web01 "sudo sed -i s/WORKERS=40/WORKERS=12/ /etc/shop/shop.env; sudo systemctl restart shop"'], 'B'],
  ],
  'tv-advert': [
    ['cache on lb01', [`ssh lb01 "sudo sed -i '1i proxy_cache_path /var/cache/nginx keys_zone=shop:10m;' ${POOL}; sudo sed -i '/location \\/ {/a proxy_cache shop; proxy_cache_valid 200 10s;' ${POOL}; sudo nginx -t && sudo nginx -s reload"`], 'A'],
    ['CPUs and workers', ['for v in web01 web02; do ssh hv01 sudo virsh setvcpus $v 8; ssh $v "sudo sed -i s/WORKERS=4/WORKERS=10/ /etc/shop/shop.env; sudo systemctl restart shop"; done'], 'A'],
    ['third server', ['ssh web03 sudo systemctl enable --now shop', `ssh lb01 "sudo sed -i '/20.12:8080;/a server 10.0.20.13:8080;' ${POOL}; sudo nginx -s reload"`], 'B'],
  ],
  // 5 Git
  'wrong-branch': [
    ['cherry-pick', ['cd shop-config', 'git log --oneline --all', 'git cherry-pick experiment', 'git push'], 'A'],
    ['same change by hand', ['cd ~/shop-config', 'sed -i s/LOG_LEVEL=debug/LOG_LEVEL=info/ shop.env', 'git commit -am "Turn debug logging off"', 'git push origin main'], 'A'],
    ['merge, then fix the database', ['cd shop-config', 'git merge experiment', 'sed -i s/db-replica.northbeam.test/10.0.20.21/ shop.env', 'git commit -am "Keep the main database"', 'git push'], 'B'],
  ],
  'push-rejected': [
    ['pull, push', ['cd shop-config', 'git push', 'git pull', 'git push'], 'A'],
    ['fetch and merge', ['cd shop-config', 'git fetch', 'git status', 'git merge origin/main', 'git push origin main'], 'A'],
    ['start again from the remote', ['cd shop-config', 'git fetch', 'git reset --hard origin/main', 'sed -i s/WORKERS=4/WORKERS=6/ shop.env', 'git commit -am "Raise workers to 6"', 'git push'], 'A'],
  ],
  'merge-conflict': [
    ['merge and resolve', ['cd shop-config', 'git merge payments', ['nano shop.env', t => t.replace(/<<<<<<< HEAD\n(WORKERS=6)\n=======\n.*\n>>>>>>> payments\n/, '$1\n')], 'git add shop.env', 'git commit -m "Merge the payment settings"', 'git push'], 'A'],
    ['ours, then add the lines', ['cd shop-config', 'git merge payments', 'git checkout --ours shop.env', 'printf "\\n# Payments\\nPAYMENT_PROVIDER=stripe-eu\\nPAYMENT_TIMEOUT=8\\n" >> shop.env', 'git add shop.env', 'git commit -m "Merge payments, keep 6 workers"', 'git push'], 'A'],
    ['copy without the history', ['cd shop-config', 'printf "\\n# Payments\\nPAYMENT_PROVIDER=stripe-eu\\nPAYMENT_TIMEOUT=8\\n" >> shop.env', 'git commit -am "Payment settings from Priya"', 'git push'], 'B'],
  ],
  'missing-file': [
    ['git mv', ['cd shop-config', 'git mv config/shop.env shop.env', 'git commit -m "Move settings back where the pipeline reads them"', 'git push'], 'A'],
    ['mv and add', ['cd shop-config', 'mv config/shop.env .', 'git add -A', 'git commit -m "Put shop.env back in the top folder"', 'git push'], 'A'],
    ['copy, keep both', ['cd shop-config', 'cp config/shop.env shop.env', 'git add shop.env', 'git commit -m "Copy for the pipeline"', 'git push'], 'B'],
  ],
  // 6 Containers
  'port-taken': [
    ['remove the old one', ['ssh app01', 'docker ps', 'docker rm -f catalog-test', 'cd /opt/catalog', 'docker compose up -d'], 'A'],
    ['stop it and take away its restart', ['ssh app01', 'docker stop catalog-test', 'docker update --restart=no catalog-test', 'cd /opt/catalog', 'docker compose up -d'], 'A'],
    ['by hand', ['ssh app01', 'docker rm -f catalog-test', 'docker run -d --name catalog --restart unless-stopped -p 8080:3000 northbeam/catalog:2.0'], 'B'],
  ],
  'missing-env': [
    ['compose environment', ['ssh app01', 'docker logs newsletter-newsletter-1', 'cd /opt/newsletter', 'sed -i "s/LIST_ID: january-offers/LIST_ID: january-offers\\n      SMTP_HOST: mail.northbeam.test/" docker-compose.yml', 'docker compose up -d'], 'A'],
    ['edit in nano', ['ssh app01', 'cd /opt/newsletter', ['nano docker-compose.yml', t => t + '      SMTP_HOST: mail.northbeam.test\n      SMTP_PORT: 25\n'], 'docker compose up -d --force-recreate'], 'A'],
    ['docker run by hand', ['ssh app01', 'docker rm -f newsletter-newsletter-1', 'docker run -d --name newsletter --restart always -p 8090:8000 -e SMTP_HOST=mail.northbeam.test northbeam/newsletter:1.4'], 'B'],
  ],
  'lost-network': [
    ['connect both', ['ssh app01', 'docker logs api', 'docker network create stock', 'docker network connect stock cache', 'docker network connect stock api', 'docker restart api'], 'A'],
    ['run both again', ['ssh app01', 'docker rm -f api cache', 'docker network create stock', 'docker run -d --name cache --network stock --restart unless-stopped redis:7', 'docker run -d --name api --network stock --restart unless-stopped -p 8080:8080 northbeam/stock-api:5.1'], 'A'],
    ['publish Redis', ['ssh app01', 'docker rm -f api cache', 'docker run -d --name cache --restart always -p 6379:6379 redis:7', 'docker run -d --name api --restart always -p 8080:8080 -e REDIS_HOST=10.0.20.31 northbeam/stock-api:5.1'], 'B'],
  ],
  'no-restart': [
    ['enable and update', ['ssh app01', 'docker ps -a', 'sudo systemctl enable --now docker', 'docker update --restart unless-stopped reviews reviews-cache', 'docker start reviews-cache reviews'], 'A'],
    ['run again with a policy', ['ssh app01', 'sudo systemctl start docker', 'sudo systemctl enable docker', 'docker rm reviews reviews-cache', 'docker run -d --name reviews-cache --network reviews --restart always redis:7', 'docker run -d --name reviews --network reviews --restart always -p 8080:3000 northbeam/reviews:3.2'], 'A'],
  ],
  // 7 Cloud
  'ssh-world': [
    ['replace the rule', ['aws ec2 describe-security-groups', 'aws ec2 revoke-security-group-ingress --group-id sg-0web1 --protocol tcp --port 22 --cidr 0.0.0.0/0', 'aws ec2 authorize-security-group-ingress --group-id sg-0web1 --protocol tcp --port 22 --cidr 192.0.2.10/32'], 'A'],
    ['a separate admin group', ['aws ec2 create-security-group --group-name office-ssh --description "SSH from the office"', 'aws ec2 authorize-security-group-ingress --group-id sg-0new1 --protocol tcp --port 22 --cidr 192.0.2.10/32', 'aws ec2 revoke-security-group-ingress --group-id sg-0web1 --protocol tcp --port 22 --cidr 0.0.0.0/0', 'for i in i-0w1a01 i-0w1a02; do aws ec2 modify-instance-attribute --instance-id $i --groups sg-0web1 sg-0new1; done'], 'A'],
    ['the office range', ['aws ec2 revoke-security-group-ingress --group-id sg-0web1 --protocol tcp --port 22 --cidr 0.0.0.0/0', 'aws ec2 authorize-security-group-ingress --group-id sg-0web1 --protocol tcp --port 22 --cidr 192.0.2.0/24'], 'B'],
  ],
  'db-open': [
    ['source group', ['aws ec2 revoke-security-group-ingress --group-id sg-0odb1 --protocol tcp --port 5432 --cidr 0.0.0.0/0', 'aws ec2 authorize-security-group-ingress --group-id sg-0odb1 --protocol tcp --port 5432 --source-group sg-0api1'], 'A'],
    ['add first, then revoke', ['aws ec2 authorize-security-group-ingress --group-id sg-0odb1 --protocol tcp --port 5432 --source-group sg-0api1', 'aws ec2 revoke-security-group-ingress --group-id sg-0odb1 --ip-permissions \'[{"IpProtocol":"tcp","FromPort":5432,"ToPort":5432,"IpRanges":[{"CidrIp":"0.0.0.0/0"}]}]\''], 'A'],
    ['the API address', ['aws ec2 revoke-security-group-ingress --group-id sg-0odb1 --protocol tcp --port 5432 --cidr 0.0.0.0/0', 'aws ec2 authorize-security-group-ingress --group-id sg-0odb1 --protocol tcp --port 5432 --cidr 10.50.1.30/32'], 'B'],
  ],
  'media-private': [
    ['relax two settings, add the policy', [`echo '${POLICY}' > p.json`, 'aws s3api put-public-access-block --bucket northbeam-media --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=false,RestrictPublicBuckets=false', 'aws s3api put-bucket-policy --bucket northbeam-media --policy file://p.json'], 'A'],
    ['policy from nano', [['nano policy.json', () => POLICY], 'aws s3api put-bucket-policy --bucket northbeam-media --policy file://policy.json', 'aws s3api put-public-access-block --bucket northbeam-media --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=false,RestrictPublicBuckets=false', 'aws s3api put-bucket-policy --bucket northbeam-media --policy file://policy.json'], 'A'],
    ['block off completely', [`echo '${POLICY}' > p.json`, 'aws s3api delete-public-access-block --bucket northbeam-media', 'aws s3api put-bucket-policy --bucket northbeam-media --policy file://p.json'], 'B'],
  ],
  // 8 Terraform
  'broken-code': [
    ['fix all three', ['cd infra', 'terraform plan', 'echo "}" >> main.tf', 'sed -i "s/  ami   = \\"ami-0a1b2c\\"/  ami   = \\"ami-0a1b2c\\"\\n  instance_type = \\"t3.small\\"/" main.tf', 'printf "variable \\"worker_count\\" {\\n  default = 2\\n}\\n" >> variables.tf', 'terraform validate', 'terraform apply -auto-approve'], 'A'],
    ['count written in', ['cd infra', ['nano main.tf', t => t.replace('count = var.worker_count', 'count = 2') + '  instance_type = "t3.small"\n}\n'], 'terraform plan', 'echo yes | terraform apply'], 'B'],
  ],
  'replace-web': [
    ['old image back', ['cd infra', 'terraform plan', 'sed -i s/t3.small/t3.medium/ variables.tf', 'sed -i s/ami-0new77/ami-0a1b2c/ variables.tf', 'terraform apply -auto-approve'], 'A'],
    ['ignore the image for now', ['cd infra', 'sed -i s/t3.small/t3.medium/ variables.tf', ['nano main.tf', t => t.replace('  instance_type = var.web_size\n', '  instance_type = var.web_size\n\n  lifecycle {\n    ignore_changes = [ami]\n  }\n')], 'terraform apply -auto-approve'], 'A'],
    ['only on the command line', ['cd infra', 'terraform apply -var=web_ami=ami-0a1b2c -var=web_size=t3.medium -auto-approve'], 'B'],
  ],
  'import-sg': [
    ['terraform import', ['cd infra', 'terraform apply -auto-approve', 'terraform import aws_security_group.office_ssh sg-0ofs7', 'terraform plan'], 'A'],
    ['import block', ['cd infra', 'printf "\\nimport {\\n  to = aws_security_group.office_ssh\\n  id = \\"sg-0ofs7\\"\\n}\\n" >> main.tf', 'terraform plan', 'terraform apply -auto-approve'], 'A'],
  ],
  'state-rm': [
    ['state rm, then the code', ['cd infra', 'terraform state list', 'terraform state rm aws_instance.reports', 'sed -i "/reports/,/^}/d" main.tf', 'terraform plan'], 'A'],
    ['removed block', ['cd infra', 'printf "removed {\\n  from = aws_instance.reports\\n  lifecycle {\\n    destroy = false\\n  }\\n}\\n" > handover.tf', 'sed -i "/reports/,/^}/d" main.tf', 'terraform plan', 'terraform apply -auto-approve'], 'A'],
    ['state rm only', ['cd infra', 'terraform state rm aws_instance.reports'], 'B'],
  ],
  // 9 Kubernetes
  'image-typo': [
    ['fix the file and apply', ['kubectl get pods', 'sed -i s/v2.0/2.0/ k8s/search.yaml', 'kubectl apply -f k8s/search.yaml', 'sleep 60'], 'A'],
    ['set image, then the file', ['kubectl set image deployment/search search=northbeam/search:2.0', 'sleep 60', 'sed -i "s#search:v2.0#search:2.0#" k8s/search.yaml'], 'A'],
    ['set image only', ['kubectl set image deploy/search search=northbeam/search:2.0', 'sleep 60', 'kubectl rollout status deployment/search'], 'B'],
  ],
  'no-endpoints': [
    ['fix the selector in the file', ['kubectl describe svc catalog', 'sed -i "s/app: catalog$/app: catalog-api/" k8s/catalog.yaml', 'kubectl apply -f k8s/catalog.yaml'], 'A'],
    ['kubectl edit, then the file', [['kubectl edit service catalog', t => t.replace('app: catalog\n', 'app: catalog-api\n')], 'sed -i "s/    app: catalog$/    app: catalog-api/" k8s/catalog.yaml'], 'A'],
    ['pods back to the old label', [['kubectl edit deploy catalog', t => t.replaceAll('app: catalog-api', 'app: catalog')], 'sleep 60'], null],
  ],
  'probe-port': [
    ['fix the probe in the file', ['kubectl describe pod -l app=cart', 'sed -i "s/port: 9102/port: 8080/" k8s/cart.yaml', 'kubectl apply -f k8s/cart.yaml', 'sleep 60'], 'A'],
    ['kubectl edit, then the file', [['kubectl edit deployment cart', t => t.replace('port: 9102', 'port: 8080')], 'sleep 60', 'sed -i "s/port: 9102/port: 8080/" k8s/cart.yaml'], 'A'],
    ['remove the probe', [['kubectl edit deployment cart', t => t.replace(/\n\s+readinessProbe:\n\s+httpGet:\n\s+path: \/ready\n\s+port: 9102/, '')], 'sleep 60'], 'C'],
  ],
  'pending-pods': [
    ['lower the request in the file', ['kubectl get pods', 'kubectl top pods', 'sed -i "s/memory: 600Mi/memory: 320Mi/" k8s/search.yaml', 'kubectl apply -f k8s/search.yaml', 'sleep 90'], 'A'],
    ['set resources', ['kubectl set resources deployment search --requests=memory=320Mi', 'sleep 90'], 'B'],
  ],
  // 10 On call
  'db-disk': [
    ['empty the log, turn statement logging off', ['ssh db01', 'df -h', 'sudo du -sh /var/log/postgresql', 'sudo truncate -s 0 ' + PGLOG, 'sudo sed -i "s/^log_min_duration_statement = 0/log_min_duration_statement = 250/" ' + PGCONF, 'sudo systemctl start postgresql'], 'A'],
    ['start first, reload afterwards', ['ssh db01', `sudo sh -c "> ${PGLOG}"`, 'sudo systemctl start postgresql', ['sudo nano ' + PGCONF, t => t.replace(/^log_min_duration_statement = 0.*$/m, 'log_min_duration_statement = -1')], 'sudo -u postgres psql -c "SELECT pg_reload_conf()"'], 'A'],
  ],
  'dns-down': [
    ['fix the address, start named', ['ssh 10.0.10.2', 'sudo systemctl status named', 'sudo named-checkzone northbeam.test ' + ZONE, 'sudo sed -i s/10.0.20.300/10.0.20.30/ ' + ZONE, 'sudo systemctl start named'], 'A'],
    ['edit in nano, restart', ['ssh 10.0.10.2', ['sudo nano ' + ZONE, t => t.replace('10.0.20.300', '10.0.20.30')], 'sudo systemctl restart bind9'], 'A'],
    ['remove the record', ['ssh 10.0.10.2 "sudo sed -i /^cdn01/d /etc/bind/db.northbeam.test; sudo systemctl start named"'], 'B'],
  ],
  'nginx-typo': [
    ['add the semicolon', ['ssh lb01', 'sudo nginx -t', 'sudo sed -i "s/gzip_proxied any$/gzip_proxied any;/" ' + POOL, 'sudo nginx -t', 'sudo systemctl start nginx'], 'A'],
    ['edit in vim', ['ssh lb01', ['sudo vim ' + POOL, t => t.replace('gzip_proxied any\n', 'gzip_proxied any;\n')], 'sudo nginx -t && sudo systemctl restart nginx'], 'A'],
    ['restore the backup', ['ssh lb01', `sudo cp ${POOL}.bak ${POOL}`, 'sudo systemctl start nginx'], 'B'],
  ],
  'cron-storm': [
    ['fix the minute, keep one copy', ['ssh files01', 'df -h', 'sudo ls /srv/reports', 'sudo find /srv/reports -name "orders-2027-01-11-03*.csv" ! -name "orders-2027-01-11-0300.csv" -delete', 'sudo sed -i "s/^\\* 3/0 3/" /etc/cron.d/export'], 'A'],
    ['comment out, clean up, fix', ['ssh files01', 'sudo rm /srv/reports/orders-2027-01-11-031*.csv /srv/reports/orders-2027-01-11-032*.csv', 'sudo rm /srv/reports/orders-2027-01-11-030[1-9].csv', ['sudo nano /etc/cron.d/export', t => t.replace('* 3 * * *', '0 3 * * *')]], 'A'],
    ['delete the archive instead', ['ssh files01', 'sudo rm /srv/archive/scans-2025.tar', 'sudo sed -i "s/^\\* 3/0 3/" /etc/cron.d/export'], 'C'],
  ],
};

test('every stage has at least five tickets', () => { for (const l of LEVELS) assert.ok(TICKETS.filter(t => t.level === l.n).length >= 5, `stage ${l.n} ${l.name}`); });
test('every new ticket has at least two tested solutions', () => { for (const t of MORE) assert.ok((SOLVE[t.id] ?? []).length >= 2, t.id); assert.equal(TICKETS.length, 14 + MORE.length + PLUS.length + RELEASES.length + E2E.length + AI.length, 'tickets.test.js solves the first 14, plus.test.js the build server tickets, new.test.js the newest stages'); });
test('ticket ids are unique', () => assert.equal(new Set(TICKETS.map(t => t.id)).size, TICKETS.length));
for (const t of MORE) {
  test(`${t.id} starts unsolved`, () => { const s = new Session(t.id); s.w.advance(30); assert.equal(s.judge().solved, false); });
  for (const [name, steps, grade] of SOLVE[t.id] ?? []) {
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
  'only restarting': ['env-perms', [both('sudo systemctl restart shop')]],
  'readable, but the shop never started': ['env-perms', [both('sudo chmod 640 /etc/shop/shop.env; sudo chown root:shop /etc/shop/shop.env')]],
  'freeing space, but still debug logging': ['ghost-disk', ['ssh web02 sudo systemctl restart shop']],
  'no key yet': ['new-colleague', [both('sudo useradd -m -G adm priya')]],
  'root access': ['new-colleague', [`for h in web01 web02; do ssh $h "sudo useradd -m -G adm,sudo priya; sudo mkdir -p /home/priya/.ssh"; ${KEY}; ssh $h "sudo chmod 600 /home/priya/.ssh/authorized_keys"; done`]],
  'route lost after a restart': ['lost-gateway', ['console web02', 'sudo ip route add default via 10.0.20.1']],
  'allow added below the deny': ['lb-firewall', ['ssh lb01 sudo ufw allow 80/tcp']],
  'firewall off': ['lb-firewall', ['ssh lb01 sudo ufw disable']],
  'more workers on one vCPU': ['crowded-host', [both('sudo sed -i s/WORKERS=4/WORKERS=16/ /etc/shop/shop.env; sudo systemctl restart shop')]],
  'volume grown, filesystem not': ['grow-files', ['ssh files01 sudo lvextend -L +60G /dev/vg0/root']],
  'snapshot after the update': ['patch-db', ['ssh db01 "sudo apt update; sudo apt upgrade -y; sudo systemctl enable postgresql; sudo reboot"', 'sleep 40', 'ssh hv01 sudo virsh snapshot-create-as db01 after']],
  'only more workers on the CPU-bound servers': ['tv-advert', [both('sudo sed -i s/WORKERS=4/WORKERS=12/ /etc/shop/shop.env; sudo systemctl restart shop')]],
  'workers only reduced a little': ['db-connections', [both('sudo sed -i s/WORKERS=40/WORKERS=30/ /etc/shop/shop.env; sudo systemctl restart shop')]],
  'max_connections without a restart': ['db-connections', [PSQL('ALTER SYSTEM SET max_connections = 200')]],
  'merging the whole branch': ['wrong-branch', ['cd shop-config', 'git merge experiment', 'git push']],
  'committed, never pushed': ['push-rejected', ['cd shop-config', 'git pull']],
  'keeping Priya\'s worker line': ['merge-conflict', ['cd shop-config', 'git merge payments', 'git checkout --theirs shop.env', 'git add shop.env', 'git commit -m merge', 'git push']],
  'reverting the tidy-up blindly': ['missing-file', ['cd shop-config', 'git revert HEAD~1']],
  'stopping the old container only': ['port-taken', ['ssh app01', 'docker stop catalog-test']],
  'env on the command line, still crashing': ['missing-env', ['ssh app01', 'docker restart newsletter-newsletter-1']],
  'restarting the API on the default network': ['lost-network', ['ssh app01 docker restart api']],
  'started by hand, nothing lasts': ['no-restart', ['ssh app01', 'sudo systemctl start docker', 'docker start reviews-cache reviews']],
  'closing SSH for everyone': ['ssh-world', ['aws ec2 revoke-security-group-ingress --group-id sg-0web1 --protocol tcp --port 22 --cidr 0.0.0.0/0']],
  'closing the database for the API too': ['db-open', ['aws ec2 revoke-security-group-ingress --group-id sg-0odb1 --protocol tcp --port 5432 --cidr 0.0.0.0/0']],
  'policy without changing Block Public Access': ['media-private', [`echo '${POLICY}' > p.json`, 'aws s3api put-bucket-policy --bucket northbeam-media --policy file://p.json']],
  'applying the replacement': ['replace-web', ['cd infra', 'sed -i s/t3.small/t3.medium/ variables.tf', 'terraform apply -auto-approve']],
  'deleting the block and applying': ['state-rm', ['cd infra', 'sed -i "/reports/,/^}/d" main.tf', 'terraform apply -auto-approve']],
  'rolling back to 1.9': ['image-typo', ['kubectl rollout undo deployment/search', 'sleep 60']],
  'rolling back cart': ['probe-port', ['kubectl rollout undo deployment/cart', 'sleep 60']],
  'scaling down': ['pending-pods', ['kubectl scale deployment search --replicas=3', 'sleep 30']],
  'emptying the log without starting PostgreSQL': ['db-disk', ['ssh db01 sudo truncate -s 0 ' + PGLOG]],
  'hosts files on the web servers only': ['dns-down', [both('echo 10.0.20.21 db01.northbeam.test | sudo tee -a /etc/hosts')]],
  'fixed the file, never started nginx': ['nginx-typo', ['ssh lb01 sudo sed -i "s/gzip_proxied any$/gzip_proxied any;/" /etc/nginx/conf.d/shop.conf']],
  'cleaned up, but still every minute': ['cron-storm', ['ssh files01', 'sudo find /srv/reports -name "orders-2027-01-11-03*.csv" ! -name "orders-2027-01-11-0300.csv" -delete']],
};
for (const [name, [id, steps]] of Object.entries(NOT_ENOUGH)) test(`${id}, not enough: ${name}`, () => { const s = new Session(id), out = go(s, steps); assert.equal(s.judge().solved, false, out); });
