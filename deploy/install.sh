#!/usr/bin/env bash
# Installs or updates the Russian Filter skipper on a systemd server. Run as root.
set -euo pipefail
REPO=https://github.com/koza4e4ok/spicetify-ru-filter.git
DIR=/opt/ru-skipper
SECRETS=(spotify-client-id spotify-refresh-token telegram-bot-token telegram-chat-id sync-token)

node_bin=$(command -v node) || { echo "Node.js 24+ is required"; exit 1; }
case "$node_bin" in
  /root/* | /home/*) echo "Node.js under a home directory can't run as the service (ProtectHome). Install Node.js 24+ system-wide."; exit 1 ;;
esac
node_major=$("$node_bin" -p 'process.versions.node.split(".")[0]')
[ "$node_major" -ge 24 ] || { echo "Node.js 24+ is required, found $("$node_bin" --version)"; exit 1; }

id ruskip >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin ruskip
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only --quiet
else
  git clone --quiet --depth 1 "$REPO" "$DIR"
fi
install -d -m 700 /etc/ru-skipper
[ -f /etc/ru-skipper/env ] || echo "DRY_RUN=1" > /etc/ru-skipper/env
# Optional, but LoadCredential= fails on a missing file.
[ -f /etc/ru-skipper/home-token ] || install -m 600 /dev/null /etc/ru-skipper/home-token
sed "s|/usr/bin/node|$node_bin|" "$DIR/deploy/ru-skipper.service" > /etc/systemd/system/ru-skipper.service
systemctl daemon-reload

missing=0
for s in "${SECRETS[@]}"; do
  [ -s "/etc/ru-skipper/$s" ] || { echo "Missing secret: /etc/ru-skipper/$s"; missing=1; }
done
if [ "$missing" = 1 ]; then
  echo "Add the missing secrets, then run this script again."
  exit 0
fi
systemctl enable --quiet ru-skipper
systemctl restart ru-skipper
sleep 3
systemctl --no-pager --lines=5 status ru-skipper
