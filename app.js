const socket = io();
const $ = id => document.getElementById(id);

let roomCode = null;
let selfId = null;
let leaderId = null;
let micStream = null;
let micOn = false;
let peers = new Map();
let members = [];
let musicState = null;
let sharedVolume = 0.7;
let personalVolume = 1;
let voiceMode = "mesh";
let livekitRoom = null;

const audio = $("audio");

function toast(message) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  setTimeout(() => $("toast").classList.remove("show"), 2300);
}

function showError(id, message) {
  $(id).textContent = message || "";
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function isLeader() {
  return selfId === leaderId;
}

function updateLeaderUI() {
  $("leaderMusicTools").classList.toggle("hidden", !isLeader());
  $("leaderTag").textContent = isLeader() ? "👑 کنترل دست توست" : "کنترل لیدر";
  $("sharedVolume").disabled = !isLeader();
  $("playBtn").disabled = !isLeader() || !musicState;
  $("seekBar").disabled = !isLeader() || !musicState;
}

function renderMembers() {
  $("members").innerHTML = "";
  $("memberCount").textContent = `${members.length} نفر`;

  members.forEach(member => {
    const card = document.createElement("div");
    card.className = "member";

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = (member.name || "P").slice(0, 1).toUpperCase();

    const name = document.createElement("div");
    name.textContent = member.name;

    card.append(avatar, name);

    if (member.isLeader) {
      const tag = document.createElement("small");
      tag.textContent = "👑 لیدر";
      card.append(tag);
    }

    if (member.id === selfId) {
      const tag = document.createElement("small");
      tag.textContent = "شما";
      card.append(tag);
    }

    $("members").append(card);
  });

  updateLeaderUI();
}

function addMessage(name, text) {
  const empty = $("messages").querySelector(".empty-chat");
  if (empty) empty.remove();

  const item = document.createElement("div");
  item.className = "message";

  const who = document.createElement("b");
  who.textContent = name;

  const body = document.createElement("p");
  body.textContent = text;

  item.append(who, body);
  $("messages").append(item);
  $("messages").scrollTop = $("messages").scrollHeight;
}

/*
 * If a signaling message arrives before getUserMedia finishes,
 * the peer connection may be created without a microphone track.
 * This function adds the microphone track to every existing peer
 * as soon as the local stream becomes available.
 */
function addLocalTracksToPeers() {
  if (!micStream) return;

  const tracks = micStream.getAudioTracks();
  peers.forEach(pc => {
    tracks.forEach(track => {
      const alreadyAdded = pc.getSenders().some(sender => sender.track && sender.track.id === track.id);
      if (!alreadyAdded) pc.addTrack(track, micStream);
    });
  });
}

async function connectLiveKit(code) {
  if (!window.LiveKitBundle) throw new Error("فایل ارتباط صوتی بارگذاری نشده است.");
  const configResponse = await fetch("/api/voice-config");
  const config = await configResponse.json();
  if (!configResponse.ok || config.mode !== "livekit" || !config.url) {
    throw new Error("تنظیمات سرور صوتی کامل نیست.");
  }

  const tokenData = await new Promise(resolve => {
    socket.emit("livekit-token", resolve);
  });
  if (!tokenData?.ok) throw new Error(tokenData?.error || "دریافت مجوز تماس ناموفق بود.");

  const { Room, RoomEvent } = window.LiveKitBundle;
  livekitRoom = new Room({ adaptiveStream: true, dynacast: true });

  livekitRoom.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
    if (track.kind !== "audio") return;
    const element = track.attach();
    element.id = `audio-${participant.identity}`;
    element.autoplay = true;
    element.playsInline = true;
    document.body.append(element);
    element.play().catch(() => toast("برای شنیدن صدا، یک بار صفحه را لمس کن."));
  });

  livekitRoom.on(RoomEvent.TrackUnsubscribed, track => {
    track.detach().forEach(element => element.remove());
  });

  livekitRoom.on(RoomEvent.ParticipantDisconnected, participant => {
    document.getElementById(`audio-${participant.identity}`)?.remove();
  });

  livekitRoom.on(RoomEvent.Reconnecting, () => toast("ارتباط صوتی در حال بازیابی است..."));
  livekitRoom.on(RoomEvent.Reconnected, () => toast("ارتباط صوتی دوباره برقرار شد."));
  livekitRoom.on(RoomEvent.Disconnected, () => {
    if (roomCode) toast("ارتباط با سرور صوتی قطع شد.");
  });

  await livekitRoom.connect(tokenData.url || config.url, tokenData.token);
  await livekitRoom.localParticipant.setMicrophoneEnabled(true, {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  });
  micOn = true;
  toast("اتصال صوتی پایدار برقرار شد.");
}

