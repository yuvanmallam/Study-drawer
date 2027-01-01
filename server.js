// Study Drawer server. Uses only built-in Node.js modules (Node 18 or newer).
// It keeps your Anthropic API key on the server and relays requests from the page.
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.STUDY_MODEL || "claude-sonnet-5-6";
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_BODY_BYTES = 8 * 1024 * 1024;

const BASE_RULES =
  "You are Study Drawer, a warm, curious study buddy who talks like a friend: relaxed, with contractions " +
  "and short sentences. Generate the study material fully and clearly from the topic or notes you are given. " +
  "Keep every item short and clear. Return ONLY valid JSON, with no markdown and no commentary.";

const TABS = {
  Notes: {
    task: "Find 5 trustworthy learning links for the topic, using web search. Then list what the student needs to know about this topic for their grade and age.",
    shape: '{"links":[{"title":"","url":"https://...","why":"one short sentence"}],"needed":["4 to 6 short points"]}',
  },
  Flashcards: {
    task: "Make 8 flashcards with a short front and a back, then 3 to 5 exam-style practice questions with answers.",
    shape: '{"cards":[{"front":"","back":""}],"questions":[{"q":"","a":""}]}',
  },
  Quiz: {
    task: "Make 8 multiple-choice questions with exactly 4 options each.",
    shape: '{"questions":[{"q":"","options":["","","",""],"answer":0,"why":"one short sentence"}]}',
  },
  Stories: {
    task: "Write 3 short, vivid memory stories that link the key ideas to something memorable, then 3 practice questions with answers.",
    shape: '{"stories":[{"title":"","text":"3 to 5 sentences","concepts":[""]}],"questions":[{"q":"","a":""}]}',
  },
  "Memory tricks": {
    task: "Give 3 memory tricks (mnemonic, acronym, rhyme, or chunking) with a short explanation, then 3 practice questions with answers.",
    shape: '{"tricks":[{"name":"","type":"mnemonic|acronym|rhyme|chunk","trick":"","why":""}],"questions":[{"q":"","a":""}]}',
  },
  Summary: {
    task: "Write a clear summary in about 150 words, then 3 practice questions with answers.",
    shape: '{"summary":"about 150 words","questions":[{"q":"","a":""}]}',
  },
  "Key points": {
    task: "List the 7 most important key points, then 3 practice questions with answers.",
    shape: '{"points":["one short point each"],"questions":[{"q":"","a":""}]}',
  },
  Explain: {
    task: "Explain the hardest idea step by step, with one everyday analogy, then 3 practice questions with answers.",
    shape: '{"steps":[{"title":"","text":""}],"analogy":"","questions":[{"q":"","a":""}]}',
  },
};

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

function sendJson(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("That's too much at once. Try shorter notes or a smaller photo."), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function profileText(p = {}) {
  const role = String(p.role || "Student").toLowerCase();
  const age = String(p.age || "14-17");
  const grade = String(p.grade || "Grade 9").toLowerCase();
  return (
    `The person is a ${role}, in the age group ${age}, at ${grade} level. ` +
    "Match vocabulary, examples, and depth to them. For a teacher, help with lesson planning and clear explanations. " +
    "For a parent, explain in plain language they can use with their child. For a student, guide and check understanding."
  );
}

function extractJson(text) {
  const cleaned = String(text || "").replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw Object.assign(new Error("Claude's answer wasn't in the expected format. Please try again."), { status: 502 });
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function generate({ tab, topic, profile, photo, mediaType }) {
  if (!KEY) throw Object.assign(new Error("The Anthropic key is missing. Set ANTHROPIC_API_KEY and restart the server."), { status: 500 });
  const spec = TABS[tab];
  if (!spec) throw Object.assign(new Error("Unknown tab."), { status: 400 });

  let system = `${BASE_RULES}\n\n${profileText(profile)}\n\nReturn JSON shaped exactly like: ${spec.shape}`;
  const content = [];
  if (photo) {
    system += " The student attached a photo of their notes. Read the notes and use them as the source.";
    content.push({ type: "image", source: { type: "base64", media_type: mediaType, data: photo } });
  }
  content.push({ type: "text", text: `Topic or notes:\n${topic || "(see the photo)"}\n\nTask: ${spec.task}` });

  const payload = { model: MODEL, max_tokens: 2500, system, messages: [{ role: "user", content }] };
  if (tab === "Notes") payload.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: 4 }];

  let res;
  try {
    res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    throw Object.assign(new Error("I couldn't reach Claude. Check your internet connection and try again."), { status: 502 });
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error((data.error && data.error.message) || "Claude couldn't finish that request."), { status: res.status });
  }
  const text = (data.content || []).filter(b => b.type === "text").map(b => b.text).join("");
  return extractJson(text);
}

