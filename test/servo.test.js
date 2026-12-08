// Unit tests for the PCA9685 neck driver, using a fake I2C bus.
const test = require('node:test');
const assert = require('node:assert');
const { Neck } = require('../servo');
const config = require('../config.json');

function fakeNeck(overrides = {}) {
  const cfg = JSON.parse(JSON.stringify(config.servo));
  Object.assign(cfg, overrides);
  const neck = new Neck(cfg);
  const writes = [];
  neck.bus = {
    writeByteSync: (a, r, v) => writes.push({ kind: 'byte', addr: a, reg: r, val: v }),
    writeI2cBlockSync: (a, r, len, buf) => writes.push({ kind: 'block', addr: a, reg: r, len, bytes: [...buf] }),
  };
  return { neck, writes, cfg };
}
const ticksOf = (w) => w.bytes[2] | (w.bytes[3] << 8);

test('board init: sleep, 50 Hz prescaler (121), wake with auto-increment, restart', () => {
  const { neck, writes } = fakeNeck();
  neck._initBoard();
  assert.deepStrictEqual(writes.map((w) => [w.addr, w.reg, w.val]), [
    [0x40, 0x00, 0x10],
    [0x40, 0xfe, 121],
    [0x40, 0x00, 0x20],
    [0x40, 0x00, 0xa0],
  ]);
});

test('angle to pulse: 0° = 500 µs, 90° = 1500 µs, 180° = 2500 µs at 50 Hz', () => {
  const { neck, writes } = fakeNeck();
  for (const d of [0, 90, 180]) neck._write('pan', d);
  assert.deepStrictEqual(writes.map(ticksOf), [102, 307, 512]);
  // 4096 ticks per 20 ms period: 1 tick = 4.88 µs
  assert.ok(Math.abs((307 / 4096) * 20000 - 1500) < 5);
});

test('each axis writes its own channel registers (ch0 → 0x06, ch1 → 0x0A), 4 bytes', () => {
  const { neck, writes } = fakeNeck();
  neck._write('pan', 90);
  neck._write('tilt', 90);
  assert.strictEqual(writes[0].reg, 0x06);
  assert.strictEqual(writes[1].reg, 0x0a);
  assert.strictEqual(writes[0].len, 4);
  assert.deepStrictEqual(writes[0].bytes.slice(0, 2), [0, 0]);
});

test('invert mirrors the angle', () => {
  const { neck, writes, cfg } = fakeNeck();
  cfg.pan.invert = true;
  neck._write('pan', 30);
  neck._write('pan', 150);
  assert.deepStrictEqual(writes.map(ticksOf), [Math.round(((500 + (150 / 180) * 2000) * 50 * 4096) / 1e6), Math.round(((500 + (30 / 180) * 2000) * 50 * 4096) / 1e6)]);
});

test('targets are clamped to the limits in config.json', () => {
  const { neck } = fakeNeck();
  assert.deepStrictEqual(neck.setTarget(-50, 500), { pan: config.servo.pan.min, tilt: config.servo.tilt.max, mock: false });
  assert.deepStrictEqual(neck.setTarget(999, -999), { pan: config.servo.pan.max, tilt: config.servo.tilt.min, mock: false });
  for (let i = 0; i < 100; i++) neck.nudge(-3, 0);
  assert.strictEqual(neck.state().pan, config.servo.pan.min);
});

test('setTarget ignores missing or non-number values', () => {
  const { neck } = fakeNeck();
  const before = neck.state();
  neck.setTarget(undefined, 'abc');
  assert.deepStrictEqual(neck.state(), before);
});

test('movement is smoothed: never faster than speedDegPerSec, and arrives exactly', () => {
  const { neck, writes } = fakeNeck();
  neck.setTarget(150, 90); // 60° away
  const dt = 0.02;
  let steps = 0;
  let last = neck.current.pan;
  while (Math.abs(neck.current.pan - 150) > 0.05 && steps < 1000) {
    neck._step(dt);
    assert.ok(neck.current.pan - last <= config.servo.speedDegPerSec * dt + 1e-9);
    last = neck.current.pan;
    steps++;
  }
  assert.strictEqual(neck.current.pan, 150);
  const expected = Math.ceil(60 / (config.servo.speedDegPerSec * dt));
  assert.ok(Math.abs(steps - expected) <= 1, `took ${steps} steps, expected about ${expected}`);
  assert.ok(writes.length >= steps);
});

test('mock mode never touches a bus', () => {
  const neck = new Neck(JSON.parse(JSON.stringify(config.servo)));
  neck.mock = true;
  assert.doesNotThrow(() => { neck._write('pan', 90); neck.release(); });
});

test('release sends full-off to both channels', () => {
  const { neck, writes } = fakeNeck();
  neck.release();
  assert.deepStrictEqual(writes.map((w) => [w.reg, w.bytes[3]]), [[0x06, 0x10], [0x0a, 0x10]]);
});

test('config limits are sane for MG996R', () => {
  const s = config.servo;
  for (const axis of ['pan', 'tilt']) {
    const c = s[axis];
    assert.ok(c.min >= 0 && c.max <= 180 && c.min < c.center && c.center < c.max, axis);
  }
  assert.notStrictEqual(s.pan.channel, s.tilt.channel);
  assert.strictEqual(s.frequency, 50);
  assert.ok(s.pulseMinUs >= 500 && s.pulseMaxUs <= 2500);
});

test('telemetry reports live angle, target, channel, pulse and ticks', () => {
  const { neck } = fakeNeck();
  neck.setTarget(120, 100);
  const t0 = neck.telemetry();
  assert.strictEqual(t0.pan.angle, 90);
  assert.strictEqual(t0.pan.target, 120);
  assert.strictEqual(t0.pan.channel, 0);
  assert.strictEqual(t0.tilt.channel, 1);
  assert.strictEqual(t0.pan.us, 1500);
  for (let i = 0; i < 100; i++) neck._step(0.02);
  const t1 = neck.telemetry();
  assert.strictEqual(t1.pan.angle, 120);
  assert.strictEqual(t1.pan.us, Math.round(500 + (120 / 180) * 2000));
  assert.strictEqual(t1.pan.ticks, Math.round((t1.pan.us * 50 * 4096) / 1e6));
  assert.deepStrictEqual(t1.limits.pan, [config.servo.pan.min, config.servo.pan.max]);
});
