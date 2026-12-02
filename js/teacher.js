import {
  auth, db, ref, get, update, push, increment, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  watch, serverNow, timerLeft, makeTimer, IDK, $, esc, money, activeTeamIds, membersOf, teamName
} from "./common.js";

// ------------------------------------------------------------------ state
let S = {}, teams = {}, players = {}, scores = {}, winner = null, secret = {};
let wagers = {}, wagerIn = {}, finalAnswers = {}, scoreLog = {};
let GAME = null, PKG = null, showLoader = true, started = false, winnerLoaded = false;

const DEFAULT_SETTINGS = {
  questionTime: 30, answerTime: 10, finalTime: 60, ddTime: 30,
  autoTimer: true, deduct: true, autoAnswer: true
};
const settings = () => ({ ...DEFAULT_SETTINGS, ...(S.settings || {}) });
const activeIds = () => activeTeamIds(teams, players, scores);
const up = obj => update(ref(db), obj).catch(err => { toast("⚠️ " + (err.code || err.message)); throw err; });

function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast"; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 2600);
}
const showOnly = id => ["login", "notAdmin", "app"].forEach(x => $(x).classList.toggle("hidden", x !== id));

// ------------------------------------------------------------------ auth
onAuthStateChanged(auth, async user => {
  if (!user || user.isAnonymous) { showOnly("login"); return; }
  let ok = false;
  try { ok = (await get(ref(db, `admins/${user.uid}`))).val() === true; } catch (e) { ok = false; }
  if (!ok) { $("myUid").textContent = user.uid; showOnly("notAdmin"); return; }
  showOnly("app");
  if (!started) { started = true; startApp(); }
});
$("loginForm").addEventListener("submit", async e => {
  e.preventDefault(); $("loginErr").textContent = "";
  try { await signInWithEmailAndPassword(auth, $("email").value.trim(), $("password").value); }
  catch (err) { $("loginErr").textContent = "Sign-in failed: " + (err.code || err.message); }
});
$("signOut").onclick = $("signOut2").onclick = () => signOut(auth).then(() => location.reload());

// ------------------------------------------------------------------ startup
async function startApp() {
  try { const saved = await idb.get("pkg"); if (saved && saved.game) usePackage(saved, true); } catch (e) { console.warn(e); }

  // first-time initialisation of the database
  const [st, tIdk, dd] = await Promise.all([get(ref(db, "state")), get(ref(db, `teams/${IDK}`)), get(ref(db, "secret/dd"))]);
  const init = {};
  if (!st.exists()) init.state = freshState(DEFAULT_SETTINGS);
  if (!tIdk.exists()) init[`teams/${IDK}`] = { name: "Team IDK", createdAt: 0, createdBy: "teacher" };
  if (!dd.exists()) init["secret/dd"] = genDD();
  if (Object.keys(init).length) await up(init);

  watch("state", v => { S = v || {}; publishBoard(); render(); });
  watch("teams", v => { teams = v || {}; render(); });
  watch("players", v => { players = v || {}; render(); });
  watch("scores", v => { scores = v || {}; render(); });
  watch("secret", v => { secret = v || {}; render(); });
  watch("wagers", v => { wagers = v || {}; render(); });
  watch("wagerIn", v => { wagerIn = v || {}; render(); });
  watch("finalAnswers", v => { finalAnswers = v || {}; render(); });
  watch("scoreLog", v => { scoreLog = v || {}; render(); });
  watch("buzz/winner", v => {
    const isNew = v && v.uid && (!winner || winner.t !== v.t || winner.uid !== v.uid);
    winner = v;
    if (winnerLoaded && isNew && S.phase === "question") onBuzz();
    winnerLoaded = true;
    render();
  });
  requestAnimationFrame(tickTimer);
}

function freshState(st) {
  return {
    phase: "lobby", round: 0, used: null, clue: null, control: null, buzzOpen: false,
    stage: null, firstTeam: null, locked: null, ddWager: null, ddTeam: null, showAnswer: false,
    clueText: null, answerText: null, final: null,
    timer: makeTimer((st && st.questionTime) || 30, false),
    settings: st || DEFAULT_SETTINGS,
    board: GAME ? boardSummary() : null
  };
}

function genDD() {
  const rounds = GAME ? GAME.rounds : [{ categories: Array(6).fill(0), values: Array(5).fill(0) }, { categories: Array(6).fill(0), values: Array(5).fill(0) }];
  const out = {};
  rounds.forEach((r, ri) => {
    const nCats = r.categories.length, nRows = r.values.length;
    const want = Math.min(ri === 0 ? 1 : 2, nCats);
    const cats = [...Array(nCats).keys()].sort(() => Math.random() - 0.5).slice(0, want);
    out[ri] = cats.map(c => `${c}_${Math.floor(Math.random() * nRows)}`);
  });
  return out;
}
function ddValid() {
  if (!GAME || !secret.dd) return false;
  return GAME.rounds.every((r, ri) => (secret.dd[ri] || []).every(k => {
    const [c, row] = k.split("_").map(Number);
    return c < r.categories.length && row < r.values.length;
  }));
}

// ================================================================== QUESTIONS FILE LOADING
const idb = {
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open("chemJeopardy", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  },
  async get(k) {
    const d = await this.open();
    return new Promise((res, rej) => { const q = d.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  },
  async set(k, v) {
    const d = await this.open();
    return new Promise((res, rej) => { const t = d.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  }
};

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp" };
const extOf = p => (p.split(".").pop() || "").toLowerCase();
const normPath = p => String(p).replace(/\\/g, "/").replace(/^\.?\//, "").toLowerCase();

function setFileStatus(html, warn) {
  $("qFileStatus").innerHTML = html;
  $("qFileStatus").classList.toggle("warn", !!warn);
}

async function filesFromList(list) {
  return [...list].map(f => ({ path: f.webkitRelativePath || f.name, blob: f }));
}
async function filesFromDrop(dt) {
  const entries = [...(dt.items || [])].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entries.length) return filesFromList(dt.files);
  const out = [];
  async function walk(entry, prefix) {
    if (entry.isFile) {
      const f = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ path: prefix + entry.name, blob: f });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const e of batch) await walk(e, prefix + entry.name + "/");
      } while (batch.length);
    }
  }
  for (const e of entries) await walk(e, "");
  return out;
}
async function expandZips(files) {
  const out = [];
  for (const f of files) {
    if (extOf(f.path) !== "zip") { out.push(f); continue; }
    if (!window.JSZip) throw new Error("Zip support didn't load (check the internet connection), or upload the folder instead.");
    const zip = await window.JSZip.loadAsync(f.blob);
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir || name.startsWith("__MACOSX/") || /(^|\/)\._/.test(name)) continue;
      const blob = await entry.async("blob");
      out.push({ path: name, blob: MIME[extOf(name)] ? new Blob([blob], { type: MIME[extOf(name)] }) : blob });
    }
  }
  return out;
}

