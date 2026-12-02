import {
  db, ref, set, update, push, runTransaction, onDisconnect,
  ensureAnonymous, onConnection, watch, serverNow, IDK, $, esc, money,
  membersOf, teamName
} from "./common.js";

let uid = null, me = null;
let buzzMode = "none";          // "buzz" = open, "early" = pressing now is an early buzz, "none"
let earlyUntil = 0;             // early-buzz lockout end (ms)
const EARLY_PENALTY_MS = 1000;
let teams = {}, players = {}, scores = {}, S = {}, winner = null, wagerIn = {};
let myWager = null, myAnswer = null, teamSubs = [], subscribedTeam = null;
let buzzing = false, isConnected = false;

ensureAnonymous(user => { if (!uid) { uid = user.uid; start(); } });

function start() {
  watch("teams", v => { teams = v || {}; fillTeamSelect(); render(); });
  watch("scores", v => { scores = v || {}; render(); });
  watch("state", v => { S = v || {}; render(); });
  watch("wagerIn", v => { wagerIn = v || {}; });
  watch("buzz/winner", v => {
    winner = v; buzzing = false;
    render();
  });
  watch("players", v => {
    players = v || {};
    me = players[uid] || null;
    if (me) { localStorage.setItem("cj_name", me.name); localStorage.setItem("cj_team", me.team); }
    subscribeTeam(me ? me.team : null);
    ensurePresence();
    render();
  });
  onConnection(c => { isConnected = c; if (c) presenceSet = false; ensurePresence(); render(); });
}

// ---- presence: mark me online whenever (re)connected and my record exists ----
let presenceSet = false;
function ensurePresence() {
  if (!isConnected || !me || presenceSet) return;
  presenceSet = true;
  onDisconnect(ref(db, `players/${uid}/online`)).set(false);
  if (!me.online) set(ref(db, `players/${uid}/online`), true).catch(() => { presenceSet = false; });
}

// ---- keep the phone screen awake while playing (where supported) ----
let wakeLock = null;
async function keepAwake() {
  try {
    if ("wakeLock" in navigator && document.visibilityState === "visible" && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    }
  } catch (e) { /* not supported, fine */ }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { keepAwake(); render(); } });
document.addEventListener("pointerdown", keepAwake, { once: true });

function subscribeTeam(teamId) {
  if (teamId === subscribedTeam) return;
  teamSubs.forEach(u => u()); teamSubs = [];
  subscribedTeam = teamId; myWager = null; myAnswer = null;
  if (!teamId) return;
  teamSubs.push(watch(`wagers/${teamId}`, v => { myWager = v; render(); }));
  teamSubs.push(watch(`finalAnswers/${teamId}`, v => { myAnswer = v; render(); }));
}

const show = id => {
  ["welcome", "buzzer", "final"].forEach(x => $(x).classList.toggle("hidden", x !== id));
  if (id !== "buzzer") document.body.classList.remove("open");
};

function render() {
  if (!uid) return;
  if (!me) { show("welcome"); prefillWelcome(); return; }
  if (S.phase === "final_wager" || S.phase === "final_question") { show("final"); renderFinal(); }
  else { show("buzzer"); renderBuzzer(); }
}

// ======================= WELCOME =======================
let prefilled = false;
function prefillWelcome() {
  if (prefilled) return;
  prefilled = true;
  $("nameIn").value = (me && me.name) || localStorage.getItem("cj_name") || "";
  const lastTeam = (me && me.team) || localStorage.getItem("cj_team");
  if (lastTeam && lastTeam !== IDK && teams[lastTeam]) {
    document.querySelector('input[name=teamMode][value=join]').checked = true;
    $("teamSel").value = lastTeam;
  }
  rejoinHint();
}
// Same name as a player who dropped out (e.g. new phone / private tab)? → offer their old team.
function previousSelf(name) {
  name = (name || "").trim().toLowerCase();
  if (!name) return null;
  const hit = Object.entries(players).find(([id, p]) => id !== uid && p && p.name && p.name.trim().toLowerCase() === name && !p.online && teams[p.team]);
  return hit ? hit[1] : null;
}
function rejoinHint() {
  let el = $("rejoinHint");
  if (!el) { el = document.createElement("p"); el.id = "rejoinHint"; el.style.cssText = "margin:.4rem 0 0;color:var(--ok);font-weight:600"; $("nameIn").after(el); }
  const prev = !me && previousSelf($("nameIn").value);
  el.textContent = prev ? `Welcome back! You'll rejoin ${teamName(teams, prev.team)}.` : "";
  if (prev && prev.team !== IDK) {
    document.querySelector('input[name=teamMode][value=join]').checked = true;
    $("teamSel").value = prev.team;
  }
}
$("nameIn").addEventListener("input", rejoinHint);
function fillTeamSelect() {
  const sel = $("teamSel"), cur = sel.value;
  const ids = Object.keys(teams).filter(id => id !== IDK)
    .sort((a, b) => (teams[a].createdAt || 0) - (teams[b].createdAt || 0));
  sel.innerHTML = ids.length
    ? ids.map(id => `<option value="${esc(id)}">${esc(teams[id].name)}</option>`).join("")
    : `<option value="">(no teams yet)</option>`;
  if (ids.includes(cur)) sel.value = cur;
  $("modeJoin").disabled = !ids.length;
}
$("teamSel").addEventListener("focus", () => { $("modeJoin").checked = true; });
$("newTeamIn").addEventListener("focus", () => { document.querySelector('input[name=teamMode][value=create]').checked = true; });

