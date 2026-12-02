// Shared Firebase setup + helpers for all three screens.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInAnonymously, signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getDatabase, ref, onValue, set, update, get, push, remove,
  runTransaction, increment, onDisconnect, goOnline
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);
export {
  ref, onValue, set, update, get, push, remove, runTransaction, increment, onDisconnect,
  onAuthStateChanged, signInAnonymously, signInWithEmailAndPassword, signOut
};

// ---- connection status: banner on every screen + nudge reconnect when the page wakes up ----
export let connected = false;
const connListeners = [];
export function onConnection(cb) { connListeners.push(cb); cb(connected); }
let bannerTimer = null;
onValue(ref(db, ".info/connected"), s => {
  connected = s.val() === true;
  connListeners.forEach(cb => cb(connected));
  clearTimeout(bannerTimer);
  const old = document.getElementById("connBanner");
  if (connected) { if (old) old.remove(); return; }
  bannerTimer = setTimeout(() => {           // short delay avoids a flash while first connecting
    if (connected || document.getElementById("connBanner")) return;
    const b = document.createElement("div");
    b.id = "connBanner"; b.className = "conn-banner";
    b.textContent = "⚠️ Reconnecting… (check Wi-Fi)";
    document.body.appendChild(b);
  }, 1500);
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") { try { goOnline(db); } catch (e) {} }
});
window.addEventListener("online", () => { try { goOnline(db); } catch (e) {} });

/** Sign in anonymously only if nobody is signed in yet (keeps the same id across reloads). */
export function ensureAnonymous(onUser) {
  let tried = false;
  onAuthStateChanged(auth, user => {
    if (user) onUser(user);
    else if (!tried) { tried = true; signInAnonymously(auth).catch(showFirebaseError); }
  });
}

export const IDK = "idk";               // id of the default "Team IDK"
export const root = () => ref(db);

// ---- server-synced clock (so the timer matches on every screen) ----
let offset = 0;
onValue(ref(db, ".info/serverTimeOffset"), s => { offset = s.val() || 0; });
export const serverNow = () => Date.now() + offset;

/** milliseconds left on a timer object {duration, running, endsAt, remaining} */
export function timerLeft(t) {
  if (!t) return 0;
  if (t.running && t.endsAt) return Math.max(0, t.endsAt - serverNow());
  return Math.max(0, t.remaining ?? (t.duration || 0) * 1000);
}
export function makeTimer(sec, running) {
  const ms = Math.round(sec * 1000);
  return { duration: sec, running: !!running, endsAt: running ? serverNow() + ms : null, remaining: ms };
}

// ---- small helpers ----
export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? "").replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const money = n => { n = Number(n) || 0; return (n < 0 ? "−$" : "$") + Math.abs(n).toLocaleString(); };
export function watch(path, cb) { return onValue(ref(db, path), s => cb(s.val())); }

/** Teams that are "in the game": have at least one player, or a non-zero score. */
export function activeTeamIds(teams, players, scores) {
  teams = teams || {}; players = players || {}; scores = scores || {};
  const counts = {};
  Object.values(players).forEach(p => { if (p && p.team) counts[p.team] = (counts[p.team] || 0) + 1; });
  return Object.keys(teams)
    .filter(id => counts[id] || (scores[id] || 0) !== 0)
    .sort((a, b) => (a === IDK) - (b === IDK) || (teams[a].createdAt || 0) - (teams[b].createdAt || 0));
}
export function membersOf(teamId, players) {
  return Object.entries(players || {})
    .filter(([, p]) => p && p.team === teamId)
    .map(([uid, p]) => ({ uid, ...p }))
    .sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
}
export const teamName = (teams, id) => (teams && teams[id] && teams[id].name) || "-";

export function showFirebaseError(err) {
  console.error(err);
  const box = document.createElement("div");
  box.className = "fatal";
  box.innerHTML = `<b>Connection problem.</b><br>${esc(err && (err.code || err.message) || err)}<br>
    <small>Check js/firebase-config.js, that Anonymous sign-in is enabled, and that this site's domain
    is in Firebase → Authentication → Settings → Authorized domains.</small>`;
  document.body.appendChild(box);
}
