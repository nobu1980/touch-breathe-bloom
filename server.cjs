'use strict';
/* Touch, Breathe, Bloom — local server.
   Browser camera -> WebSocket (raw RGB 640x480 frames, temporary, never stored)
   -> SmartSpectra Node SDK (useCustomInput + sendFrame) -> signal values only
   -> back to the browser. No frames or signal values are logged or persisted.
   API key comes from PHYSIOLOGY_API_KEY env var, or per-connection from the
   page's key field (memory only: never logged, never stored, dropped on
   close; used solely to construct the SDK session, which authenticates
   with Presage). Without a key the server
   runs in clearly-labelled mock mode so judges can still touch the piece;
   mock values are never presented as real measurements. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 8787;
const W = 640, H = 480, FRAME_BYTES = W * H * 3;
const API_KEY = process.env.PHYSIOLOGY_API_KEY || '';
const PUBLIC = path.join(__dirname, 'public');

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, mode: API_KEY ? 'live' : 'mock-no-key' }));
  }
  const file = url === '/' ? 'index.html' : url.slice(1);
  const full = path.join(PUBLIC, path.normalize(file));
  if (!full.startsWith(PUBLIC) || !fs.existsSync(full)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});

/* ---- minimal WebSocket (RFC6455, binary+text, client-masked) ---- */
function wsAccept(req, socket) {
  const key = req.headers['sec-websocket-key'];
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n');
}
function wsSend(socket, text) {
  const data = Buffer.from(text);
  let head;
  if (data.length < 126) { head = Buffer.from([0x81, data.length]); }
  else if (data.length < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(data.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(data.length), 2); }
  socket.write(Buffer.concat([head, data]));
}
/* Incremental frame parser; handles fragmentation by reassembly. */
function makeParser(onMessage, onClose) {
  let buf = Buffer.alloc(0), frags = [];
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0, op = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const maskOff = off; if (masked) off += 4;
      if (buf.length < off + len) return;
      let payload = buf.subarray(off, off + len);
      if (masked) {
        const mask = buf.subarray(maskOff, maskOff + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      buf = buf.subarray(off + len);
      if (op === 8) return onClose();
      if (op === 9 || op === 10) continue; // ping/pong: ignore (localhost demo)
      frags.push(payload);
      if (fin) { const msg = Buffer.concat(frags); frags = []; onMessage(op, msg); }
    }
  };
}

/* ---- signal extraction from decoded metrics (defensive, shape-tolerant) ---- */
function lastValue(arr) {
  if (!Array.isArray(arr) || !arr.length) return null;
  const m = arr[arr.length - 1];
  return (m && typeof m.value === 'number' && m.value > 0) ? m : null;
}
function extractSignal(metrics) {
  if (!metrics || typeof metrics !== 'object') return null;
  const breath = lastValue(metrics.breathing && metrics.breathing.rate);
  const pulse = lastValue(metrics.cardio && metrics.cardio.pulse && metrics.cardio.pulse.rate) ||
                lastValue(metrics.cardio && metrics.cardio.rate);
  if (!breath && !pulse) return null;
  return {
    breathRate: breath ? breath.value : null,
    pulseRate: pulse ? pulse.value : null,
    breathStable: breath ? !!breath.stable : false,
    pulseStable: pulse ? !!pulse.stable : false,
  };
}