function parseQuestions(text) {
  text = text.replace(/^﻿/, "");
  try { const j = JSON.parse(text); return j.GAME_DATA || j; } catch (e) { /* not JSON → run as JS */ }
  const fakeWindow = {};
  // This is the teacher's own file, run in the teacher's own browser.
  new Function("window", text)(fakeWindow);
  if (!fakeWindow.GAME_DATA) throw new Error("The questions file must contain  window.GAME_DATA = { ... }");
  return fakeWindow.GAME_DATA;
}

function normalize(g) {
  if (!g || !Array.isArray(g.rounds) || !g.rounds.length) throw new Error("No rounds found in the questions file.");
  g.title = g.title || "Chemistry 101 Jeopardy";
  g.rounds = g.rounds.map((r, ri) => {
    const values = Array.isArray(r.values) && r.values.length ? r.values.map(Number) : [200, 400, 600, 800, 1000].map(v => v * (ri + 1));
    const categories = (r.categories || []).map((c, ci) => ({
      name: (c && c.name) || `Topic ${ci + 1}`,
      clues: values.map((_, i) => ({ q: "", a: "", img: "", aImg: "", ...((c && c.clues && c.clues[i]) || {}) }))
    }));
    if (!categories.length) throw new Error(`Round ${ri + 1} has no categories.`);
    return { name: r.name || `Round ${ri + 1}`, values, categories };
  });
  g.final = { category: "Final Jeopardy", q: "", a: "", img: "", aImg: "", ...(g.final || {}) };
  return g;
}

async function compressImage(blob, name) {
  const type = blob.type || MIME[extOf(name)] || "image/png";
  const url = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let w = img.naturalWidth || 1200, h = img.naturalHeight || 900;
    const scale = Math.min(1, 1600 / w, 1200 / h);       // fit inside 1600×1200, never enlarge
    w = Math.max(1, Math.round(w * scale)); h = Math.max(1, Math.round(h * scale));
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d");
    x.fillStyle = "#fff"; x.fillRect(0, 0, w, h);          // transparent PNGs → white background
    x.drawImage(img, 0, 0, w, h);
    let out = c.toDataURL("image/webp", 0.85);
    if (!out.startsWith("data:image/webp")) out = c.toDataURL("image/jpeg", 0.85);
    if (out.length > 700000) out = c.toDataURL("image/jpeg", 0.7);
    return out;
  } finally { URL.revokeObjectURL(url); }
}

async function resolveImages(g, files, report) {
  const list = files.filter(f => MIME[extOf(f.path)]);
  const byPath = new Map(list.map(f => [normPath(f.path), f]));
  const find = r => {
    const n = normPath(r);
    if (byPath.has(n)) return byPath.get(n);
    for (const [p, f] of byPath) if (p.endsWith("/" + n)) return f;
    const base = n.split("/").pop();
    for (const [p, f] of byPath) if (p.split("/").pop() === base) return f;
    return null;
  };
  const cache = new Map();
  const conv = async (r, where) => {
    if (!r) return "";
    if (/^(https?:|data:)/i.test(r)) return r;
    const f = find(r);
    if (!f) { report.missing.push(`${where}: ${r}`); return r; }
    if (!cache.has(f.path)) {
      setFileStatus(`Shrinking images… ${cache.size + 1}`);
      try { cache.set(f.path, await compressImage(f.blob, f.path)); }
      catch (e) { report.missing.push(`${where}: ${r} (could not read image)`); cache.set(f.path, ""); }
    }
    report.images++;
    return cache.get(f.path);
  };
  for (const [ri, r] of g.rounds.entries())
    for (const cat of r.categories)
      for (const [i, cl] of cat.clues.entries()) {
        const where = `R${ri + 1} ${cat.name} $${r.values[i]}`;
        cl.img = await conv(cl.img, where);
        cl.aImg = await conv(cl.aImg, where + " (answer)");
      }
  g.final.img = await conv(g.final.img, "Final");
  g.final.aImg = await conv(g.final.aImg, "Final (answer)");
}

async function loadFromFiles(files, label) {
  setFileStatus("Loading…");
  try {
    files = await expandZips(files);
    const qfs = files.filter(f => /\.(js|json)$/i.test(f.path) && !/node_modules|firebase-config/i.test(f.path));
    const qf = qfs.find(f => /^questions/i.test(f.path.split("/").pop())) || qfs[0];
    if (!qf) throw new Error("No questions.js (or .json) found in what you uploaded.");
    const g = normalize(parseQuestions(await qf.blob.text()));
    const report = { images: 0, missing: [] };
    await resolveImages(g, files, report);
    const pkg = { game: g, source: `${label}: ${qf.path}`, loadedAt: Date.now(), report };
    try { await idb.set("pkg", pkg); } catch (e) { toast("Loaded, but couldn't save on this device (storage full?)"); }
    usePackage(pkg);
  } catch (e) {
    console.error(e);
    setFileStatus("❌ " + esc(e.message), true);
  }
}

async function loadDefault() {
  setFileStatus("Loading questions.js from the website…");
  try {
    const res = await fetch("questions.js", { cache: "no-store" });
    if (!res.ok) throw new Error("questions.js not found on the website");
    const g = normalize(parseQuestions(await res.text()));
    const pkg = { game: g, source: "Website: questions.js (public)", loadedAt: Date.now(), report: { images: 0, missing: [] } };
    try { await idb.set("pkg", pkg); } catch (e) {}
    usePackage(pkg);
  } catch (e) { setFileStatus("❌ " + esc(e.message), true); }
}

