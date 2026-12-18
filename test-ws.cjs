'use strict';
/* Smoke test: connect, send 300 synthetic RGB frames at ~30fps,
   count signal/stats messages back. No camera, no key needed (mock mode). */
const PORT = process.env.PORT || 8787;
const frame = new Uint8Array(640 * 480 * 3).fill(90);
const ws = new WebSocket('ws://localhost:' + PORT + '/signal');
let signals = 0, stats = null, mode = null, sent = 0;
const t0 = Date.now();
ws.onopen = () => {
  const iv = setInterval(() => {
    ws.send(frame.buffer.slice(0));
    if (++sent >= 300) {
      clearInterval(iv);
      setTimeout(() => {
        const secs = (Date.now() - t0) / 1000;
        console.log(JSON.stringify({ mode, sent, signals, stats, sendFps: Math.round(sent / secs * 10) / 10 }));
        ws.close(); process.exit(signals > 0 && stats ? 0 : 1);
      }, 500);
    }
  }, 33);
};
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.type === 'mode') mode = m.mode;
  if (m.type === 'signal') signals++;
  if (m.type === 'stats') stats = m;
};
ws.onerror = (e) => { console.error('ws error', e.message || e); process.exit(1); };
setTimeout(() => { console.error('timeout'); process.exit(1); }, 30000);
