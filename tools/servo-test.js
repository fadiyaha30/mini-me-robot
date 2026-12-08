// Servo check and calibration. Run on the Pi with the server STOPPED:
//   sudo systemctl stop mini-me
//   node tools/servo-test.js center          both servos to centre, and HOLD there until Ctrl+C
//                                            (fit the horns while it holds)
//   node tools/servo-test.js set 100 95      pan and tilt to exact angles, hold until Ctrl+C
//   node tools/servo-test.js sweep           slow sweep to each limit and back, then release
//   sudo systemctl start mini-me
// Uses the limits in config.json, so it can never drive past them.

const { Neck } = require('../servo');
const config = require('../config.json');

const neck = new Neck(config.servo);
neck.start();
const [cmd = 'center', a, b] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const done = () => { neck.release(); process.exit(0); };
process.on('SIGINT', () => { console.log('\nreleased'); done(); });

function hold(target) {
  console.log('target', target);
  console.log('holding — press Ctrl+C to release');
  if (process.env.SERVO_TEST_ONCE) setTimeout(done, 300); // used by the automated tests
}

(async () => {
  if (cmd === 'set') {
    if (Number.isNaN(Number(a)) || Number.isNaN(Number(b))) {
      console.log('usage: node tools/servo-test.js set <pan> <tilt>');
      return done();
    }
    hold(neck.setTarget(Number(a), Number(b)));
  } else if (cmd === 'sweep') {
    const { pan, tilt } = config.servo;
    for (const [p, t] of [[pan.min, tilt.center], [pan.max, tilt.center], [pan.center, tilt.min], [pan.center, tilt.max], [pan.center, tilt.center]]) {
      console.log('target', neck.setTarget(p, t));
      await wait(process.env.SERVO_TEST_ONCE ? 50 : 2500);
    }
    done();
  } else if (cmd === 'center') {
    hold(neck.center());
  } else {
    console.log('commands: center | set <pan> <tilt> | sweep');
    done();
  }
})();
