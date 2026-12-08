"""Browser end-to-end tests for Mini Me (Playwright + Chromium).

The robot page runs with the same Chromium flags as deploy/kiosk.sh and is NOT
granted permissions any other way, so it behaves like the real kiosk. The
control page runs in a separate browser, like Faya's laptop. Fake camera and
mic devices stand in for real hardware.

Run:  pip install playwright && playwright install chromium
      npm start   (in another terminal, or let this script start it)
      python3 test/e2e.py
"""
import os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = os.environ.get('PORT', '3456')
BASE = f'http://localhost:{PORT}'
KIOSK = open(os.path.join(ROOT, 'deploy', 'kiosk.sh')).read()
KIOSK_FLAGS = [f for f in re.findall(r'(--[a-z-]+(?:=[^\s\\]+)?)', KIOSK) if f not in ('--kiosk',) and not f.startswith('--app')]
FAKE = ['--use-fake-device-for-media-stream']

results = []
def check(name, ok, detail=''):
    results.append((name, ok, detail))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))

def start_server():
    env = dict(os.environ, PORT=PORT, HOST='127.0.0.1')
    p = subprocess.Popen(['node', os.path.join(ROOT, 'server.js')], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    for line in p.stdout:
        if 'listening' in line:
            return p
    raise RuntimeError('server did not start')

def video_state(page, sel='#remote'):
    return page.evaluate(f'''(() => {{ const v = document.querySelector('{sel}');
        const s = v.srcObject; return {{ w: v.videoWidth, paused: v.paused, muted: v.muted,
        audio: s ? s.getAudioTracks().length : 0, video: s ? s.getVideoTracks().length : 0 }}; }})()''')

def wait_state(page, state, ms=12000):
    page.wait_for_function(f"document.body.dataset.state === '{state}'", timeout=ms)

def main():
    srv = start_server()
    errors = []
    with sync_playwright() as pw:
        robot_browser = pw.chromium.launch(args=KIOSK_FLAGS + FAKE)
        laptop_browser = pw.chromium.launch(args=FAKE + ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        robot = robot_browser.new_page(viewport={'width': 1024, 'height': 600})
        ctl = laptop_browser.new_page(viewport={'width': 1280, 'height': 800})
        for name, pg in (('robot', robot), ('control', ctl)):
            pg.on('pageerror', lambda e, n=name: errors.append(f'{n}: {e}'))
            pg.on('console', lambda m, n=name: errors.append(f'{n} console.{m.type}: {m.text}') if m.type == 'error' else None)
        print('kiosk flags used for the robot:', ' '.join(KIOSK_FLAGS))

        robot.goto(f'{BASE}/robot'); ctl.goto(f'{BASE}/control')
        ctl.wait_for_function("document.getElementById('robotPill').textContent === 'Robot online'", timeout=5000)
        check('robot shows idle eyes on load', robot.evaluate('document.body.dataset.state') == 'idle')
        check('Pi kiosk: no "tap to wake" screen (autoplay flag allows sound)', not robot.evaluate("document.body.classList.contains('needs-wake')"))
        check('control sees robot online', True)

        # --- call 1
        t0 = time.time()
        ctl.click('#knockBtn')
        wait_state(robot, 'knock', 3000)
        check('knock screen appears', True)
        count = robot.text_content('#knockLine')
        check('countdown text shown', 'Joining in' in count, count)
        wait_state(robot, 'live', 15000)
        took = time.time() - t0
        check('robot goes live after the 3 s knock', took >= 3, f'{took:.1f}s')
        ctl.wait_for_function("document.getElementById('callState').textContent === 'connected'", timeout=10000)
        robot.wait_for_function("document.getElementById('remote').videoWidth > 0", timeout=10000)
        ctl.wait_for_function("document.getElementById('remote').videoWidth > 0", timeout=10000)
        rv, cv = video_state(robot), video_state(ctl)
        check('robot plays Faya video + audio without a click (autoplay flag)', rv['w'] > 0 and not rv['paused'] and not rv['muted'] and rv['audio'] == 1 and rv['video'] == 1, str(rv))
        check('control plays home video + audio', cv['w'] > 0 and not cv['paused'] and cv['audio'] == 1 and cv['video'] == 1, str(cv))
        robot_cam = robot.evaluate("(() => { const s = document.getElementById('remote').srcObject; return !!s; })()")
        check('robot camera+mic were captured without a permission prompt', robot_cam)

        # head controls during the call
        ctl.keyboard.down('ArrowLeft'); ctl.wait_for_timeout(600); ctl.keyboard.up('ArrowLeft')
        ctl.wait_for_timeout(200)
        pan = int(ctl.text_content('#pan').rstrip('°'))
        check('holding ← turns the head left (pan up from 90)', pan > 90, f'pan {pan}')
        ctl.keyboard.press('c'); ctl.wait_for_timeout(200)
        check('C re-centres', ctl.text_content('#pan') == '90°')
        box = ctl.locator('[aria-label="Look up"]').bounding_box()
        ctl.mouse.move(box['x'] + 10, box['y'] + 10); ctl.mouse.down(); ctl.wait_for_timeout(500); ctl.mouse.up()
        ctl.wait_for_timeout(200)
        tilt = int(ctl.text_content('#tilt').rstrip('°'))
        check('holding ▲ nods up (tilt up from 90, within limit 110)', 90 < tilt <= 110, f'tilt {tilt}')

        # mic toggle
        ctl.click('#micBtn')
        check('mic toggles off', ctl.text_content('#micBtn') == 'Mic off')
        ctl.click('#micBtn')

        # hang up
        ctl.click('#hangBtn')
        wait_state(robot, 'idle', 3000)
        check('end call → robot back to eyes', True)
        cam_off = robot.evaluate("document.getElementById('remote').srcObject === null")
        check('robot releases the call stream', cam_off)
        ctl.wait_for_timeout(300)
        check('head re-centred after end call', ctl.text_content('#pan') == '90°' and ctl.text_content('#tilt') == '90°', ctl.text_content('#pan') + ' ' + ctl.text_content('#tilt'))

        # --- call 2 (regression: second knock)
        ctl.click('#knockBtn')
        wait_state(robot, 'knock', 3000)
        count2 = robot.text_content('#knockLine')
        check('second call: countdown text shown again', 'Joining in' in count2, count2)
        wait_state(robot, 'live', 15000)
        check('second call goes live', True)
        ctl.click('#hangBtn'); wait_state(robot, 'idle', 3000)

        # --- hang up during the countdown (regression)
        ctl.click('#knockBtn')
        wait_state(robot, 'knock', 3000)
        ctl.wait_for_timeout(800)
        ctl.click('#hangBtn')
        robot.wait_for_timeout(4500)
        st = robot.evaluate('document.body.dataset.state')
        check('hang up during countdown → robot returns to eyes and stays there', st == 'idle', st)

        # --- robot page reload mid-call (power blip / kiosk restart)
        ctl.click('#knockBtn')
        wait_state(robot, 'live', 15000)
        robot.reload()
        ctl.wait_for_function("document.getElementById('knockBtn').disabled === false", timeout=5000)
        check('robot reload mid-call → control call ends cleanly', ctl.text_content('#msg') != '')
        ctl.wait_for_function("document.getElementById('robotPill').textContent === 'Robot online'", timeout=8000)
        ctl.click('#knockBtn'); wait_state(robot, 'live', 15000)
        check('can call again after the robot page reloaded', True)
        ctl.click('#hangBtn'); wait_state(robot, 'idle', 3000)

        # --- server restart (systemd restarts it after a crash)
        srv.terminate(); srv.wait()
        robot.wait_for_function("document.body.classList.contains('offline')", timeout=5000)
        check('robot shows Reconnecting… while server is down', True)
        srv = start_server()
        robot.wait_for_function("!document.body.classList.contains('offline')", timeout=15000)
        ctl.wait_for_function("document.getElementById('robotPill').textContent === 'Robot online'", timeout=15000)
        check('both pages reconnect by themselves after server restart', True)
        ctl.click('#knockBtn'); wait_state(robot, 'live', 15000)
        check('call works after server restart', True)
        ctl.click('#hangBtn'); wait_state(robot, 'idle', 3000)

        # --- robot offline
        robot.close()
        ctl.wait_for_function("document.getElementById('robotPill').textContent === 'Robot offline'", timeout=5000)
        ctl.click('#knockBtn'); ctl.wait_for_timeout(600)
        check('knock with robot offline → clear message, no call', 'offline' in ctl.text_content('#msg') and ctl.is_enabled('#knockBtn'), ctl.text_content('#msg'))

        # --- simulator: virtual robot with the real face page inside
        sim = laptop_browser.new_page(viewport={'width': 1280, 'height': 900})
        sim.on('pageerror', lambda e: errors.append(f'sim: {e}'))
        sim.goto(f'{BASE}/sim')
        sim.wait_for_function("document.getElementById('u0').textContent === '1500 µs'", timeout=5000)
        check('simulator shows centred servos (1500 µs)', True)
        sim.click('#startBtn')
        ctl.wait_for_function("document.getElementById('robotPill').textContent === 'Robot online'", timeout=8000)
        check('Start simulator → robot face runs inside the virtual head', True)
        sim.wait_for_function("document.getElementById('pControl').textContent === 'Control page: open'", timeout=5000)
        check('simulator sees the control page open', True)
        face = sim.frame_locator('iframe[title="Robot face"]')
        ctl.click('#knockBtn')
        sim.wait_for_function("document.querySelector('iframe').contentDocument.body.dataset.state === 'knock'", timeout=4000)
        check('knock shows on the virtual head', True)
        sim.wait_for_function("document.querySelector('iframe').contentDocument.body.dataset.state === 'live'", timeout=15000)
        sim.wait_for_function("document.querySelector('iframe').contentDocument.getElementById('remote').videoWidth > 0", timeout=10000)
        check('your video plays on the virtual head', True)
        muted = sim.evaluate("document.querySelector('iframe').contentDocument.getElementById('remote').muted")
        check('robot speaker muted by default in the simulator (no echo on one laptop)', muted is True)
        ctl.keyboard.down('ArrowRight'); ctl.wait_for_timeout(700); ctl.keyboard.up('ArrowRight')
        ctl.wait_for_timeout(900)
        pan = int(ctl.text_content('#pan').rstrip('°'))
        sim_angle = float(sim.text_content('#a0').rstrip('°'))
        sim_us = int(sim.text_content('#u0').split()[0])
        expect_us = round(500 + (pan / 180) * 2000)
        check('virtual neck follows the control page (turned right, pan < 90)', pan < 90 and abs(sim_angle - pan) < 0.5, f'control {pan}, sim {sim_angle}')
        check('simulated PCA9685 pulse matches the formula', sim_us == expect_us, f'{sim_us} µs vs {expect_us} µs')
        tf = sim.evaluate("document.getElementById('panGroup').style.transform")
        check('3D head is actually rotated', f'rotateY({pan - 90}deg)' in tf, tf)
        ctl.click('#hangBtn')
        sim.wait_for_function("document.querySelector('iframe').contentDocument.body.dataset.state === 'idle'", timeout=4000)
        sim.wait_for_function("document.getElementById('u0').textContent === '1500 µs'", timeout=4000)
        check('end call → virtual head back to eyes and centre', True)
        log_text = sim.text_content('#log')
        check('simulator log shows knock, offer, answer, end', all(w in log_text for w in ('knock', 'offer', 'answer', 'call ended')), log_text[:120])

        sim.close()
        ctl.wait_for_function("document.getElementById('robotPill').textContent === 'Robot offline'", timeout=5000)

        # --- phone as the robot (normal mobile browser: no kiosk flags, sound needs a tap)
        # '--use-fake-ui-for-media-stream' only stands in for tapping Allow on the permission prompt;
        # the autoplay flag is left OFF, so sound still needs the real tap, as on a phone.
        phone_browser = pw.chromium.launch(args=FAKE + ['--use-fake-ui-for-media-stream'])
        pixel = dict(pw.devices['Pixel 7'])
        pixel['viewport'] = {'width': pixel['viewport']['height'], 'height': pixel['viewport']['width']}  # sideways
        phone_ctx = phone_browser.new_context(**pixel, permissions=['camera', 'microphone'])
        phone = phone_ctx.new_page()
        phone.on('pageerror', lambda e: errors.append(f'phone: {e}'))
        phone.goto(f'{BASE}/robot')
        phone.wait_for_timeout(500)
        check('phone: shows "Tap to wake Mini Me"', phone.evaluate("document.body.classList.contains('needs-wake')") and phone.is_visible('#wake'))
        phone.tap('#wake .btn')
        phone.wait_for_function("!document.body.classList.contains('needs-wake')", timeout=4000)
        check('phone: tap wakes it, eyes showing', phone.evaluate('document.body.dataset.state') == 'idle')
        ctl.wait_for_function("document.getElementById('robotPill').textContent === 'Robot online'", timeout=8000)
        check('PC control page sees the phone as the robot', True)
        sim2 = laptop_browser.new_page(viewport={'width': 1280, 'height': 900})
        sim2.goto(f'{BASE}/sim')
        sim2.click('#watchBtn')
        sim2.wait_for_timeout(400)
        check('simulator watch-only mode leaves the phone as the robot', ctl.text_content('#robotPill') == 'Robot online' and 'phone' in sim2.text_content('.screenwin'))
        ctl.click('#knockBtn')
        wait_state(phone, 'knock', 4000)
        check('phone: knock screen + countdown', 'Joining in' in phone.text_content('#knockLine'))
        wait_state(phone, 'live', 15000)
        phone.wait_for_function("document.getElementById('remote').videoWidth > 0", timeout=10000)
        ctl.wait_for_function("document.getElementById('remote').videoWidth > 0", timeout=10000)
        pv, cv2 = video_state(phone), video_state(ctl)
        check('phone: plays your video WITH sound after the one tap', not pv['paused'] and not pv['muted'] and pv['audio'] == 1, str(pv))
        check('phone: no tap needed mid-call', not phone.evaluate("document.body.classList.contains('needs-wake')"))
        check('PC sees and hears the phone camera + mic', cv2['w'] > 0 and cv2['audio'] == 1 and cv2['video'] == 1, str(cv2))
        ctl.keyboard.down('ArrowLeft'); ctl.wait_for_timeout(600); ctl.keyboard.up('ArrowLeft'); ctl.wait_for_timeout(800)
        pan = int(ctl.text_content('#pan').rstrip('°'))
        sim_angle = float(sim2.text_content('#a0').rstrip('°'))
        check('arrows move the virtual neck while the phone is the robot', pan > 90 and abs(sim_angle - pan) < 0.5, f'control {pan}, sim {sim_angle}')
        ctl.click('#hangBtn'); wait_state(phone, 'idle', 4000)
        check('phone: end call → back to eyes', True)

        # phone that was never tapped: the call still connects, then asks for one tap to play sound
        phone.reload(); phone.wait_for_timeout(600)
        ctl.wait_for_function("document.getElementById('robotPill').textContent === 'Robot online'", timeout=8000)
        ctl.click('#knockBtn')
        wait_state(phone, 'live', 15000)
        phone.wait_for_timeout(800)
        asked = phone.evaluate("document.body.classList.contains('needs-wake')")
        phone.tap('#wake .btn'); phone.wait_for_timeout(800)
        pv2 = video_state(phone)
        check('untapped phone: call connects, then one tap starts the sound', asked and not pv2['paused'] and not pv2['muted'], f'asked={asked} {pv2}')
        ctl.click('#hangBtn'); wait_state(phone, 'idle', 4000)
        phone_browser.close()

        robot_browser.close(); laptop_browser.close()
    srv.terminate()
    real_errors = [e for e in errors if 'favicon' not in e]
    check('no JavaScript errors on either page', not real_errors, '; '.join(real_errors[:5]))
    failed = [r for r in results if not r[1]]
    print(f'\n{len(results) - len(failed)}/{len(results)} passed')
    sys.exit(1 if failed else 0)

if __name__ == '__main__':
    main()