function usePackage(pkg, fromSaved) {
  PKG = pkg; GAME = pkg.game; showLoader = false;
  let total = 0, filled = 0;
  GAME.rounds.forEach(r => r.categories.forEach(c => c.clues.forEach(cl => { total++; if (cl.q || cl.img) filled++; })));
  const finalOk = GAME.final.q || GAME.final.img;
  const rep = pkg.report || { images: 0, missing: [] };
  setFileStatus(`✅ <b>${esc(pkg.source)}</b>${fromSaved ? " <span class='muted'>(saved on this device)</span>" : ""}<br>
    ${filled}/${total} clues filled · Final ${finalOk ? "✔" : "empty"} · ${rep.images} image(s) loaded`, filled < total || rep.missing.length);
  $("qFileReport").innerHTML = rep.missing.length
    ? `<b style="color:var(--bad)">Images not found in your upload (will try the website's /images folder):</b><br>${rep.missing.map(esc).join("<br>")}`
    : "";
  publishBoard();
  if (started && secret.dd && !ddValid()) up({ "secret/dd": genDD() });
  render();
}

function boardSummary() {
  return {
    title: GAME.title,
    rounds: GAME.rounds.map(r => ({ name: r.name, values: r.values, cats: r.categories.map(c => c.name) }))
  };
}
function publishBoard() {
  if (!GAME || !started || !S.phase) return;
  const b = boardSummary();
  if (JSON.stringify(b) !== JSON.stringify(S.board || null)) up({ "state/board": b }).catch(() => {});
}

// file UI
$("fileIn").onchange = async e => { if (e.target.files.length) await loadFromFiles(await filesFromList(e.target.files), "Uploaded"); e.target.value = ""; };
$("folderIn").onchange = async e => { if (e.target.files.length) await loadFromFiles(await filesFromList(e.target.files), "Folder"); e.target.value = ""; };
$("useDefault").onclick = () => { if (!GAME || confirm("Replace the loaded questions with the public questions.js from the website?")) loadDefault(); };
const dz = $("dropZone");
["dragenter", "dragover"].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.style.background = "#eef2ff"; }));
["dragleave", "drop"].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.style.background = ""; }));
dz.addEventListener("drop", async e => { await loadFromFiles(await filesFromDrop(e.dataTransfer), "Dropped"); });

// ================================================================== HELPERS FOR CURRENT CLUE
function cur() {
  const c = S.clue;
  if (!c || !GAME) return null;
  const round = GAME.rounds[c.round], cat = round && round.categories[c.cat];
  if (!cat) return null;
  return { c, round, cat, clue: cat.clues[c.row] || {}, value: c.value };
}
const curValue = () => (S.stage === "dd" && S.ddWager != null ? S.ddWager : (S.clue ? S.clue.value : 0));

function addScore(team, delta, reason, u) {
  const own = !u; u = u || {};
  if (!team || !delta) return u;
  const k = push(ref(db, "scoreLog")).key;
  u[`scores/${team}`] = increment(delta);
  u[`scoreLog/${k}`] = { team, delta, reason: reason || "", t: serverNow() };
  if (own) up(u);
  return u;
}
function pausedTimer() { const t = S.timer || makeTimer(30, false); return { ...t, running: false, endsAt: null, remaining: timerLeft(t) }; }

function answerUpdates(on, clue) {
  if (!on) return { "state/showAnswer": false };
  return {
    "state/showAnswer": true,
    "state/answerText": { a: clue.a || "", hasAImg: !!clue.aImg },
    "media/current/a": clue.aImg || null
  };
}
function resolveU(controlTeam, u) {
  u["state/stage"] = "done";
  u["state/buzzOpen"] = false;
  u["state/timer"] = pausedTimer();
  if (controlTeam) u["state/control"] = controlTeam;
  const k = cur();
  if (settings().autoAnswer && k) Object.assign(u, answerUpdates(true, k.clue));
  return u;
}
// After the steal round fails/passes: unlock EVERY team and reopen buzzers (anyone may buzz & confer).
function goOpenU(u) {
  u["state/stage"] = "open";
  u["state/locked"] = null;
  u["state/buzzOpen"] = true;
  u["buzz/winner"] = null;
  const st = settings();
  if (st.autoTimer && st.answerTime > 0) u["state/timer"] = makeTimer(st.answerTime, true);
  return u;
}

function onBuzz() {
  const st = settings();
  const u = { "state/buzzOpen": false };
  if (st.answerTime > 0) u["state/timer"] = makeTimer(st.answerTime, true);
  else if (S.timer && S.timer.running) u["state/timer"] = pausedTimer();
  up(u);
}

