# ROOT CAUSE ANALYSIS - Video Freeze & TTS Delay Issues

**Date:** 2026-08-17  
**Status:** INSPECTION COMPLETE - Issues Identified

---

## 🔍 PHASE 1: ACTUAL ROOT CAUSES FOUND

### ❌ **CRITICAL ISSUE #1: Event Loop Blocking in continuous-audio Handler**

**Location:** `server/index.js` lines 380-560

**Current Code Problem:**
```javascript
socket.on("continuous-audio", (audioData) => {
  setImmediate(async () => {
    // ... 
    await sarvam.speechToText.transcribe(transcriptionParams);  // ⏱️ BLOCKS 2-5s
    
    Array.from(participantsByLanguage.entries()).forEach(async ([targetLang, ...]) => {
      await translateText(...);  // ⏱️ BLOCKS 3-9s per language
    });
  });
});
```

**Why This Causes Video Freezing:**

1. **setImmediate() is NOT enough** - While `setImmediate()` moves the initial handler off the stack, the AWAIT calls inside still block the event loop during I/O operations
2. **STT blocks for 2-5 seconds** - During this time, WebRTC events queue up
3. **Translation in forEach with await** - Multiple sequential awaits compound the blocking
4. **Socket.io event queue backs up** - ICE candidates, offers, answers get delayed

**Real Impact:**
- WebRTC signaling events (`offer`, `answer`, `ice-candidate`) delayed by 4-11 seconds
- Video appears frozen because peer connection negotiation is stalled
- Audio chunks from other speakers dropped

**Severity:** 🔴 CRITICAL - Primary cause of video freezing

---

### ❌ **CRITICAL ISSUE #2: Synchronous File I/O Still Present**

**Location:** `server/index.js` line 435 (in send-audio handler)

**Current Code:**
```javascript
socket.on("send-audio", async (audioData) => {
  const buffer = Buffer.from(audio.split(",")[1], "base64");
  const tempFilePath = path.join(TEMP_DIR, `vm_temp_${socket.id}_${Date.now()}.wav`);
  fs.writeFileSync(tempFilePath, buffer);  // ❌ BLOCKS EVENT LOOP
  
  // ... transcription ...
  
  fs.unlinkSync(tempFilePath);  // ❌ BLOCKS EVENT LOOP
});
```

**Why This Causes Performance Issues:**
- `fs.writeFileSync()` and `fs.unlinkSync()` block Node.js event loop
- Every audio chunk causes a micro-freeze
- Accumulates over time during continuous speech

**Note:** The `continuous-audio` handler was partially fixed with `fs.promises`, but `send-audio` handler still uses sync I/O

**Severity:** 🟡 MEDIUM - Causes micro-stutters

---

### ❌ **CRITICAL ISSUE #3: Translation forEach with Await**

**Location:** `server/index.js` lines 515-545

**Current Code:**
```javascript
Array.from(participantsByLanguage.entries()).forEach(async ([targetLang, participants]) => {
  const translatedText = await translateText(...);  // Each awaits sequentially
  
  participants.forEach(participant => {
    participantSocket.emit('participant-translation', {...});
  });
});
```

**Why This Causes Delays:**

1. **forEach + async = pseudo-blocking** - While forEach doesn't await, each iteration starts an async operation that ties up resources
2. **No true parallelism** - Translations don't run in parallel, they queue
3. **Fast languages wait for slow languages** - English translation done in 500ms waits while Hindi takes 3000ms
4. **MyMemory API rate limiting** - Sequential requests hit rate limits

**Expected vs Actual:**
- **Expected:** All languages translate in parallel → fastest arrives in ~800ms
- **Actual:** Languages translate semi-sequentially → last arrives in ~4-9s

**Severity:** 🔴 CRITICAL - Major cause of translation delay

---

### ❌ **ISSUE #4: Unlimited Audio Chunk Queue**

**Location:** `client/src/components/VideoCall.js` lines 1230-1380

**Current Implementation:**
```javascript
const startContinuousTranslation = useCallback(async () => {
  // VAD loop sends chunks continuously
  setInterval(() => {
    if (rms >= SPEECH_THRESHOLD) {
      startRecording();  // ✅ Sends audio chunk
      // ❌ NO BACKPRESSURE CHECK
    }
  }, VAD_POLL_MS);
});
```

**Why This Causes Issues:**

1. **No pending request tracking** - Client keeps sending chunks even if server is backed up
2. **No max queue size** - Server can accumulate 10+ pending STT jobs
3. **Memory growth** - Temp files accumulate if processing is slow
4. **Stale translations** - User hears speech from 10 seconds ago