server.on('upgrade', (req, socket) => {
  if (!req.url.startsWith('/signal')) { socket.destroy(); return; }
  wsAccept(req, socket);
  let sdk = null, PF = null, frames = 0, startedAt = Date.now(), mockTimer = null, closed = false;
  let sessionStarted = false, authTimer = null;
  const send = (obj) => { if (!closed) wsSend(socket, JSON.stringify(obj)); };

  function startMock() {
    if (sessionStarted || closed) return;
    sessionStarted = true;
    send({ type: 'mode', mode: 'mock-no-key' });
    // Labelled mock: coarse drifting rates, same cadence shape as real updates.
    let breath = 12.5, pulse = 69;
    mockTimer = setInterval(() => {
      breath = Math.min(17, Math.max(9, breath + (Math.random() - 0.5) * 2.4));
      pulse = Math.min(92, Math.max(56, pulse + (Math.random() - 0.5) * 7));
      send({ type: 'signal', live: true, mock: true, breathRate: breath, pulseRate: pulse });
    }, 3400);
  }

  function startLive(apiKey) {
    if (sessionStarted || closed) return;
    sessionStarted = true;
    try {
      const { SmartSpectraSDK, PixelFormat, decodeMetrics, breathingMetrics, cardioMetrics } =
        require('@smartspectra/node-sdk');
      sdk = new SmartSpectraSDK({
        apiKey,
        enableTelemetry: false,
        requestedMetrics: [...breathingMetrics, ...cardioMetrics],
      });
      apiKey = null; // drop our reference; never logged or stored
      sdk.on('metrics', (buf) => {
        let sig = null;
        try { sig = extractSignal(decodeMetrics(buf)); } catch (e) { /* shape drift: stay silent, never fabricate */ }
        if (sig) send({ type: 'signal', live: true, ...sig });
      });
      sdk.on('validationStatus', (code, hint) => send({ type: 'validation', code, hint: String(hint || '') }));
      sdk.on('error', (code, message, retryable) =>
        send({ type: 'sdk-error', code, message: String(message || ''), retryable: !!retryable }));
      PF = PixelFormat.kRGB;
      sdk.useCustomInput();
      sdk.start();
      send({ type: 'mode', mode: 'live' });
    } catch (e) {
      // Key was given but the SDK could not start: say so, never fall
      // back to mock values dressed as measurements.
      send({ type: 'mode', mode: 'sdk-error' });
      send({ type: 'sdk-error', code: e.code || null, message: String(e.message || e), retryable: !!e.retryable });
      sdk = null;
    }
  }

  if (API_KEY) {
    startLive(API_KEY);
  } else {
    // Wait briefly for the page's auth message ({type:'auth', apiKey}).
    // Binary frames first, an empty key, or silence all mean labelled mock.
    authTimer = setTimeout(startMock, 3000);
  }

  const parse = makeParser((op, msg) => {
    if (op === 1) { // text: auth only
      let m = null;
      try { m = JSON.parse(msg.toString('utf8')); } catch (e) { return; }
      if (m && m.type === 'auth' && !sessionStarted) {
        if (authTimer) { clearTimeout(authTimer); authTimer = null; }
        const k = typeof m.apiKey === 'string' ? m.apiKey.trim() : '';
        m.apiKey = null;
        if (k) startLive(k); else startMock();
      }
      return;
    }
    if (op !== 2) return; // binary frames only
    if (!sessionStarted) { // frames before auth: no key is coming
      if (authTimer) { clearTimeout(authTimer); authTimer = null; }
      startMock();
    }
    frames++;
    if (sdk && msg.length === FRAME_BYTES) {
      const tsUs = Math.round((Date.now() - startedAt) * 1000) + frames; // monotonic
      try { sdk.sendFrame(msg, W, H, W * 3, PF, tsUs); } catch (e) { /* frame rejected: drop, session continues */ }
    }
    if (frames % 150 === 0) {
      const fps = frames / ((Date.now() - startedAt) / 1000);
      send({ type: 'stats', frames, fps: Math.round(fps * 10) / 10 });
    }
  }, () => cleanup());
  socket.on('data', parse);
  socket.on('close', cleanup);
  socket.on('error', cleanup);
  function cleanup() {
    if (closed) return; closed = true;
    if (authTimer) clearTimeout(authTimer);
    if (mockTimer) clearInterval(mockTimer);
    if (sdk) { const s = sdk; sdk = null; Promise.resolve(s.destroy()).catch(() => {}); }
    try { socket.destroy(); } catch (e) {}
  }
});

server.listen(PORT, () => {
  console.log('Touch, Breathe, Bloom on http://localhost:' + PORT +
    ' mode=' + (API_KEY ? 'live (SDK)' : 'mock-no-key (set PHYSIOLOGY_API_KEY for live signals)'));
});