// ================================================================== ACTIONS
const ACT = {
  // ---------- board ----------
  pick(d) {
    if (!GAME) return toast("Load the questions first.");
    const c = +d.c, r = +d.r, round = S.round || 0, key = `${c}_${r}`;
    if (S.used && S.used[round] && S.used[round][key] && !confirm("This clue was already played. Open it again?")) return;
    const dd = ((secret.dd && secret.dd[round]) || []).includes(key);
    const clue = GAME.rounds[round].categories[c].clues[r];
    const st = settings();
    up({
      "state/phase": "preview",
      "state/clue": { round, cat: c, row: r, value: GAME.rounds[round].values[r], dd },
      "state/stage": dd ? "dd" : "solo",
      "state/firstTeam": null, "state/locked": null, "state/buzzOpen": false, "state/showAnswer": false,
      "state/ddWager": null, "state/ddTeam": dd ? (S.control || activeIds()[0] || null) : null,
      "state/clueText": null, "state/answerText": null,
      "state/timer": makeTimer(clue.time || (dd ? st.ddTime : st.questionTime), false),
      "buzz/winner": null, "media/current": null
    });
    window.scrollTo(0, 0);
  },
  cancelPick() { up(backToBoardU(false)); },
  backToBoard() { up(backToBoardU(true)); },

  // ---------- question ----------
  showQ() {
    const k = cur(); if (!k) return;
    const st = settings();
    const u = {
      "state/phase": "question",
      "state/clueText": { q: k.clue.q || "", cat: k.cat.name, value: k.value, hasImg: !!k.clue.img },
      "media/current": { q: k.clue.img || null, a: null }
    };
    // Buzzers stay CLOSED while the teacher reads; the timer starts when buzzers open.
    u["state/buzzOpen"] = false;
    u["state/timer"] = makeTimer(k.clue.time || st.questionTime, false);
    up(u);
  },
  showDD() {
    const k = cur(); if (!k) return;
    up({ "state/phase": "dd_splash", "state/clueText": { q: "", cat: k.cat.name, value: k.value, hasImg: false } });
  },
  ddShowQ() {
    const k = cur(); if (!k) return;
    const team = $("ddTeamSel").value;
    const amt = Math.floor(Number($("ddWagerIn").value));
    const max = ddMax(team);
    $("ddErr").textContent = "";
    if (!team || !teams[team]) return ($("ddErr").textContent = "Pick the team.");
    if (!Number.isFinite(amt) || amt < 0 || $("ddWagerIn").value === "") return ($("ddErr").textContent = "Enter a wager.");
    if (amt > max) return ($("ddErr").textContent = `Max wager is ${money(max)}.`);
    const st = settings();
    const u = {
      "state/phase": "question", "state/stage": "dd", "state/ddTeam": team, "state/ddWager": amt,
      "state/clueText": { q: k.clue.q || "", cat: k.cat.name, value: k.value, hasImg: !!k.clue.img },
      "media/current": { q: k.clue.img || null, a: null }
    };
    if (st.autoTimer) u["state/timer"] = makeTimer(k.clue.time || st.ddTime, true);
    up(u);
  },
  openBuzz() {
    const k = cur(), st = settings();
    const u = { "buzz/winner": null, "state/buzzOpen": true };
    if (st.autoTimer && k) {
      const sec = S.stage === "solo" ? (k.clue.time || st.questionTime) : (st.answerTime || 10);
      u["state/timer"] = makeTimer(sec, true);
    }
    up(u);
  },
  closeBuzz() { up({ "state/buzzOpen": false }); },

  correct() {
    const k = cur(); if (!k) return;
    const u = {};
    if (S.stage === "dd") {
      addScore(S.ddTeam, +(S.ddWager || 0), `Daily Double ✓ ${k.cat.name}`, u);
      return up(resolveU(S.ddTeam, u));
    }
    const team = winner && winner.team;
    if (!team) return;
    addScore(team, +k.value, `✓ ${k.cat.name} $${k.value}`, u);
    up(resolveU(team, u));
  },
  wrong() {
    const k = cur(); if (!k) return;
    const st = settings(), u = {};
    if (S.stage === "dd") {
      addScore(S.ddTeam, -(S.ddWager || 0), `Daily Double ✗ ${k.cat.name}`, u);
      return up(resolveU(null, u));
    }
    const team = winner && winner.team;
    if (!team) return;
    if (st.deduct) addScore(team, -k.value, `✗ ${k.cat.name} $${k.value}${S.stage === "open" ? " (open round)" : ""}`, u);
    const locked = { ...(S.locked || {}), [team]: true };
    const first = S.stage === "solo" ? team : S.firstTeam;
    u["state/locked"] = locked;
    u["state/firstTeam"] = first;
    const remaining = activeIds().filter(id => !locked[id]);
    if (remaining.length) {
      u["state/stage"] = S.stage === "open" ? "open" : "steal";
      u["buzz/winner"] = null;
      u["state/buzzOpen"] = true;
      if (st.autoTimer) u["state/timer"] = makeTimer(st.answerTime || 10, true);
    } else if (S.stage === "open") resolveU(null, u);
    else goOpenU(u);
    up(u);
  },
  nobody() {           // nobody (else) buzzes
    const u = {};
    if (S.stage === "steal") goOpenU(u); else resolveU(null, u);
    up(u);
  },
  toggleAnswer() {
    const k = cur(); if (!k) return;
    up(answerUpdates(!S.showAnswer, k.clue));
  },
  score(d) {
    const amt = d.kind === "v" ? curValue() : Math.abs(Number($(d.src || "customAmt").value) || 0);
    if (!amt) return toast("Amount is 0");
    addScore(d.team, d.sign === "-" ? -amt : amt, "manual");
  },
  undo() {
    const keys = Object.keys(scoreLog).sort();
    const k = keys[keys.length - 1]; if (!k) return;
    const e = scoreLog[k];
    up({ [`scores/${e.team}`]: increment(-e.delta), [`scoreLog/${k}`]: null });
    toast(`Undid ${e.delta > 0 ? "+" : ""}${e.delta} for ${teamName(teams, e.team)}`);
  },

  // ---------- teams ----------
  addTeam() {
    const n = (prompt("New team name:") || "").trim().slice(0, 24); if (!n) return;
    const id = push(ref(db, "teams")).key;
    up({ [`teams/${id}`]: { name: n, createdAt: serverNow(), createdBy: "teacher" } });
  },
  rename(d) {
    const n = (prompt("Rename team:", teamName(teams, d.team)) || "").trim().slice(0, 24); if (!n) return;
    up({ [`teams/${d.team}/name`]: n });
  },
  delTeam(d) {
    if (!confirm(`Delete ${teamName(teams, d.team)}? Its players move to Team IDK and its score is removed.`)) return;
    const u = { [`teams/${d.team}`]: null, [`scores/${d.team}`]: null };
    membersOf(d.team, players).forEach(p => { u[`players/${p.uid}/team`] = IDK; });
    up(u);
  },
  cleanDupes() {
    const u = {}, byName = {};
    Object.entries(players).forEach(([id, p]) => { const n = (p.name || "").trim().toLowerCase(); (byName[n] = byName[n] || []).push([id, p]); });
    Object.values(byName).forEach(list => {
      if (list.length < 2) return;
      // keep the online one (or the newest), remove the other offline copies
      list.sort((a, b) => (b[1].online === true) - (a[1].online === true) || (b[1].joinedAt || 0) - (a[1].joinedAt || 0));
      list.slice(1).forEach(([id, p]) => { if (!p.online) u[`players/${id}`] = null; });
    });
    const n = Object.keys(u).length;
    if (!n) return toast("No offline duplicates found");
    if (confirm(`Remove ${n} offline duplicate player(s)?`)) up(u);
  },
  kick(d) { if (confirm(`Remove ${players[d.uid] && players[d.uid].name}?`)) up({ [`players/${d.uid}`]: null }); },

  // ---------- game flow ----------
  start() {
    if (!GAME) return toast("Load the questions first.");
    up({ "state/phase": "board", "state/control": S.control || activeIds()[0] || null, "state/buzzOpen": false, "buzz/winner": null });
  },
  practiceOpen() { up({ "buzz/winner": null, "state/buzzOpen": true }); },
  practiceClose() { up({ "buzz/winner": null, "state/buzzOpen": false }); },
  dj() {
    if (!GAME || GAME.rounds.length < 2) return toast("No Double Jeopardy round in the questions file.");
    if (!confirm("Start Double Jeopardy? (The team with the lowest score picks first.)")) return;
    const ids = activeIds().sort((a, b) => (scores[a] || 0) - (scores[b] || 0));
    up({ ...backToBoardU(false), "state/phase": "dj_splash", "state/round": 1, "state/control": ids[0] || null });
  },
  djBoard() { up({ "state/phase": "board" }); },
  backR1() { if (confirm("Go back to the Round 1 board?")) up({ ...backToBoardU(false), "state/round": 0 }); },
  lobby() { up({ ...backToBoardU(false), "state/phase": "lobby" }); },
  reset() { if (confirm("Start a NEW game? Scores and the board reset; teams and players stay.")) resetGame(false); },
  fullReset() { if (confirm("FULL reset? Everyone is removed and must re-join.")) resetGame(true); },

  // ---------- final ----------
  final() {
    if (!GAME) return toast("Load the questions first.");
    if (!confirm("Go to Final Jeopardy?")) return;
    const st = settings();
    up({
      ...backToBoardU(false),
      "state/phase": "final_wager",
      "state/final": { category: GAME.final.category || "Final Jeopardy", current: null, shown: null },
      "state/timer": makeTimer(GAME.final.time || st.finalTime, false),
      wagers: null, wagerIn: null, finalAnswers: null
    });
  },
  fShowQ() {
    const missing = activeIds().filter(id => !wagerIn[id] && (scores[id] || 0) !== 0).map(id => teamName(teams, id));
    if (missing.length && !confirm(`No wager yet from: ${missing.join(", ")} (they'll be $0). Show the question?`)) return;
    const st = settings(), f = GAME.final;
    const u = {
      "state/phase": "final_question",
      "state/clueText": { q: f.q || "", cat: f.category, value: "", hasImg: !!f.img },
      "media/current": { q: f.img || null, a: null }
    };
    if (st.autoTimer) u["state/timer"] = makeTimer(f.time || st.finalTime, true);
    up(u);
  },
  fToReveal() { up({ "state/phase": "final_reveal", "state/timer": pausedTimer() }); },
  fReveal(d) {
    const prev = (S.final && S.final.shown && S.final.shown[d.team]) || {};
    up({
      "state/final/current": d.team,
      [`state/final/shown/${d.team}`]: { answer: finalAnswers[d.team] || "", wager: (wagers[d.team] && wagers[d.team].amount) || 0, result: prev.result || null }
    });
  },
  fRight(d) { finalResult(d.team, "right"); },
  fWrong(d) { finalResult(d.team, "wrong"); },
  fToggleAnswer() { up(answerUpdates(!S.showAnswer, GAME.final)); },
  fScores() { up({ "state/phase": "final_scores" }); },
  fBack() { up({ "state/phase": "final_reveal" }); },
  fExit() { up({ "state/phase": "board", "state/final": null }); }
};