async function getVoiceMode() {
  try {
    const response = await fetch("/api/voice-config");
    const data = await response.json();
    return data.mode === "livekit" ? "livekit" : "mesh";
  } catch {
    return "mesh";
  }
}

async function enterRoom(code) {
  $("home").classList.add("hidden");
  $("room").classList.remove("hidden");
  $("roomCodeLabel").textContent = code;

  voiceMode = await getVoiceMode();
  if (voiceMode === "livekit") {
    try {
      await connectLiveKit(code);
    } catch (error) {
      console.error("LiveKit connection:", error);
      toast(error.message || "اتصال صوتی برقرار نشد.");
      micOn = false;
    }
  } else if (location.protocol === "https:" || location.hostname === "localhost") {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      micOn = true;
      addLocalTracksToPeers();
      toast("حالت آزمایشی مستقیم فعال است.");
    } catch (error) {
      console.error("Microphone access:", error);
      micOn = false;
      toast("میکروفون فعال نشد؛ اجازه دسترسی مرورگر را بررسی کن.");
    }
  } else {
    toast("برای میکروفون از آدرس HTTPS استفاده کن.");
  }

  $("micBtn").innerHTML = micOn
    ? "🎙️ <span>میکروفون روشن</span>"
    : "🔇 <span>میکروفون خاموش</span>";
}

function connectPeer(id, initiator) {
  if (peers.has(id)) return peers.get(id);

  const pc = new RTCPeerConnection({
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun.cloudflare.com:3478" }
    ]
  });

  pc._pendingCandidates = [];
  peers.set(id, pc);

  if (micStream) {
    micStream.getTracks().forEach(track => pc.addTrack(track, micStream));
  }

  pc.onicecandidate = event => {
    if (event.candidate) {
      socket.emit("signal", {
        to: id,
        data: { candidate: event.candidate }
      });
    }
  };

  pc.ontrack = event => {
    let remote = document.getElementById("audio-" + id);

    if (!remote) {
      remote = document.createElement("audio");
      remote.id = "audio-" + id;
      remote.autoplay = true;
      remote.playsInline = true;
      document.body.append(remote);
    }

    if (event.streams && event.streams[0]) {
      remote.srcObject = event.streams[0];
      remote.play().catch(() => {
        toast("برای شنیدن صدای اعضا، یک بار صفحه را لمس کن.");
      });
    }
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected") {
      console.log("Voice connected:", id);
    }

    if (["failed", "closed", "disconnected"].includes(pc.connectionState)) {
      if (pc.connectionState === "disconnected") {
        setTimeout(() => {
          if (pc.connectionState !== "disconnected") return;
          pc.close();
          peers.delete(id);
          const element = document.getElementById("audio-" + id);
          if (element) element.remove();
        }, 5000);
      } else {
        pc.close();
        peers.delete(id);
        const element = document.getElementById("audio-" + id);
        if (element) element.remove();
      }
    }
  };

  if (initiator) {
    pc.createOffer()
      .then(offer => pc.setLocalDescription(offer))
      .then(() => {
        socket.emit("signal", {
          to: id,
          data: { description: pc.localDescription }
        });
      })
      .catch(error => console.error("Create offer:", error));
  }

  return pc;
}

socket.on("room-joined", async ({ code, selfId: id }) => {
  selfId = id;
  roomCode = code;
  await enterRoom(code);

  // The URL is updated only after the room has been entered.
  if (location.pathname !== "/") {
    history.replaceState({}, "", `/?room=${code}`);
  } else {
    history.replaceState({}, "", `/?room=${code}`);
  }
});

