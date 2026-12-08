// Protocol tests: starts the real server on a spare port and talks to it
// over WebSocket the way robot.html and control.html do.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 3900 + Math.floor(Math.random() * 90);
let srv;

function client(role) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const inbox = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      const i = waiters.findIndex((w) => w.type === m.type);
      if (i >= 0) waiters.splice(i, 1)[0].resolve(m);
      else inbox.push(m);
    });
    ws.next = (type, ms = 2000) => {
      const i = inbox.findIndex((m) => m.type === type);
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((res, rej) => {
        const w = { type, resolve: res };
        waiters.push(w);
        setTimeout(() => rej(new Error(`no "${type}" within ${ms} ms`)), ms);
      });
    };
    ws.none = async (type, ms = 300) => {
      await new Promise((r) => setTimeout(r, ms));
      return !inbox.some((m) => m.type === type);
    };
    ws.sendj = (m) => ws.send(JSON.stringify(m));
    ws.on('open', () => { if (role) ws.sendj({ type: 'hello', role }); resolve(ws); });
    ws.on('error', reject);
  });
}

// Everything sits in one suite so the server is stopped as soon as the last
// test finishes (Node 18 only runs file-level after() hooks at process exit).
test.describe('mini-me server', () => {
  test.before(async () => {
    srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' } });
    await new Promise((resolve, reject) => {
      srv.stdout.on('data', (d) => { if (String(d).includes('listening')) resolve(); });
      srv.on('exit', (c) => reject(new Error('server exited ' + c)));
    });
  });
  test.after(() => srv.kill());

  test('pages and health respond', async () => {
    for (const p of ['/robot', '/control', '/shared.js']) {
      const r = await fetch(`http://127.0.0.1:${PORT}${p}`);
      assert.strictEqual(r.status, 200, p);
    }
    const root = await fetch(`http://127.0.0.1:${PORT}/`, { redirect: 'manual' });
    assert.strictEqual(root.status, 302);
    const h = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
    assert.strictEqual(h.ok, true);
  });

  test('knock with no robot → robot-offline', async () => {
    const c = await client('control');
    await c.next('status');
    c.sendj({ type: 'knock' });
    await c.next('robot-offline');
    c.close();
  });

  test('full signaling flow: knock → ready → offer/answer/ice relayed both ways', async () => {
    const r = await client('robot');
    const c = await client('control');
    const st = await c.next('status');
    assert.strictEqual(st.robotOnline, true);
    c.sendj({ type: 'knock' });
    const k = await r.next('knock');
    assert.strictEqual(k.delayMs, 3000);
    r.sendj({ type: 'ready' });
    await c.next('ready');
    c.sendj({ type: 'offer', sdp: { type: 'offer', sdp: 'x' } });
    assert.strictEqual((await r.next('offer')).sdp.sdp, 'x');
    r.sendj({ type: 'answer', sdp: { type: 'answer', sdp: 'y' } });
    assert.strictEqual((await c.next('answer')).sdp.sdp, 'y');
    c.sendj({ type: 'ice', candidate: { candidate: 'c1' } });
    assert.strictEqual((await r.next('ice')).candidate.candidate, 'c1');
    r.sendj({ type: 'ice', candidate: { candidate: 'r1' } });
    assert.strictEqual((await c.next('ice')).candidate.candidate, 'r1');
    r.close(); c.close();
    await new Promise((x) => setTimeout(x, 100));
  });

  test('head nudges move and clamp; center returns to centre; robot cannot move the head', async () => {
    const r = await client('robot');
    const c = await client('control');
    await c.next('status');
    c.sendj({ type: 'head', dpan: 3, dtilt: -3 });
    let h = await c.next('head');
    assert.deepStrictEqual([h.pan, h.tilt], [93, 87]);
    for (let i = 0; i < 80; i++) c.sendj({ type: 'head', dpan: 3 });
    for (let i = 0; i < 80; i++) h = await c.next('head');
    assert.strictEqual(h.pan, 150);
    c.sendj({ type: 'center' });
    h = await c.next('head');
    assert.deepStrictEqual([h.pan, h.tilt], [90, 90]);
    r.sendj({ type: 'head', dpan: 30 });
    assert.ok(await c.none('head'));
    r.close(); c.close();
    await new Promise((x) => setTimeout(x, 100));
  });

  test('bye from control → robot gets bye, head re-centred', async () => {
    const r = await client('robot');
    const c = await client('control');
    await c.next('status');
    c.sendj({ type: 'head', dpan: 9 });
    await c.next('head');
    c.sendj({ type: 'bye' });
    await r.next('bye');
    const h = await c.next('head');
    assert.deepStrictEqual([h.pan, h.tilt], [90, 90]);
    r.close(); c.close();
    await new Promise((x) => setTimeout(x, 100));
  });

  test('control page closing mid-call → robot gets bye', async () => {
    const r = await client('robot');
    const c = await client('control');
    await c.next('status');
    c.close();
    await r.next('bye');
    r.close();
    await new Promise((x) => setTimeout(x, 100));
  });

  test('robot disconnecting → control gets bye and robotOnline false', async () => {
    const r = await client('robot');
    const c = await client('control');
    await c.next('status');
    r.close();
    await c.next('bye');
    const st = await c.next('status');
    assert.strictEqual(st.robotOnline, false);
    c.close();
    await new Promise((x) => setTimeout(x, 100));
  });

  test('a second control page replaces the first', async () => {
    const c1 = await client('control');
    await c1.next('status');
    const c2 = await client('control');
    await c1.next('replaced');
    await c2.next('status');
    c2.close();
    await new Promise((x) => setTimeout(x, 100));
  });

  test('garbage and messages before hello are ignored, server keeps running', async () => {
    const x = await client(null);
    x.send('not json');
    x.sendj({ type: 'knock' });
    x.sendj({ type: 'hello', role: 'admin' });
    const c = await client('control');
    await c.next('status');
    x.close(); c.close();
  });

  test('simulator page: gets live servo telemetry and events, and cannot control anything', async () => {
    const sim = await client('sim');
    const first = await sim.next('servo');
    assert.strictEqual(first.pan.channel, 0);
    await sim.next('event');
    const r = await client('robot');
    const c = await client('control');
    await c.next('status');
    // Events from earlier tests (a page disconnecting) may still be arriving; wait for ours.
    let ev;
    for (let i = 0; i < 10; i++) { ev = await sim.next('event'); if (/page connected/.test(ev.text)) break; }
    assert.match(ev.text, /page connected/);
    c.sendj({ type: 'head', pan: 130, tilt: 90 });
    await c.next('head');
    let t;
    for (let i = 0; i < 60; i++) { t = await sim.next('servo'); if (t.pan.angle === 130) break; }
    assert.strictEqual(t.pan.angle, 130);
    assert.strictEqual(t.pan.us, Math.round(500 + (130 / 180) * 2000));
    sim.sendj({ type: 'head', pan: 30 });
    sim.sendj({ type: 'knock' });
    assert.ok(await r.none('knock'));
    c.sendj({ type: 'center' });
    await c.next('head');
    const h = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
    assert.strictEqual(h.controlOnline, true);
    sim.close(); r.close(); c.close();
    await new Promise((x) => setTimeout(x, 100));
  });
});