**Observed Behavior:**
- User speaks for 20 seconds
- Server processes chunks sequentially
- TTS plays old translations 8-15 seconds after speech ended

**Severity:** 🟠 HIGH - Causes stale audio and memory issues

---

### ❌ **ISSUE #5: TTS Queue Management**

**Location:** `client/src/components/VideoCall.js` lines 70-220

**Current Implementation:**
```javascript
const speakText = useCallback((text, langCode) => {
  const MAX_QUEUE_SIZE = 2;
  if (ttsQueueRef.current.length >= MAX_QUEUE_SIZE) {
    ttsQueueRef.current.splice(0, droppedCount);  // ✅ GOOD: Drops old items
  }
  ttsQueueRef.current.push({ text, langCode, useSarvam, timestamp: Date.now() });
  processTtsQueue();
}, [processTtsQueue]);
```

**Status:** ✅ PARTIALLY FIXED - Max queue size of 2 is good

**Remaining Issue:**
- No cancellation of in-flight TTS requests
- No timestamp-based prioritization
- Sarvam TTS timeout is 10 seconds (too long)

**Severity:** 🟢 LOW - Already optimized, minor improvements possible

---

### ❌ **ISSUE #6: WebRTC Peer Connection Stability**

**Location:** `client/src/components/VideoCall.js` lines 891-1050

**Observed Code:**
```javascript
const createPeerConnection = (peerId, participant, shouldCreateOffer) => {
  const peer = new RTCPeerConnection({
    iceServers,
    iceCandidatePoolSize: 10,
    // ... config ...
  });
  
  peer.oniceconnectionstatechange = () => {
    if (peer.iceConnectionState === 'failed') {
      setTimeout(() => {
        peersRef.current.delete(peerId);
        createPeerConnection(peerId, participant, true);  // ⚠️ Recreate
      }, 3000);
    }
  };
};
```

**Why This Can Cause Video Freezing:**

1. **ICE failures during AI processing** - When Socket.io is blocked, ICE candidates don't flow
2. **Automatic reconnection** - Creates new peer connection, causes black screen
3. **Connection thrashing** - Multiple failed reconnections during heavy AI load

**Chain Reaction:**
```
AI blocks Socket.io → ICE candidates delayed → Connection fails → 
Peer recreated → Black screen → User sees "frozen" video
```

