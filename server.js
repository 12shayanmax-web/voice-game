const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const multer = require("multer");
const { Server } = require("socket.io");
const { AccessToken } = require("livekit-server-sdk");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 25e6 });
const PORT = process.env.PORT || 3000;
const uploadDir = path.join(__dirname, "uploads");
fs.mkdirSync(uploadDir, { recursive: true });

app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/uploads", express.static(uploadDir));

// The site can run in free Mesh fallback mode, or use a dedicated LiveKit SFU
// when the three LiveKit environment variables are configured on the server.
app.get("/api/voice-config", (_req, res) => {
  const ready = Boolean(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET);
  res.json({ mode: ready ? "livekit" : "mesh", url: ready ? process.env.LIVEKIT_URL : null });
});

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || ".mp3";
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${ext}`);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = file.mimetype === "audio/mpeg" || file.mimetype === "audio/mp3" ||
      path.extname(file.originalname).toLowerCase() === ".mp3";
    cb(ok ? null : new Error("فقط فایل MP3 قابل قبول است."), ok);
  }
});

const rooms = new Map();
const makeCode = () => Math.random().toString(36).slice(2, 7).toUpperCase();

function publicMembers(room) {
  return [...room.members.values()].map(m => ({
    id: m.id, name: m.name, isLeader: m.id === room.leaderId
  }));
}
function sendRoomState(code) {
  const room = rooms.get(code);
  if (!room) return;
  io.to(code).emit("room-state", {
    members: publicMembers(room),
    leaderId: room.leaderId,
    music: room.music
  });
}

io.on("connection", socket => {
  socket.on("livekit-token", async reply => {
    try {
      const code = socket.data.roomCode;
      const room = rooms.get(code);
      const member = room?.members.get(socket.id);
      if (!room || !member) return reply?.({ ok: false, error: "عضویت شما در این روم تأیید نشد." });
      if (!process.env.LIVEKIT_URL || !process.env.LIVEKIT_API_KEY || !process.env.LIVEKIT_API_SECRET) {
        return reply?.({ ok: false, error: "سرور LiveKit هنوز تنظیم نشده است." });
      }
      const token = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, {
        identity: socket.id,
        name: member.name,
        ttl: "2h"
      });
      token.addGrant({ roomJoin: true, room: `voice-${code}`, canPublish: true, canSubscribe: true });
      reply?.({ ok: true, token: await token.toJwt(), room: `voice-${code}`, url: process.env.LIVEKIT_URL });
    } catch (error) {
      console.error("LiveKit token error:", error);
      reply?.({ ok: false, error: "ساخت توکن تماس انجام نشد." });
    }
  });

  socket.on("create-room", ({ name }, reply) => {
    let code;
    do { code = makeCode(); } while (rooms.has(code));
    const room = { members: new Map(), leaderId: socket.id, music: null };
    rooms.set(code, room);
    joinRoom(socket, code, name, reply);
  });

  socket.on("join-room", ({ code, name }, reply) => {
    code = String(code || "").trim().toUpperCase();
    if (!rooms.has(code)) return reply?.({ ok: false, error: "این کد روم وجود ندارد." });
    joinRoom(socket, code, name, reply);
  });

  socket.on("signal", ({ to, data }) => {
    const roomCode = socket.data.roomCode;
    if (!roomCode || !rooms.get(roomCode)?.members.has(to)) return;
    io.to(to).emit("signal", { from: socket.id, data });
  });

  socket.on("chat-message", ({ text }) => {
    const code = socket.data.roomCode;
    if (!code || !rooms.has(code)) return;
    const clean = String(text || "").trim().slice(0, 500);
    if (!clean) return;
    io.to(code).emit("chat-message", {
      id: socket.id, name: rooms.get(code).members.get(socket.id)?.name || "کاربر",
      text: clean, time: new Date().toISOString()
    });
  });

  socket.on("music-control", state => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || room.leaderId !== socket.id) return;
    const allowed = ["play", "pause", "seek", "volume"];
    if (!allowed.includes(state?.action)) return;
    const position = Math.max(0, Number(state.position) || 0);
    room.music = { ...room.music, playing: state.action === "play" ? true :
      state.action === "pause" ? false : !!room.music?.playing,
      position, volume: state.action === "volume" ? Math.max(0, Math.min(1, Number(state.volume) || 0)) : (room.music?.volume ?? 0.7), updatedAt: Date.now() };
    io.to(code).emit("music-state", { ...room.music, action: state.action });
  });

  socket.on("disconnect", () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    room.members.delete(socket.id);
    if (room.leaderId === socket.id) {
      room.leaderId = room.members.keys().next().value || null;
      if (room.leaderId) io.to(room.leaderId).emit("leader-changed");
    }
    if (room.members.size === 0) {
      if (room.music?.url) {
        const oldPath = path.join(uploadDir, path.basename(room.music.url));
        fs.unlink(oldPath, () => {});
      }
      rooms.delete(code);
    } else sendRoomState(code);
  });
});

function joinRoom(socket, code, name, reply) {
  const room = rooms.get(code);
  if (!room) return reply?.({ ok: false, error: "این کد روم وجود ندارد." });
  if (room.members.size >= 10 && !room.members.has(socket.id)) {
    return reply?.({ ok: false, error: "ظرفیت این روم تکمیل است (حداکثر ۱۰ نفر)." });
  }
  if (socket.data.roomCode) leaveCurrent(socket);
  const cleanName = String(name || "Player").trim().slice(0, 24) || "Player";
  socket.join(code);
  socket.data.roomCode = code;
  room.members.set(socket.id, { id: socket.id, name: cleanName });
  socket.emit("room-joined", { code, selfId: socket.id });
  sendRoomState(code);
  socket.to(code).emit("peer-joined", { id: socket.id });
  reply?.({ ok: true, code });
}
function leaveCurrent(socket) {
  const code = socket.data.roomCode;
  const room = rooms.get(code);
  if (!room) return;
  room.members.delete(socket.id);
  socket.leave(code);
  socket.data.roomCode = null;
  if (room.leaderId === socket.id) room.leaderId = room.members.keys().next().value || null;
  if (!room.members.size) rooms.delete(code);
  else sendRoomState(code);
}

app.post("/api/music/:code", (req, res) => {
  upload.single("music")(req, res, err => {
    if (err) return res.status(400).json({ error: err.message || "آپلود انجام نشد." });
    const room = rooms.get(String(req.params.code).toUpperCase());
    const socketId = req.headers["x-socket-id"];
    if (!room || room.leaderId !== socketId) {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(403).json({ error: "فقط لیدر روم می‌تواند آهنگ آپلود کند." });
    }
    if (!req.file) return res.status(400).json({ error: "فایلی انتخاب نشده است." });
    if (room.music?.url) fs.unlink(path.join(uploadDir, path.basename(room.music.url)), () => {});
    room.music = {
      name: path.basename(req.file.originalname, ".mp3").slice(0, 80),
      url: `/uploads/${req.file.filename}`,
      playing: false, position: 0, updatedAt: Date.now()
    };
    io.to(String(req.params.code).toUpperCase()).emit("music-loaded", room.music);
    sendRoomState(String(req.params.code).toUpperCase());
    res.json({ ok: true, music: room.music });
  });
});

app.get("/health", (_req, res) => res.json({ ok: true }));
app.use((err, _req, res, _next) => res.status(500).json({ error: "خطای سرور" }));

server.listen(PORT, () => console.log(`Voice Game running on port ${PORT}`));