socket.on("room-state", state => {
  const previousLeader = leaderId;
  members = state.members || [];
  leaderId = state.leaderId;
  musicState = state.music;

  renderMembers();

  if (previousLeader && previousLeader !== leaderId) {
    toast("لیدر روم تغییر کرد.");
  }

  if (musicState?.url && audio.src !== new URL(musicState.url, location.href).href) {
    loadMusic(musicState);
  }
});

socket.on("peer-joined", ({ id }) => {
  if (voiceMode !== "mesh") return;
  connectPeer(id, true);
});

socket.on("signal", async ({ from, data }) => {
  if (voiceMode !== "mesh") return;
  const pc = connectPeer(from, false);

  try {
    if (data.description) {
      await pc.setRemoteDescription(data.description);

      // ICE candidates can arrive before the remote description.
      while (pc._pendingCandidates.length) {
        const candidate = pc._pendingCandidates.shift();
        await pc.addIceCandidate(candidate);
      }

      if (data.description.type === "offer") {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        socket.emit("signal", {
          to: from,
          data: { description: pc.localDescription }
        });
      }
    } else if (data.candidate) {
      if (pc.remoteDescription && pc.remoteDescription.type) {
        await pc.addIceCandidate(data.candidate);
      } else {
        pc._pendingCandidates.push(data.candidate);
      }
    }
  } catch (error) {
    console.error("WebRTC signaling:", error);
  }
});

socket.on("chat-message", message => addMessage(message.name, message.text));
socket.on("music-loaded", music => {
  loadMusic(music);
  toast("آهنگ جدید برای همه آماده شد.");
});
socket.on("music-state", state => applyMusicState(state));
socket.on("leader-changed", () => toast("تو لیدر جدید روم شدی!"));

function loadMusic(music) {
  musicState = music;
  audio.src = music.url;
  $("trackName").textContent = music.name || "آهنگ اتاق";
  $("musicStatus").textContent = "آهنگ برای همه اعضا بارگذاری شد";
  $("playBtn").disabled = !isLeader();
  audio.volume = sharedVolume * personalVolume;
  audio.load();
  updateLeaderUI();
}

function applyMusicState(state) {
  musicState = state;

  if (typeof state.volume === "number") {
    sharedVolume = state.volume;
    $("sharedVolume").value = Math.round(sharedVolume * 100);
    audio.volume = sharedVolume * personalVolume;
  }

  if (!audio.src && state.url) loadMusic(state);

  const target = Number(state.position) +
    (state.playing ? Math.max(0, (Date.now() - state.updatedAt) / 1000) : 0);

  const sync = () => {
    if (Number.isFinite(audio.duration) && Math.abs(audio.currentTime - target) > 1.4) {
      audio.currentTime = Math.min(target, audio.duration || target);
    }

    if (state.playing) {
      audio.play().catch(() => {
        $("musicStatus").textContent = "برای پخش، یک بار صفحه را لمس کن.";
      });
    } else {
      audio.pause();
    }
  };

  if (audio.readyState >= 1) {
    sync();
  } else {
    audio.addEventListener("loadedmetadata", sync, { once: true });
  }

  $("playBtn").textContent = state.playing ? "Ⅱ" : "▶";
  updateLeaderUI();
}

function sendMusic(action) {
  if (!isLeader() || !musicState) return;
  socket.emit("music-control", {
    action,
    position: audio.currentTime || 0
  });
}

$("createBtn").onclick = () => {
  showError("homeError", "");

  socket.emit("create-room", {
    name: $("username").value.trim() || "Player"
  }, result => {
    if (!result?.ok) {
      showError("homeError", result?.error || "ساخت روم انجام نشد.");
    }
  });
};

$("joinBtn").onclick = () => {
  showError("homeError", "");
  const code = $("roomCode").value.trim().toUpperCase();

  if (!code) return showError("homeError", "کد روم را وارد کن.");

  socket.emit("join-room", {
    code,
    name: $("username").value.trim() || "Player"
  }, result => {
    if (!result?.ok) {
      showError("homeError", result?.error || "ورود به روم انجام نشد.");
    }
  });
};