$("joinForm").addEventListener("submit", async e => {
  e.preventDefault();
  const err = msg => { $("joinErr").textContent = msg; $("joinErr").classList.toggle("hidden", !msg); };
  err("");
  const name = $("nameIn").value.trim().slice(0, 24);
  if (!name) return err("Please type your name.");
  const mode = document.querySelector("input[name=teamMode]:checked").value;
  const updates = {};
  let team = IDK;
  if (mode === "join") {
    team = $("teamSel").value;
    if (!team || !teams[team]) return err("Pick a team to join.");
  } else if (mode === "create") {
    const tn = $("newTeamIn").value.trim().slice(0, 24);
    if (!tn) return err("Type a name for your new team.");
    const existing = Object.keys(teams).find(id => teams[id].name.toLowerCase() === tn.toLowerCase());
    if (existing) team = existing;            // same name already exists → just join it
    else {
      team = push(ref(db, "teams")).key;
      updates[`teams/${team}`] = { name: tn, createdAt: serverNow(), createdBy: uid };
    }
  }
  if (!teams[IDK] && team === IDK) return err("The game isn't open yet. Try again soon.");
  if (!me && mode === "idk") { const prev = previousSelf(name); if (prev) team = prev.team; }
  updates[`players/${uid}`] = { name, team, joinedAt: (me && me.joinedAt) || serverNow(), online: true };
  try {
    await update(ref(db), updates);
    localStorage.setItem("cj_name", name);
    onDisconnect(ref(db, `players/${uid}/online`)).set(false);
    prefilled = false; presenceSet = false;
    keepAwake();
    render();
  } catch (ex) { err("Could not join: " + (ex.code || ex.message)); }
});

// ======================= BUZZER =======================
function header(prefix) {
  $(prefix + "Name").textContent = me.name;
  $(prefix + "Team").textContent = teamName(teams, me.team);
  $(prefix + "Score").textContent = money(scores[me.team] || 0);
}

function renderBuzzer() {
  header("bz");
  const btn = $("buzzBtn");
  const myTeam = me.team, locked = !!(S.locked && S.locked[myTeam]);
  const ctrl = S.control, stage = S.stage;
  let label = "WAIT", mode = "none", mine = false, status = "", sub = "";
  const penalty = Date.now() < earlyUntil;
  const tn = id => esc(teamName(teams, id));

  // Buzzing works the same way in the lobby (practice) and during a question.
  function buzzState(practice) {
    if (winner) {
      if (winner.uid === uid) { mine = true; label = "YOU"; status = practice ? "You were first!" : (stage === "solo" ? "You're up" : "Your turn"); sub = practice ? "" : (stage === "solo" ? "Answer alone." : "Your team can help."); }
      else if (winner.team === myTeam) { mine = true; label = "TEAM"; status = `${esc(winner.name)} buzzed`; sub = practice ? "" : (stage === "solo" ? "No helping." : "Help them answer."); }
      else { status = winner.name ? `${esc(winner.name)} (${tn(winner.team)}) buzzed` : `${tn(winner.team)} buzzed`; }
    } else if (locked) { label = "LOCKED"; status = "Your team is locked out"; }
    else if (penalty) { mode = "early"; status = "Too early!"; sub = "Wait 1 second."; }
    else if (S.buzzOpen) {
      mode = buzzing ? "none" : "buzz"; label = buzzing ? "..." : "BUZZ";
      status = practice ? "Practice: buzz now!" : stage === "steal" ? "Steal! Buzz now" : stage === "open" ? "Open to everyone! Buzz now" : "Buzz now!";
    } else {
      mode = "early";
      status = practice ? "Practice buzzer" : "Listen...";
      sub = "Wait for green.";
    }
  }

  switch (S.phase) {
    case "lobby": case undefined: case null:
      buzzState(true);
      if (!winner && !S.buzzOpen && !penalty) { status = "You're in!"; sub = "Practice when the teacher opens buzzers. Wait for green."; }
      break;
    case "board": case "preview":
      status = "Get ready";
      sub = ctrl ? (ctrl === myTeam ? "Your team picks next!" : `${tn(ctrl)} picks next`) : "";
      break;
    case "dj_splash":
      status = "Double Jeopardy!"; sub = "Values are doubled."; break;
    case "dd_splash":
      label = "DD"; status = "Daily Double!";
      sub = S.ddTeam === myTeam ? "Tell the teacher your wager." : `${tn(S.ddTeam)} is wagering.`;
      break;
    case "question":
      if (stage === "dd") { label = "DD"; status = "Daily Double"; sub = S.ddTeam === myTeam ? "Your team answers." : `${tn(S.ddTeam)} is answering.`; }
      else if (stage === "done") { status = "Question over"; }
      else buzzState(false);
      break;
    case "final_reveal": case "final_scores":
      status = "Look at the screen"; break;
    default:
      status = "Waiting for the teacher";
  }

  if (!isConnected) { label = "OFFLINE"; mode = "none"; status = "Reconnecting..."; sub = "Stay on this page."; }
  buzzMode = mode;
  btn.textContent = label;
  btn.classList.toggle("off", mode !== "buzz");
  btn.classList.toggle("penalty", penalty && mode === "early");
  btn.classList.toggle("me", mine);
  document.body.classList.toggle("open", mode === "buzz");   // screen turns green when buzzers are open
  $("bzStatus").innerHTML = status;
  $("bzSub").innerHTML = sub;
  const mem = membersOf(myTeam, players).map(p => esc(p.name)).join(", ");
  $("bzMembers").innerHTML = mem ? `Team: ${mem}` : "";
}

