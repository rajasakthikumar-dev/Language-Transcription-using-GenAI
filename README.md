# Video Meet Pro — Real-time Voice Translation

A web-based video meeting application with integrated real-time speech-to-text and AI-powered translation. Users can run secure, passcode-protected meetings with WebRTC video/audio, chat, recording, and on-demand or continuous translation powered by Whisper and LLMs.

Main features
- Real-time video calling (WebRTC) with peer signaling via Socket.io
- Speech-to-text transcription (Whisper)
- AI translation per participant (GPT / Llama / Groq)
- Per-user language selection (15 supported languages)
- Auto-translate (continuous) and manual translate modes
- Local recording, meeting history, admin controls, chat, reactions

Technology summary
- Frontend: React, MediaRecorder API, `socket.io-client`, `@jitsi/rnnoise-wasm` (optional noise suppression)
- Backend: Node.js (ES Modules), Express, Socket.io
- AI: OpenAI Whisper / GPT-4o-mini or Groq (whisper-large-v3, llama-3.3)
- Devops: `docker-compose`, `Jenkinsfile` for CI/CD

Repository layout

- `client/` — React app (UI, WebRTC integration, translation controls)
- `server/` — Node.js server (REST API, Socket.io signaling, audio processing)
- `.kiro/` — project config (kept)
- `docker-compose.yml` — local container orchestration
- `Jenkinsfile` — CI/CD pipeline
- `ARCHITECTURE.md`, `DEPLOYMENT.md` — main reference docs

Quick start (local development)

1. Install dependencies

```powershell
npm run install-all
```

2. Start the server

```powershell
npm run server
# or
cd server
npm install
node index.js
```

3. Start the client

```powershell
npm run client
# or
cd client
npm install
npm start
```

Docker (optional)

```powershell
docker-compose up -d
```

Environment variables
- Place secrets in `server/.env` (or inject via your deploy platform):
	- `OPENAI_API_KEY` — OpenAI API key (if using OpenAI)
	- `GROQ_API_KEY` — Groq API key (if using Groq)

Project architecture (short)
- Clients capture audio using MediaRecorder and optionally run RNNoise preprocessing.
- Audio blobs are base64-encoded and sent to the server over Socket.io (`send-audio` / `continuous-audio`).
- Server decodes the audio, writes a temporary WAV, submits it to Whisper for transcription, then calls an LLM for translation. Results are emitted back to clients (`transcription-result`, `participant-translation`).
- WebRTC signaling (`offer`, `answer`, `ice-candidate`) is brokered through Socket.io; actual media streams are peer-to-peer when possible.

Deployment notes
- See `DEPLOYMENT.md` for Render/AWS/production configuration, CORS settings, and build steps.
- CI/CD: `Jenkinsfile` updated to build `client` and `server` from the repository root and run `docker-compose` at the project root.

Security & operational notes
- Keep API keys out of version control (`server/.env` / secrets manager).
- Temporary audio files are created in the OS temp directory and deleted after processing.
- Rooms are passcode-protected; admin actions enforced server-side.

Where to look next
- Architecture and dataflow: `ARCHITECTURE.md`
- Deployment and CI: `DEPLOYMENT.md` and `Jenkinsfile`
- Client entry: `client/src/App.js` and `client/src/components/VideoCall.js`
- Server entry: `server/index.js`

If you'd like, I can now:
- Consolidate important content from the remaining markdown files into `README.md`, `ARCHITECTURE.md`, and `DEPLOYMENT.md` (I have already analyzed them), and propose which files to archive or delete.
- Or proceed to automatically consolidate content and remove redundant files after your approval.

---

For detailed developer instructions and advanced troubleshooting, see `QUICKSTART.md`, `TRANSLATION_GUIDE.md`, and `TEST_CHECKLIST.md` (these will be consolidated on approval).