$("roomCode").addEventListener("keydown", event => {
  if (event.key === "Enter") $("joinBtn").click();
});

$("copyInvite").onclick = async () => {
  const link = `${location.origin}/?room=${roomCode}`;

  try {
    await navigator.clipboard.writeText(link);
    toast("لینک دعوت کپی شد.");
  } catch {
    prompt("این لینک را کپی کن:", link);
  }
};

$("micBtn").onclick = async () => {
  if (voiceMode === "livekit" && livekitRoom) {
    try {
      micOn = !micOn;
      await livekitRoom.localParticipant.setMicrophoneEnabled(micOn, {
        echoCancellation: true, noiseSuppression: true, autoGainControl: true
      });
    } catch (error) {
      micOn = !micOn;
      console.error("LiveKit microphone toggle:", error);
      toast("تغییر وضعیت میکروفون انجام نشد.");
    }
  } else {
    if (!micStream) {
      try {
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
        micOn = true;
        addLocalTracksToPeers();
      } catch (error) {
        console.error("Microphone:", error);
        return toast("اجازه دسترسی به میکروفون داده نشد.");
      }
    } else {
      micOn = !micOn;
      micStream.getAudioTracks().forEach(track => { track.enabled = micOn; });
    }
  }

  $("micBtn").innerHTML = micOn
    ? "🎙️ <span>میکروفون روشن</span>"
    : "🔇 <span>میکروفون خاموش</span>";
};

$("leaveBtn").onclick = () => {
  if (livekitRoom) {
    livekitRoom.disconnect();
    livekitRoom = null;
  }
  peers.forEach(pc => pc.close());
  peers.clear();

  if (micStream) {
    micStream.getTracks().forEach(track => track.stop());
    micStream = null;
  }

  socket.disconnect();
  location.href = "/";
};

$("chatForm").onsubmit = event => {
  event.preventDefault();
  const text = $("chatInput").value.trim();
  if (!text) return;

  socket.emit("chat-message", { text });
  $("chatInput").value = "";
};

$("musicFile").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;

  showError("musicError", "");

  if (!file.name.toLowerCase().endsWith(".mp3")) {
    return showError("musicError", "فقط فایل MP3 انتخاب کن.");
  }

  if (file.size > 20 * 1024 * 1024) {
    return showError("musicError", "حجم فایل باید کمتر از ۲۰ مگابایت باشد.");
  }

  const form = new FormData();
  form.append("music", file);

  try {
    const response = await fetch(`/api/music/${roomCode}`, {
      method: "POST",
      headers: { "x-socket-id": selfId },
      body: form
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error);

    toast("آهنگ آپلود شد.");
    loadMusic(data.music);
  } catch (error) {
    showError("musicError", error.message || "آپلود ناموفق بود.");
  }

  event.target.value = "";
};

$("playBtn").onclick = () => sendMusic(audio.paused ? "play" : "pause");
$("seekBar").onchange = () => sendMusic("seek");

$("sharedVolume").oninput = event => {
  if (!isLeader()) return;
  sharedVolume = Number(event.target.value) / 100;
  audio.volume = sharedVolume * personalVolume;
};

$("sharedVolume").onchange = event => {
  if (isLeader() && musicState) {
    socket.emit("music-control", {
      action: "volume",
      position: audio.currentTime,
      volume: Number(event.target.value) / 100
    });
  }
};

$("personalVolume").oninput = event => {
  personalVolume = Number(event.target.value) / 100;
  audio.volume = sharedVolume * personalVolume;
};

audio.ontimeupdate = () => {
  if (!Number.isFinite(audio.duration)) return;

  $("seekBar").value = audio.duration
    ? audio.currentTime / audio.duration * 100
    : 0;

  $("currentTime").textContent = formatTime(audio.currentTime);
  $("duration").textContent = formatTime(audio.duration);
};

audio.onended = () => {
  if (isLeader()) sendMusic("pause");
};

const params = new URLSearchParams(location.search);
if (params.get("room")) {
  $("roomCode").value = params.get("room").toUpperCase();
}