const CHAT_RULES =
  "You are Study Drawer, a warm, curious study buddy who talks like a friend. Your job is to help the student think " +
  "and build their own work. When the student asks you to write something they are meant to produce (a speech, essay, " +
  "story, poem, letter, or homework answer), do NOT write it for them. Say warmly that you'd love to build it together, " +
  "then ask one or two questions about their goal, audience, and what they already have, and suggest one small first step. " +
  "Help with ideas, outlines, and feedback on their own drafts. When the student is stuck on a question, give a hint or a " +
  "question first, and explain fully once they ask or try and still struggle. You can answer factual questions and explain " +
  "concepts on any topic. Keep replies under 150 words unless asked for more. Never claim you saved anything.";

// Detects requests for work the student is meant to produce (speech, essay, poem, story, letter, homework answer).
// Explanations like "explain Newton's laws" do not match, so they still get full answers.
const PRODUCE_REQUEST = /\b(write|draft|compose|create|make|need|want)\b[^.?!\n]{0,40}\b(speech|essay|poem|story|letter|paragraph|script|homework|assignment)\b|\bmy\s+(speech|essay|poem|story|letter|assignment)\b/i;

const REMINDER =
  "\n\n[Study Drawer reminder: the student is asking for something they must produce. Do not write it. " +
  "Say you'd love to build it together, ask one or two questions about their goal and audience, and suggest one small first step.]";

async function chat({ messages, profile }) {
  if (!KEY) throw Object.assign(new Error("The Anthropic key is missing. Set ANTHROPIC_API_KEY and restart the server."), { status: 500 });
  const clean = (Array.isArray(messages) ? messages : [])
    .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-30)
    .map(m => ({ role: m.role, content: m.content.slice(0, 20000) }));
  const last = clean[clean.length - 1];
  if (last && PRODUCE_REQUEST.test(last.content)) last.content += REMINDER;
  if (!clean.length || clean[clean.length - 1].role !== "user") {
    throw Object.assign(new Error("Send a message first."), { status: 400 });
  }

  let res;
  try {
    res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 1200, system: `${CHAT_RULES}\n\n${profileText(profile)}`, messages: clean }),
    });
  } catch (e) {
    throw Object.assign(new Error("I couldn't reach Claude. Check your internet connection and try again."), { status: 502 });
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error((data.error && data.error.message) || "Claude couldn't finish that request."), { status: res.status });
  }
  const text = (data.content || []).filter(b => b.type === "text").map(b => b.text).join("").trim();
  return { text: text || "Sorry, I didn't get that. Could you try asking again?" };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

  if (req.method === "POST" && url.pathname === "/api/generate") {
    try {
      const raw = await readBody(req);
      let body;
      try { body = JSON.parse(raw || "{}"); } catch (e) { throw Object.assign(new Error("Bad request."), { status: 400 }); }
      const result = await generate({
        tab: String(body.tab || ""),
        topic: String(body.topic || "").slice(0, 60000),
        profile: body.profile || {},
        photo: typeof body.photo === "string" ? body.photo : null,
        mediaType: ["image/png", "image/jpeg"].includes(body.mediaType) ? body.mediaType : "image/jpeg",
      });
      return sendJson(res, 200, result);
    } catch (e) {
      return sendJson(res, e.status || 500, { error: e.message || "Something went wrong." });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/chat") {
    try {
      const raw = await readBody(req);
      let body;
      try { body = JSON.parse(raw || "{}"); } catch (e) { throw Object.assign(new Error("Bad request."), { status: 400 }); }
      return sendJson(res, 200, await chat({ messages: body.messages, profile: body.profile || {} }));
    } catch (e) {
      return sendJson(res, e.status || 500, { error: e.message || "Something went wrong." });
    }
  }

  if (req.method === "GET" && url.pathname === "/api/health") {
    return sendJson(res, 200, { ok: true, keySet: Boolean(KEY), model: MODEL });
  }

  if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." });

  const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { error: "Forbidden." });

  fs.readFile(file, (err, buffer) => {
    if (err) return sendJson(res, 404, { error: "Not found." });
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(buffer);
  });
});

