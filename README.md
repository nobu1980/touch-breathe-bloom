# Touch, Breathe, Bloom

A night sea that blooms with your breathing and pulse — and with your touch.
Built for the Presage SmartSpectra SDK Challenge Round 2
(Best Game or Interactive Experience).

No numbers are shown. Breathing opens the buds and moves the sea swell;
pulse lights the hearts of the flowers; touch still works the whole time.
When the signal is lost, the sea fades to a calm auto-rhythm instead of
freezing or pretending.

## Run it

```bash
npm install            # pulls @smartspectra/node-sdk 3.5.0 (~380MB, all platforms)
PHYSIOLOGY_API_KEY=your_key npm start
# open http://localhost:8787  (camera needs localhost or HTTPS)
```

Get a free key at https://physiology.presagetech.com/auth/register .
The key is read from the environment only — never commit it.

Without a key the server runs in **labelled mock mode**: the page and the
server log say so, and a simulated rhythm drives the flowers so you can
still feel the piece. Mock values are never presented as measurements.

## How it works

```
Browser camera (getUserMedia, 640x480 @ ~30fps)
  -> WebSocket, raw RGB frames (temporary, never stored)
  -> Node server: SmartSpectra SDK useCustomInput() + sendFrame()
     requestedMetrics = breathingMetrics + cardioMetrics
     enableTelemetry: false
  -> signal values only (breathing rate, pulse rate, stability)
  -> Browser Canvas: internal oscillators eased toward the rates,
     so coarse/delayed updates soften instead of jumping
```

- Frames and signal values are never logged or persisted. No database.
- The camera starts only after "Start with camera"; "Try without camera"
  is always available; "End & turn off camera" stops tracks, socket, and
  the SDK session.
- The SDK itself talks to Presage for API-key auth and model delivery.
  Telemetry is disabled in code. Per Presage's disclosure, telemetry would
  not include raw frames or measured vitals anyway.
- This is interactive art, not a medical device: no diagnosis, no health
  assessment, no judgement of your state.

## Test

```bash
npm start & npm test   # sends 300 synthetic frames, counts signals back
```

## License

Own code: MIT. The SmartSpectra SDK is proprietary (Presage terms);
it is fetched via npm and not redistributed here.
