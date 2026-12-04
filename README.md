# Voice Game 2.0

A small-room group voice chat starter with invite links, room codes, text chat, and leader-uploaded MP3 music.

## Run locally
1. Install Node.js 18 or newer.
2. Open a terminal in this folder.
3. Run `npm install`
4. Run `npm start`
5. Open `http://localhost:3000`

Microphone access on phones and other devices requires HTTPS. `localhost` is allowed for local testing.

## Deploy
Deploy this folder as a Node Web Service on a host that supports persistent WebSockets and writable file storage:
- Build command: `npm install`
- Start command: `npm start`
- Set `NODE_VERSION` to 20 if your host asks.

The free ephemeral disk on some hosts can delete uploaded MP3 files after restarts/redeploys. For a durable public service, configure persistent storage or object storage. The app currently stores uploads in `./uploads`.

## Important limitations
- This is an early prototype for small rooms. WebRTC uses a public STUN server only. Some networks need a TURN relay, and mesh voice quality can degrade as the room gets larger.
- Use HTTPS in production for microphone permissions.
- Uploaded MP3 is limited to 20 MB. Only the current room leader can upload/control playback.
- Browsers may block autoplay. Members may need to tap the page once before music starts.
- The server coordinates playback state; each browser streams the same uploaded MP3 URL and synchronizes its playhead.
- The current shared-volume control is a leader-side setting in this prototype; each member also has a personal volume slider.
- This is not a hardened public service. Add authentication, rate limiting, persistent storage, TURN credentials, and moderation before opening it to strangers.