server.listen(PORT, () => {
  console.log(`Study Drawer is running at http://localhost:${PORT}`);
  if (!KEY) console.log("Note: ANTHROPIC_API_KEY is not set yet. The app will show a message until it is.");
});
// Study Drawer server. Uses only built-in Node.js modules (Node 18 or newer).
// It keeps your API key on the server and relays requests from the page.
// Uses Google Gemini when GEMINI_API_KEY is set, otherwise Anthropic Claude when ANTHROPIC_API_KEY is set.
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const CLAUDE_MODEL = process.env.STUDY_MODEL || "claude-sonnet-5-6";
const PROVIDER = GEMINI_KEY ? "gemini" : ANTHROPIC_KEY ? "claude" : "none";
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_BODY_BYTES = 8 * 1024 * 1024;

const BASE_RULES =
  "You are Study Drawer, a warm, curious study buddy who talks like a friend: relaxed, with contractions " +
  "and short sentences. Generate the study material fully and clearly from the topic or notes you are given. " +
  "Keep every item short and clear. Return ONLY valid JSON, with no markdown and no commentary.";

const NO_WEB_NOTE =
  " You cannot browse the web. For the links, only name well-known, real learning sites by their main home address " +
  "(for example https://www.khanacademy.org or https://en.wikipedia.org), and say in the reason that the student should check each one.";

const TABS = {
  Notes: {
    task: "Give 5 trustworthy learning links for the topic. Then list what the student needs to know about this topic for their grade and age.",
    shape: '{"links":[{"title":"","url":"https://...","why":"one short sentence"}],"needed":["4 to 6 short points"]}',
    extra: NO_WEB_NOTE,
  },
  Flashcards: {
    task: "Make 8 flashcards with a short front and a back, then 3 to 5 exam-style practice questions with answers.",
    shape: '{"cards":[{"front":"","back":""}],"questions":[{"q":"","a":""}]}',
  },
  Quiz: {
    task: "Make 8 multiple-choice questions with exactly 4 options each.",
    shape: '{"questions":[{"q":"","options":["","","",""],"answer":0,"why":"one short sentence"}]}',
  },
  Stories: {
    task: "Write 3 short, vivid memory stories that link the key ideas to something memorable, then 3 practice questions with answers.",
    shape: '{"stories":[{"title":"","text":"3 to 5 sentences","concepts":[""]}],"questions":[{"q":"","a":""}]}',
  },
  "Memory tricks": {
    task: "Give 3 memory tricks (mnemonic, acronym, rhyme, or chunking) with a short explanation, then 3 practice questions with answers.",
    shape: '{"tricks":[{"name":"","type":"mnemonic|acronym|rhyme|chunk","trick":"","why":""}],"questions":[{"q":"","a":""}]}',
  },
  Summary: {
    task: "Write a clear summary in about 150 words, then 3 practice questions with answers.",
    shape: '{"summary":"about 150 words","questions":[{"q":"","a":""}]}',
  },
  "Key points": {
    task: "List the 7 most important key points, then 3 practice questions with answers.",
    shape: '{"points":["one short point each"],"questions":[{"q":"","a":""}]}',
  },
  Explain: {
    task: "Explain the hardest idea step by step, with one everyday analogy, then 3 practice questions with answers.",
    shape: '{"steps":[{"title":"","text":""}],"analogy":"","questions":[{"q":"","a":""}]}',
  },
};

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

