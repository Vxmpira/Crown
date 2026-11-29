#!/usr/bin/env bash
# Crown box: apply the safe hardening steps that harden-check.sh marks [apply].
#   cd ~/Crown && bash harden-apply.sh
# Safe to run more than once. It tests nginx before reloading and undoes its nginx change if the test fails.
# It does NOT touch SSH settings, the firewall or your secrets' values.
set -u
APPDIR="$(cd "$(dirname "$0")" && pwd)"
ENVF=/etc/crown/crown.env
say(){ echo; echo "==> $*"; }

say "1/5 Lock down the secrets file and the database folder"
# root owns it, the service user may read it (the Korvus feed script needs that), nobody else can
sudo chown root:ec2-user "$ENVF" 2>/dev/null; sudo chmod 640 "$ENVF" && echo "    $ENVF is now closed to every user except root and the service user"
sudo chmod 700 /var/lib/crown 2>/dev/null && echo "    /var/lib/crown is now private to the service user"
if ! sudo grep -qE '^BEACON_SALT=.+' "$ENVF"; then echo "BEACON_SALT=$(openssl rand -hex 16)" | sudo tee -a "$ENVF" >/dev/null && echo "    added a private BEACON_SALT (visitor fingerprints can no longer be recomputed by anyone else)"; NEED_RESTART=1; fi

say "2/5 nginx: security headers, hidden version, 15 MB uploads"
SNIP=/etc/nginx/conf.d/00-crown-hardening.conf
[ -f "$SNIP" ] && sudo cp "$SNIP" "$SNIP.bak"
sudo tee "$SNIP" >/dev/null <<'NGINX'
# Written by Crown's harden-apply.sh. Applies to every site on this box.
server_tokens off;
client_max_body_size 15m;
add_header Strict-Transport-Security "max-age=31536000" always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "SAMEORIGIN" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(self)" always;
NGINX
if sudo nginx -T 2>/dev/null | grep -v '00-crown-hardening' | grep -qE '^\s*(server_tokens|client_max_body_size)\s'; then
  # one of these is already set elsewhere at the same level; nginx refuses duplicates, so keep the headers only
  sudo sed -i '/^server_tokens\|^client_max_body_size/d' "$SNIP"
fi
if sudo nginx -t 2>/dev/null; then sudo systemctl reload nginx && echo "    nginx reloaded with the new headers"
else echo "    nginx rejected the change, undoing it"; if [ -f "$SNIP.bak" ]; then sudo mv "$SNIP.bak" "$SNIP"; else sudo rm -f "$SNIP"; fi; sudo nginx -t && sudo systemctl reload nginx; fi

say "3/5 Nightly database backup (03:20, keeps 14 days in /var/backups/crown)"
sudo mkdir -p /var/backups/crown && sudo chown ec2-user:ec2-user /var/backups/crown && sudo chmod 700 /var/backups/crown
sudo tee /etc/systemd/system/crown-backup.service >/dev/null <<UNIT
[Unit]
Description=Crown database backup
[Service]
Type=oneshot
User=ec2-user
WorkingDirectory=$APPDIR
ExecStart=/usr/bin/node $APPDIR/backup-db.js
UNIT
sudo tee /etc/systemd/system/crown-backup.timer >/dev/null <<'UNIT'
[Unit]
Description=Nightly Crown database backup
[Timer]
OnCalendar=*-*-* 03:20:00
Persistent=true
[Install]
WantedBy=timers.target
UNIT
sudo systemctl daemon-reload && sudo systemctl enable --now crown-backup.timer >/dev/null 2>&1
sudo systemctl start crown-backup.service && sudo journalctl -u crown-backup.service -n 1 --no-pager | sed 's/^/    /'

say "4/5 Automatic security updates"
if command -v dnf >/dev/null 2>&1; then
  sudo dnf install -y dnf-automatic >/dev/null 2>&1
  sudo sed -i 's/^upgrade_type *=.*/upgrade_type = security/; s/^apply_updates *=.*/apply_updates = yes/' /etc/dnf/automatic.conf 2>/dev/null
  sudo systemctl enable --now dnf-automatic.timer >/dev/null 2>&1 && echo "    security updates now install themselves daily"
else echo "    dnf not found, skipped"; fi

say "5/5 Restart Crown if its settings changed"
if [ "${NEED_RESTART:-0}" = "1" ]; then sudo systemctl restart crown && echo "    crown restarted"; else echo "    no restart needed"; fi

echo; echo "Done. Run the check-up again to see what is left:  bash harden-check.sh"