function finalResult(team, result) {
  const w = (wagers[team] && wagers[team].amount) || 0;
  const u = {
    "state/final/current": team,
    [`state/final/shown/${team}`]: { answer: finalAnswers[team] || "", wager: w, result }
  };
  addScore(team, result === "right" ? w : -w, `Final ${result === "right" ? "✓" : "✗"}`, u);
  up(u);
}

function backToBoardU(markUsed) {
  const c = S.clue;
  const u = {
    "state/phase": "board", "state/clue": null, "state/stage": null, "state/locked": null, "state/firstTeam": null,
    "state/buzzOpen": false, "state/showAnswer": false, "state/clueText": null, "state/answerText": null,
    "state/ddWager": null, "state/ddTeam": null, "state/timer": makeTimer(settings().questionTime, false),
    "buzz/winner": null, "media/current": null
  };
  if (markUsed && c) u[`state/used/${c.round}/${c.cat}_${c.row}`] = true;
  return u;
}

function resetGame(full) {
  const u = {
    state: freshState(settings()), scores: null, scoreLog: null, buzz: null,
    wagers: null, wagerIn: null, finalAnswers: null, media: null, "secret/dd": genDD()
  };
  if (full) {
    u.players = null;
    u.teams = { [IDK]: { name: "Team IDK", createdAt: 0, createdBy: "teacher" } };
  }
  up(u).then(() => toast("New game ready"));
}

function ddMax(team) {
  const r = GAME && GAME.rounds[(S.clue && S.clue.round) || 0];
  const top = r ? Math.max(...r.values) : 1000;
  return Math.max(scores[team] || 0, top);
}

// delegated click handler for every [data-act] button
document.addEventListener("click", e => {
  const b = e.target.closest("[data-act]");
  if (!b || b.disabled) return;
  const fn = ACT[b.dataset.act];
  if (fn) fn(b.dataset);
});
// static buttons
const bind = (id, act) => { $(id).onclick = () => ACT[act](); };
bind("btnStart", "start"); bind("btnDJ", "dj"); bind("btnFinal", "final"); bind("btnBackR1", "backR1");
bind("btnLobby", "lobby"); bind("btnReset", "reset"); bind("btnFullReset", "fullReset");

$("controlSel").onchange = e => up({ "state/control": e.target.value || null });
document.addEventListener("change", e => {
  const s = e.target;
  if (s.dataset && s.dataset.move) up({ [`players/${s.dataset.move}/team`]: s.value });
  if (s.dataset && s.dataset.set) {
    const v = s.type === "checkbox" ? s.checked : Math.max(0, Number(s.value) || 0);
    up({ [`state/settings/${s.dataset.set}`]: v });
  }
});
$("ddTeamSel").onchange = () => { $("ddMax").textContent = `(0 – ${money(ddMax($("ddTeamSel").value))})`; };
$("ddTrue").onclick = () => { $("ddWagerIn").value = ddMax($("ddTeamSel").value); };
$("customAmt2").value = 100;

// timer controls
function setTimer(t) { up({ "state/timer": t }); }
$("tToggle").onclick = () => {
  const t = S.timer || makeTimer(30, false);
  if (t.running && timerLeft(t) > 0) setTimer(pausedTimer());
  else { const rem = timerLeft(t) || (t.duration || 30) * 1000; setTimer({ ...t, running: true, endsAt: serverNow() + rem, remaining: rem }); }
};
document.querySelectorAll("[data-t]").forEach(b => b.onclick = () => setTimer(makeTimer(+b.dataset.t, true)));
$("tPlus").onclick = () => {
  const t = S.timer || makeTimer(0, false), left = timerLeft(t) + 10000;
  const duration = Math.max(t.duration || 0, Math.ceil(left / 1000));
  setTimer(t.running ? { ...t, duration, endsAt: serverNow() + left, remaining: left } : { ...t, duration, remaining: left });
};
$("tReset").onclick = () => setTimer(makeTimer((S.timer && S.timer.duration) || 30, false));
function tickTimer() {
  const t = S.timer;
  if (t) {
    const left = timerLeft(t);
    $("timerText").textContent = Math.ceil(left / 1000) + "s";
    $("timerText").classList.toggle("low", left <= 5000);
    const running = t.running && left > 0;
    $("tToggle").textContent = running ? "Pause" : "Start";
    $("tToggle").className = running ? "warn" : "ok";
  }
  requestAnimationFrame(tickTimer);
}

