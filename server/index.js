import express from "express";
import http from "http";
import { Server } from "socket.io";
import cors from "cors";
import dotenv from "dotenv";
import { SarvamAIClient } from "sarvamai";
import fs from "fs";
import os from "os";
import path from "path";
import { translateText, getLanguageName } from "./services/translationService.js";
import { isSarvamTTSSupported, generateSpeech } from "./services/ttsService.js";

dotenv.config();

const app = express();

// Always allow both local dev and Render/ngrok production origins
// Use CLIENT_ORIGIN env var for production deployment, fallback to hardcoded list
const ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3001',
  'https://video-meet-client.onrender.com',
  'https://video-meet-aj54.onrender.com',
  'https://lgt-2.onrender.com',
  'https://video-call-pro.onrender.com',
  'https://video-call-pro-1.onrender.com',
  'https://client-transcription.onrender.com' // NEW: Current production frontend
];

// Add CLIENT_ORIGIN from environment if provided
if (process.env.CLIENT_ORIGIN) {
  ALLOWED_ORIGINS.push(process.env.CLIENT_ORIGIN);
  console.log(`✅ CLIENT_ORIGIN added to CORS: ${process.env.CLIENT_ORIGIN}`);
}

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (mobile apps, curl, Postman)
    if (!origin) return callback(null, true);
    // Allow any ngrok tunnel (for frontend dev/demo via ngrok)
    if (origin.includes('ngrok-free.dev') || origin.includes('ngrok-free.app') || origin.includes('ngrok.io')) {
      return callback(null, true);
    }
    if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
    callback(new Error(`CORS blocked: ${origin}`));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE"],
  allowedHeaders: ["Content-Type", "Authorization"]
};

app.use(cors(corsOptions));
app.use(express.json({ limit: '50mb' }));

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (origin.includes('ngrok-free.dev') || origin.includes('ngrok-free.app') || origin.includes('ngrok.io')) {
        return callback(null, true);
      }
      if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      callback(new Error(`CORS blocked: ${origin}`));
    },
    methods: ["GET", "POST"],
    credentials: true
  },
  // Increase limits for audio data
  maxHttpBufferSize: 10 * 1024 * 1024 // 10MB
});

// Initialize Sarvam AI
let sarvam = null;
if (!process.env.SARVAM_API_KEY) {
  console.error('❌ SARVAM_API_KEY is not set! STT and TTS will not work.');
} else {
  console.log('✅ SARVAM_API_KEY loaded');
  sarvam = new SarvamAIClient({ apiKey: process.env.SARVAM_API_KEY });
}

// Optional MyMemory email for higher rate limit
const MYMEMORY_EMAIL = process.env.MYMEMORY_EMAIL || null;
if (MYMEMORY_EMAIL) {
  console.log('✅ MyMemory email configured for higher rate limit');
}

// Use OS temp directory for audio files (works on Render and locally)
const TEMP_DIR = os.tmpdir();

// Clean up any leftover temp files from previous sessions
const cleanupTempFiles = () => {
  try {
    const files = fs.readdirSync(TEMP_DIR);
    const tempFiles = files.filter(f => f.startsWith('vm_temp_') && f.endsWith('.wav'));
    if (tempFiles.length > 0) {
      tempFiles.forEach(f => {
        try { fs.unlinkSync(path.join(TEMP_DIR, f)); } catch (e) {}
      });
      console.log(`🧹 Cleaned up ${tempFiles.length} leftover temp files`);
    }
  } catch (e) {}
};
cleanupTempFiles();

// ── Persistent room storage ──────────────────────────────────────────────────
// Rooms are saved to a JSON file so they survive server restarts (Render free
// tier spins down after inactivity and wipes in-memory state).
const ROOMS_FILE = path.join(TEMP_DIR, 'vm_rooms.json');

const loadRooms = () => {
  try {
    if (fs.existsSync(ROOMS_FILE)) {
      const data = JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf8'));
      const map = new Map();
      data.forEach(r => map.set(r.id, r));
      console.log(`📂 Loaded ${map.size} rooms from disk`);
      return map;
    }
  } catch (e) {
    console.error('⚠️ Could not load rooms from disk:', e.message);
  }
  return new Map();
};

const saveRooms = () => {
  try {
    const data = Array.from(rooms.values()).map(r => ({
      id: r.id,
      roomName: r.roomName || `${r.creatorName}'s Meeting`,
      passcode: r.passcode,
      creatorName: r.creatorName,
      creatorEmail: r.creatorEmail,
      meetingDate: r.meetingDate,
      meetingTime: r.meetingTime,
      meetingEndTime: r.meetingEndTime || null,
      isActive: r.isActive || false,
      adminId: r.adminId,
      participants: [],        // don't persist live socket state
      chatMessages: [],
      reactions: [],
      raisedHands: [],
      whiteboardStrokes: [],
      createdAt: r.createdAt
    }));
    fs.writeFileSync(ROOMS_FILE, JSON.stringify(data));
  } catch (e) {
    console.error('⚠️ Could not save rooms to disk:', e.message);
  }
};

// Store rooms and their participants
const rooms = loadRooms();

const isRoomUpcoming = (room) => {
  if (room.isActive) return true;
  const now = new Date();
  if (room.meetingDate && room.meetingEndTime) {
    try {
      const endDt = new Date(`${room.meetingDate}T${room.meetingEndTime}:00`);
      if (now > endDt) return false;
    } catch { /* keep if parse fails */ }
  } else if (room.meetingDate) {
    try {
      const endOfDay = new Date(`${room.meetingDate}T23:59:59`);
      if (now > endOfDay) return false;
    } catch { /* keep if parse fails */ }
  }
  return true;
};

const sortRoomsBySchedule = (roomList) => {
  return [...roomList].sort((a, b) => {
    const aTime = a.meetingDate && a.meetingTime
      ? new Date(`${a.meetingDate}T${a.meetingTime}:00`).getTime()
      : new Date(a.createdAt || 0).getTime();
    const bTime = b.meetingDate && b.meetingTime
      ? new Date(`${b.meetingDate}T${b.meetingTime}:00`).getTime()
      : new Date(b.createdAt || 0).getTime();
    return aTime - bTime;
  });
};

