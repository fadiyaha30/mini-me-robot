// Small helpers shared by robot.html and control.html.

window.MiniMe = (() => {
  const ICE = [{ urls: 'stun:stun.l.google.com:19302' }];

  // A WebSocket that reconnects by itself and says hello with its role each time.
  function connect(role, onMessage, onState) {
    let ws;
    let retry = 1000;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const api = {
      send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); },
    };
    function open() {
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => { retry = 1000; api.send({ type: 'hello', role }); onState && onState(true); };
      ws.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch (err) { console.error(err); } };
      ws.onclose = () => { onState && onState(false); setTimeout(open, retry); retry = Math.min(retry * 2, 10000); };
    }
    open();
    return api;
  }

  // Wraps RTCPeerConnection and queues ICE candidates that arrive before the remote description.
  function peer(send, onTrack, onConn) {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    const pending = [];
    pc.onicecandidate = (e) => { if (e.candidate) send({ type: 'ice', candidate: e.candidate }); };
    pc.ontrack = (e) => onTrack(e.streams[0]);
    pc.onconnectionstatechange = () => onConn && onConn(pc.connectionState);
    return {
      pc,
      async setRemote(desc) {
        await pc.setRemoteDescription(desc);
        while (pending.length) await pc.addIceCandidate(pending.shift());
      },
      async addIce(c) {
        if (pc.remoteDescription) await pc.addIceCandidate(c);
        else pending.push(c);
      },
      close() { try { pc.close(); } catch (_) {} },
    };
  }

  function stopStream(stream) {
    if (stream) stream.getTracks().forEach((t) => t.stop());
  }

  return { connect, peer, stopStream };
})();