// ================================================================== RENDER
const timerCard = $("timerCard"), timerHome = timerCard.parentElement;

function render() {
  if (!started) return;
  const ph = S.phase || "lobby";
  const view = ["preview", "dd_splash", "question"].includes(ph) ? "questionView" : ph.startsWith("final_") ? "finalView" : "mainView";
  ["mainView", "questionView", "finalView"].forEach(v => $(v).classList.toggle("hidden", v !== view));
  const r = S.round || 0;
  $("roundPill").textContent = GAME ? `R${r + 1}: ${GAME.rounds[r] ? GAME.rounds[r].name : ""}` : "";
  if (view === "mainView") renderMain();
  if (view === "questionView") { if (timerCard.parentElement !== timerHome) timerHome.prepend(timerCard); renderQuestion(); }
  if (view === "finalView") { if (timerCard.parentElement !== $("fTimerSlot")) $("fTimerSlot").appendChild(timerCard); renderFinal(); }
}

function scoreRowsHTML(withValue) {
  const ids = activeIds();
  if (!ids.length) return `<p class="muted">No teams with players yet.</p>`;
  const v = curValue();
  return ids.map(id => {
    const sc = scores[id] || 0;
    const btns = withValue
      ? `<button class="small bad" data-act="score" data-team="${id}" data-sign="-" data-kind="v">−${v}</button>
         <button class="small ok" data-act="score" data-team="${id}" data-sign="+" data-kind="v">+${v}</button>
         <button class="small secondary" data-act="score" data-team="${id}" data-sign="-" data-kind="c" data-src="customAmt2">− custom</button>
         <button class="small secondary" data-act="score" data-team="${id}" data-sign="+" data-kind="c" data-src="customAmt2">+ custom</button>`
      : `<button class="small bad" data-act="score" data-team="${id}" data-sign="-" data-kind="c">−</button>
         <button class="small ok" data-act="score" data-team="${id}" data-sign="+" data-kind="c">+</button>`;
    return `<div class="score-row ${id === S.control ? "control" : ""}">
      <span class="nm">${esc(teamName(teams, id))}</span>
      <span class="sc" style="color:${sc < 0 ? "var(--bad)" : "inherit"}">${money(sc)}</span>
      <div class="row" style="${withValue ? "width:100%" : ""}">${btns}</div></div>`;
  }).join("");
}
function logHTML() {
  const keys = Object.keys(scoreLog).sort().slice(-4).reverse();
  if (!keys.length) return "";
  return keys.map(k => {
    const e = scoreLog[k];
    return `<div class="log-item">${e.delta > 0 ? "+" : ""}${e.delta} ${esc(teamName(teams, e.team))} <span>· ${esc(e.reason)}</span></div>`;
  }).join("") + `<button class="ghost small" data-act="undo">↶ Undo last change</button>`;
}

function renderMain() {
  // questions loader card
  $("dropZone").classList.toggle("hidden", !showLoader);
  $("useDefault").parentElement.classList.toggle("hidden", !showLoader);
  if (!showLoader && !$("changeQ")) {
    const b = document.createElement("button");
    b.id = "changeQ"; b.className = "secondary small"; b.textContent = "Change questions / images";
    b.onclick = () => { showLoader = true; b.remove(); render(); };
    $("qFileCard").appendChild(b);
  }

  // banner
  const r = S.round || 0, ph = S.phase || "lobby";
  let banner = "";
  const joinUrl = location.href.replace(/teacher\.html.*$/, "student.html");
  if (ph === "lobby") {
    const pw = winner && winner.uid ? `First: <b>${esc(winner.name)}</b> (${esc(teamName(teams, winner.team))})` : S.buzzOpen ? "Practice buzzers OPEN" : "Practice buzzers closed";
    banner = `<div class="card" style="border:2px solid var(--ok)"><b>Lobby</b>. Students join at <code>${esc(joinUrl)}</code>
      <div class="buzz-banner ${S.buzzOpen && !(winner && winner.uid) ? "wait" : winner && winner.uid ? "" : "closed"}">${pw}</div>
      <div class="actions">
        <button data-act="practiceOpen">${winner && winner.uid ? "Practice again" : "Open practice buzzers"}</button>
        <button class="secondary" data-act="practiceClose">Close practice</button>
        <button class="ok full" data-act="start">Start game (show board)</button>
      </div></div>`;
  }
  else if (ph === "dj_splash") banner = `<div class="card" style="border:2px solid var(--gold)"><b>“Double Jeopardy!” is on the display.</b><div class="actions"><button class="full" data-act="djBoard">Show Double Jeopardy board</button></div></div>`;
  else if (ph === "final_scores") banner = "";
  else if (GAME && GAME.rounds[r]) {
    const total = GAME.rounds[r].categories.length * GAME.rounds[r].values.length;
    const used = Object.keys((S.used && S.used[r]) || {}).length;
    if (used >= total) banner = `<div class="card" style="border:2px solid var(--gold)"><b>All clues in this round are played!</b><div class="actions">
      ${r === 0 && GAME.rounds.length > 1 ? `<button data-act="dj">Start Double Jeopardy</button>` : ""}<button class="warn" data-act="final">Final Jeopardy</button></div></div>`;
  }
  $("roundBanner").innerHTML = banner;

  // picking team
  const ids = activeIds();
  const sel = $("controlSel");
  if (document.activeElement !== sel) {
    sel.innerHTML = `<option value="">-</option>` + ids.map(id => `<option value="${id}">${esc(teamName(teams, id))}</option>`).join("");
    sel.value = S.control && ids.includes(S.control) ? S.control : "";
  }

  // board list
  if (!GAME) $("boardList").innerHTML = `<p class="muted">Load your questions above to see the board.</p>`;
  else {
    const round = GAME.rounds[r];
    const used = (S.used && S.used[r]) || {};
    $("boardList").innerHTML = round.categories.map((cat, c) => `
      <div class="cat-block"><div class="cat-name">${esc(cat.name)}</div><div class="vals">
      ${round.values.map((v, row) => {
        const cl = cat.clues[row];
        const empty = !(cl.q || cl.img);
        return `<button class="val-btn ${used[`${c}_${row}`] ? "used" : ""} ${empty ? "empty" : ""}" data-act="pick" data-c="${c}" data-r="${row}" title="${empty ? "No question entered" : ""}">${v}</button>`;
      }).join("")}</div></div>`).join("");
  }

  $("scoreList").innerHTML = scoreRowsHTML(false);
  $("logList").innerHTML = logHTML();

  // teams & players
  const allTeams = Object.keys(teams).sort((a, b) => (a === IDK) - (b === IDK) || (teams[a].createdAt || 0) - (teams[b].createdAt || 0));
  const opts = sel => allTeams.map(id => `<option value="${id}" ${id === sel ? "selected" : ""}>${esc(teamName(teams, id))}</option>`).join("");
  const mgmtActive = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.move;
  if (!mgmtActive) {
    $("teamMgmt").innerHTML = allTeams.map(id => {
      const mem = membersOf(id, players);
      return `<div style="border-bottom:1px solid var(--line);padding:.5rem 0">
        <div class="row"><b class="grow">${esc(teamName(teams, id))}</b><span class="muted">${mem.length} 👤</span>
          <button class="ghost small" data-act="rename" data-team="${id}" title="Rename">✏️</button>
          ${id !== IDK ? `<button class="ghost small" data-act="delTeam" data-team="${id}" title="Delete">🗑</button>` : ""}</div>
        ${mem.map(p => `<div class="player-row"><span class="dot ${p.online ? "on" : ""}"></span><span class="grow">${esc(p.name)}</span>
          <select data-move="${p.uid}">${opts(id)}</select>
          <button class="ghost small" data-act="kick" data-uid="${p.uid}" title="Remove">✕</button></div>`).join("")}
      </div>`;
    }).join("") + `<div class="row" style="margin-top:.5rem"><button class="secondary small" data-act="addTeam">+ Add team</button>
      <button class="secondary small" data-act="cleanDupes">Remove offline duplicates</button>
      <span class="muted" style="font-size:.85rem">${Object.values(players).filter(p => p.online).length}/${Object.keys(players).length} online</span></div>`;
  }

  // settings
  const st = settings();
  document.querySelectorAll("[data-set]").forEach(inp => {
    if (document.activeElement === inp) return;
    if (inp.type === "checkbox") inp.checked = !!st[inp.dataset.set]; else inp.value = st[inp.dataset.set];
  });

  $("btnStart").disabled = !GAME;
  $("btnDJ").disabled = !GAME || GAME.rounds.length < 2 || r === 1;
  $("btnBackR1").disabled = r === 0;
  $("btnFinal").disabled = !GAME;
}