async function doBuzz() {
  if (!me || !isConnected) return;
  if (buzzMode === "early") {            // buzzed before the teacher opened the buzzers
    earlyUntil = Date.now() + EARLY_PENALTY_MS;
    renderBuzzer();
    setTimeout(render, EARLY_PENALTY_MS + 20);
    return;
  }
  if (buzzMode !== "buzz") return;
  buzzing = true; renderBuzzer();
  try {
    await runTransaction(ref(db, "buzz/winner"), cur => {
      if (cur) return;          // someone already buzzed → abort
      return { uid, name: me.name, team: me.team, t: serverNow() };
    });
  } catch (e) { /* rejected (locked/closed/too late) */ }
  buzzing = false; render();
}
$("buzzBtn").addEventListener("pointerdown", e => { e.preventDefault(); doBuzz(); });
document.addEventListener("keydown", e => {
  if (e.code === "Space" && !$("buzzer").classList.contains("hidden")) { e.preventDefault(); doBuzz(); }
});

// ======================= FINAL =======================
// Max wager = absolute value of the score, so a team below $0 can still climb back to $0.
function maxWager() { return Math.abs(scores[me.team] || 0); }

function renderFinal() {
  header("fn");
  $("fnCat").textContent = (S.final && S.final.category) || "";
  const wagering = S.phase === "final_wager";
  $("wagerBox").classList.toggle("hidden", !wagering);
  $("answerBox").classList.toggle("hidden", wagering);
  const max = maxWager();
  $("wagerMax").textContent = money(max);
  $("wagerIn").max = max;
  if (wagering) {
    const sc = scores[me.team] || 0;
    let note = "";
    if (sc === 0) note = "Score is $0, so wager is $0. You can still answer.";
    else if (sc < 0) note = `Score below $0: wager up to ${money(max)}.`;
    if (max === 0) $("wagerMsg").textContent = note;
    else $("wagerMsg").innerHTML = (note ? `<span style="font-weight:500">${esc(note)}</span><br>` : "") + (myWager ? `Locked in: ${money(myWager.amount)} (by ${esc(myWager.by || "")})` : "No wager yet.");
    if (document.activeElement !== $("wagerIn") && myWager && $("wagerIn").value === "") $("wagerIn").value = myWager.amount;
  } else {
    $("wagerShow").textContent = myWager ? money(myWager.amount) : "$0";
    if (document.activeElement !== $("answerIn") && myAnswer != null && $("answerIn").value === "") $("answerIn").value = myAnswer;
    $("answerMsg").textContent = myAnswer ? "Saved. You can still change it." : "";
  }
}

document.querySelectorAll("[data-q]").forEach(b => b.onclick = () => {
  const max = maxWager(), q = b.dataset.q;
  $("wagerIn").value = q === "0" ? 0 : q === "half" ? Math.floor(max / 2) : max;
});
$("wagerSubmit").onclick = async () => {
  const max = maxWager();
  let amt = Math.floor(Number($("wagerIn").value));
  if (!Number.isFinite(amt) || amt < 0) amt = 0;
  if (amt > max) { $("wagerMsg").textContent = `Max wager is ${money(max)}.`; return; }
  try {
    await update(ref(db), {
      [`wagers/${me.team}`]: { amount: amt, by: me.name },
      [`wagerIn/${me.team}`]: true
    });
    $("wagerIn").value = amt;
  } catch (e) { $("wagerMsg").textContent = "Wagers are locked."; }
};
$("answerSubmit").onclick = async () => {
  try { await set(ref(db, `finalAnswers/${me.team}`), $("answerIn").value.trim().slice(0, 300)); }
  catch (e) { $("answerMsg").textContent = "Answers are locked."; }
};