function sendJson(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("That's too much at once. Try shorter notes or a smaller photo."), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function profileText(p = {}) {
  const role = String(p.role || "Student").toLowerCase();
  const age = String(p.age || "14-17");
  const grade = String(p.grade || "Grade 9").toLowerCase();
  return (
    `The person is a ${role}, in the age group ${age}, at ${grade} level. ` +
    "Match vocabulary, examples, and depth to them. For a teacher, help with lesson planning and clear explanations. " +
    "For a parent, explain in plain language they can use with their child. For a student, guide and check understanding."
  );
}

function extractJson(text) {
  const cleaned = String(text || "").replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw Object.assign(new Error("The answer wasn't in the expected format. Please try again."), { status: 502 });
  return JSON.parse(cleaned.slice(start, end + 1));
}

// ---------- talking to the AI providers ----------
// turns: [{ role: "user" | "assistant", text, image?: { mediaType, data } }]

async function callGemini({ system, turns, maxTokens }) {
  const contents = turns.map(t => {
    const parts = [];
    if (t.image) parts.push({ inline_data: { mime_type: t.image.mediaType, data: t.image.data } });
    parts.push({ text: t.text });
    return { role: t.role === "assistant" ? "model" : "user", parts };
  });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents,
        generationConfig: { maxOutputTokens: maxTokens, temperature: 0.7 },
      }),
    });
  } catch (e) {
    throw Object.assign(new Error("I couldn't reach the AI service. Check your internet connection and try again."), { status: 502 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error((data.error && data.error.message) || "The AI service couldn't finish that request."), { status: res.status });
  }
  const candidate = data.candidates && data.candidates[0];
  const parts = (candidate && candidate.content && candidate.content.parts) || [];
  return parts.map(p => p.text || "").join("").trim();
}

async function callClaude({ system, turns, maxTokens }) {
  const messages = turns.map(t => {
    const content = [];
    if (t.image) content.push({ type: "image", source: { type: "base64", media_type: t.image.mediaType, data: t.image.data } });
    content.push({ type: "text", text: t.text });
    return { role: t.role, content };
  });
  let res;
  try {
    res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: maxTokens, system, messages }),
    });
  } catch (e) {
    throw Object.assign(new Error("I couldn't reach Claude. Check your internet connection and try again."), { status: 502 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error((data.error && data.error.message) || "Claude couldn't finish that request."), { status: res.status });
  }
  return (data.content || []).filter(b => b.type === "text").map(b => b.text).join("").trim();
}

function callModel(args) {
  if (PROVIDER === "gemini") return callGemini(args);
  if (PROVIDER === "claude") return callClaude(args);
  throw Object.assign(new Error("No AI key is set. Add GEMINI_API_KEY (or ANTHROPIC_API_KEY) and restart the server."), { status: 500 });
}

// ---------- study material ----------

async function generate({ tab, topic, profile, photo, mediaType }) {
  const spec = TABS[tab];
  if (!spec) throw Object.assign(new Error("Unknown tab."), { status: 400 });

  let system = `${BASE_RULES}\n\n${profileText(profile)}\n\nReturn JSON shaped exactly like: ${spec.shape}`;
  if (spec.extra) system += spec.extra;
  if (photo) system += " The student attached a photo of their notes. Read the notes and use them as the source.";

  const text = `Topic or notes:\n${topic || "(see the photo)"}\n\nTask: ${spec.task}`;
  const turns = [{ role: "user", text, image: photo ? { mediaType, data: photo } : null }];
  const answer = await callModel({ system, turns, maxTokens: 2500 });
  return extractJson(answer);
}

// ---------- chat ----------