const cleanupExpiredRooms = () => {
  let removed = 0;
  for (const [id, room] of rooms.entries()) {
    if (!isRoomUpcoming(room)) {
      rooms.delete(id);
      removed++;
    }
  }
  if (removed > 0) {
    saveRooms();
    console.log(`🧹 Removed ${removed} expired room(s) from storage`);
  }
};

cleanupExpiredRooms();
const userSockets = new Map();
// Per-room active speaker lock: roomId → { socketId, lockedAt }
const activeSpeakers = new Map();
const SPEAKER_LOCK_TIMEOUT_MS = 12000; // auto-release if server hangs

// ── Audio Processing Backpressure ────────────────────────────────────────────
// Track pending STT jobs per socket to prevent queue buildup
const pendingSTTJobs = new Map(); // socketId → count
const MAX_PENDING_STT_PER_USER = 2; // Allow max 2 concurrent STT jobs per user

// Track chunk sequence numbers for debugging
const chunkSequence = new Map(); // socketId → sequence number

// Health check endpoint (keeps Render service alive)
app.get('/', (req, res) => {
  res.send('Backend is running ✅');
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    sarvamConfigured: !!process.env.SARVAM_API_KEY,
    translationProvider: 'MyMemory',
    rooms: rooms.size,
    uptime: process.uptime()
  });
});

// Room management endpoints
// Store auto-end timers per room
const roomEndTimers = new Map();

const scheduleRoomEnd = (roomId, meetingDate, meetingEndTime) => {
  if (!meetingDate || !meetingEndTime) return;
  try {
    const endDateTime = new Date(`${meetingDate}T${meetingEndTime}:00`);
    const now = new Date();
    const msUntilEnd = endDateTime - now;
    if (msUntilEnd <= 0) return; // already past
    console.log(`⏰ Room ${roomId} will auto-end in ${Math.round(msUntilEnd/60000)} minutes`);
    const timer = setTimeout(() => {
      const room = rooms.get(roomId);
      if (!room) return;
      console.log(`⏰ Auto-ending room ${roomId} at scheduled time`);
      io.to(roomId).emit('meeting-ended', {
        reason: 'Scheduled end time reached',
        message: 'The meeting has ended as scheduled by the host.'
      });
      room.participants.forEach(p => { userSockets.delete(p.id); });
      rooms.delete(roomId);
      roomEndTimers.delete(roomId);
      io.emit('room-deleted', { id: roomId });
    }, msUntilEnd);
    roomEndTimers.set(roomId, timer);
  } catch (e) {
    console.error('Error scheduling room end:', e);
  }
};

app.post('/api/rooms', (req, res) => {
  const { creatorName, creatorEmail, roomId, passcode, meetingDate, meetingTime, meetingEndTime, roomName } = req.body;
  
  console.log('📥 Room creation request:', { roomId, creatorName, creatorEmail });
  
  if (rooms.has(roomId)) {
    console.log(`❌ Room ${roomId} already exists`);
    return res.status(400).json({ error: 'Room ID already exists' });
  }
  
  const room = {
    id: roomId,
    roomName: roomName || `${creatorName}'s Meeting`,
    passcode,
    creatorName,
    creatorEmail,
    meetingDate,
    meetingTime,
    meetingEndTime: meetingEndTime || null,
    adminId: null,
    isActive: false,
    participants: [],
    chatMessages: [],
    reactions: [],
    raisedHands: [],
    createdAt: new Date().toISOString()
  };
  
  rooms.set(roomId, room);

  // Persist to disk so rooms survive server restarts
  saveRooms();

  // Broadcast to all connected home-page clients so Upcoming Meetings updates instantly
  io.emit('room-created', {
    id: room.id,
    roomName: room.roomName,
    creatorName: room.creatorName,
    meetingDate: room.meetingDate,
    meetingTime: room.meetingTime,
    meetingEndTime: room.meetingEndTime || null,
    isActive: false,
    participantCount: 0,
    createdAt: room.createdAt
  });

  // Schedule auto-end if end time provided
  if (meetingEndTime) {
    scheduleRoomEnd(roomId, meetingDate, meetingEndTime);
  }

  console.log(`✅ Room created: ${roomId} by ${creatorName}`);
  console.log(`📊 Total rooms in memory: ${rooms.size}`);
  res.json({ success: true, room });
});

app.get('/api/rooms', (req, res) => {
  console.log('📋 Listing upcoming rooms');
  cleanupExpiredRooms();
  const roomList = sortRoomsBySchedule(
    Array.from(rooms.values())
      .filter(isRoomUpcoming)
      .map(room => ({
        id: room.id,
        roomName: room.roomName || `${room.creatorName}'s Meeting`,
        creatorName: room.creatorName,
        meetingDate: room.meetingDate,
        meetingTime: room.meetingTime,
        meetingEndTime: room.meetingEndTime || null,
        isActive: room.isActive || false,
        participantCount: room.participants.length,
        createdAt: room.createdAt
      }))
  );
  console.log(`📊 Upcoming rooms: ${roomList.length}`);
  res.json(roomList);
});

app.post('/api/rooms/:roomId/verify', (req, res) => {
  const { roomId } = req.params;
  const { passcode } = req.body;
  
  console.log(`🔍 Room verification request for: ${roomId}`);
  console.log(`📊 Available rooms: ${Array.from(rooms.keys()).join(', ') || 'none'}`);
  
  const room = rooms.get(roomId);
  if (!room) {
    console.log(`❌ Room ${roomId} not found`);
    return res.status(404).json({ error: 'Room not found' });
  }
  
  if (room.passcode !== passcode) {
    console.log(`❌ Invalid passcode for room ${roomId}`);
    return res.status(401).json({ error: 'Invalid passcode' });
  }
  
  console.log(`✅ Room ${roomId} verified successfully`);
  res.json({ 
    success: true,
    room: {
      id: room.id,
      creatorName: room.creatorName,
      meetingDate: room.meetingDate,
      meetingTime: room.meetingTime,
      meetingEndTime: room.meetingEndTime
    }
  });
});