function clueHTML(clue, withAnswer = true) {
  return `${clue.q ? `<div>${clue.q}</div>` : `<div class="muted" style="color:#c7d2fe">(no question text)</div>`}
    ${clue.img ? `<img src="${esc(clue.img)}" alt="">` : ""}
    ${withAnswer ? `<div class="ans">Answer: ${clue.a || "<i>(none entered)</i>"}${clue.aImg ? `<img src="${esc(clue.aImg)}" alt="">` : ""}</div>` : ""}`;
}

function renderQuestion() {
  const k = cur();
  if (!k) {
    $("qHead").innerHTML = "";
    $("qBox").innerHTML = `<b>The questions aren't loaded on this device.</b><br>Go back to the board and load your questions file.`;
    $("qActions").innerHTML = `<button class="secondary full" data-act="cancelPick">⬅ Back to board</button>`;
    $("qBuzz").innerHTML = ""; $("qDD").innerHTML = ""; $("ddPanel").classList.add("hidden");
    return;
  }
  const { c, round, cat, clue, value } = k;
  const ph = S.phase, stage = S.stage, dd = c.dd;
  $("qHead").innerHTML = `<span class="pill">${esc(round.name)}</span><span class="pill gold">${esc(cat.name)}</span><span class="pill">$${value}</span>${dd ? `<span class="pill red">DAILY DOUBLE</span>` : ""}`;
  $("qDD").innerHTML = dd ? `<div class="dd-banner">★ DAILY DOUBLE ★ ${ph === "preview" ? "(only you can see this)" : ""}</div>` : "";
  const boxKey = `${c.round}_${c.cat}_${c.row}`;
  if ($("qBox").dataset.key !== boxKey) { $("qBox").innerHTML = clueHTML(clue); $("qBox").dataset.key = boxKey; }

  const disp = ph === "preview" ? "Display: board (question hidden)"
    : ph === "dd_splash" ? "Display: Daily Double screen"
    : `Display: question${S.showAnswer ? " + answer" : ""}`;
  $("qDisplayStatus").textContent = disp;

  // buzz status
  let bz = "";
  if (ph === "question" && stage !== "dd" && stage !== "done") {
    const locked = Object.keys(S.locked || {}).filter(id => teams[id]).map(id => esc(teamName(teams, id)));
    const lockTxt = locked.length ? `<div class="muted" style="font-size:.85rem">Locked out: ${locked.join(", ")}</div>` : "";
    const roundTxt = stage === "steal" ? "(steal: other teams)" : stage === "open" ? "(open to everyone)" : "";
    if (winner && winner.uid) bz = `<div class="buzz-banner"><b>${esc(winner.name)}</b> (${esc(teamName(teams, winner.team))})<br><small>${stage === "solo" ? "Answers alone" : "Team can help"}</small>${lockTxt}</div>`;
    else if (S.buzzOpen) bz = `<div class="buzz-banner wait">Buzzers open ${roundTxt}${lockTxt}</div>`;
    else bz = `<div class="buzz-banner closed">Buzzers closed. Read the clue.${lockTxt}</div>`;
  }
  if (ph === "question" && stage === "dd") bz = `<div class="buzz-banner"><b>${esc(teamName(teams, S.ddTeam))}</b> wagered <b>${money(S.ddWager)}</b></div>`;
  $("qBuzz").innerHTML = bz;

  // actions
  let a = "";
  if (ph === "preview") {
    a = dd
      ? `<button class="warn full" data-act="showDD">📺 Show DAILY DOUBLE on display</button>`
      : `<button class="ok full" data-act="showQ">📺 Show question on display</button>`;
    a += `<button class="secondary full" data-act="cancelPick">✕ Cancel (back to board, not played)</button>`;
  } else if (ph === "dd_splash") {
    a = `<button class="ok full" data-act="ddShowQ">📺 Lock wager &amp; show question</button>
         <button class="secondary full" data-act="cancelPick">✕ Cancel</button>`;
  } else if (stage === "done") {
    a = `<button class="secondary" data-act="toggleAnswer">${S.showAnswer ? "Hide answer" : "📺 Show answer"}</button>
         <button class="ok" data-act="backToBoard">⬅ Back to board</button>`;
  } else if (stage === "dd") {
    a = `<button class="ok" data-act="correct">✓ Correct +${S.ddWager}</button><button class="bad" data-act="wrong">✗ Wrong −${S.ddWager}</button>`;
  } else if (winner && winner.uid) {
    a = `<button class="ok" data-act="correct">✓ Correct +${value}</button><button class="bad" data-act="wrong">✗ Wrong ${settings().deduct ? "−" + value : ""}</button>`;
  } else {
    a = S.buzzOpen
      ? `<button class="secondary" data-act="closeBuzz">Close buzzers</button>`
      : `<button class="ok full" data-act="openBuzz" style="font-size:1.2rem;padding:1.1em">Done reading: OPEN BUZZERS</button>`;
    a += stage === "steal"
      ? `<button class="warn" data-act="nobody">No steal → open to everyone</button>`
      : `<button class="warn" data-act="nobody">Nobody ${stage === "open" ? "else" : ""} knows → end</button>`;
  }
  if (ph === "question" && stage !== "done") {
    a += `<button class="secondary" data-act="toggleAnswer">${S.showAnswer ? "Hide answer" : "Show answer"}</button>
          <button class="secondary" data-act="backToBoard">End → board</button>`;
  }
  $("qActions").innerHTML = a;

  // DD panel
  const showDD = ph === "dd_splash";
  $("ddPanel").classList.toggle("hidden", !showDD);
  if (showDD) {
    const sel = $("ddTeamSel");
    if (document.activeElement !== sel) {
      const ids = activeIds();
      sel.innerHTML = ids.map(id => `<option value="${id}">${esc(teamName(teams, id))} (${money(scores[id] || 0)})</option>`).join("");
      if (S.ddTeam && ids.includes(S.ddTeam) && !sel.dataset.touched) sel.value = S.ddTeam;
    }
    $("ddMax").textContent = `(0 – ${money(ddMax(sel.value))})`;
  } else { $("ddWagerIn").value = ""; $("ddErr").textContent = ""; }

  $("qScores").innerHTML = scoreRowsHTML(true);
  $("qLog").innerHTML = logHTML();
}
$("ddTeamSel").addEventListener("change", e => { e.target.dataset.touched = "1"; });

