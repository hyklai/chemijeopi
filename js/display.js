import {
  ensureAnonymous, watch, timerLeft, $, esc, money,
  activeTeamIds, membersOf, teamName
} from "./common.js";

let S = {}, teams = {}, players = {}, scores = {}, winner = null, wagerIn = {}, media = {};
let started = false, lastKey = "";
// Double-click anywhere for full screen (or press F11).
document.addEventListener("dblclick", () => { document.documentElement.requestFullscreen?.().catch(() => {}); });

ensureAnonymous(() => { if (!started) { started = true; start(); } });

function start() {
  watch("state", v => { S = v || {}; render(); });
  watch("teams", v => { teams = v || {}; render(); });
  watch("players", v => { players = v || {}; render(); });
  watch("scores", v => { scores = v || {}; render(); });
  watch("wagerIn", v => { wagerIn = v || {}; render(); });
  watch("media/current", v => { media = v || {}; render(); });
  watch("buzz/winner", v => { winner = v; render(); });
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------- render
function render() {
  const app = $("app");
  let html = "";
  switch (S.phase) {
    case undefined: case null: case "lobby": html = lobby(); break;
    case "board": case "preview": html = board() + scorebar(); break;
    case "question": html = question() + scorebar(); break;
    case "dd_splash": html = splash("DAILY<br>DOUBLE!", esc(teamName(teams, S.ddTeam)), "Place your bet", S.clueText && S.clueText.cat) + scorebar(); break;
    case "dj_splash": html = splash("DOUBLE<br>JEOPARDY!", "Values doubled", "") + scorebar(); break;
    case "final_wager": html = finalWager() + scorebar(); break;
    case "final_question": html = question(true) + scorebar(); break;
    case "final_reveal": html = finalReveal() + scorebar(); break;
    case "final_scores": html = finalScores(); break;
    default: html = `<div class="waiting">Waiting for the teacher…</div>`;
  }
  // only touch the DOM when content changed
  if (html !== lastKey) {
    app.innerHTML = html; lastKey = html;
    fitText();
  }
}

function boardData() { return S.board || null; }

function lobby() {
  const b = boardData();
  const joinUrl = location.href.replace(/display\.html.*$/, "student.html");
  const ids = activeTeamIds(teams, players, scores);
  const tl = ids.map(id => {
    const m = membersOf(id, players).map(p => esc(p.name)).join(", ");
    return `<div class="lt"><b>${esc(teamName(teams, id))}</b><span>${m || "&nbsp;"}</span></div>`;
  }).join("");
  const open = S.buzzOpen && !winner;
  return `<div class="splash ${open ? "open" : ""}">
    <div class="big" style="font-size:7vw">${esc((b && b.title) || "Chemistry 101 Jeopardy")}</div>
    <div class="small">Join on your phone:</div>
    <div class="joinurl">${esc(joinUrl)}</div>
    ${practiceLine()}
    <div class="lobby-teams ${ids.length > 4 ? "many" : ""}">${tl || '<div class="small">No players yet…</div>'}</div>
  </div>`;
}

function practiceLine() {
  if (winner && winner.uid) return `<div class="mid"><span class="hl">Practice: ${esc(winner.name)} (${esc(teamName(teams, winner.team))}) was first</span></div>`;
  if (S.buzzOpen) return `<div class="mid buzzline go">PRACTICE: BUZZ NOW!</div>`;
  return "";
}

function board() {
  const b = boardData();
  const r = S.round || 0;
  const round = b && b.rounds && b.rounds[r];
  if (!round) return `<div class="waiting">Waiting for the teacher to load the questions…</div>`;
  const cats = round.cats || [], vals = round.values || [];
  const used = (S.used && S.used[r]) || {};
  const sel = S.phase === "preview" && S.clue && S.clue.round === r ? `${S.clue.cat}_${S.clue.row}` : null;
  let cells = cats.map(c => `<div class="cat">${esc(c)}</div>`).join("");
  for (let row = 0; row < vals.length; row++) {
    for (let c = 0; c < cats.length; c++) {
      const k = `${c}_${row}`;
      cells += `<div class="tile ${used[k] ? "used" : ""} ${sel === k ? "selected" : ""}">$${vals[row]}</div>`;
    }
  }
  return `<div class="board" style="grid-template-columns:repeat(${cats.length},1fr);grid-template-rows:1.25fr repeat(${vals.length},1fr)">${cells}</div>`;
}

function scorebar() {
  const ids = activeTeamIds(teams, players, scores);
  if (!ids.length) return "";
  const locked = S.locked || {};
  const inQ = S.phase === "question" && S.stage !== "done";
  return `<div class="scorebar ${ids.length > 5 ? "many" : ""}">${ids.map(id => {
    const sc = scores[id] || 0;
    const cls = [
      id === S.control && !inQ ? "control" : "",
      inQ && locked[id] ? "locked" : "",
      inQ && winner && winner.team === id ? "buzzed" : ""
    ].join(" ");
    return `<div class="team ${cls}"><div class="tn">${esc(teamName(teams, id))}</div><div class="ts ${sc < 0 ? "neg" : ""}">${money(sc)}</div></div>`;
  }).join("")}</div>`;
}

function question(isFinal = false) {
  const ct = S.clueText || {};
  const head = isFinal
    ? `FINAL JEOPARDY: ${esc(ct.cat || "")}`
    : S.stage === "dd"
      ? `DAILY DOUBLE: ${esc(ct.cat || "")} | ${esc(teamName(teams, S.ddTeam))} bets ${money(S.ddWager)}`
      : `${esc(ct.cat || "")} | $${esc(ct.value || "")}`;
  const qImg = ct.hasImg ? media.q : null;
  const hasImg = !!qImg;
  const qHtml = ct.q || (hasImg ? "" : "<span style='opacity:.5'>(no question text)</span>");

  let buzz = "", note = "";
  if (!isFinal && S.stage !== "dd" && S.stage !== "done") {
    if (winner) {
      buzz = `<span class="hl">${winner.name ? esc(winner.name) + " (" + esc(teamName(teams, winner.team)) + ")" : esc(teamName(teams, winner.team))}</span>`;
      note = S.stage === "solo" ? "Answer alone" : "Team can help";
    } else if (S.buzzOpen) {
      buzz = S.stage === "open" ? "OPEN TO EVERYONE. BUZZ NOW!" : "BUZZ NOW!";
      note = S.stage === "steal" ? "Steal: team can help" : S.stage === "open" ? "Team can help" : "";
    }
    const lockedNames = Object.keys(S.locked || {}).filter(id => teams[id]).map(id => esc(teamName(teams, id)));
    if (lockedNames.length) note += (note ? " · " : "") + "Locked: " + lockedNames.join(", ");
  }

  let ans = "";
  if (S.showAnswer && S.answerText) {
    const at = S.answerText;
    const aImg = at.hasAImg ? media.a : null;
    ans = `<div class="qanswer">${at.a || ""}${aImg ? `<img src="${esc(aImg)}" alt="">` : ""}</div>`;
  }

  const isOpen = !isFinal && S.buzzOpen && !winner && S.stage !== "dd" && S.stage !== "done";
  const aImgShown = !!(ans && S.answerText.hasAImg && media.a);
  const showQImg = hasImg && !aImgShown;
  return `<div class="qscreen ${showQImg || aImgShown ? "has-img" : ""} ${isOpen ? "open" : ""}">
    <div class="qhead">${head}</div>
    <div class="qtext"><div class="fit">${qHtml}</div></div>
    ${showQImg ? `<img class="qimg" src="${esc(qImg)}" alt="">` : ""}
    ${ans}
    <div class="buzzline ${isOpen ? "go" : ""}">${buzz}</div>
    ${note ? `<div class="stagenote">${note}</div>` : ""}
    <div class="timerbar" id="timerbar"><div class="fill" id="tfill"></div><div class="num" id="tnum"></div></div>
  </div>`;
}

function splash(big, mid, small, extra) {
  return `<div class="splash">
    <div class="big">${big}</div>
    ${extra ? `<div class="small">${esc(extra)}</div>` : ""}
    <div class="mid">${mid}</div>
    ${small ? `<div class="small">${small}</div>` : ""}
  </div>`;
}

function finalWager() {
  const ids = activeTeamIds(teams, players, scores);
  const st = ids.map(id => {
    const noBet = (scores[id] || 0) === 0 && !wagerIn[id];
    return `<div class="w ${wagerIn[id] ? "in" : ""}">${esc(teamName(teams, id))}: ${wagerIn[id] ? "bet in" : noBet ? "$0" : "waiting"}</div>`;
  }).join("");
  return `<div class="splash">
    <div class="big" style="font-size:8vw">FINAL<br>JEOPARDY!</div>
    <div class="small">Category</div>
    <div class="mid" style="color:var(--gold)">${esc((S.final && S.final.category) || "")}</div>
    <div class="small">Bet on your phone</div>
    <div class="wager-status">${st}</div>
  </div>`;
}

function finalReveal() {
  const f = S.final || {};
  const cur = f.current, shown = (f.shown && cur && f.shown[cur]) || null;
  let spot = `<div class="small">Answers</div>`;
  if (shown) {
    const res = shown.result === "right" ? "(right)" : shown.result === "wrong" ? "(wrong)" : "";
    spot = `<div class="spot">
      <div class="tname">${esc(teamName(teams, cur))}</div>
      <div class="tans">${esc(shown.answer || "(no answer)")}</div>
      ${shown.result ? `<div class="twager">Wager: ${money(shown.wager)} ${res}</div>` : ""}
    </div>`;
  }
  const ca = S.showAnswer && S.answerText ? `<div class="qanswer">Correct answer: ${S.answerText.a || ""}</div>` : "";
  return `<div class="splash">
    <div class="small">FINAL JEOPARDY: ${esc(f.category || "")}</div>
    ${spot}${ca}
  </div>`;
}

function finalScores() {
  const ids = activeTeamIds(teams, players, scores).sort((a, b) => (scores[b] || 0) - (scores[a] || 0));
  return `<div class="splash">
    <div class="big" style="font-size:6vw">FINAL SCORES</div>
    <div class="podium ${ids.length > 5 ? "many" : ""}">${ids.map((id, i) => `<div class="p"><span>${i + 1}. ${esc(teamName(teams, id))}</span><span>${money(scores[id] || 0)}</span></div>`).join("")}</div>
  </div>`;
}

// shrink question text until it fits its box
function fitText() {
  const box = document.querySelector(".qtext"), el = box && box.querySelector(".fit");
  if (!el) return;
  let size = Math.min(window.innerWidth * 0.09, 160);   // short clues (like emoji) get big; long ones shrink below
  el.style.fontSize = size + "px";
  let guard = 60;
  while (guard-- > 0 && size > 16 && (el.scrollHeight > box.clientHeight || el.scrollWidth > box.clientWidth)) {
    size -= 3; el.style.fontSize = size + "px";
  }
}
window.addEventListener("resize", () => { lastKey = ""; render(); });

// timer bar
function tick() {
  const t = S.timer;
  const fill = $("tfill"), num = $("tnum"), bar = $("timerbar");
  if (fill && t) {
    const left = timerLeft(t), total = (t.duration || 1) * 1000;
    const showBar = S.phase === "question" || S.phase === "final_question";
    const startedOnce = t.running || left < total - 50;
    bar.style.visibility = showBar && S.stage !== "done" && startedOnce ? "visible" : "hidden";
    fill.style.width = Math.max(0, Math.min(100, (left / total) * 100)) + "%";
    fill.classList.toggle("low", left <= 5000);
    num.textContent = Math.ceil(left / 1000) + (t.running ? "" : " (paused)");
  }
  requestAnimationFrame(tick);
}