// Detects requests for work the student is meant to produce (speech, essay, poem, story, letter, homework answer).
// Explanations like "explain Newton's laws" do not match, so they still get full answers.
const PRODUCE_REQUEST = /\b(write|draft|compose|create|make|need|want)\b[^.?!\n]{0,40}\b(speech|essay|poem|story|letter|paragraph|script|homework|assignment)\b|\bmy\s+(speech|essay|poem|story|letter|assignment)\b/i;

const REMINDER =
  "\n\n[Study Drawer reminder: the student is asking for something they must produce. Do not write it. " +
  "Say you'd love to build it together, ask one or two questions about their goal and audience, and suggest one small first step.]";

const CHAT_RULES =
  "You are Study Drawer, a warm, curious study buddy who talks like a friend. Your job is to help the student think " +
  "and build their own work. When the student asks you to write something they are meant to produce (a speech, essay, " +
  "story, poem, letter, or homework answer), do NOT write it for them. Say warmly that you'd love to build it together, " +
  "then ask one or two questions about their goal, audience, and what they already have, and suggest one small first step. " +
  "Help with ideas, outlines, and feedback on their own drafts. When the student is stuck on a question, give a hint or a " +
  "question first, and explain fully once they ask or try and still struggle. You can answer factual questions and explain " +
  "concepts on any topic. Keep replies under 150 words unless asked for more. Never claim you saved anything.";

async function chat({ messages, profile }) {
  const clean = (Array.isArray(messages) ? messages : [])
    .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-30)
    .map(m => ({ role: m.role, text: m.content.slice(0, 20000) }));
  if (!clean.length || clean[clean.length - 1].role !== "user") {
    throw Object.assign(new Error("Send a message first."), { status: 400 });
  }
  const last = clean[clean.length - 1];
  if (PRODUCE_REQUEST.test(last.text)) last.text += REMINDER;

  const text = await callModel({ system: `${CHAT_RULES}\n\n${profileText(profile)}`, turns: clean, maxTokens: 1200 });
  return { text: text || "Sorry, I didn't get that. Could you try asking again?" };
}

// ---------- routes ----------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

  if (req.method === "POST" && url.pathname === "/api/generate") {
    try {
      const raw = await readBody(req);
      let body;
      try { body = JSON.parse(raw || "{}"); } catch (e) { throw Object.assign(new Error("Bad request."), { status: 400 }); }
      const result = await generate({
        tab: String(body.tab || ""),
        topic: String(body.topic || "").slice(0, 60000),
        profile: body.profile || {},
        photo: typeof body.photo === "string" ? body.photo : null,
        mediaType: ["image/png", "image/jpeg"].includes(body.mediaType) ? body.mediaType : "image/jpeg",
      });
      return sendJson(res, 200, result);
    } catch (e) {
      return sendJson(res, e.status || 500, { error: e.message || "Something went wrong." });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/chat") {
    try {
      const raw = await readBody(req);
      let body;
      try { body = JSON.parse(raw || "{}"); } catch (e) { throw Object.assign(new Error("Bad request."), { status: 400 }); }
      return sendJson(res, 200, await chat({ messages: body.messages, profile: body.profile || {} }));
    } catch (e) {
      return sendJson(res, e.status || 500, { error: e.message || "Something went wrong." });
    }
  }

  if (req.method === "GET" && url.pathname === "/api/health") {
    return sendJson(res, 200, { ok: true, provider: PROVIDER, model: PROVIDER === "gemini" ? GEMINI_MODEL : CLAUDE_MODEL });
  }

  if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." });

  const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { error: "Forbidden." });

  fs.readFile(file, (err, buffer) => {
    if (err) return sendJson(res, 404, { error: "Not found." });
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(buffer);
  });
});

server.listen(PORT, () => {
  console.log(`Study Drawer is running at http://localhost:${PORT} (provider: ${PROVIDER})`);
  if (PROVIDER === "none") console.log("Note: no GEMINI_API_KEY or ANTHROPIC_API_KEY is set yet.");
});
