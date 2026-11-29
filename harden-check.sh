#!/usr/bin/env bash
# Crown box: security check-up. READ ONLY. It changes nothing; it only looks and reports.
#   cd ~/Crown && bash harden-check.sh
# Each line is PASS, WARN (worth fixing) or FAIL (fix now). harden-apply.sh fixes the ones marked [apply].
ENVF=/etc/crown/crown.env
DOMAIN=$(awk '{print $1}' /etc/crown/domain 2>/dev/null); DOMAIN=${DOMAIN:-blackcrown-intelligence.com}
pass(){ echo "PASS  $*"; }; warn(){ echo "WARN  $*"; W=$((W+1)); }; fail(){ echo "FAIL  $*"; F=$((F+1)); }
W=0; F=0
has(){ sudo grep -qE "^$1=.+" "$ENVF" 2>/dev/null; }
echo "== Crown security check-up for $DOMAIN =="

echo; echo "-- Secrets and files --"
if sudo test -f "$ENVF"; then
  P=$(sudo stat -c '%a' "$ENVF"); case "$P" in 600|400|640|440) pass "crown.env is closed to other users (mode $P)";; *) fail "crown.env is readable by every user on the box (mode $P) [apply]";; esac
  for k in ANTHROPIC_API_KEY ADMIN_EMAILS SMTP_HOST SMTP_USER SMTP_PASS; do has $k && pass "$k is set" || fail "$k is missing from crown.env"; done
  has STRIPE_WEBHOOK_SECRET && pass "Stripe webhook secret is set" || warn "STRIPE_WEBHOOK_SECRET is not set: payments cannot unlock accounts"
  has COOKIE_DOMAIN && pass "COOKIE_DOMAIN is set" || warn "COOKIE_DOMAIN is not set: logging in on www does not cover the bare domain"
  has BEACON_SALT && pass "BEACON_SALT is set" || warn "BEACON_SALT is not set: add BEACON_SALT=\$(openssl rand -hex 16) [apply]"
  sudo grep -qE '^ADMIN_2FA=off' "$ENVF" && warn "ADMIN_2FA=off: the admin terminal opens with the password alone" || pass "Admin sign-in code is on"
else fail "$ENVF does not exist"; fi
if [ -d /var/lib/crown ]; then P=$(stat -c '%a' /var/lib/crown); [ "$P" = "700" ] && pass "database folder is private (mode 700)" || warn "database folder /var/lib/crown is mode $P, should be 700 [apply]"; fi
git -C "$(dirname "$0")" ls-files 2>/dev/null | grep -qE '(^|/)(\.env|crown\.env)$|\.pem$|\.key$' && fail "a secrets file is committed to the repo" || pass "no secrets file is tracked in git"

echo; echo "-- What the box exposes --"
OPEN=$(sudo ss -tlnH 2>/dev/null | awk '{print $4}' | grep -vE '^(127\.0\.0\.1|\[::1\]|127\.0\.0\.53)' | sed 's/.*://' | sort -un | tr '\n' ' ')
echo "      ports open to the network: ${OPEN:-none}"
for p in $OPEN; do case $p in 22|80|443) ;; *) fail "port $p is listening on every interface. Only 22, 80 and 443 should be";; esac; done
sudo ss -tlnH | grep -qE '127\.0\.0\.1:3000' && pass "Crown backend listens on 127.0.0.1:3000 only" || warn "Crown backend is not on 127.0.0.1:3000 (is the service running?)"
sudo ss -tlnH | grep -E ':3001\b' | grep -qv '127.0.0.1' && fail "the room engine (3001) is reachable from outside" || pass "room engine is not exposed"
if curl -s -m 2 http://169.254.169.254/latest/meta-data/ >/dev/null 2>&1 && [ -n "$(curl -s -m 2 http://169.254.169.254/latest/meta-data/instance-id)" ]; then
  warn "instance metadata answers without a token (IMDSv1). In the EC2 console: Actions, Instance settings, Modify instance metadata options, set IMDSv2 to Required"
else pass "instance metadata requires a token (IMDSv2)"; fi
echo "      reminder: in the EC2 security group, port 22 should allow your own IP only, not 0.0.0.0/0"

echo; echo "-- nginx --"
CONF=$(sudo nginx -T 2>/dev/null)
echo "$CONF" | grep -q 'X-Real-IP' && pass "nginx passes the visitor's address to Crown" || fail "nginx does not set X-Real-IP: every visitor looks like one address, so rate limits and the free trial are shared"
echo "$CONF" | grep -qE 'server_tokens\s+off' && pass "nginx version is hidden" || warn "nginx announces its version [apply]"
CMB=$(echo "$CONF" | grep -oE 'client_max_body_size\s+[0-9]+[kKmMgG]?' | tail -1 | awk '{print $2}')
[ -n "$CMB" ] && pass "upload size limit is $CMB" || warn "client_max_body_size is not set (nginx default is 1 MB, so image and PDF attachments over 1 MB fail) [apply]"
H=$(curl -sI -m 8 "https://$DOMAIN/" 2>/dev/null)
if [ -z "$H" ]; then warn "could not fetch https://$DOMAIN/ from the box to read its headers"; else
  for h in strict-transport-security x-content-type-options x-frame-options referrer-policy; do echo "$H" | grep -qi "^$h:" && pass "header $h is sent" || warn "header $h is missing [apply]"; done
