# DIAGNOSTIC LOGGING INSTRUCTIONS

## Optional: Enhanced Logging for Diagnosis

If the basic test doesn't reveal the issue, you can add these temporary diagnostic logs:

---

## 🔍 CLIENT-SIDE DIAGNOSTICS (Browser Console)

### Option 1: WebRTC Stats Monitoring

Open Browser B console and paste:

```javascript
// Monitor WebRTC connection health
if (window.peersRef?.current) {
  const peer = Array.from(window.peersRef.current.values())[0];
  if (peer) {
    setInterval(() => {
      peer.getStats().then(stats => {
        stats.forEach(report => {
          if (report.type === 'inbound-rtp' && report.mediaType === 'video') {
            console.log('📊 VIDEO RTP:', {
              frames: report.framesReceived,
              dropped: report.framesDropped,
              decoded: report.framesDecoded,
              packetsLost: report.packetsLost,
              jitter: report.jitter
            });
          }
        });
      });
      console.log('🔌 ICE:', peer.iceConnectionState, '| Connection:', peer.connectionState);
    }, 5000);
  }
}
```

### Option 2: React Render Tracking

Add to Browser B console:

```javascript
// Track re-renders
let renderCount = 0;
const originalLog = console.log;
console.log = (...args) => {
  if (args[0]?.includes?.('render') || args[0]?.includes?.('Rendering')) {
    renderCount++;
    originalLog('🔄 RENDER #' + renderCount, ...args);
  } else {
    originalLog(...args);
  }
};
```

### Option 3: Socket Event Frequency

Add to both browsers:

```javascript
// Track Socket.IO event frequency
let eventCounts = {};
const originalEmit = io.emit;
const originalOn = io.on;

setInterval(() => {
  console.log('📡 Socket Events/sec:', eventCounts);
  eventCounts = {};
}, 1000);

// Track emitted events
io.emit = function(event, ...args) {
  eventCounts[event] = (eventCounts[event] || 0) + 1;
  return originalEmit.apply(this, [event, ...args]);
};
```

---

## 📊 SERVER-SIDE DIAGNOSTICS

The server is already logging:
- ✅ `🎤 Audio chunk` - When audio received
- ✅ `📝 STT [XXXms]` - Transcription timing
- ✅ `✅ Translation [XXXms]` - Translation timing
- ✅ `🔊 TTS request` - TTS start
- ✅ `✅ Sarvam TTS [XXXms]` - TTS timing
- ✅ `⚠️ Backpressure: Dropping audio chunk` - Queue full
- ✅ `⏱️ Total audio processing: XXXms` - End-to-end timing

---

## 🎬 BASIC TEST PROCEDURE (NO EXTRA CODE NEEDED)

### **Step 1: Start Services**

Terminal 1 (Server):
```bash
cd server
npm start
# Watch for logs during test
```

Terminal 2 (Client):
```bash
cd client
npm start
# Opens http://localhost:3000
```

---

### **Step 2: TEST 1 - Baseline (Translation OFF)**

**Browser A (Chrome):**
1. Go to http://localhost:3000
2. Create room: "test-123"
3. Passcode: "1234"
4. Join room as "Speaker"
5. Enable camera + microphone
6. **DO NOT enable translation**

**Browser B (Chrome Incognito/Firefox):**
1. Go to http://localhost:3000
2. Join room: "test-123"
3. Passcode: "1234"
4. Join as "Listener"
5. Enable camera + microphone
6. **DO NOT enable translation**

**Test:**
- Speak continuously for 30 seconds
- Observe both videos
- Note: Smooth / Stutter / Freeze

**Expected:** Both videos should be perfectly smooth (baseline)

---

### **Step 3: TEST 2 - Translation ON**

**Browser A:**
1. Select source language: "Tamil"
2. Click "Enable Translation" button
3. Speak Tamil continuously for 60 seconds

**Browser B:**
1. Select target language: "English"
2. Should receive translations automatically

**Observe:**
- Video quality in Browser B
- When freezing starts (if any)
- Translation delay
- TTS playback delay
- Server console logs
- Browser console (F12) for errors

---

### **Step 4: TEST 3 - Post-Speech Behavior**

**After stopping speech:**
- Wait 10 seconds
- Check if old TTS continues playing
- Check if video returns to smooth

---

## 📋 REPORTING FORMAT

Copy this template and fill in:

```
═══════════════════════════════════════════════════════
TEST 1 — Translation OFF (Baseline)
═══════════════════════════════════════════════════════
Duration: 30 seconds

Browser A (Speaker):
  Video: Smooth / Stutter / Freeze
  Audio: Working / Issues

Browser B (Listener):
  Video: Smooth / Stutter / Freeze
  Audio: Working / Issues

Console Errors:
  Browser A: [None / paste errors]
  Browser B: [None / paste errors]

═══════════════════════════════════════════════════════
TEST 2 — Translation ON (Tamil → English)
═══════════════════════════════════════════════════════
Duration: 60 seconds
Speaker: Continuous Tamil speech

Video Behavior:
  Freezing started at: __ seconds (or N/A if smooth)
  Affected browser: A / B / Both / Neither
  Type: Smooth / Stutter / Freeze / Jump / Reconnect

Audio Behavior:
  WebRTC audio (Browser B hears A): Working / Delayed / Broken
  TTS audio (English translation): Working / Delayed / Never played

Translation Timing:
  Text appeared after: __ seconds
  TTS played after: __ seconds (from when you spoke)
  Old TTS after stopping: Yes/No, __ seconds

Server Console (last 30 lines):
```
[Paste server logs showing STT/Translation/TTS/Backpressure]
```

Browser A Console (errors/warnings only):
```
[Paste any red errors or yellow warnings]
```

Browser B Console (errors/warnings only):
```
[Paste any red errors or yellow warnings]
```

═══════════════════════════════════════════════════════
TEST 3 — Post-Speech Behavior
═══════════════════════════════════════════════════════
After stopping speech:

Old TTS continued playing: Yes / No
For approximately: __ seconds

Video returned to smooth: Yes / No / N/A
Time to stabilize: __ seconds

═══════════════════════════════════════════════════════
ADDITIONAL OBSERVATIONS
═══════════════════════════════════════════════════════
- CPU usage (Task Manager): Normal / High / Very High
- Network quality: Good / Moderate / Poor
- Any disconnections: Yes / No
- ICE connection state shown in console: [if visible]
- Other notes: [anything unusual]
```

---

## 🎯 WHAT I'LL ANALYZE

Based on your report, I will determine:

**A. If WebRTC issue:**
- Look for ICE connection state changes
- Check for packet loss in stats
- Check for reconnection attempts

**B. If React rendering issue:**
- Look for excessive re-renders during audio processing
- Check if setState is called on every audio chunk
- Check if video srcObject is being reassigned

**C. If Audio overload:**
- Check for backpressure warnings
- Check STT/Translation/TTS timing
- Check if server is dropping chunks

**D. If Socket.IO issue:**
- Check event frequency
- Check for message queue buildup
- Check for connection drops

**E. If Queue issue:**
- Check TTS queue size
- Check if old translations play late
- Check timing logs

---

## ✅ YOU'RE ALL SET

**No code changes needed yet.**

Just run the tests and report the results using the template above.

I'll provide exact diagnosis with:
- Root cause
- Evidence from logs
- Specific file/function/line
- Minimal fix proposal

**Good luck with testing!** 🧪