io.on("connection", socket => {
  console.log(`🔗 User connected: ${socket.id}`);

  // Audio transcription and translation
  socket.on("send-audio", async (audioData) => {
    try {
      if (!sarvam) {
        socket.emit("transcription-error", { 
          error: "STT service not configured",
          details: "SARVAM_API_KEY is not set" 
        });
        return;
      }

      console.log(`🎤 Received audio from ${socket.id}`);
      
      const { audio, targetLanguage = 'es' } = audioData;
      
      // Convert base64 audio to file
      const buffer = Buffer.from(audio.split(",")[1], "base64");
      const tempFilePath = path.join(TEMP_DIR, `vm_temp_${socket.id}_${Date.now()}.wav`);
      
      // ASYNC file write - don't block event loop
      await fs.promises.writeFile(tempFilePath, buffer);
      console.log(`✅ Audio file created: ${tempFilePath} (${buffer.length} bytes)`);

      // Transcribe audio using Sarvam Saaras v3
      console.log(`🎙️ Sending to Sarvam Saaras v3...`);
      let text;
      let detectedLanguage = 'ta'; // Default Tamil
      try {
        const transcription = await sarvam.speechToText.transcribe({
          file: fs.createReadStream(tempFilePath),
          model: "saaras:v3",
          language_code: "ta-IN", // Tamil
          mode: "transcribe"
        });

        text = transcription.transcript;
        console.log(`📝 Transcribed: ${text}`);
      } catch (transcriptionError) {
        console.error(`❌ Transcription failed:`, transcriptionError.message);
        await fs.promises.unlink(tempFilePath).catch(() => {});
        socket.emit("transcription-error", { 
          error: "Failed to transcribe audio",
          details: transcriptionError.message 
        });
        return;
      }

      // Get language name for better translation
      const targetLangName = getLanguageName(targetLanguage);

      // Translate text to target language using MyMemory
      console.log(`🔄 Translating to ${targetLangName}...`);
      const translatedText = await translateText(text, detectedLanguage, targetLanguage, MYMEMORY_EMAIL);
      console.log(`🌐 Translated to ${targetLangName}: ${translatedText}`);

      // Send original + translated text back
      socket.emit("transcription-result", {
        original: text,
        translated: translatedText,
        targetLanguage,
        targetLanguageName: targetLangName
      });

      // Delete temp file ASYNC
      await fs.promises.unlink(tempFilePath).catch(() => {});
      console.log(`✅ Audio processing complete for ${socket.id}`);

    } catch (err) {
      console.error("❌ Error processing audio:", err);
      socket.emit("transcription-error", { 
        error: "Failed to process audio",
        details: err.message 
      });
    }
  });

  // Continuous audio translation - broadcasts to all participants
  // OPTIMIZED: Non-blocking, with backpressure to prevent queue buildup
  socket.on("continuous-audio", (audioData) => {
    // Increment and track chunk sequence for this socket
    const currentSeq = (chunkSequence.get(socket.id) || 0) + 1;
    chunkSequence.set(socket.id, currentSeq);
    
    console.log(`[SERVER] 📥 Received continuous-audio chunk #${currentSeq} from ${socket.id}`);
    
    // Check backpressure BEFORE processing
    const pendingCount = pendingSTTJobs.get(socket.id) || 0;
    
    if (pendingCount >= MAX_PENDING_STT_PER_USER) {
      // Drop this chunk - server is overloaded for this user
      console.log(`[SERVER] ⚠️ Backpressure: Dropping chunk #${currentSeq} from ${socket.id} (${pendingCount} pending)`);
      return;
    }
    
    // Increment pending counter
    pendingSTTJobs.set(socket.id, pendingCount + 1);
    console.log(`[SERVER] ✅ Accepted chunk #${currentSeq} (pending: ${pendingCount + 1}/${MAX_PENDING_STT_PER_USER})`);
    
    // Process audio asynchronously - don't block Socket.io event loop
    // Fire-and-forget: handler returns immediately, processing continues in background
    (async () => {
      const processingStartTime = Date.now();
      
      try {
        if (!sarvam) {
          console.log(`❌ STT service not configured`);
          return;
        }

        const { audio, roomId, speakerName, speakerLanguage } = audioData;

        const room = rooms.get(roomId);
        if (!room) {
          console.log(`❌ Room ${roomId} not found`);
          return;
        }

        // ── Lightweight speaker tracking (not a blocking lock) ───────────────
        const now = Date.now();
        const current = activeSpeakers.get(roomId);

        // Track but don't block - allow concurrent processing
        activeSpeakers.set(roomId, { socketId: socket.id, speakerName, lockedAt: now });
        console.log(`[STT] 🎤 Chunk #${currentSeq} | Speaker: ${speakerName} | Room: ${roomId} | Base64 size: ${audio ? audio.length : 0} chars`);

        // Convert base64 audio to file
        if (!audio || !audio.includes(',')) {
          console.log(`[STT] ❌ Chunk #${currentSeq}: Invalid audio data format`);
          return;
        }

        const buffer = Buffer.from(audio.split(",")[1], "base64");

        // Reject suspiciously small buffers (pure silence / codec header only)
        if (buffer.length < 1000) {
          console.log(`[STT] ⚠️ Chunk #${currentSeq}: Buffer too small (${buffer.length}B), skipping`);
          return;
        }

        // ── CRITICAL: Determine correct file extension from MIME type ────────
        // Client sends audio/webm or audio/webm;codecs=opus
        // We must save with correct extension for Sarvam to recognize format
        let fileExtension = '.webm'; // Default for WebM
        let mimePrefix = 'audio/webm';
        
        // Check data URL prefix to determine actual format
        if (audio.startsWith('data:audio/webm')) {
          fileExtension = '.webm';
          mimePrefix = 'audio/webm';
        } else if (audio.startsWith('data:audio/ogg')) {
          fileExtension = '.ogg';
          mimePrefix = 'audio/ogg';
        } else if (audio.startsWith('data:audio/wav')) {
          fileExtension = '.wav';
          mimePrefix = 'audio/wav';
        } else if (audio.startsWith('data:audio/mp4')) {
          fileExtension = '.mp4';
          mimePrefix = 'audio/mp4';
        }

        const tempFilePath = path.join(TEMP_DIR, `vm_temp_${socket.id}_${Date.now()}${fileExtension}`);
        
        console.log(`[STT] Chunk #${currentSeq}: Audio format detected: ${mimePrefix}, extension: ${fileExtension}, size: ${buffer.length}B`);
        
        // ── DIAGNOSTIC: Inspect actual file format ──────────────────────────
        // Log first 16 bytes to verify container format
        const headerHex = buffer.slice(0, Math.min(16, buffer.length))
          .toString('hex')
          .match(/.{2}/g)
          .join(' ');
        
        console.log(`[STT] Chunk #${currentSeq}: File header (first 16 bytes): ${headerHex}`);
        
        // Detect actual format from magic bytes
        let detectedFormat = 'unknown';
        if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
          detectedFormat = 'WebM/Matroska (EBML)';
        } else if (buffer[0] === 0x4f && buffer[1] === 0x67 && buffer[2] === 0x67 && buffer[3] === 0x53) {
          detectedFormat = 'OGG';
        } else if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46) {
          detectedFormat = 'WAV/RIFF';
        } else if (buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70) {
          detectedFormat = 'MP4/ftyp';
        }
        
        console.log(`[STT] Chunk #${currentSeq}: Detected format from magic bytes: ${detectedFormat}`);
        console.log(`[STT] Chunk #${currentSeq}: MIME from data URL: ${mimePrefix}, File extension: ${fileExtension}`);
        
        // Verify format consistency
        if (mimePrefix === 'audio/webm' && !detectedFormat.includes('WebM')) {
          console.warn(`[STT] ⚠️ Chunk #${currentSeq}: FORMAT MISMATCH - MIME says WebM but magic bytes say ${detectedFormat}`);
        }
        if (mimePrefix === 'audio/ogg' && !detectedFormat.includes('OGG')) {
          console.warn(`[STT] ⚠️ Chunk #${currentSeq}: FORMAT MISMATCH - MIME says OGG but magic bytes say ${detectedFormat}`);
        }
        if (mimePrefix === 'audio/wav' && !detectedFormat.includes('WAV')) {
          console.warn(`[STT] ⚠️ Chunk #${currentSeq}: FORMAT MISMATCH - MIME says WAV but magic bytes say ${detectedFormat}`);
        }
        
        // ASYNC file write - don't block event loop
        await fs.promises.writeFile(tempFilePath, buffer);

        // ── Audio Energy Validation (prevents STT on noise/silence) ─────────
        // Calculate RMS from raw audio buffer to detect low-energy audio
        // Note: Buffer format from client is WebM/Opus encoded, but we can estimate
        // energy from the raw bytes as a heuristic check
        try {
          // Simple energy check: count non-zero bytes and check variance
          let nonZeroBytes = 0;
          let sum = 0;
          const sampleSize = Math.min(buffer.length, 4000); // Check first 4KB
          
          for (let i = 0; i < sampleSize; i++) {
            const byte = buffer[i];
            if (byte !== 0) nonZeroBytes++;
            sum += Math.abs(byte - 128); // Distance from silence (128 = DC offset)
          }
          
          const averageDeviation = sum / sampleSize;
          const nonZeroRatio = nonZeroBytes / sampleSize;
          
          // Conservative thresholds: very low energy = skip STT
          const MIN_AVERAGE_DEVIATION = 5;  // Below this = likely silence/noise
          const MIN_NON_ZERO_RATIO = 0.3;   // Below this = too much silence
          
          if (averageDeviation < MIN_AVERAGE_DEVIATION || nonZeroRatio < MIN_NON_ZERO_RATIO) {
            console.log(`[STT] Chunk #${currentSeq}: Skipping low-energy audio (deviation: ${averageDeviation.toFixed(2)}, non-zero: ${(nonZeroRatio * 100).toFixed(1)}%)`);
            await fs.promises.unlink(tempFilePath).catch(() => {});
            return;
          }
          
          console.log(`[STT] Chunk #${currentSeq}: Audio energy acceptable (deviation: ${averageDeviation.toFixed(2)}, non-zero: ${(nonZeroRatio * 100).toFixed(1)}%)`);
        } catch (energyCheckError) {
          // If energy check fails, proceed anyway (don't block legitimate speech)
          console.warn(`⚠️ Audio energy check failed: ${energyCheckError.message}, proceeding to STT`);
        }

        console.log(`[STT] Chunk #${currentSeq}: Sending to Sarvam Saaras v3 (${buffer.length} bytes, format: ${mimePrefix})`);

        // Transcribe using Sarvam Saaras v3
        let text;
        let sttDuration = 0; // Track STT timing
        let detectedLanguage = speakerLanguage || 'ta'; // Use hint or default Tamil
        const sttStartTime = Date.now();
        
        try {
          const transcriptionParams = {
            file: fs.createReadStream(tempFilePath),
            model: "saaras:v3",
            mode: "transcribe"
          };
          
          // If the speaker's language is known, pass it as a hint to Saaras
          if (speakerLanguage) {
            // Map app language codes to Sarvam codes
            const sarvamLangMap = {
              'ta': 'ta-IN',
              'hi': 'hi-IN',
              'en': 'en-IN',
              'bn': 'bn-IN',
              'te': 'te-IN',
              'kn': 'kn-IN',
              'ml': 'ml-IN',
              'mr': 'mr-IN',
              'gu': 'gu-IN',
              'pa': 'pa-IN',
              'or': 'od-IN',   // Odia: app code 'or' → Sarvam 'od-IN'
              'od': 'od-IN',   // Legacy alias
              'ur': 'ur-IN',   // Urdu
              'as': 'as-IN'    // Assamese
            };
            const sarvamLang = sarvamLangMap[speakerLanguage] || 'ta-IN';
            transcriptionParams.language_code = sarvamLang;
            console.log(`🌐 Saaras language hint: ${sarvamLang}`);
          }
          
          const transcription = await sarvam.speechToText.transcribe(transcriptionParams);
          text = transcription.transcript?.trim();
          
          sttDuration = Date.now() - sttStartTime;
          console.log(`[STT] Chunk #${currentSeq}: Transcript received [${sttDuration}ms]: "${text}"`);

          if (!text || text.length < 2) {
            console.log(`[STT] Chunk #${currentSeq}: Empty/too-short transcription, skipping`);
            await fs.promises.unlink(tempFilePath).catch(() => {});
            return;
          }

          // Filter common silence artifacts
          const HALLUCINATIONS = [
            /^(thank you|thanks|you|bye|goodbye|\.+|,+|\s+)$/i,
            /^\[.*\]$/, // e.g. [Music], [Applause]
            /^(um+|uh+|hmm+|ah+)$/i
          ];
          if (HALLUCINATIONS.some(re => re.test(text))) {
            console.log(`[STT] Chunk #${currentSeq}: Hallucination filtered: "${text}"`);
            await fs.promises.unlink(tempFilePath).catch(() => {});
            return;
          }
        } catch (transcriptionError) {
          console.error(`[STT] Chunk #${currentSeq}: Transcription failed: ${transcriptionError.message}`);
          if (transcriptionError.statusCode) {
            console.error(`[STT] Chunk #${currentSeq}: Status code: ${transcriptionError.statusCode}`);
          }
          if (transcriptionError.body) {
            console.error(`[STT] Chunk #${currentSeq}: Error body:`, JSON.stringify(transcriptionError.body));
          }
          await fs.promises.unlink(tempFilePath).catch(() => {});
          return;
        }

        // Clean up temp file ASAP
        await fs.promises.unlink(tempFilePath).catch(() => {});

        // Group other participants by their preferred translation language
        const participantsByLanguage = new Map();
        room.participants
          .filter(p => p.id !== socket.id)
          .forEach(participant => {
            const lang = participant.translationLanguage || 'en';
            if (!participantsByLanguage.has(lang)) participantsByLanguage.set(lang, []);
            participantsByLanguage.get(lang).push(participant);
          });

        if (participantsByLanguage.size === 0) {
          console.log(`[TRANSLATION] Chunk #${currentSeq}: No other participants to translate for`);
          return;
        }

        console.log(`[TRANSLATION] Chunk #${currentSeq}: Translating to ${participantsByLanguage.size} language(s)`);

        // OPTIMIZED: Translate in parallel, send each immediately (don't wait for all)
        // This allows fast translations to reach users while slow ones are still processing
        Array.from(participantsByLanguage.entries()).forEach(async ([targetLang, participants]) => {
          const translationStartTime = Date.now();
          
          try {
            const targetLangName = getLanguageName(targetLang);
            console.log(`[TRANSLATION] Translating to ${targetLangName}...`);

            // Translate using MyMemory - each language independent
            const translatedText = await translateText(text, detectedLanguage, targetLang, MYMEMORY_EMAIL);
            
            const translationDuration = Date.now() - translationStartTime;
            
            if (!translatedText) {
              console.log(`[TRANSLATION] Translation to ${targetLangName} returned empty`);
              return;
            }

            console.log(`[TRANSLATION] Chunk #${currentSeq} → ${targetLangName}: "${translatedText}"`);

            // Send immediately to participants (don't wait)
            participants.forEach(participant => {
              const participantSocket = io.sockets.sockets.get(participant.id);
              if (participantSocket) {
                console.log(`[SOCKET] Emitting participant-translation to ${participant.name} (${participant.id})`);
                participantSocket.emit('participant-translation', {
                  original: text,
                  translated: translatedText,
                  targetLanguage: targetLang,
                  targetLanguageName: targetLangName,
                  speakerName,
                  timestamp: Date.now() // Add timestamp for client-side ordering
                });
              }
            });
          } catch (err) {
            console.error(`[TRANSLATION] Error for ${targetLang}: ${err.message}`);
          }
        });

        // Done - processing continues independently per language
        
        const totalProcessingTime = Date.now() - processingStartTime;
        console.log(`[STT] ⏱️ Chunk #${currentSeq} total processing: ${totalProcessingTime}ms (STT: ${sttDuration}ms)`);

      } catch (err) {
        console.error(`[STT] ❌ Chunk #${currentSeq} error:`, err.message);
      } finally {
        // Always decrement pending counter
        const current = pendingSTTJobs.get(socket.id) || 0;
        pendingSTTJobs.set(socket.id, Math.max(0, current - 1));
      }
    })();
  });

  // NEW: TTS endpoint for Sarvam Bulbul v3
  socket.on("request-tts", async ({ text, targetLanguage }) => {
    const ttsStartTime = Date.now();
    
    try {
      if (!sarvam) {
        socket.emit("tts-error", { error: "TTS service not configured" });
        return;
      }

      console.log(`[TTS] Request: "${text}" → ${targetLanguage}`);

      // Check if language is supported by Sarvam TTS
      if (isSarvamTTSSupported(targetLanguage)) {
        console.log(`[TTS] Using Sarvam Bulbul v3 for ${targetLanguage}`);
        
        // Add timeout for TTS - don't wait forever
        const TTS_TIMEOUT_MS = 5000; // 5 seconds max
        const timeoutPromise = new Promise((_, reject) => 
          setTimeout(() => reject(new Error('TTS timeout')), TTS_TIMEOUT_MS)
        );
        
        try {
          const audio = await Promise.race([
            generateSpeech(text, targetLanguage, process.env.SARVAM_API_KEY),
            timeoutPromise
          ]);
          
          const ttsDuration = Date.now() - ttsStartTime;
          
          // Convert audio buffer to base64
          const audioBase64 = `data:audio/wav;base64,${audio.toString('base64')}`;
          
          socket.emit("tts-result", {
            audio: audioBase64,
            provider: "sarvam",
            language: targetLanguage
          });
          
          console.log(`[TTS] Generated [${ttsDuration}ms] for ${targetLanguage}`);
        } catch (ttsError) {
          // Timeout or TTS failure - fallback to browser
          console.warn(`[TTS] Sarvam failed/timeout: ${ttsError.message}, falling back to browser`);
          socket.emit("tts-fallback", {
            text,
            language: targetLanguage,
            reason: ttsError.message
          });
        }
      } else {
        console.log(`[TTS] ${targetLanguage} not supported by Sarvam, using browser TTS`);
        socket.emit("tts-fallback", {
          text,
          language: targetLanguage,
          reason: "Language not supported by Sarvam TTS"
        });
      }

    } catch (err) {
      console.error("❌ TTS error:", err.message);
      socket.emit("tts-error", { error: err.message });
    }
  });

  socket.on('join-room', ({ roomId, passcode, participantName, participantEmail, isHost, translationLanguage }) => {
    console.log(`👤 ${participantName} (${socket.id}) attempting to join room ${roomId} as ${isHost ? 'ADMIN' : 'PARTICIPANT'} with translation: ${translationLanguage || 'none'}`);
    
    const room = rooms.get(roomId);
    
    if (!room) {
      console.log(`❌ Room ${roomId} not found`);
      socket.emit('error', 'Room not found');
      return;
    }
    
    if (room.passcode !== passcode) {
      console.log(`❌ Invalid passcode for room ${roomId}`);
      socket.emit('error', 'Invalid passcode');
      return;
    }
    
    // Check if user is already in room (prevent duplicates by socket ID)
    const existingParticipant = room.participants.find(p => p.id === socket.id);
    if (existingParticipant) {
      console.log(`⚠️ User ${socket.id} already in room ${roomId}, sending existing room state`);
      const existingParticipants = room.participants.filter(p => p.id !== socket.id);
      socket.emit('room-joined', {
        room: {
          id: room.id,
          creatorName: room.creatorName,
          adminId: room.adminId,
          participants: existingParticipants,
          chatMessages: room.chatMessages || [],
          raisedHands: room.raisedHands || [],
          whiteboardStrokes: room.whiteboardStrokes || []
        },
        isAdmin: existingParticipant.isAdmin
      });
      return;
    }

    // Check for reconnect by name — update socket ID instead of rejecting
    const reconnecting = room.participants.find(p => p.name === participantName && p.email === participantEmail && p.id !== socket.id);
    if (reconnecting) {
      console.log(`🔄 Participant ${participantName} reconnecting — updating socket ID from ${reconnecting.id} to ${socket.id}`);
      const oldId = reconnecting.id;
      reconnecting.id = socket.id;
      if (room.adminId === oldId) room.adminId = socket.id;
      userSockets.delete(oldId);
      userSockets.set(socket.id, { roomId, participant: reconnecting });
      socket.join(roomId);
      const existingParticipants = room.participants.filter(p => p.id !== socket.id);
      socket.emit('room-joined', {
        room: {
          id: room.id,
          creatorName: room.creatorName,
          adminId: room.adminId,
          participants: existingParticipants,
          chatMessages: room.chatMessages || [],
          raisedHands: room.raisedHands || [],
          whiteboardStrokes: room.whiteboardStrokes || []
        },
        isAdmin: reconnecting.isAdmin
      });
      socket.to(roomId).emit('user-joined', reconnecting);
      return;
    }
    
    // Set admin if this is the host joining
    if (isHost && !room.adminId) {
      room.adminId = socket.id;
      room.isActive = true;
      console.log(`👑 ${participantName} is now the admin of room ${roomId}`);
      // Broadcast to all home-page clients that this room is now active
      io.emit('room-active', { id: roomId, isActive: true, participantCount: room.participants.length + 1 });
    }
    
    // Add participant to room with translation language
    const participant = {
      id: socket.id,
      name: participantName,
      email: participantEmail,
      isAdmin: isHost || socket.id === room.adminId,
      isVideoEnabled: true,
      isAudioEnabled: true,
      isScreenSharing: false,
      hasRaisedHand: false,
      translationLanguage: translationLanguage || 'en', // Store user's preferred language
      joinedAt: new Date().toISOString()
    };
    
    room.participants.push(participant);
    userSockets.set(socket.id, { roomId, participant });
    
    socket.join(roomId);
    
    // Get ONLY existing participants (excluding the new one)
    const existingParticipants = room.participants.filter(p => p.id !== socket.id);
    
    console.log(`✅ ${participantName} joined room ${roomId}`);
    console.log(`📊 Room ${roomId} participants: ${room.participants.map(p => `${p.name}${p.isAdmin ? '(ADMIN)' : ''}`).join(', ')}`);
    console.log(`📊 Existing participants for new user: ${existingParticipants.map(p => p.name).join(', ')}`);
    console.log(`📊 Total room participants: ${room.participants.length}`);
    
    // Send room info with ONLY existing participants to the new user
    socket.emit('room-joined', {
      room: {
        id: room.id,
        creatorName: room.creatorName,
        adminId: room.adminId,
        participants: existingParticipants, // CRITICAL: Only existing participants
        chatMessages: room.chatMessages || [],
        raisedHands: room.raisedHands || [],
        whiteboardStrokes: room.whiteboardStrokes || []
      },
      isAdmin: participant.isAdmin
    });
    
    // Notify ONLY existing participants about new user
    socket.to(roomId).emit('user-joined', participant);
    
    // Broadcast updated participant count to all users in room
    const totalCount = room.participants.length;
    io.to(roomId).emit('participant-count-updated', { count: totalCount });
    
    console.log(`📊 Broadcasting participant count: ${totalCount} to room ${roomId}`);
  });

  // WebRTC signaling events
  socket.on('offer', ({ offer, targetId }) => {
    console.log(`📤 Relaying OFFER from ${socket.id} to ${targetId}`);
    socket.to(targetId).emit('offer', { offer, senderId: socket.id });
  });
  
  socket.on('answer', ({ answer, targetId }) => {
    console.log(`📥 Relaying ANSWER from ${socket.id} to ${targetId}`);
    socket.to(targetId).emit('answer', { answer, senderId: socket.id });
  });
  
  socket.on('ice-candidate', ({ candidate, targetId }) => {
    console.log(`🧊 Relaying ICE candidate from ${socket.id} to ${targetId}`);
    socket.to(targetId).emit('ice-candidate', { candidate, senderId: socket.id });
  });

  // Admin-only actions
  socket.on('admin-remove-participant', ({ participantId }) => {
    const userInfo = userSockets.get(socket.id);
    if (!userInfo) {
      console.log(`❌ No user info found for admin ${socket.id}`);
      return;
    }
    
    const { roomId } = userInfo;
    const room = rooms.get(roomId);
    
    if (!room || room.adminId !== socket.id) {
      console.log(`❌ Unauthorized remove attempt by ${socket.id}`);
      socket.emit('error', 'Only admin can remove participants');
      return;
    }
    
    const participantToRemove = room.participants.find(p => p.id === participantId);
    if (!participantToRemove) {
      console.log(`❌ Participant ${participantId} not found in room ${roomId}`);
      return;
    }
    
    console.log(`👑 Admin ${socket.id} removing participant ${participantId} (${participantToRemove.name})`);
    
    // First, remove from room data structures
    room.participants = room.participants.filter(p => p.id !== participantId);
    room.raisedHands = room.raisedHands.filter(h => h.participantId !== participantId);
    userSockets.delete(participantId);
    
    // Force disconnect the participant with immediate cleanup
    const participantSocket = io.sockets.sockets.get(participantId);
    if (participantSocket) {
      // Send force disconnect message
      participantSocket.emit('force-disconnect', { 
        reason: 'Removed by admin',
        message: 'You have been removed from the meeting by the host.'
      });
      
      // Force leave the room
      participantSocket.leave(roomId);
      
      // Disconnect the socket after a brief delay
      setTimeout(() => {
        if (participantSocket.connected) {
          participantSocket.disconnect(true);
        }
      }, 1000);
    }
    
    // Immediately notify all remaining participants about removal
    io.to(roomId).emit('participant-removed', { 
      participantId, 
      participantName: participantToRemove.name,
      removedBy: userInfo.participant.name
    });
    
    // Update participant count for all remaining users
    io.to(roomId).emit('participant-count-updated', { count: room.participants.length });
    
    console.log(`✅ Participant ${participantToRemove.name} successfully removed from room ${roomId}`);
    console.log(`📊 Remaining participants: ${room.participants.length}`);
  });

  socket.on('admin-end-meeting', () => {
    const userInfo = userSockets.get(socket.id);
    if (!userInfo) {
      console.log(`❌ No user info found for admin ${socket.id}`);
      return;
    }
    
    const { roomId } = userInfo;
    const room = rooms.get(roomId);
    
    if (!room || room.adminId !== socket.id) {
      console.log(`❌ Unauthorized end meeting attempt by ${socket.id}`);
      socket.emit('error', 'Only admin can end the meeting');
      return;
    }
    
    console.log(`👑 Admin ${socket.id} ending meeting for room ${roomId}`);
    
    // Notify all participants that meeting is ending
    io.to(roomId).emit('meeting-ended', {
      reason: 'Meeting ended by host',
      message: 'The meeting has been ended by the host.',
      endedBy: userInfo.participant.name
    });
    
    // Force disconnect all participants
    room.participants.forEach(participant => {
      if (participant.id !== socket.id) {
        const participantSocket = io.sockets.sockets.get(participant.id);
        if (participantSocket) {
          participantSocket.leave(roomId);
          setTimeout(() => {
            if (participantSocket.connected) {
              participantSocket.disconnect(true);
            }
          }, 2000);
        }
      }
      userSockets.delete(participant.id);
    });
    
    // Clean up room
    rooms.delete(roomId);
    if (roomEndTimers.has(roomId)) { clearTimeout(roomEndTimers.get(roomId)); roomEndTimers.delete(roomId); }
    saveRooms();
    io.emit('room-deleted', { id: roomId });
    console.log(`🗑️ Room ${roomId} deleted by admin`);
  });

  // Media control events
  socket.on('toggle-video', ({ isEnabled }) => {
    const userInfo = userSockets.get(socket.id);
    if (userInfo) {
      const { roomId } = userInfo;
      const room = rooms.get(roomId);
      if (room) {
        const participant = room.participants.find(p => p.id === socket.id);
        if (participant) {
          participant.isVideoEnabled = isEnabled;
          socket.to(roomId).emit('participant-video-toggle', { 
            participantId: socket.id, 
            isEnabled 
          });
        }
      }
    }
  });

  socket.on('toggle-audio', ({ isEnabled }) => {
    const userInfo = userSockets.get(socket.id);
    if (userInfo) {
      const { roomId } = userInfo;
      const room = rooms.get(roomId);
      if (room) {
        const participant = room.participants.find(p => p.id === socket.id);
        if (participant) {
          participant.isAudioEnabled = isEnabled;
          socket.to(roomId).emit('participant-audio-toggle', { 
            participantId: socket.id, 
            isEnabled 
          });
        }
      }
    }
  });

  // Chat functionality
  socket.on('send-chat-message', ({ message }) => {
    const userInfo = userSockets.get(socket.id);
    if (userInfo) {
      const { roomId, participant } = userInfo;
      const room = rooms.get(roomId);
      if (room) {
        const chatMessage = {
          id: Date.now(),
          senderId: socket.id,
          senderName: participant.name,
          message,
          timestamp: new Date().toISOString()
        };
        
        room.chatMessages.push(chatMessage);
        io.to(roomId).emit('new-chat-message', chatMessage);
      }
    }
  });

  // Reactions
  socket.on('send-reaction', ({ reaction }) => {
    const userInfo = userSockets.get(socket.id);
    if (userInfo) {
      const { roomId, participant } = userInfo;
      const reactionData = {
        id: Date.now(),
        senderId: socket.id,
        senderName: participant.name,
        reaction,
        timestamp: new Date().toISOString()
      };
      
      io.to(roomId).emit('new-reaction', reactionData);
    }
  });

  // Raise hand
  socket.on('toggle-raise-hand', ({ isRaised }) => {
    const userInfo = userSockets.get(socket.id);
    if (userInfo) {
      const { roomId, participant } = userInfo;
      const room = rooms.get(roomId);
      if (room) {
        const roomParticipant = room.participants.find(p => p.id === socket.id);
        if (roomParticipant) {
          roomParticipant.hasRaisedHand = isRaised;
          
          if (isRaised) {
            room.raisedHands.push({
              participantId: socket.id,
              participantName: participant.name,
              timestamp: new Date().toISOString()
            });
          } else {
            room.raisedHands = room.raisedHands.filter(h => h.participantId !== socket.id);
          }
          
          io.to(roomId).emit('participant-hand-toggle', { 
            participantId: socket.id, 
            isRaised,
            participantName: participant.name
          });
        }
      }
    }
  });

  // Update participant language during meeting
  socket.on('update-language', ({ translationLanguage }) => {
    const userInfo = userSockets.get(socket.id);
    if (!userInfo) return;
    const { roomId, participant } = userInfo;
    const room = rooms.get(roomId);
    if (!room) return;
    
    // Update participant's translation language in room
    const roomParticipant = room.participants.find(p => p.id === socket.id);
    if (roomParticipant) {
      roomParticipant.translationLanguage = translationLanguage;
      console.log(`🌐 ${participant.name} changed translation language to: ${translationLanguage}`);
    }
  });

  // Collaborative whiteboard
  socket.on('whiteboard-draw', (data) => {
    const userInfo = userSockets.get(socket.id);
    if (!userInfo) return;
    const { roomId } = userInfo;
    const room = rooms.get(roomId);
    if (!room) return;
    // Persist strokes so late joiners get the full board
    if (!room.whiteboardStrokes) room.whiteboardStrokes = [];
    room.whiteboardStrokes.push(data);
    // Broadcast to everyone else in the room
    socket.to(roomId).emit('whiteboard-draw', data);
  });

  socket.on('whiteboard-clear', () => {
    const userInfo = userSockets.get(socket.id);
    if (!userInfo) return;
    const { roomId } = userInfo;
    const room = rooms.get(roomId);
    if (!room) return;
    room.whiteboardStrokes = [];
    io.to(roomId).emit('whiteboard-clear');
  });

  // Get room stats
  socket.on('get-room-stats', () => {
    const userInfo = userSockets.get(socket.id);
    if (userInfo) {
      const { roomId } = userInfo;
      const room = rooms.get(roomId);
      if (room) {
        const stats = {
          totalParticipants: room.participants.length,
          chatMessages: room.chatMessages.length,
          raisedHands: room.raisedHands.length,
          videoEnabled: room.participants.filter(p => p.isVideoEnabled).length,
          audioEnabled: room.participants.filter(p => p.isAudioEnabled).length,
          roomDuration: Date.now() - new Date(room.createdAt).getTime()
        };
        
        socket.emit('room-stats', stats);
      }
    }
  });

  socket.on("disconnect", () => {
    console.log(`🔌 Client disconnected: ${socket.id}`);
    
    // Clean up pending STT jobs counter
    pendingSTTJobs.delete(socket.id);
    
    // Clean up chunk sequence tracker
    chunkSequence.delete(socket.id);
    
    // Clean up any temp files for this socket
    try {
      const files = fs.readdirSync(TEMP_DIR);
      files.filter(f => f.startsWith(`vm_temp_${socket.id}`) && f.endsWith('.wav'))
           .forEach(f => { try { fs.unlinkSync(path.join(TEMP_DIR, f)); } catch (e) {} });
    } catch (e) {}

    // Release speaker lock if this socket held it
    activeSpeakers.forEach((value, roomId) => {
      if (value.socketId === socket.id) {
        activeSpeakers.delete(roomId);
        console.log(`🔓 Speaker lock released on disconnect for room ${roomId}`);
      }
    });
    
    const userInfo = userSockets.get(socket.id);
    if (userInfo) {
      const { roomId, participant } = userInfo;
      const room = rooms.get(roomId);
      
      if (room) {
        const initialCount = room.participants.length;
        
        // Check if admin is leaving
        if (room.adminId === socket.id) {
          console.log(`👑 Admin ${participant.name} left room ${roomId} - ENDING MEETING FOR ALL`);
          
          // Notify all participants that admin left and meeting is ending
          socket.to(roomId).emit('meeting-ended', {
            reason: 'Admin left the meeting',
            message: 'The meeting has ended because the host left.'
          });
          
          // Clean up all participants
          room.participants.forEach(p => {
            if (p.id !== socket.id) {
              userSockets.delete(p.id);
            }
          });
          
          // Delete the room
          rooms.delete(roomId);
          if (roomEndTimers.has(roomId)) { clearTimeout(roomEndTimers.get(roomId)); roomEndTimers.delete(roomId); }
          saveRooms();
          io.emit('room-deleted', { id: roomId });
          console.log(`🗑️ Room ${roomId} deleted - Admin left`);
        } else {
          // Regular participant leaving
          room.participants = room.participants.filter(p => p.id !== socket.id);
          room.raisedHands = room.raisedHands.filter(h => h.participantId !== socket.id);
          
          // Notify other participants
          socket.to(roomId).emit('user-left', socket.id);
          io.to(roomId).emit('participant-count-updated', { count: room.participants.length });
          
          console.log(`👋 ${participant.name} left room ${roomId}`);
          console.log(`📊 Participants before: ${initialCount}, after: ${room.participants.length}`);
          
          // Clean up empty rooms
          if (room.participants.length === 0) {
            rooms.delete(roomId);
            console.log(`🗑️ Room ${roomId} deleted (empty)`);
          }
        }
      }
      
      userSockets.delete(socket.id);
    }
  });
});

const PORT = process.env.PORT || 10000;

server.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log("📹 WebRTC signaling server ready - ADMIN PRIVILEGES ENABLED");
  console.log("🎤 Audio STT powered by Sarvam AI Saaras v3");
  console.log("🌐 Translation powered by MyMemory API");
  console.log("🔊 TTS powered by Sarvam AI Bulbul v3 + browser fallback");
  console.log("👑 Admin can remove participants and end meetings");
  console.log("💬 Chat and reactions enabled");
  console.log("🖐️ Raise hand functionality enabled");
  console.log("📊 Room statistics enabled");
});
