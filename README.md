# Mini Me

A small telepresence robot: a Raspberry Pi head that shows Faya's face at home,
with a neck she can turn from Japan.

```
mini-me/
  server.js            Express + WebSocket: pages, WebRTC signaling, head commands
  servo.js             PCA9685 driver for the two neck servos (mock mode without a board)
  config.json          Port, knock delay, servo channels, angle limits, speed
  public/
    robot.html         The robot's face (idle eyes, knock, live video)
    sim.html           Simulator: 3D robot driven by the real server and servo code
    control.html       Faya's control page
    shared.js          WebSocket + WebRTC helpers
  tools/servo-test.js  Centre, set or sweep the servos for calibration
  deploy/
    install.sh         One-time Pi setup (packages, I2C, service, kiosk)
    mini-me.service    systemd unit template
    kiosk.sh           Opens the robot face full screen, restarts Chromium if it closes
```

## Simulate it on your laptop first (no hardware)

```
npm install        # a warning about i2c-bus is normal on a laptop
npm test           # 21 tests, should end with: # fail 0
npm start
```

Open http://localhost:3000/sim in Chrome and press **Start simulator**: a 3D
Mini Me appears with the real robot face inside its screen. Press
**Open control page**, then **Knock**. Hold the arrow keys to move the head;
the simulator shows the angle and the exact pulse the PCA9685 board would send.

### Your phone as the robot

Share the server to your tailnet (`tailscale serve --bg 3000`; on a Mac App Store
install use `/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg 3000`),
then on the phone (Wi-Fi off, Tailscale on) open `https://<your-pc>.<tailnet>.ts.net/robot`,
tap **Tap to wake Mini Me** and allow camera and microphone. On the PC open
`http://localhost:3000/control` and knock. `http://localhost:3000/sim` → **Watch the
neck only** shows the neck moving. Stop sharing with `tailscale serve reset`.

## Install on the Raspberry Pi

```
cd ~/mini-me
bash deploy/install.sh
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
sudo tailscale serve --bg 3000
sudo reboot
```

Then open `https://<pi-name>.<your-tailnet>.ts.net/control` on a laptop that is
signed in to the same Tailscale account.

## Calibrate the neck

```
sudo systemctl stop mini-me
node tools/servo-test.js center
node tools/servo-test.js sweep
sudo systemctl start mini-me
```

Change `min`, `max`, `center` and `invert` in `config.json` until the head
moves the right way and never touches its body or pulls a cable.

## Tests

```
npm test                 # servo driver + server protocol (21 tests, no hardware needed)
npm run test:browser     # full calls + simulator in Chromium with fake camera/mic (48 checks incl. simulator and phone-as-robot; needs Python Playwright)
```

## Logs

```
journalctl -u mini-me -f
```