function renderFinal() {
  if (!GAME) {
    $("fBox").innerHTML = "<b>Load the questions on this device first.</b>";
    $("fBody").innerHTML = ""; $("fActions").innerHTML = `<button class="secondary full" data-act="fExit">Back to board</button>`;
    return;
  }
  const f = GAME.final, ph = S.phase;
  $("fBox").innerHTML = `<div class="muted" style="color:var(--gold)">${esc(f.category)}</div>` + clueHTML(f);
  const ids = activeIds();
  let body = "", act = "";
  if (ph === "final_wager") {
    body = `<div class="card"><h2>Wagers (students enter on phones)</h2>${ids.map(id => {
      const w = wagers[id];
      return `<div class="score-row"><span class="nm">${esc(teamName(teams, id))}</span><span class="muted">${money(scores[id] || 0)}</span>
        <span class="sc">${w ? "✅ " + money(w.amount) : "⏳"}</span></div>`;
    }).join("")}</div>`;
    act = `<button class="ok full" data-act="fShowQ">📺 Lock wagers &amp; show final question</button>`;
  } else if (ph === "final_question") {
    body = `<div class="card"><h2>Answers coming in</h2>${ids.map(id => `
      <div class="score-row"><span class="nm">${esc(teamName(teams, id))}</span><span class="muted">wager ${money((wagers[id] && wagers[id].amount) || 0)}</span>
      <div style="width:100%">${finalAnswers[id] ? "📝 " + esc(finalAnswers[id]) : "<span class='muted'>…</span>"}</div></div>`).join("")}</div>`;
    act = `<button class="warn full" data-act="fToReveal">Stop and reveal</button>`;
  } else if (ph === "final_reveal" || ph === "final_scores") {
    const order = [...ids].sort((a, b) => (scores[a] || 0) - (scores[b] || 0));
    const shown = (S.final && S.final.shown) || {};
    body = `<div class="card"><h2>Reveal (lowest score first)</h2>${order.map(id => {
      const w = (wagers[id] && wagers[id].amount) || 0, res = shown[id] && shown[id].result;
      return `<div class="score-row ${S.final && S.final.current === id ? "control" : ""}" style="${S.final && S.final.current === id ? "background:#fef9c3" : ""}">
        <span class="nm">${esc(teamName(teams, id))}</span><span class="sc">${money(scores[id] || 0)}</span>
        <div style="width:100%">Answer: <b>${esc(finalAnswers[id] || "(none)")}</b> · Wager: <b>${money(w)}</b> ${res === "right" ? "✅" : res === "wrong" ? "❌" : ""}</div>
        <div class="row" style="width:100%">
          <button class="small" data-act="fReveal" data-team="${id}">📺 Reveal</button>
          <button class="small ok" data-act="fRight" data-team="${id}" ${res ? "disabled" : ""}>✓ +${w}</button>
          <button class="small bad" data-act="fWrong" data-team="${id}" ${res ? "disabled" : ""}>✗ −${w}</button>
        </div></div>`;
    }).join("")}${logHTML()}</div>`;
    act = `<button class="secondary" data-act="fToggleAnswer">${S.showAnswer ? "Hide correct answer" : "📺 Show correct answer"}</button>`;
    act += ph === "final_reveal"
      ? `<button class="ok" data-act="fScores">🏆 Show final scores</button>`
      : `<button class="secondary" data-act="fBack">Back to reveal</button><button class="secondary full" data-act="fExit">Exit to board</button>`;
  }
  $("fBody").innerHTML = body;
  $("fActions").innerHTML = act;
}
