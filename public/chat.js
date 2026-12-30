// Study Drawer chat, voice input, read-aloud, and saved chats. Loaded after app.js.
(function () {
  "use strict";

  const CHATS_KEY = "studyDrawer.chats";
  const PROFILE_KEY = "studyDrawer.js";
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };

  let chats = loadChats();
  let current = null; // the chat being shown, or null for a fresh one
  let busy = false;

  // ---------- saved chats ----------
  function loadChats() {
    try { return JSON.parse(localStorage.getItem(CHATS_KEY) || "[]"); } catch (e) { return []; }
  }

  function saveChats() {
    try { localStorage.setItem(CHATS_KEY, JSON.stringify(chats.slice(0, 50))); } catch (e) { notifyChat("I couldn't save this chat in your browser."); }
  }

  function currentProfile() {
    try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || "{}").profile || {}; } catch (e) { return {}; }
  }

  function notifyChat(text) { $("chatNotice").textContent = text || ""; }

  // ---------- chat list in the sidebar ----------
  function renderList() {
    const list = $("chatList");
    list.innerHTML = "";
    if (!chats.length) { list.appendChild(el("div", "sidebar-item", "Your chats will show up here.")); return; }
    chats.forEach(c => {
      const row = el("div", "chat-row" + (current && current.id === c.id ? " on" : ""));
      const title = el("span", "chat-title", c.title || "Untitled");
      const del = el("button", "chat-del", "×");
      del.title = "Delete chat";
      del.onclick = e => {
        e.stopPropagation();
        if (!confirm("Delete this chat?")) return;
        chats = chats.filter(x => x.id !== c.id);
        if (current && current.id === c.id) current = null;
        saveChats(); renderList(); render();
      };
      row.append(title, del);
      row.onclick = () => { current = JSON.parse(JSON.stringify(c)); renderList(); render(); };
      list.appendChild(row);
    });
  }

  // ---------- chat messages ----------
  function bubble(m) {
    const wrap = el("div", "msg " + m.role);
    if (m.role === "user") {
      wrap.appendChild(el("div", "user-bubble", m.content));
      return wrap;
    }
    const body = el("div", "bot-body");
    String(m.content || "").split(/\n{2,}/).forEach(par => body.appendChild(el("p", "", par)));
    wrap.appendChild(body);
    if ("speechSynthesis" in window) {
      const listen = el("button", "btn ghost mini", "🔊 Listen");
      listen.onclick = () => speak(body.innerText, listen);
      wrap.appendChild(listen);
    }
    return wrap;
  }

  function render() {
    const log = $("chatLog");
    log.innerHTML = "";
    if (!current || !current.messages.length) {
      log.appendChild(el("p", "muted", "Ask me anything about your topic, or just say hi. I'll guide you, and I'll explain when you're stuck."));
    } else {
      current.messages.forEach(m => log.appendChild(bubble(m)));
    }
    log.scrollTop = log.scrollHeight;
  }

  function setBusy(v) {
    busy = v;
    $("chatSend").disabled = v;
    $("chatSend").textContent = v ? "…" : "Send";
  }

  async function send(text) {
    text = (text === undefined ? $("chatInput").value : text).trim();
    if (!text || busy) return;
    stopSpeaking();
    $("chatInput").value = "";
    if (!current) {
      current = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: text.slice(0, 40), updated: Date.now(), messages: [] };
      chats.unshift(current);
    }
    current.messages.push({ role: "user", content: text });
    current.updated = Date.now();
    saveChats();
    render();
    renderList();
    setBusy(true);
    notifyChat("Thinking with you…");

    let reply;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: current.messages.slice(-30), profile: currentProfile() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Something went wrong. Please try again.");
      reply = body.text;
    } catch (error) {
      reply = error.message || "Something went wrong. Please try again.";
    }

    current.messages.push({ role: "assistant", content: reply });
    current.updated = Date.now();
    const i = chats.findIndex(c => c.id === current.id);
    if (i >= 0) chats[i] = JSON.parse(JSON.stringify(current)); else chats.unshift(JSON.parse(JSON.stringify(current)));
    saveChats();
    notifyChat("");
    setBusy(false);
    render();
    renderList();
  }

  // ---------- read aloud (uses a female voice when the device has one) ----------
  let speakRun = 0;

  function pickVoice() {
    if (!("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang));
    const preferred = [
      /aria|jenny|samantha|ava|allison|zira|karen|sonia|libby|natasha|female/i,
      /natural|premium|enhanced/i,
      /google/i,
    ];
    for (const re of preferred) {
      const v = voices.find(x => re.test(x.name));
      if (v) return v;
    }
    return voices[0] || null;
  }

  function stopSpeaking() {
    speakRun++;
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }

  function speak(text, button) {
    if (!("speechSynthesis" in window)) { notifyChat("Read-aloud isn't available in this browser."); return; }
    if (window.speechSynthesis.speaking) {
      stopSpeaking();
      if (button) button.textContent = "🔊 Listen";
      return;
    }
    const run = ++speakRun;
    const clean = String(text).replace(/[*_`#>]/g, "").replace(/[()\[\]]/g, ", ").replace(/[—–]/g, ", ").replace(/\s+/g, " ").trim();
    const sentences = clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [clean];
    const parts = sentences.flatMap(s => {
      if (s.length <= 120) return [s];
      return s.split(/,\s+/).map((p, i, all) => (i < all.length - 1 ? p + "," : p));
    }).map(p => p.trim()).filter(Boolean);
    const voice = pickVoice();
    let i = 0;
    if (button) button.textContent = "■ Stop";
    const next = () => {
      if (run !== speakRun) return;
      if (i >= parts.length) { if (button) button.textContent = "🔊 Listen"; return; }
      const part = parts[i++];
      const u = new SpeechSynthesisUtterance(part);
      if (voice) u.voice = voice;
      const excited = /!$/.test(part);
      const question = /\?$/.test(part);
      u.rate = excited ? 1.12 : 0.92 + Math.random() * 0.14;
      u.pitch = question ? 1.25 : excited ? 1.2 : 1.0 + Math.random() * 0.2;
      u.onend = () => setTimeout(next, 90 + Math.random() * 220);
      u.onerror = () => { if (run === speakRun && button) button.textContent = "🔊 Listen"; };
      window.speechSynthesis.speak(u);
    };
    next();
  }

  // ---------- voice input (mic) ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recog = null;
  let listening = false;

  function setupVoiceInput() {
    if (!SR) { $("chatMic").classList.add("hidden"); return; }
    recog = new SR();
    recog.lang = "en-US";
    recog.interimResults = true;
    recog.continuous = false;
    recog.onresult = e => {
      let text = "";
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      $("chatInput").value = text.trimStart();
    };
    recog.onerror = e => {
      listening = false;
      $("chatMic").classList.remove("live");
      if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture") {
        notifyChat("Voice isn't available here, so you can type instead.");
        $("chatMic").classList.add("hidden");
      } else if (e.error !== "no-speech" && e.error !== "aborted") {
        notifyChat("I didn't catch that. Try again, or type it in.");
      }
    };
    recog.onend = () => { listening = false; $("chatMic").classList.remove("live"); };
    $("chatMic").onclick = () => {
      if (listening) { recog.stop(); return; }
      stopSpeaking();
      notifyChat("");
      try {
        recog.start();
        listening = true;
        $("chatMic").classList.add("live");
      } catch (e) {
        notifyChat("Voice couldn't start. You can type instead.");
      }
    };
  }

  // ---------- wiring ----------
  function wire() {
    $("chatSend").onclick = () => send();
    $("chatInput").addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
    });
    $("chatNew").onclick = () => { stopSpeaking(); current = null; renderList(); render(); $("chatInput").focus(); };
    setupVoiceInput();
  }

  window.StudyChat = { speak, stopSpeaking };
  wire();
  renderList();
  render();
})();