fi
curl -s -m 8 -o /dev/null -w '%{http_code}' "http://$DOMAIN/" 2>/dev/null | grep -qE '^30[18]$' && pass "http redirects to https" || warn "plain http does not redirect to https (run: sudo certbot --nginx -d $DOMAIN -d www.$DOMAIN)"
EXP=$(echo | timeout 8 openssl s_client -servername "$DOMAIN" -connect "$DOMAIN:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
if [ -n "$EXP" ]; then D=$(( ( $(date -d "$EXP" +%s) - $(date +%s) ) / 86400 )); [ "$D" -gt 14 ] && pass "TLS certificate is good for $D more days" || fail "TLS certificate expires in $D days (run: sudo certbot renew)"; fi
systemctl list-timers 2>/dev/null | grep -qiE 'certbot|snap.certbot' || sudo test -f /etc/cron.d/certbot && pass "certificate renewal is scheduled" || warn "no certbot renewal timer found"
curl -s -m 5 "https://$DOMAIN/admin-app.tpl" 2>/dev/null | grep -q 'Crown Admin Terminal' && fail "the admin terminal file is being served publicly at /admin-app.tpl" || pass "the admin terminal file is not public"
curl -s -m 5 "https://$DOMAIN/server.js" 2>/dev/null | grep -q 'require("express")' && fail "server.js is being served publicly" || pass "server code is not public"

echo; echo "-- Crown service --"
systemctl is-active --quiet crown && pass "crown service is running" || fail "crown service is not running"
HL=$(curl -s -m 5 http://127.0.0.1:3000/api/health); echo "      health: $HL"
PUB=$(curl -s -m 8 "https://$DOMAIN/api/health"); [ "$PUB" = '{"ok":true}' ] && pass "public health check reveals nothing but ok" || warn "public /api/health returns more than ok: $PUB"
echo "$HL" | grep -q '"email":true' && pass "email is configured" || fail "email is not configured: sign-up confirmation and the admin code cannot be sent"
NODEV=$(node -v 2>/dev/null | sed 's/v//' | cut -d. -f1); [ "${NODEV:-0}" -ge 20 ] && pass "Node $NODEV" || warn "Node ${NODEV:-missing}: version 20 or newer is expected"
(cd "$(dirname "$0")" && npm audit --omit=dev 2>/dev/null | tail -3 | sed 's/^/      npm audit: /')
id -nG ec2-user 2>/dev/null | grep -qw docker && warn "ec2-user is in the docker group, which is as good as root. The Crown service runs as ec2-user, so a break-in through the web app would own the box. Acceptable for now; the long-term fix is a separate crown user outside the docker group" || pass "service user is not in the docker group"

echo; echo "-- Room engine --"
if command -v docker >/dev/null 2>&1; then
  sudo docker ps --format '{{.Names}} {{.Image}} {{.Ports}}' 2>/dev/null | while read -r n img ports; do
    echo "      container $n  image $img  ports $ports"
    echo "$ports" | grep -q '0.0.0.0' && echo "FAIL  container $n publishes a port on every interface"
    echo "$img" | grep -q ':latest$' && echo "WARN  container $n runs the 'latest' tag: an update can change behaviour without warning. Pin a version in docker-compose.yml"
  done
fi

echo; echo "-- Logins to the box --"
SSHD=$(sudo sshd -T 2>/dev/null)
echo "$SSHD" | grep -qi '^passwordauthentication no' && pass "SSH password logins are off (keys only)" || fail "SSH accepts passwords. Set 'PasswordAuthentication no' in /etc/ssh/sshd_config, then: sudo systemctl reload sshd"
echo "$SSHD" | grep -qiE '^permitrootlogin (no|prohibit-password|without-password)' && pass "root cannot log in with a password" || warn "root login over SSH is allowed"
systemctl is-enabled --quiet dnf-automatic.timer 2>/dev/null || systemctl is-enabled --quiet dnf-automatic-install.timer 2>/dev/null && pass "automatic security updates are on" || warn "automatic security updates are off [apply]"
[ -f /var/run/reboot-required ] || (command -v needs-restarting >/dev/null && ! sudo needs-restarting -r >/dev/null 2>&1) && warn "a reboot is pending to finish installing updates" || true

echo; echo "-- Backups and space --"
LAST=$(ls -1t /var/backups/crown/crown-*.db 2>/dev/null | head -1)
if [ -n "$LAST" ]; then AGE=$(( ( $(date +%s) - $(stat -c %Y "$LAST") ) / 3600 )); [ "$AGE" -lt 30 ] && pass "database backed up $AGE hours ago ($LAST)" || warn "newest database backup is $AGE hours old"; else fail "there is no database backup. Accounts, chats and balances live in one file [apply]"; fi
USE=$(df -P / | awk 'NR==2{gsub("%","",$5); print $5}'); [ "$USE" -lt 85 ] && pass "disk is ${USE}% full" || warn "disk is ${USE}% full"

echo; echo "== $F to fix now, $W worth fixing. Lines marked [apply] are handled by: bash harden-apply.sh =="
