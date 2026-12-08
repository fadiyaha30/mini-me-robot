#!/bin/sh
# Opens the robot face full screen once the Mini Me server is up.
# Started by labwc at login (see ~/.config/labwc/autostart). If Chromium ever
# closes or crashes, it is opened again after a few seconds.

URL="http://localhost:3000/robot"
BROWSER="$(command -v chromium || command -v chromium-browser)"

# Wait for the server (up to about 60 seconds after boot).
i=0
until curl -fs "http://localhost:3000/health" >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -gt 60 ] && break
  sleep 1
done

while true; do
  "$BROWSER" \
    --kiosk \
    --app="$URL" \
    --noerrdialogs \
    --disable-infobars \
    --no-first-run \
    --disable-session-crashed-bubble \
    --disable-features=Translate \
    --password-store=basic \
    --autoplay-policy=no-user-gesture-required \
    --use-fake-ui-for-media-stream
  sleep 3
done
