// Study Drawer - browser side. The server (server.js) talks to Claude.
(function () {
  "use strict";

  const TAB_NAMES = ["Notes", "Flashcards", "Quiz", "Stories", "Memory tricks", "Summary", "Key points", "Explain"];
  const ROLES = ["Student", "Teacher", "Parent", "Tutor", "Other"];
  const AGES = ["Under 10", "10-13", "14-17", "18-24", "25-44", "45+"];
  const GRADES = [...Array.from({ length: 12 }, (_, i) => `Grade ${i + 1}`), "College or university", "Adult learner", "Other"];
  const DEFAULTS = { profile: { role: "Student", age: "14-17", grade: "Grade 9" }, xp: 0, level: 1, history: [] };
  const STORE_KEY = "studyDrawer.js";
  const PDF_URL = "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js";
  const MAX_PHOTO_BYTES = 4_500_000;

  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };

  // ---------- state ----------
  let data = load();
  let activeTab = "Notes";
  let photo = null; // { base64, mediaType, name }
  const results = {}; // tab -> { topic, data }
  const awarded = new Set(); // XP given once per action in this session

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
      if (!saved) return structuredClone(DEFAULTS);
      return { ...structuredClone(DEFAULTS), ...saved, profile: { ...DEFAULTS.profile, ...(saved.profile || {}) } };
    } catch (e) {
      return structuredClone(DEFAULTS);
    }
  }

  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch (e) { notify("I couldn't save your progress in this browser."); }
  }

  function notify(text) { $("notice").textContent = text || ""; }

  // ---------- XP and levels ----------
  const xpNeeded = level => 100 + (level - 1) * 50;

  function addXp(points) {
    data.xp += points;
    let leveled = false;
    while (data.xp >= xpNeeded(data.level)) {
      data.xp -= xpNeeded(data.level);
      data.level += 1;
      leveled = true;
    }
    save();
    renderXp();
    if (leveled) notify(`Level up! You're now level ${data.level} 🎉`);
  }

  function awardOnce(key, points) {
    if (awarded.has(key)) return;
    awarded.add(key);
    addXp(points);
  }

  function renderXp() {
    const need = xpNeeded(data.level);
    const pct = Math.min(100, (data.xp / need) * 100);
    $("xpLevel").textContent = `Lv ${data.level}`;
    $("xpFill").style.width = pct + "%";
    $("xpKnob").style.left = pct + "%";
    $("xpText").textContent = `${data.xp} / ${need} XP`;
    $("levelText").textContent = `Level ${data.level}`;
  }

  // ---------- sidebar: who's studying ----------
  function chipGroup(id, options, field) {
    const box = $(id);
    box.innerHTML = "";
    options.forEach(opt => {
      const b = el("button", "pick" + (data.profile[field] === opt ? " on" : ""), opt);
      b.type = "button";
      b.onclick = () => { data.profile[field] = opt; save(); renderProfile(); };
      box.appendChild(b);
    });
  }

  function renderProfile() {
    chipGroup("pRole", ROLES, "role");
    chipGroup("pAge", AGES, "age");
    const select = $("pGrade");
    select.innerHTML = "";
    GRADES.forEach(g => {
      const o = el("option", "", g);
      o.value = g;
      if (g === data.profile.grade) o.selected = true;
      select.appendChild(o);
    });
  }

  function renderHistory() {
    const box = $("history");
    box.innerHTML = "";
    if (!data.history.length) {
      box.appendChild(el("div", "muted", "Your sessions will show up here."));
      return;
    }
    data.history.slice(0, 10).forEach(h => box.appendChild(el("div", "sidebar-item", `${h.when} · ${h.tab} · ${h.topic}`)));
  }

  // ---------- tabs ----------
  function renderTabs() {
    const bar = $("tabs");
    bar.innerHTML = "";
    TAB_NAMES.forEach(name => {
      const b = el("button", "tab" + (name === activeTab ? " on" : ""), name);
      b.onclick = () => { activeTab = name; renderTabs(); renderOutput(); };
      bar.appendChild(b);
    });
  }

  // ---------- rendering each tab's own look ----------
  function practice(questions) {
    const list = (questions || []).filter(q => q && q.q);
    if (!list.length) return null;
    const wrap = el("div");
    wrap.appendChild(el("h2", "", "Practice questions · tap to check"));
    list.forEach((q, i) => {
      const d = el("details");
      const s = el("summary", "", `${i + 1}. ${q.q}`);
      d.append(s, el("p", "", q.a || ""));
      wrap.appendChild(d);
    });
    return wrap;
  }

  function viewFlashcards(d, key) {
    const wrap = el("div");
    wrap.appendChild(el("p", "muted", "Tap a card to flip it."));
    const grid = el("div", "grid");
    (d.cards || []).forEach((c, i) => {
      const face = el("div", "flip");
      face.append(el("div", "", c.front || ""));
      let showingBack = false;
      face.onclick = () => {
        showingBack = !showingBack;
        face.className = "flip" + (showingBack ? " back" : "");
        face.innerHTML = "";
        const label = el("small", "", showingBack ? "Back" : "Front");
        face.append(label, el("div", "", showingBack ? (c.back || "") : (c.front || "")));
        if (showingBack) awardOnce(`${key}-flip-${i}`, 2);
      };
      face.prepend(el("small", "", "Front"));
      grid.appendChild(face);
    });
    wrap.appendChild(grid);
    const p = practice(d.questions);
    if (p) wrap.appendChild(p);
    return wrap;
  }

  function viewQuiz(d, key) {
    const wrap = el("div");
    const questions = d.questions || [];
    const score = el("p", "muted", `Score: 0 / ${questions.length}`);
    wrap.appendChild(score);
    let correct = 0;
    questions.forEach((q, qi) => {
      const card = el("div", "q");
      card.appendChild(el("h4", "", `${qi + 1}. ${q.q || ""}`));
      const why = el("p", "why hidden", q.why || "");
      why.style.display = "none";
      const options = Array.isArray(q.options) ? q.options : [];
      let answered = false;
      options.forEach((opt, oi) => {
        const b = el("button", "opt", `${String.fromCharCode(65 + oi)}. ${opt}`);
        b.onclick = () => {
          if (answered) return;
          answered = true;
          const ok = oi === Number(q.answer);
          b.classList.add(ok ? "right" : "wrong");
          card.querySelectorAll(".opt").forEach((other, idx) => {
            other.disabled = true;
            if (idx === Number(q.answer)) other.classList.add("right");
          });
          if (ok) { correct++; awardOnce(`${key}-correct-${qi}`, 10); }
          score.textContent = `Score: ${correct} / ${questions.length}`;
          why.style.display = "block";
        };
        card.appendChild(b);
      });
      card.appendChild(why);
      wrap.appendChild(card);
    });
    return wrap;
  }

  function viewNotes(d) {
    const wrap = el("div");
    (d.links || []).forEach(l => {
      if (!/^https:\/\//.test(l.url || "")) return;
      const card = el("div", "card");
      const a = el("a", "", l.title || l.url);
      a.href = l.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      card.append(a, el("p", "muted", l.why || ""));
      wrap.appendChild(card);
    });
    if (Array.isArray(d.needed) && d.needed.length) {
      wrap.appendChild(el("h2", "", "What you need for your grade and age"));
      const card = el("div", "card");
      d.needed.forEach(n => card.appendChild(el("p", "", `• ${n}`)));
      wrap.appendChild(card);
    }
    return wrap;
  }

  function viewStories(d) {
    const wrap = el("div");
    (d.stories || []).forEach(s => {
      const card = el("div", "card");
      card.append(el("h4", "", s.title || ""), el("p", "", s.text || ""), el("p", "muted", (s.concepts || []).join(" · ")));
      wrap.appendChild(card);
    });
    const p = practice(d.questions);
    if (p) wrap.appendChild(p);
    return wrap;
  }

  function viewMemory(d) {
    const wrap = el("div");
    (d.tricks || []).forEach(t => {
      const card = el("div", "card");
      card.append(el("div", "muted", String(t.type || "trick").toUpperCase()), el("h4", "", t.name || ""), el("p", "", t.trick || ""), el("p", "muted", t.why || ""));
      wrap.appendChild(card);
    });
    const p = practice(d.questions);
    if (p) wrap.appendChild(p);
    return wrap;
  }

  function viewSummary(d) {
    const wrap = el("div");
    String(d.summary || "").split(/\n{2,}/).forEach(par => wrap.appendChild(el("p", "", par)));
    const p = practice(d.questions);
    if (p) wrap.appendChild(p);
    return wrap;
  }

  function viewKeyPoints(d, key) {
    const wrap = el("div");
    wrap.appendChild(el("p", "muted", "Tick off each point as you get it."));
    (d.points || []).forEach((point, i) => {
      const label = el("label", "check");
      const box = el("input");
      box.type = "checkbox";
      box.onchange = () => {
        label.classList.toggle("done", box.checked);
        if (box.checked) awardOnce(`${key}-point-${i}`, 3);
      };
      label.append(box, el("span", "", point));
      wrap.appendChild(label);
    });
    const p = practice(d.questions);
    if (p) wrap.appendChild(p);
    return wrap;
  }

  function viewExplain(d) {
    const wrap = el("div");
    if (d.analogy) wrap.appendChild(el("p", "analogy", d.analogy));
    (d.steps || []).forEach((s, i) => {
      const row = el("div", "step");
      const body = el("div");
      body.append(el("h4", "", s.title || ""), el("p", "", s.text || ""));
      row.append(el("div", "num", String(i + 1)), body);
      wrap.appendChild(row);
    });
    const p = practice(d.questions);
    if (p) wrap.appendChild(p);
    return wrap;
  }

  function renderOutput() {
    const out = $("output");
    out.innerHTML = "";
    const saved = results[activeTab];
    if (!saved) {
      out.appendChild(el("p", "muted", "Pick a tab, paste your notes or topic, then press Make it."));
      return;
    }
    const key = `${activeTab}-${saved.topic.slice(0, 30)}`;
    const views = {
      Notes: () => viewNotes(saved.data),
      Flashcards: () => viewFlashcards(saved.data, key),
      Quiz: () => viewQuiz(saved.data, key),
      Stories: () => viewStories(saved.data),
      "Memory tricks": () => viewMemory(saved.data),
      Summary: () => viewSummary(saved.data),
      "Key points": () => viewKeyPoints(saved.data, key),
      Explain: () => viewExplain(saved.data),
    };
    out.appendChild(views[activeTab]());
    const pdf = el("button", "btn ghost", "⬇ Save as PDF");
    pdf.style.marginTop = "12px";
    pdf.onclick = () => savePdf(activeTab, saved);
    out.appendChild(pdf);
    if ("speechSynthesis" in window) {
      const listen = el("button", "btn ghost", "🔊 Listen");
      listen.style.marginTop = "12px";
      listen.style.marginLeft = "8px";
      listen.onclick = () => window.StudyChat && window.StudyChat.speak(out.innerText, listen);
      out.appendChild(listen);
    }
  }

  // ---------- making material ----------
  async function makeIt() {
    const topic = $("topic").value.trim();
    if (!topic && !photo) { notify("Paste your notes, type a topic, or add a photo first."); return; }
    const button = $("make");
    button.disabled = true;
    button.textContent = "Working on it…";
    notify("Working on it with you…");
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tab: activeTab,
          topic,
          profile: data.profile,
          photo: photo ? photo.base64 : null,
          mediaType: photo ? photo.mediaType : null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Something went wrong. Please try again.");
      const shownTopic = topic || (photo ? `Photo: ${photo.name}` : "Study Drawer");
      results[activeTab] = { topic: shownTopic, data: body };
      data.history.unshift({
        when: new Date().toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
        tab: activeTab,
        topic: shownTopic.slice(0, 40),
      });
      data.history = data.history.slice(0, 50);
      save();
      renderHistory();
      renderOutput();
      notify("Here you go! 🎉");
      addXp(20); // after the message, so a level-up notice isn't overwritten
    } catch (error) {
      notify(error.message || "Something went wrong. Please try again.");
    } finally {
      button.disabled = false;
      button.textContent = "Make it";
    }
  }

  // ---------- photo ----------
  function readPhoto(file) {
    if (!file) { photo = null; $("photoName").textContent = ""; return; }
    if (file.size > MAX_PHOTO_BYTES) { notify("That photo is too big. Try a smaller one."); $("photo").value = ""; return; }
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = String(reader.result).split(",")[1];
      photo = { base64, mediaType: file.type === "image/png" ? "image/png" : "image/jpeg", name: file.name };
      $("photoName").textContent = `Ready: ${file.name}`;
      notify("");
    };
    reader.readAsDataURL(file);
  }

  // ---------- save as PDF ----------
  let pdfLoading = null;
  function loadJsPdf() {
    if (window.jspdf && window.jspdf.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
    if (!pdfLoading) {
      pdfLoading = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = PDF_URL;
        s.onload = () => resolve(window.jspdf.jsPDF);
        s.onerror = () => reject(new Error("The PDF tool didn't load. Check your internet connection."));
        document.head.appendChild(s);
      });
    }
    return pdfLoading;
  }

  function flatten(value) {
    if (Array.isArray(value)) return value.map(flatten).join("\n");
    if (value && typeof value === "object") return Object.values(value).map(flatten).join("\n");
    return value === null || value === undefined || value === "" ? "" : String(value);
  }

  function pdfSafe(text) {
    return String(text)
      .replace(/[•]/g, "-").replace(/[’‘]/g, "'").replace(/[“”]/g, '"')
      .replace(/[–—]/g, "-").replace(/…/g, "...");
  }

  async function savePdf(tab, saved) {
    try {
      const JsPDF = await loadJsPdf();
      const doc = new JsPDF({ unit: "pt", format: "a4" });
      const margin = 48;
      const pageH = doc.internal.pageSize.getHeight();
      const width = doc.internal.pageSize.getWidth() - margin * 2;
      const title = pdfSafe(`${tab}: ${saved.topic.slice(0, 60)}`);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(18);
      const titleLines = doc.splitTextToSize(title, width);
      doc.text(titleLines, margin, margin);
      let y = margin + titleLines.length * 24 + 10;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(11);
      doc.splitTextToSize(pdfSafe(flatten(saved.data)), width).forEach(line => {
        if (y > pageH - margin) { doc.addPage(); y = margin; }
        doc.text(line, margin, y);
        y += 16;
      });
      const name = (`${tab}-${saved.topic.slice(0, 40)}`).replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "study-drawer";
      doc.save(`${name}.pdf`);
      addXp(5);
      notify("Your PDF is ready. Print it or keep it to study from.");
    } catch (error) {
      notify(error.message || "I couldn't make that PDF just now.");
    }
  }

  // ---------- start up ----------
  function wire() {
    $("make").onclick = makeIt;
    $("photo").onchange = e => readPhoto(e.target.files[0]);
    $("pGrade").onchange = e => { data.profile.grade = e.target.value; save(); };
    $("topic").addEventListener("keydown", e => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) makeIt();
    });
  }

  wire();
  renderProfile();
  renderTabs();
  renderXp();
  renderHistory();
  renderOutput();
})();
