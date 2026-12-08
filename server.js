// Mini Me server: serves the two pages, relays WebRTC signaling between them,
// and turns head commands into servo moves.
//
// It listens on 127.0.0.1 only. The robot's own Chromium reaches it as
// http://localhost:3000/robot, and Faya reaches it through `tailscale serve`
// (HTTPS, tailnet only). Nothing is exposed to the home network or the internet.

const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { Neck } = require('./servo');
const config = require('./config.json');

const HOST = process.env.HOST || config.host;
const PORT = Number(process.env.PORT || config.port);

const neck = new Neck(config.servo);
neck.start();

const app = express();
app.get('/', (_req, res) => res.redirect('/control'));
app.get('/robot', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'robot.html')));
app.get('/control', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'control.html')));
app.get('/sim', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'sim.html')));
app.get('/health', (_req, res) => res.json({ ok: true, robotOnline: !!peers.robot, controlOnline: !!peers.control, head: neck.state() }));
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const peers = { robot: null, control: null };
const sims = new Set(); // simulator pages: they only watch

// Tell every simulator page what just happened.
function event(text) {
  for (const s of sims) send(s, { type: 'event', text, at: Date.now() });
}
const RELAY = new Set(['offer', 'answer', 'ice']);

function send(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}
function other(role) {
  return role === 'robot' ? peers.control : peers.robot;
}
function status() {
  send(peers.control, { type: 'status', robotOnline: !!peers.robot, head: neck.state() });
}

wss.on('connection', (ws) => {
  ws.role = null;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'hello' && msg.role === 'sim') {
      ws.role = 'sim';
      sims.add(ws);
      send(ws, { type: 'servo', ...neck.telemetry() });
      send(ws, { type: 'event', text: `robot page ${peers.robot ? 'online' : 'offline'}, control page ${peers.control ? 'online' : 'offline'}`, at: Date.now() });
      return;
    }
    if (msg.type === 'hello' && (msg.role === 'robot' || msg.role === 'control')) {
      const old = peers[msg.role];
      if (old && old !== ws) { send(old, { type: 'replaced' }); old.close(); }
      ws.role = msg.role;
      peers[msg.role] = ws;
      console.log(`[ws] ${msg.role} connected`);
      event(`${msg.role} page connected`);
      status();
      return;
    }
    if (!ws.role || ws.role === 'sim') return;

    if (RELAY.has(msg.type)) {
      send(other(ws.role), msg);
      if (msg.type !== 'ice') event(`${msg.type} sent from ${ws.role} page`);
      return;
    }

    if (ws.role === 'control') {
      switch (msg.type) {
        case 'knock':
          if (!peers.robot) { send(ws, { type: 'robot-offline' }); event('knock, but the robot is offline'); return; }
          send(peers.robot, { type: 'knock', delayMs: config.knockDelayMs });
          event('knock: robot plays the knock and counts down');
          return;
        case 'head':
          if (typeof msg.dpan === 'number' || typeof msg.dtilt === 'number') neck.nudge(msg.dpan || 0, msg.dtilt || 0);
          else neck.setTarget(msg.pan, msg.tilt);
          send(ws, { type: 'head', ...neck.state() });
          return;
        case 'center':
          send(ws, { type: 'head', ...neck.center() });
          return;
        case 'bye':
          event('call ended from the control page');
          send(peers.robot, { type: 'bye' });
          send(ws, { type: 'head', ...neck.center() });
          return;
      }
    }

    if (ws.role === 'robot' && msg.type === 'ready') {
      event('robot ready: camera on, waiting for the call');
      send(peers.control, { type: 'ready' });
    }
  });

  ws.on('close', () => {
    if (ws.role === 'sim') { sims.delete(ws); return; }
    if (ws.role && peers[ws.role] === ws) {
      peers[ws.role] = null;
      console.log(`[ws] ${ws.role} disconnected`);
      event(`${ws.role} page disconnected`);
      if (ws.role === 'control') { send(peers.robot, { type: 'bye' }); neck.center(); }
      if (ws.role === 'robot') send(peers.control, { type: 'bye' });
      status();
    }
  });
});

// Stream the servos' live position to simulator pages, 20 times a second while moving.
let lastTele = '';
setInterval(() => {
  if (!sims.size) return;
  const t = JSON.stringify({ type: 'servo', ...neck.telemetry() });
  if (t === lastTele) return;
  lastTele = t;
  for (const s of sims) if (s.readyState === s.OPEN) s.send(t);
}, 50);

// Drop connections that stopped answering (Wi-Fi gone, laptop asleep).
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 15000);

server.listen(PORT, HOST, () => {
  console.log(`[mini-me] listening on http://${HOST}:${PORT}  (robot: /robot, control: /control, simulator: /sim)`);
});

function shutdown() {
  neck.release();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