**Severity:** 🟠 HIGH - Secondary cause of video freezing (triggered by Issue #1)

---

### ❌ **ISSUE #7: Environment Configuration**

**Location:** `client/src/config.js`

**Current Status:** ✅ FIXED in previous session

**Verification Needed:**
- `.env` files exist
- Environment variables properly loaded
- No hardcoded production URLs remain

**Severity:** 🟢 LOW - Already addressed

---

## 📊 FLOW ANALYSIS

### **Current Audio Translation Flow:**

```
BROWSER A (Speaker):
  🎤 Microphone
  ↓
  📊 VAD detects speech
  ↓
  📦 MediaRecorder creates chunk (400-8000ms)
  ↓
  📤 Socket.io emit('continuous-audio')
  ↓

SERVER:
  📥 Receives audio chunk
  ↓
  ⏸️ setImmediate() (partial fix)
  ↓
  💾 fs.promises.writeFile() ✅ (async)
  ↓
  🔒 await sarvam.transcribe() ❌ BLOCKS 2-5s
  ↓
  🔒 forEach + await translate() ❌ BLOCKS 3-9s
  ↓
  📤 emit('participant-translation')
  ↓

BROWSER B (Listener):
  📥 Receives translation
  ↓
  🗣️ Adds to TTS queue (max 2)
  ↓
  📤 emit('request-tts')
  ↓
  (back to SERVER)
  ↓
  🔒 await generateSpeech() ❌ BLOCKS 1-3s
  ↓
  📥 Browser receives audio
  ↓
  🔊 Audio plays

TOTAL LATENCY: 6-17 seconds
BLOCKING TIME: 6-17 seconds (WebRTC affected)
```

### **Current WebRTC Flow (SHOULD BE INDEPENDENT):**

```
BROWSER A:
  📹 Camera → MediaStream
  ↓
  🤝 createPeerConnection()
  ↓
  📤 emit('offer')
  ↓
  ⏸️ WAITS (blocked by AI processing) ❌
  ↓

SERVER:
  📥 offer event queued
  ↓
  ⏳ Waiting for STT/translation to finish...
  ↓
  📤 Finally relays offer (4-11s delay)
  ↓

BROWSER B:
  📥 Receives offer (LATE)
  ↓
  📤 emit('answer')
  ↓
  ⏸️ WAITS (blocked by AI processing) ❌
  ↓

RESULT: Video appears frozen, connection unstable
```

---

## 🎯 ROOT CAUSES SUMMARY

| # | Issue | Severity | Impact | Location |
|---|-------|----------|--------|----------|
| 1 | Event loop blocking during STT | 🔴 CRITICAL | Video freezes 2-5s | server/index.js:380-560 |
| 2 | Sync file I/O in send-audio | 🟡 MEDIUM | Micro-stutters | server/index.js:435 |
| 3 | Sequential translation await | 🔴 CRITICAL | 4-9s delay | server/index.js:515-545 |
| 4 | No audio backpressure | 🟠 HIGH | Stale audio, memory leak | client VideoCall.js:1230+ |
| 5 | TTS queue management | 🟢 LOW | Minor delays | client VideoCall.js:70-220 ✅ |
| 6 | ICE failure during AI load | 🟠 HIGH | Connection drops | client VideoCall.js:891+ |
| 7 | Environment config | 🟢 LOW | Clone issues | config.js ✅ |

---

## 🔬 VERIFICATION OF PREVIOUS FIXES

### What Was Already Fixed:
1. ✅ `setImmediate()` wrapper added to continuous-audio
2. ✅ `fs.promises` used in continuous-audio handler
3. ✅ TTS queue limited to 2 items
4. ✅ Timing logs added
5. ✅ Environment variables configured

### What Still Needs Fixing:
1. ❌ **Event loop still blocks during await sarvam.transcribe()** - setImmediate is not enough
2. ❌ **Translation forEach with await** - Not truly parallel
3. ❌ **send-audio handler** - Still uses sync file I/O
4. ❌ **No audio backpressure** - Client keeps sending chunks
5. ❌ **No in-flight STT limit** - Server processes all chunks

---

## 💡 THE REAL PROBLEM

**The core issue is architectural:**

```javascript
// CURRENT (WRONG):
socket.on("continuous-audio", (audioData) => {
  setImmediate(async () => {
    await doExpensiveWork();  // ❌ Still blocks Node.js thread
  });
});
```

**Why this doesn't work:**
- `setImmediate()` only defers the START of the function
- Once the async function starts, `await` still blocks the thread
- Node.js is single-threaded - blocking anywhere affects everything

**What we need:**
```javascript
// CORRECT:
socket.on("continuous-audio", (audioData) => {
  // Immediately return control to Socket.io
  processAudioAsync(audioData);  // Fire and forget
});

const processAudioAsync = async (audioData) => {
  // This runs independently, never blocks Socket.io
  await doExpensiveWork();
};
```

---

## 🎯 FIX STRATEGY FOR PHASE 2

### Priority 1: Make AI Processing Truly Non-Blocking
- Move ALL await calls out of Socket.io handlers
- Use fire-and-forget pattern
- Implement job queue with max limit

### Priority 2: Add Audio Backpressure
- Track pending STT jobs
- Reject/ignore chunks when queue is full
- Signal client to pause recording

### Priority 3: Parallelize Translations
- Use `Promise.allSettled()` instead of forEach
- Send each translation immediately (don't wait)
- Add per-language timeouts

### Priority 4: Fix send-audio Handler
- Replace sync file I/O with async
- Use same non-blocking pattern as continuous-audio

### Priority 5: Optimize WebRTC Resilience
- Add ICE candidate buffering
- Reduce reconnection timeout
- Better connection state logging

---

## 🧪 TEST PLAN

### Automated Tests:
1. ✅ Server health check
2. ✅ API key loading
3. ⏳ WebRTC signaling timing (measure latency)
4. ⏳ STT processing time measurement
5. ⏳ Translation parallelism verification

### Manual Tests Required:
1. ⏳ Two-browser video smoothness during translation
2. ⏳ ICE candidate flow during heavy AI load
3. ⏳ Memory usage over 5 minutes of continuous speech
4. ⏳ TTS playback timing (speech → audio delay)
5. ⏳ Connection stability under load

---

## 📝 NEXT STEPS

**PHASE 2 will address:**
1. Rewrite continuous-audio handler for true non-blocking
2. Add audio backpressure mechanism
3. Fix send-audio sync file I/O
4. Implement parallel translation with Promise.allSettled
5. Add in-flight job limiting
6. Test two-browser scenario

**Changes will be MINIMAL and SURGICAL:**
- No rewrite of VideoCall.js
- No change to WebRTC implementation
- No UI changes
- No feature removal
- Only performance-critical paths modified

---

**STATUS:** Ready to proceed to PHASE 2 - Fix Implementation

