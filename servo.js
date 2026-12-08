// Drives the two neck servos through a PCA9685 board over I2C.
// If the board (or the i2c-bus module) is missing, it runs in "mock" mode and
// only logs, so the rest of the robot can be tested on any computer.

const REG_MODE1 = 0x00;
const REG_PRESCALE = 0xfe;
const REG_LED0 = 0x06;

class Neck {
  constructor(cfg) {
    this.cfg = cfg;
    this.mock = false;
    this.bus = null;
    this.current = { pan: cfg.pan.center, tilt: cfg.tilt.center };
    this.target = { ...this.current };
    this.timer = null;
  }

  start() {
    try {
      const i2c = require('i2c-bus');
      this.bus = i2c.openSync(this.cfg.i2cBus);
      this._initBoard();
      console.log(`[servo] PCA9685 ready at 0x${this.cfg.address.toString(16)} on i2c-${this.cfg.i2cBus}`);
    } catch (err) {
      this.mock = true;
      console.log(`[servo] no PCA9685 found (${err.message.split('\n')[0]}). Running in mock mode.`);
    }
    this._write('pan', this.current.pan);
    this._write('tilt', this.current.tilt);
    const stepMs = 20;
    this.timer = setInterval(() => this._step(stepMs / 1000), stepMs);
  }

  _initBoard() {
    const a = this.cfg.address;
    const prescale = Math.round(25000000 / (4096 * this.cfg.frequency)) - 1;
    this.bus.writeByteSync(a, REG_MODE1, 0x10); // sleep so the prescaler can be set
    this.bus.writeByteSync(a, REG_PRESCALE, prescale);
    this.bus.writeByteSync(a, REG_MODE1, 0x20); // wake up, register auto-increment on
    const until = Date.now() + 5;
    while (Date.now() < until) { /* oscillator needs ~500 µs */ }
    this.bus.writeByteSync(a, REG_MODE1, 0xa0); // restart PWM channels
  }

  clamp(axis, deg) {
    const c = this.cfg[axis];
    return Math.max(c.min, Math.min(c.max, Math.round(deg)));
  }

  setTarget(pan, tilt) {
    if (typeof pan === 'number') this.target.pan = this.clamp('pan', pan);
    if (typeof tilt === 'number') this.target.tilt = this.clamp('tilt', tilt);
    return this.state();
  }

  nudge(dpan = 0, dtilt = 0) {
    return this.setTarget(this.target.pan + dpan, this.target.tilt + dtilt);
  }

  center() {
    return this.setTarget(this.cfg.pan.center, this.cfg.tilt.center);
  }

  state() {
    return { pan: this.target.pan, tilt: this.target.tilt, mock: this.mock };
  }

  // Move a little toward the target on every tick, so the head glides instead of snapping.
  _step(dt) {
    const maxStep = this.cfg.speedDegPerSec * dt;
    for (const axis of ['pan', 'tilt']) {
      const diff = this.target[axis] - this.current[axis];
      if (Math.abs(diff) < 0.05) continue;
      const move = Math.sign(diff) * Math.min(Math.abs(diff), maxStep);
      this.current[axis] += move;
      this._write(axis, this.current[axis]);
    }
  }

  // Pulse width in microseconds that the board sends for an angle (after invert).
  pulseUs(axis, deg) {
    const d = this.cfg[axis].invert ? 180 - deg : deg;
    return this.cfg.pulseMinUs + (d / 180) * (this.cfg.pulseMaxUs - this.cfg.pulseMinUs);
  }

  // Where the servos actually are right now (mid-glide), for the simulator.
  telemetry() {
    const out = { mock: this.mock, limits: { pan: [this.cfg.pan.min, this.cfg.pan.max], tilt: [this.cfg.tilt.min, this.cfg.tilt.max] } };
    for (const axis of ['pan', 'tilt']) {
      const us = this.pulseUs(axis, this.current[axis]);
      out[axis] = {
        angle: Math.round(this.current[axis] * 10) / 10,
        target: this.target[axis],
        channel: this.cfg[axis].channel,
        us: Math.round(us),
        ticks: Math.round((us * this.cfg.frequency * 4096) / 1e6),
      };
    }
    return out;
  }

  _write(axis, deg) {
    const c = this.cfg[axis];
    const us = this.pulseUs(axis, deg);
    const ticks = Math.round((us * this.cfg.frequency * 4096) / 1e6);
    if (this.mock) return;
    const buf = Buffer.from([0, 0, ticks & 0xff, ticks >> 8]);
    try {
      this.bus.writeI2cBlockSync(this.cfg.address, REG_LED0 + 4 * c.channel, 4, buf);
    } catch (err) {
      console.error('[servo] write failed:', err.message);
    }
  }

  // Stop sending pulses (servos go limp). Used on shutdown.
  release() {
    clearInterval(this.timer);
    if (this.mock || !this.bus) return;
    for (const axis of ['pan', 'tilt']) {
      const ch = this.cfg[axis].channel;
      try { this.bus.writeI2cBlockSync(this.cfg.address, REG_LED0 + 4 * ch, 4, Buffer.from([0, 0, 0, 0x10])); } catch (_) {}
    }
  }
}

module.exports = { Neck };
