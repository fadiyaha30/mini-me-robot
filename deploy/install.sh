#!/bin/bash
# One-time setup on the Raspberry Pi. Run it over SSH while the Pi is showing
# its desktop (so the screen-blanking setting reaches the desktop session):
#   cd ~/mini-me && bash deploy/install.sh
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)"
ME="$(whoami)"
ok()   { echo "  ✓ $*"; }
warn() { echo "  ! $*"; WARNINGS=$((WARNINGS + 1)); }
WARNINGS=0
echo "== Mini Me install: folder $DIR, user $ME"

if [ "$ME" = "root" ]; then
  echo "Run this as your normal user (not with sudo); it asks for sudo when needed."; exit 1
fi

echo "== 1/7 Packages (Node.js, build tools for the I2C module, i2c-tools)"
sudo apt update
sudo apt install -y nodejs npm build-essential python3 i2c-tools curl
ok "node $(node --version), npm $(npm --version)"

echo "== 2/7 I2C on, desktop auto-login, screen blanking off"
sudo raspi-config nonint do_i2c 0 && ok "I2C enabled"
sudo raspi-config nonint do_boot_behaviour B4 && ok "boots to desktop, logged in as $ME"
if pgrep -x labwc >/dev/null; then
  sudo raspi-config nonint do_blanking 1 && ok "screen blanking off"
else
  warn "the desktop isn't running, so screen blanking was NOT changed. Reboot to the desktop and run: sudo raspi-config nonint do_blanking 1"
fi
for grp in i2c video audio render; do
  if getent group "$grp" >/dev/null; then sudo usermod -aG "$grp" "$ME"; fi
done
ok "user $ME added to the i2c/video/audio groups"

echo "== 3/7 Node packages"
cd "$DIR"
npm install --omit=dev
if node -e "require('i2c-bus')" 2>/dev/null; then
  ok "i2c-bus built"
else
  warn "the i2c-bus module did not build, so the servos would run in mock mode. Check the npm output above."
fi

echo "== 4/7 Server as a system service (starts on boot, restarts on crash)"
sed -e "s|__USER__|$ME|g" -e "s|__DIR__|$DIR|g" deploy/mini-me.service | sudo tee /etc/systemd/system/mini-me.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable mini-me.service
sudo systemctl restart mini-me.service
ok "mini-me.service enabled"

echo "== 5/7 Robot face opens full screen at login"
chmod +x deploy/kiosk.sh
mkdir -p "$HOME/.config/labwc"
AUTOSTART="$HOME/.config/labwc/autostart"
touch "$AUTOSTART"
if grep -q "# mini-me" "$AUTOSTART"; then
  ok "already in $AUTOSTART"
else
  echo "$DIR/deploy/kiosk.sh &  # mini-me" >> "$AUTOSTART"
  ok "added to $AUTOSTART"
fi

echo "== 6/7 Check the server"
for i in $(seq 1 20); do
  if curl -fs http://localhost:3000/health >/dev/null; then break; fi
  sleep 1
done
if curl -fs http://localhost:3000/health; then echo; ok "server answers on port 3000"; else warn "server not answering: run  journalctl -u mini-me -n 50"; fi

echo "== 7/7 Check I2C"
if [ -e /dev/i2c-1 ]; then ok "/dev/i2c-1 present"; else warn "/dev/i2c-1 appears after the reboot below"; fi

echo
if [ "$WARNINGS" -gt 0 ]; then echo "Finished with $WARNINGS warning(s) above."; else echo "Finished with no warnings."; fi
echo "Next:"
echo "  1. Install Tailscale:   curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up"
echo "  2. Share the page:      sudo tailscale serve --bg 3000"
echo "  3. Reboot:              sudo reboot"
