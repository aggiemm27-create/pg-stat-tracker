// PG Stat Tracker — screens and behavior.
import {
  auth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
  setErrorHandler, newId, put, merge, remove, putMany, watch, removeMany, serverCheck, protectStorage, fetchDoc,
} from "./firebase.js";
import {
  ZONES, ZM, W, H, BX, BY, R3, classify, shotTypes, TURNOVERS, SIMPLE, CATS, SEED_SCHEDULE,
  SCHEDULE_VERSION, SCHEDULE_FROM, SCHEDULE_2,
  ptsOf, pfOf, playText, statsFromPlays, boxCells, seasonSnapshot,
  fmtLong, fmtShort, timeLabel, to24, to12, todayStr,
} from "./data.js";
import { computeSeason } from "./season.js";
import { breakdown } from "./breakdown.js";
import { drawArticle, drawSlides, drawBreakdown } from "./article.js";

// This season's team level (shown on Home and Season Stats).
const SEASON_LABEL = "2026–27 JV";
const TEAM_NAME = "David Brearley Bears";
// Son's view-only card: opened as card.html?k=<private key>. No sign-in; read-only.
const VIEW_KEY = new URLSearchParams(location.search).get("k") || null;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const S = {
  user: null, profile: null, settings: {}, games: [], plays: [], rawGames: [], rawPlays: [], breakdowns: [],
  loaded: { games: false, plays: false, profile: false, settings: false },
  pending: {}, seeded: false, routed: false, unsubs: [],
};
let sel = null;          // highlighted court zone
let seq = 0;
const stamp = () => Date.now() * 100 + (seq++ % 100);
const clean = (o) => JSON.parse(JSON.stringify(o));

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
function btn(cls, html, fn) { const b = el("button", cls, html); b.type = "button"; b.onclick = fn; return b; }
function cur(b, on) { if (on) b.classList.add("cur"); return b; }
function armed(b, firstText, fn) {
  b.onclick = () => { if (!b.classList.contains("arm")) { b.classList.add("arm"); b.textContent = firstText; return; } fn(); };
  return b;
}

let toastTimer;
function toast(msg, withUndo, withReopen = false) {
  $("tx").textContent = msg; $("t-undo").hidden = !withUndo; $("t-reopen").hidden = !withReopen; $("toast").hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => ($("toast").hidden = true), 3200);
}
$("t-undo").onclick = () => { $("toast").hidden = true; undo(); };
$("t-reopen").onclick = () => { $("toast").hidden = true; reopen(); };

setErrorHandler((e) => {
  const msg = e && e.code === "permission-denied"
    ? "Not allowed to save. Check that you're signed in with the right account."
    : "Couldn't save: " + (e && e.message ? e.message : "unknown error");
  toast(msg, false);
});

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------
const VIEWS = ["v-loading", "v-login", "v-home", "v-live"];
let view = "v-loading";
function show(v) {
  view = v;
  VIEWS.forEach((id) => ($(id).hidden = id !== v));
  window.scrollTo(0, 0);
  if (v === "v-live") { requestAnimationFrame(draw); keepAwake(true); } else keepAwake(false);
  render();
}

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------
$("v-login").addEventListener("submit", async (e) => {
  e.preventDefault();
  const go = $("li-go"); go.disabled = true; $("li-err").textContent = "";
  try {
    await signInWithEmailAndPassword(auth, $("li-email").value.trim(), $("li-pass").value);
  } catch (err) {
    const c = err.code || "";
    $("li-err").textContent =
      c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found") ? "Email or password is wrong."
      : c.includes("network") ? "No internet connection. Signing in the first time needs a signal."
      : c.includes("too-many-requests") ? "Too many tries. Wait a few minutes and try again."
      : "Couldn't sign in: " + (err.message || c);
  } finally { go.disabled = false; }
});
$("li-forgot").onclick = async () => {
  const email = $("li-email").value.trim();
  if (!email) { $("li-err").textContent = "Type your email above first, then tap Forgot password."; return; }
  try { await sendPasswordResetEmail(auth, email); $("li-err").textContent = "Password reset email sent. Check your inbox."; }
  catch (err) { $("li-err").textContent = "Couldn't send the reset email: " + (err.message || err.code); }
};

if (VIEW_KEY) setTimeout(startViewer, 0); // after the rest of this file has loaded
else onAuthStateChanged(auth, (user) => {
  S.unsubs.forEach((u) => u()); S.unsubs = [];
  S.user = user;
  if (!user) { S.routed = false; show("v-login"); return; }
  show("v-loading");
  startListening();
});

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Test mode (this phone only). Test games are marked test: true. With test mode
// on, the app shows only test games and their plays; with it off, it never shows
// them, so they can't get into real stats or exports.
// ---------------------------------------------------------------------------
let testOn = false;
try { testOn = localStorage.getItem("pgTestMode") === "1"; } catch {}
function setTestFlag(on) { testOn = on; try { localStorage.setItem("pgTestMode", on ? "1" : "0"); } catch {} }
function applyFilter() {
  const testIds = new Set(S.rawGames.filter((g) => g.test).map((g) => g.id));
  S.games = S.rawGames.filter((g) => !!g.test === testOn);
  S.plays = S.rawPlays.filter((p) => testIds.has(p.gameId) === testOn);
}

function startListening() {
  Object.keys(S.loaded).forEach((k) => (S.loaded[k] = false));
  protectStorage();
  S.unsubs.push(watch("games", (rows, pend, fromCache) => {
    S.rawGames = rows; applyFilter(); S.pending.games = pend; S.loaded.games = true;
    if (!fromCache && rows.length === 0 && !S.seeded) seedSchedule();
    afterData();
  }));
  S.unsubs.push(watch("plays", (rows, pend) => { S.rawPlays = rows; applyFilter(); S.pending.plays = pend; S.loaded.plays = true; afterData(); }));
  S.unsubs.push(watch("profile", (rows, pend, fromCache) => {
    S.profile = rows.find((r) => r.id === "main") || null; S.pending.profile = pend; S.loaded.profile = true;
    S.profileAnim = rows.find((r) => r.id === "anim") || null; // ending photo for the card's opening animation
    if (!S.profile && !fromCache) {
      S.profile = { name: "Mark Ward Jr.", number: "", position: "Point Guard", photo: "" };
      merge("profile", "main", S.profile);
    }
    afterData();
  }));
  S.unsubs.push(watch("breakdowns", (rows) => { S.breakdowns = rows; S.breakdownsLoaded = true; applyNameFix(); if ($("v-home") && !$("v-home").hidden && $("sheet").hidden) renderHome(); }));
  S.unsubs.push(watch("settings", (rows, pend, fromCache) => {
    S.settings = rows.find((r) => r.id === "main") || {}; S.pending.settings = pend; S.loaded.settings = true;
    S.settingsFromServer = S.settingsFromServer || !fromCache; afterData();
  }));
}

function seedSchedule() {
  S.seeded = true;
  const rows = SEED_SCHEDULE.map(([date, time, ha, opp, type, fac], i) => [
    `g-${date}-${i}`, { date, time, ha, opp, type, fac, cancelled: false, status: "scheduled", partial: false, sb: false },
  ]);
  putMany("games", rows);
}

// One-time schedule update. Runs once (settings/main.schedVersion), and is safe to run
// twice (e.g. on two phones): games are matched by date, new games get fixed ids.
// Never touches games with stats, live games, or test games.
let schedApplied = false;
function applyScheduleUpdate() {
  // Wait for the database's own copy of settings, so a phone with an old saved copy
  // doesn't redo the update after it already ran on the other phone.
  if (schedApplied || !S.settingsFromServer || (S.settings.schedVersion || 0) >= SCHEDULE_VERSION) return;
  schedApplied = true;
  const real = S.rawGames.filter((g) => !g.test);
  const free = (g) => g.status === "scheduled" && !S.rawPlays.some((p) => p.gameId === g.id);
  const dates = new Set(SCHEDULE_2.map((r) => r[0]));
  const drop = [];
  SCHEDULE_2.forEach(([date, time, ha, opp, type, fac]) => {
    const same = real.filter((x) => x.date === date);
    // Keep a game with stats (or live) as is; otherwise update the first one and drop extra copies.
    const keep = same.find((x) => !free(x)) || same[0];
    same.filter((x) => x !== keep && free(x)).forEach((x) => drop.push(x));
    const defFac = fac || (ha === "H" ? "David Brearley HS" : opp.replace(/^@ /, ""));
    if (keep) { if (free(keep)) saveGame({ ...keep, time, ha, opp, type, fac: fac || keep.fac || defFac, cancelled: false }); }
    else saveGame({ id: `g2-${date}`, date, time, ha, opp, type, fac: defFac, cancelled: false, status: "scheduled", partial: false, sb: false });
  });
  real.filter((g) => g.date >= SCHEDULE_FROM && !dates.has(g.date) && free(g)).concat(drop).forEach((g) => {
    S.games = S.games.filter((x) => x.id !== g.id); S.rawGames = S.rawGames.filter((x) => x.id !== g.id);
    remove("games", g.id);
  });
  merge("settings", "main", { schedVersion: SCHEDULE_VERSION });
  toast("Schedule updated to the team's new schedule", false);
}

// Name rule (Mark, Dec 22, 2026): his full name is written "Mark Ward, Jr." (first mention in a write-up);
// the shorthand is just "Ward" (never "Ward Jr.").
const wardName = (t) => (typeof t === "string" ? t.replace(/Mark Ward,? Jr\.?/g, "Mark Ward, Jr.").replace(/(?<!Mark )Ward,? Jr\.?/g, "Ward") : t);
// First mention: if a write-up never uses his full name, the first "Ward" becomes "Mark Ward, Jr." ("Ward's" ->
// "Mark Ward, Jr.'s").
function wardFirst(list) {
  if (list.some((t) => /Mark Ward, Jr\./.test(t || ""))) return list;
  let done = false;
  return list.map((t) => { if (done || typeof t !== "string") return t; return t.replace(/\bWard\b(?!, Jr)/, (m) => { done = true; return "Mark Ward, Jr."; }); });
}
// One-time cleanup of recaps, photo captions and breakdowns saved before the rule (settings/main.nameFix).
let nameFixDone = false;
function applyNameFix() {
  if (VIEW_KEY || nameFixDone || !S.settingsFromServer || !S.loaded.games || !S.breakdownsLoaded || (S.settings.nameFix || 0) >= 2) return;
  nameFixDone = true;
  let n = 0;
  S.rawGames.forEach((g) => {
    let ng = null;
    if (g.recap) {
      const r = g.recap, nr = { ...r, headline: wardName(r.headline), subhead: wardName(r.subhead), paragraphs: wardFirst((r.paragraphs || []).map(wardName)) };
      if (JSON.stringify(nr) !== JSON.stringify(r)) ng = { ...g, recap: nr };
    }
    if (g.photoCaptions) {
      const c = {}; Object.entries(g.photoCaptions).forEach(([k, v]) => (c[k] = wardName(v)));
      if (JSON.stringify(c) !== JSON.stringify(g.photoCaptions)) ng = { ...(ng || g), photoCaptions: c };
    }
    if (ng) { saveGame(ng); n++; }
  });
  S.breakdowns.forEach((b) => {
    const secs = (b.sections || []).map((x) => (Array.isArray(x) ? [x[0], wardName(x[1])] : { ...x, t: wardName(x.t) }));
    const firstT = wardFirst(secs.map((x) => (Array.isArray(x) ? x[1] : x.t)));
    const nb = { ...b, sections: secs.map((x, i) => (Array.isArray(x) ? [x[0], firstT[i]] : { ...x, t: firstT[i] })), note: wardName(b.note) };
    if (JSON.stringify(nb) !== JSON.stringify(b)) { const { id, ...rest } = nb; put("breakdowns", id, rest); n++; }
  });
  merge("settings", "main", { nameFix: 2 });
  if (n) { queueShare(); toast(`Updated his name in ${n} saved write-up${n === 1 ? "" : "s"} (Mark Ward, Jr. first, then Ward)`, false); }
}

function afterData() {
  if (!S.loaded.games || !S.loaded.plays) return;
  applyScheduleUpdate();
  applyNameFix();
  queueShare();
  if (!S.routed) {
    S.routed = true;
    show(liveGame() ? "v-live" : "v-home");
    return;
  }
  render();
}

window.addEventListener("online", render);
window.addEventListener("offline", render);

// Derived data
const byDate = (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
const liveGame = () => S.games.find((g) => g.status === "live") || null;
const gamePlays = (gid) => S.plays.filter((p) => p.gameId === gid).sort((a, b) => a.ts - b.ts);
const statPlays = (gid) => gamePlays(gid).filter((p) => p.type !== "period");
// Game order: Q1 → Q4 → OT, then the order they were logged (a play moved to another quarter lands in it).
const gameOrder = (gid) => statPlays(gid).sort((a, b) => qNum(a.q) - qNum(b.q) || a.ts - b.ts);
const livePlays = () => { const g = liveGame(); return g ? gamePlays(g.id) : []; };
const periodN = () => livePlays().filter((p) => p.type === "period").length + 1;
const periodL = () => { const n = periodN(); return n <= 4 ? "Q" + n : "OT" + (n - 4); };
const upcoming = () => S.games.filter((g) => !g.cancelled && g.status === "scheduled" && g.date >= todayStr()).sort(byDate);
const doneGames = () => S.games.filter((g) => g.status === "done").sort((a, b) => byDate(b, a));
const gameStats = (g) => (g.sb ? { ...g.sbStats, defl: null } : statsFromPlays(statPlays(g.id), g.trk));

// Writes (update the screen right away, Firebase syncs in the background)
// The full lists (rawGames/rawPlays, test data included) are kept current too, so
// test mode can always find every test play.
function savePlay(p) { S.plays.push(p); S.rawPlays.push(p); const { id, ...d } = p; put("plays", id, clean(d)); render(); }
function updPlay(p, changes) { Object.assign(p, changes); const { id, ...d } = p; put("plays", id, clean(d)); render(); }
function delPlay(p) { S.plays = S.plays.filter((x) => x.id !== p.id); S.rawPlays = S.rawPlays.filter((x) => x.id !== p.id); remove("plays", p.id); render(); }
// The newest saved copy of a game. Screens keep the copy they were drawn with, which goes stale
// when another screen (like the share screen) saves the same game, so saves and shares use this.
const latest = (g) => (g && S.games.find((x) => x.id === g.id)) || g;
function saveGame(g) {
  const i = S.games.findIndex((x) => x.id === g.id);
  if (i >= 0) S.games[i] = g; else S.games.push(g);
  const j = S.rawGames.findIndex((x) => x.id === g.id);
  if (j >= 0) S.rawGames[j] = g; else S.rawGames.push(g);
  const { id, ...d } = g; put("games", id, clean(d)); render();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function render() {
  if (view === "v-home") renderHome();
  if (view === "v-live") renderLive();
}

const isPending = () => Object.values(S.pending).some(Boolean);
function syncBadge() {
  const b = $("h-sync"), pend = isPending();
  b.textContent = pend ? "● Saved on this phone · will sync when there's a signal"
    : navigator.onLine ? "✓ All stats synced" : "● Offline · new stats save on this phone";
  b.classList.toggle("pend", pend || !navigator.onLine);
}

function renderTestBox() {
  const box = $("h-test"); box.innerHTML = "";
  if (!testOn) { box.append(btn("ghost", "Test mode (try the app offline)", openTestInfo)); return; }
  const on = el("div", "on");
  on.append(el("b", "", "TEST MODE IS ON"),
    el("small", "", "Only the test game is shown. Your real games and stats are hidden, not changed."),
    btn("ghost", "Steps for the offline test", openTestInfo),
    btn("ghost", "Check the database", checkDatabase));
  const nT = S.plays.length;
  on.append(armed(btn("ghost danger", "Turn off test mode"), `Tap again: delete the test game and its ${nT} play${nT === 1 ? "" : "s"}`, turnOffTest));
  box.append(on);
}
function openTestInfo() {
  openSheet("Test mode", "Try a full game offline, then check that it reached the database", (s) => {
    s.append(el("ol", "help", `
      <li>Turn on test mode while you have WiFi. A <b>Test Game</b> is added for today and your real games are hidden.</li>
      <li>Turn on <b>Airplane mode</b> (WiFi off).</li>
      <li>Tap <b>Start Game</b> and log some plays. Try a few quarters, an edit, and End game → Save game.</li>
      <li>Close the app completely and open it again, still in Airplane mode. The game should still be there.</li>
      <li>Turn WiFi back on and wait for <b>✓ All stats synced</b> at the bottom of Home.</li>
      <li>Tap <b>Check the database</b>. It asks Firebase directly and compares with the phone.</li>
      <li>When you're done, tap <b>Turn off test mode</b>. The test game and its plays are deleted and your real games come back.</li>
`));
    if (!testOn) {
      const go = btn("save", "Turn on test mode", turnOnTest);
      go.style.marginTop = "auto"; s.append(go);
    }
  }, { back: home, backLabel: "Home" });
}
function turnOnTest() {
  if (liveGame()) { toast("Finish the game in progress first.", false); return; }
  setTestFlag(true); applyFilter();
  if (!S.games.length) {
    const g = { id: newId("games"), date: todayStr(), time: "", ha: "H", opp: "Test Game", type: "Game", fac: "Test",
      cancelled: false, status: "scheduled", partial: false, sb: false, test: true };
    saveGame(g);
  }
  closeSheet(false); show("v-home"); render(); toast("Test mode is on", false);
}
function turnOffTest() {
  const games = S.rawGames.filter((g) => g.test), ids = new Set(games.map((g) => g.id));
  removeMany("plays", S.rawPlays.filter((p) => ids.has(p.gameId)).map((p) => p.id));
  removeMany("gamePhotos", games.flatMap(photoIds));
  removeMany("games", games.map((g) => g.id));
  S.rawGames = S.rawGames.filter((g) => !g.test); S.rawPlays = S.rawPlays.filter((p) => !ids.has(p.gameId));
  setTestFlag(false); applyFilter(); show("v-home"); render();
  toast("Test mode off · test data deleted", false);
}
async function checkDatabase() {
  const games = S.games.map((g) => g.id), local = S.plays.map((p) => p.id);
  openSheet("Check the database", "Asking Firebase directly…", (s) => s.append(el("p", "help", "Checking…")), { back: home, backLabel: "Home" });
  let res;
  try {
    res = await Promise.race([serverCheck(games), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 15000))]);
  } catch (e) {
    openSheet("Check the database", "Couldn't reach Firebase", (s) => s.append(el("p", "help",
      "No connection to the database right now. Connect to WiFi and try again. Your stats are still saved on this phone.")), { back: home, backLabel: "Home" });
    return;
  }
  const onServer = new Set(res.plays), missing = local.filter((id) => !onServer.has(id));
  const gameOK = res.games.length === games.length, ok = gameOK && !missing.length;
  openSheet("Check the database", ok ? "✓ Everything made it" : "Not everything is there yet", (s) => {
    s.append(el("p", "help", `<b>On this phone:</b> ${games.length} game${games.length === 1 ? "" : "s"}, ${local.length} plays<br>
      <b>In the database:</b> ${res.games.length} game${res.games.length === 1 ? "" : "s"}, ${res.plays.length} plays`));
    s.append(el("p", "help", ok
      ? "Every play logged on this phone is in Firebase. Offline saving works on this phone."
      : `${missing.length} play${missing.length === 1 ? " hasn't" : "s haven't"} reached the database yet. If the bottom of Home doesn't say ✓ All stats synced, wait for it and check again.`));
  }, { back: home, backLabel: "Home" });
}

function avatarHTML(p) {
  if (p && p.photo) return `<img src="${esc(p.photo)}" alt="">`;
  return "#" + esc((p && p.number) || "—");
}

function renderHome() {
  const p = S.profile || {};
  $("h-av").innerHTML = avatarHTML(p);
  $("h-name").textContent = p.name || "Player";
  $("h-sub").textContent = p.position || "Point Guard";
  if ($("h-team")) $("h-team").textContent = TEAM_NAME;
  if ($("h-year")) $("h-year").textContent = SEASON_LABEL;
  syncBadge();
  renderTestBox();
  renderSpaceWarn();

  // Next game card
  const live = liveGame(), up = upcoming(), next = live || up[0];
  const startB = $("ng-start");
  if (next) {
    if (live) $("ng-when").textContent = "Game in progress";
    else {
      const days = Math.round((new Date(next.date + "T00:00") - new Date(todayStr() + "T00:00")) / 864e5);
      $("ng-when").textContent = "Next game · " + (days <= 0 ? "Today" : days === 1 ? "Tomorrow" : `in ${days} days`);
    }
    $("ng-opp").textContent = next.opp;
    $("ng-meta").textContent = `${fmtLong(next.date)} · ${timeLabel(next.time)} · ${next.ha === "H" ? "Home" : "Away"}${next.fac ? " · " + next.fac : ""}`;
    $("ng-type").textContent = next.type === "Scrimmage" ? "Scrimmage · not counted in season averages" : next.type;
    startB.textContent = live ? "Resume Game" : "Start Game";
    startB.onclick = () => (live ? show("v-live") : startGame(next));
  } else {
    $("ng-when").textContent = "Next game";
    $("ng-opp").textContent = "No upcoming games";
    $("ng-meta").textContent = "Add one from the schedule.";
    $("ng-type").textContent = "";
    startB.textContent = "Open schedule";
    startB.onclick = openSchedule;
  }

  const rest = up.filter((g) => g !== next).slice(0, 2), upEl = $("h-up");
  upEl.innerHTML = "";
  if (!rest.length) upEl.append(el("div", "row", `<div class="o" style="grid-column:1/-1;color:var(--muted);font-weight:400">Nothing else scheduled.</div>`));
  rest.forEach((g) => {
    const r = el("div", "row");
    r.append(el("div", "d", fmtShort(g.date)), el("div", "o", esc(g.opp)), el("div", "m", `${timeLabel(g.time)} · ${g.ha === "H" ? "Home" : "Away"} · ${g.type}`));
    upEl.append(r);
  });
  $("h-sched").textContent = "Full schedule →";

  // Season snapshot
  const counted = doneGames().filter((g) => g.type !== "Scrimmage" || S.settings.includeScrim);
  const snap = seasonSnapshot(counted.map(gameStats));
  $("h-snapnote").textContent = counted.length ? `${counted.length} game${counted.length > 1 ? "s" : ""}` : "";
  $("h-snap").innerHTML = [["PPG", snap.ppg], ["APG", snap.apg], ["3PT%", snap.tp], ["AST/TO", snap.ato]]
    .map(([l, v]) => `<div><b>${v}</b><span>${l}</span></div>`).join("");

  // Recent activity
  const done = doneGames(), act = $("h-act");
  let html = "";
  if (done.length >= 2) {
    const withPts = done.map((g) => [g, gameStats(g).pts]).filter(([, v]) => v != null);
    if (withPts.length) {
      const [hg, hv] = withPts.reduce((a, b) => (b[1] > a[1] ? b : a));
      if (hv > 0) html += `<div>Career high: ${hv} points<small>${fmtShort(hg.date)} · ${esc(hg.opp)}</small></div>`;
    }
  }
  done.slice(0, 3).forEach((g) => {
    const s = gameStats(g);
    const bits = [s.pts != null && s.pts + " pts", s.ast != null && s.ast + " ast", s.to != null && s.to + " to"].filter(Boolean).join(" · ");
    html += `<div data-gid="${esc(g.id)}" role="button" tabindex="0" style="cursor:pointer">${esc(g.opp)}${bits ? " · " + bits : ""}<small>${fmtShort(g.date)} · ${g.partial ? "⚠ Partial Stats" : "Complete"}${g.sb ? " · scorebook" : ""}</small></div>`;
  });
  if (!html) html = `<div class="none">Nothing yet.${up[0] ? ` The first game is ${fmtShort(up[0].date)} ${esc(up[0].opp)}.` : ""}</div>`;
  act.innerHTML = html;
  act.querySelectorAll("[data-gid]").forEach((d) => (d.onclick = () => openGame(d.dataset.gid, "home")));
}

function renderLive() {
  const g = liveGame();
  if (!g) { show("v-home"); return; }
  const lp = livePlays().filter((p) => p.type !== "period");
  $("l-per").textContent = periodL();
  $("l-pts").textContent = lp.reduce((s, p) => s + ptsOf(p), 0);
  const pf = lp.reduce((s, p) => s + pfOf(p), 0);
  $("l-pf").textContent = pf; $("l-pfw").classList.toggle("hot", pf >= 4);
  $("l-log").textContent = `Game log (${lp.length})`;
  $("l-note").textContent = `${g.opp} · tap where he shot (● make ✕ miss)` +
    (isPending() || !navigator.onLine ? " · saved on phone" : "");
  draw();
}

// ---------------------------------------------------------------------------
// Court
// ---------------------------------------------------------------------------
const cv = $("court");
// The court picture is drawn once and reused; only the shot marks are redrawn after each play.
let courtCache = null;
function courtBackground(w, h, dpr, v) {
  const key = `${w}x${h}|${v("--z-lay-a")}|${v("--cline")}`;
  if (courtCache && courtCache.key === key) return courtCache.canvas;
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const ctx = c.getContext("2d"), sx = w / W, sy = h / H;
  const px = (x) => (x * sx) / dpr, py = (y) => (y * sy) / dpr;
  const tint = { lay: [v("--z-lay-a"), v("--z-lay-b")], mid: [v("--z-mid-a"), v("--z-mid-b")], three: [v("--z3-a"), v("--z3-b")] };
  ctx.setTransform(sx, 0, 0, sy, 0, 0);
  const st = 1.5, acc = {};
  for (let y = 0; y < H; y += st) for (let x = 0; x < W; x += st) {
    const id = classify(x + st / 2, y + st / 2), z = ZM[id];
    ctx.fillStyle = tint[z.c][z.alt]; ctx.fillRect(x, y, st + 0.06, st + 0.06);
    const a = acc[id] || (acc[id] = { x: 0, y: 0, n: 0 }); a.x += x; a.y += y; a.n++;
  }
  ctx.strokeStyle = v("--cline"); ctx.lineWidth = 1.3;
  ctx.strokeRect(0.7, 0.7, W - 1.4, H - 1.4); ctx.strokeRect(114, 0, 72, 114);
  ctx.beginPath(); ctx.arc(150, 114, 36, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(BX - R3, 0); ctx.lineTo(BX - R3, BY); ctx.arc(BX, BY, R3, Math.PI, 0, true); ctx.lineTo(BX + R3, 0); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(132, 22); ctx.lineTo(168, 22); ctx.lineWidth = 2; ctx.stroke();
  ctx.beginPath(); ctx.lineWidth = 1.3; ctx.arc(BX, BY, 5, 0, Math.PI * 2); ctx.stroke();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = v("--zlabel"); ctx.font = '700 11px "Source Sans 3",-apple-system,Arial,sans-serif';
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const nudge = { PA: [0, 12], LC: [0, -4], RC: [0, -4], LB: [0, -6], RB: [0, -6] };
  for (const id in acc) { const a = acc[id], nd = nudge[id] || [0, 0]; ctx.fillText(ZM[id].s, px(a.x / a.n + nd[0]), py(a.y / a.n + nd[1])); }
  courtCache = { key, canvas: c };
  return c;
}
function draw() {
  if (view !== "v-live") return;
  paintCourt(cv, livePlays(), sel);
}
// Draws the court plus the shot marks for the plays given (made = green dot, missed = red X).
function paintCourt(canvas, plays, hi, ring = null) {
  const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (!w || !h) return;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const css = getComputedStyle(document.documentElement), v = (n) => css.getPropertyValue(n).trim();
  const ctx = canvas.getContext("2d"), sx = w / W, sy = h / H;
  const px = (x) => (x * sx) / dpr, py = (y) => (y * sy) / dpr;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(courtBackground(w, h, dpr, v), 0, 0);
  if (hi) {
    ctx.setTransform(sx, 0, 0, sy, 0, 0); ctx.globalAlpha = 0.5; ctx.fillStyle = v("--zsel");
    const st = 1.5;
    for (let y = 0; y < H; y += st) for (let x = 0; x < W; x += st) if (classify(x + st / 2, y + st / 2) === hi) ctx.fillRect(x, y, st + 0.06, st + 0.06);
    ctx.globalAlpha = 1;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  plays.filter((p) => p.type === "shot" && p.x != null).forEach((p) => {
    const x = px(p.x), y = py(p.y);
    if (p.f.res === "make") {
      ctx.fillStyle = v("--make"); ctx.beginPath(); ctx.arc(x, y, 5.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = v("--surface"); ctx.lineWidth = 1.5; ctx.stroke();
    } else {
      ctx.strokeStyle = v("--miss"); ctx.lineWidth = 2.5; ctx.beginPath();
      ctx.moveTo(x - 4.5, y - 4.5); ctx.lineTo(x + 4.5, y + 4.5); ctx.moveTo(x + 4.5, y - 4.5); ctx.lineTo(x - 4.5, y + 4.5); ctx.stroke();
    }
  });
  if (ring && ring.x != null) { // circle one shot (the one being moved)
    ctx.strokeStyle = v("--def"); ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(px(ring.x), py(ring.y), 11, 0, Math.PI * 2); ctx.stroke();
  }
}
new ResizeObserver(draw).observe(cv);
try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", draw); } catch { /* older Safari */ }

cv.addEventListener("click", (e) => {
  const r = cv.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * W, y = ((e.clientY - r.top) / r.height) * H;
  const z = ZM[classify(x, y)];
  sel = z.id; draw();
  const open = (pre) => shotSheet(pre, (f) => {
    const shot = mk("shot", f, { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
    if (f.fo) ftPrompt(f.res === "make" ? 1 : ZM[f.zone].p, shot, () => open(f));
    else { closeSheet(); add([shot], playText(shot)); }
  }, null, `${ZM[pre.zone].p}-pointer · ${periodL()}`);
  open({ zone: z.id });
});

// ---------------------------------------------------------------------------
// Logging plays
// ---------------------------------------------------------------------------
const mk = (type, f, extra = {}) => ({ type, f, q: periodL(), ...extra });
function add(list, msg) {
  const g = liveGame(); if (!g) return;
  const grp = stamp();
  list.forEach((p) => savePlay({ ...p, id: newId("plays"), gameId: g.id, ts: stamp(), g: grp }));
  if (msg) toast(msg, true, true);
}
function undo() {
  const lp = livePlays();
  if (!lp.length) { toast("Nothing to undo", false); return; }
  const last = lp[lp.length - 1], grp = lp.filter((p) => p.g === last.g);
  grp.forEach(delPlay);
  toast("Undone: " + (last.type === "period" ? "period change" : playText(grp[0])), false);
}
$("l-undo").onclick = undo;

// Reopen the last play's screen with its choices filled in, to add anything missed.
function reopen() {
  const lp = livePlays().filter((p) => p.type !== "period");
  if (!lp.length) { toast("Nothing to reopen", false); return; }
  const last = lp[lp.length - 1], grp = lp.filter((p) => p.g === last.g), p = grp[0];
  const back = () => closeSheet(false);
  if (p.type !== "shot") return editPlay(p, back);
  const sub = `Reopened · ${p.q}`;
  const done = () => { closeSheet(false); toast("Changes saved", false); };
  const edit = { close: back, del: () => { grp.forEach(delPlay); closeSheet(false); toast("Play deleted", false); } };
  const save = shotEditSave(p, done, (f, again) => shotSheet(f, again, edit, sub));
  shotSheet(p.f, save, edit, sub);
}
// Saving an edited shot. Turning Fouled on attaches his free throws: ones already
// logged right after the shot (same quarter) are linked; if there are none, the free
// throw screen opens. Turning Fouled off removes that shot's free throws.
function shotEditSave(p, done, reshow) {
  const save = (f) => {
    const grp = groupOf(p), fts = grp.filter((x) => x.type === "ft");
    if (f.fo && !p.f.fo && !fts.length) {
      const n = f.res === "make" ? 1 : ZM[f.zone].p;
      const list = gamePlays(p.gameId).filter((x) => x.type !== "period"), i = list.indexOf(p), after = [];
      for (let j = i + 1; j < list.length && after.length < n && loneFT(list[j]) && list[j].q === p.q; j++) after.push(list[j]);
      if (after.length) {
        after.forEach((x, k) => { x.g = p.g; x.f = { ...x.f, i: k + 1, n: after.length }; writePlay(x); });
        updPlay(p, { f }); return done();
      }
      return ftPrompt(n, { ...p, f }, () => reshow(f, save), (newFts) => {
        updPlay(p, { f });
        newFts.forEach((ft, k) => savePlay({ ...ft, q: p.q, id: newId("plays"), gameId: p.gameId, ts: p.ts + (k + 1) / 100, g: p.g }));
        done();
      });
    }
    if (!f.fo && p.f.fo) fts.forEach(delPlay);
    updPlay(p, { f }); done();
  };
  return save;
}
$("l-reopen").onclick = reopen;
$("l-nextq").onclick = () => {
  const from = periodL();
  add([{ type: "period", f: {}, q: from }]);
  toast(`${from} ended · now ${periodL()}`, true);
};

// ---------------------------------------------------------------------------
// Sheets
// ---------------------------------------------------------------------------
function openSheet(title, sub, build, { back = null, backLabel = null } = {}) {
  const s = $("sin"); s.innerHTML = ""; s.className = "sin"; // reset any screen-specific class
  s.append(btn("backb", "← " + esc(backLabel || (back ? "Back" : "Back to game")), () => (back ? back() : closeSheet(true))));
  s.append(el("div", "sh", `<h3>${esc(title)}</h3>${sub ? `<p>${esc(sub)}</p>` : ""}`));
  build(s);
  $("sheet").hidden = false; $("sheet").scrollTop = 0; $("toast").hidden = true;
}
function closeSheet(cancelled) {
  $("sheet").hidden = true; sel = null; draw();
  if (cancelled) toast("Cancelled · nothing logged", false);
}
const home = () => { if (VIEW_KEY) return openPlayerCard(); closeSheet(false); show("v-home"); };

function chips(defs, st, cls = "") {
  const w = el("div", "chips");
  defs.forEach((d) => {
    const c = btn("chip " + cls, esc(d.label), () => {
      const on = !st[d.id];
      if (d.ex && on) defs.filter((o) => o.ex === d.ex).forEach((o) => { st[o.id] = false; w.querySelector(`[data-id="${o.id}"]`).setAttribute("aria-pressed", "false"); });
      st[d.id] = on; c.setAttribute("aria-pressed", on);
    });
    c.dataset.id = d.id; c.setAttribute("aria-pressed", !!st[d.id]); w.append(c);
  });
  return w;
}
const optLabel = () => el("div", "opt", "Optional details");
const editHelp = (edit) => (edit ? el("p", "help", "Change any detail and tap Save changes. Tapping a different result also saves. The current result is outlined.") : null);
// Editing: saves the changed details and keeps the current result.
function saveChangesBtn(s, edit, getF, save) {
  if (!edit) return;
  s.append(btn("save", "Save changes", () => save(getF())));
}
function deleteBtn(s, edit) {
  if (!edit) return;
  if (edit.extra) edit.extra(s);
  s.append(armed(btn("ghost danger", "Delete this play"), "Tap again to delete", edit.del));
}
const sheetOpts = (edit) => (edit ? { back: edit.close, backLabel: "Back" } : {});

// ---------------------------------------------------------------------------
// Entry flows (also used for editing)
// ---------------------------------------------------------------------------
function shotSheet(pre, save, edit, sub) {
  const st = { zone: pre.zone, fb: !!pre.fb, t0: pre.st === 0, t1: pre.st === 1, as: !!pre.as, fo: !!pre.fo, res: pre.res };
  function paint() {
    const z = ZM[st.zone], ty = shotTypes(z);
    openSheet(edit ? "Edit shot" : z.name, sub, (s) => {
      if (edit) {
        s.append(el("div", "opt", "Zone"));
        const zw = el("div", "chips");
        ZONES.forEach((zz) => {
          const c = btn("chip sm", zz.s + (zz.p === 3 ? " 3" : ""), () => { if (ZM[st.zone].c !== zz.c) st.t0 = st.t1 = false; st.zone = zz.id; paint(); });
          c.setAttribute("aria-pressed", zz.id === st.zone); zw.append(c);
        });
        s.append(zw);
      }
      s.append(optLabel(), chips([{ id: "fb", label: "Fast Break" }, { id: "t0", label: ty[0], ex: "t" }, { id: "t1", label: ty[1], ex: "t" }, { id: "as", label: "Assisted" }], st));
      const h = editHelp(edit); if (h) s.append(h);
      const go = (r) => save({ zone: st.zone, res: r, fb: st.fb, st: st.t0 ? 0 : st.t1 ? 1 : null, as: st.as, fo: st.fo });
      saveChangesBtn(s, edit, () => ({ zone: st.zone, res: st.res, fb: st.fb, st: st.t0 ? 0 : st.t1 ? 1 : null, as: st.as, fo: st.fo }), save);
      const bg = el("div", "bigs two");
      const mkB = cur(btn("big mk", "", () => go("make")), edit && st.res === "make");
      const msB = cur(btn("big ms", "", () => go("miss")), edit && st.res === "miss");
      const foB = btn("big sm nt fo full", "", () => { st.fo = !st.fo; label(); });
      const label = () => {
        foB.setAttribute("aria-pressed", st.fo);
        foB.innerHTML = st.fo ? "FOULED<small>On · tap again to clear</small>" : "FOULED<small>Tap if he was fouled on the shot</small>";
        mkB.innerHTML = st.fo ? "MAKE<small>And-1 · 1 free throw</small>" : "MAKE";
        msB.innerHTML = st.fo ? `MISS<small>Shooting foul · ${z.p} free throws</small>` : "MISS";
      };
      label();
      bg.append(foB, mkB, msB);
      bg.append(cur(btn("big sm nt full", "Air ball", () => go("air")), edit && st.res === "air"));
      s.append(bg); deleteBtn(s, edit);
    }, sheetOpts(edit));
  }
  paint();
}

function ftPrompt(n, shot, back, finish) {
  const res = Array(n).fill(null), and1 = shot.f.res === "make";
  finish = finish || ((fts) => { closeSheet(); add([shot, ...fts], fts.length ? `${playText(shot)} + FTs ${fts.filter((f) => f.f.made).length}/${n}` : playText(shot)); });
  openSheet("Free throws", `${shot.type === "fd" ? "Floor foul" : and1 ? "And-1" : "Shooting foul"} · ${n} shot${n > 1 ? "s" : ""}`, (s) => {
    for (let i = 0; i < n; i++) {
      const row = el("div", "ftrow"); row.append(el("div", "lab", `FT ${i + 1}`));
      const m = btn("big mk", "Made", () => pick(i, true, m, x)), x = btn("big ms", "Missed", () => pick(i, false, m, x));
      row.append(m, x); s.append(row);
    }
    const skip = btn("big sm nt", "Skip free throws", () => finish([]));
    skip.style.marginTop = "auto"; s.append(skip);
  }, { back, backLabel: shot.type === "fd" ? "Back to foul" : "Back to shot" });
  function pick(i, made, m, x) {
    res[i] = made; m.setAttribute("aria-pressed", made); x.setAttribute("aria-pressed", !made);
    if (res.every((r) => r !== null)) setTimeout(() => {
      const fts = res.map((r, j) => mk("ft", { made: r, i: j + 1, n }));
      finish(fts);
    }, 250);
  }
}

function astSheet(pre, save, edit, sub) {
  const st = { hk: !!pre.hk, bp: !!pre.bp, fb: !!pre.fb };
  openSheet(edit ? "Edit assist" : "Assist", sub, (s) => {
    s.append(optLabel(), chips([{ id: "hk", label: "Hockey" }, { id: "bp", label: "Bounce Pass" }, { id: "fb", label: "Fast Break" }], st));
    const h = editHelp(edit); if (h) s.append(h);
    const go = (r) => save({ res: r, hk: st.hk, bp: st.bp, fb: st.fb });
    saveChangesBtn(s, edit, () => ({ res: pre.res, hk: st.hk, bp: st.bp, fb: st.fb }), save);
    const bg = el("div", "bigs two");
    bg.append(cur(btn("big mk", "SCORED 2", () => go(2)), edit && pre.res === 2), cur(btn("big mk", "SCORED 3", () => go(3)), edit && pre.res === 3));
    bg.append(cur(btn("big sm nt full", "Teammate missed", () => go(0)), edit && pre.res === 0));
    s.append(bg); deleteBtn(s, edit);
  }, sheetOpts(edit));
}

function toSheet(pre, save, edit, sub) {
  const st = { forced: !!pre.forced, fb: !!pre.fb };
  openSheet(edit ? "Edit turnover" : "Turnover", sub, (s) => {
    s.append(optLabel(), chips([{ id: "forced", label: "Forced" }, { id: "fb", label: "Fast Break" }], st));
    const h = editHelp(edit); if (h) s.append(h);
    saveChangesBtn(s, edit, () => ({ kind: pre.kind, forced: st.forced, fb: st.fb }), save);
    const g = el("div", "tgrid");
    TURNOVERS.forEach((k) => g.append(cur(btn("big " + (k === "Offensive Foul" ? "of" : "nt"), k, () => save({ kind: k, forced: st.forced, fb: st.fb })), edit && pre.kind === k)));
    s.append(g); deleteBtn(s, edit);
  }, sheetOpts(edit));
}

// withFT: show the "2 free throws" toggle (new entries only). save(f, ft) gets ft = true when it's on.
function fdSheet(pre, save, edit, sub, withFT = false) {
  const st = { fb: !!pre.fb, ft: false };
  openSheet(edit ? "Edit foul drawn" : "Foul drawn", sub, (s) => {
    s.append(optLabel(), chips([{ id: "fb", label: "Fast Break" }], st));
    const h = editHelp(edit); if (h) s.append(h);
    saveChangesBtn(s, edit, () => ({ how: pre.how, fb: st.fb }), save);
    const bg = el("div", "bigs");
    if (withFT) {
      const ftB = btn("big sm nt fo full", "", () => { st.ft = !st.ft; label(); });
      const label = () => {
        ftB.setAttribute("aria-pressed", st.ft);
        ftB.innerHTML = st.ft ? "2 FREE THROWS<small>On · tap again to clear</small>" : "2 FREE THROWS<small>Tap if he went to the line (bonus)</small>";
      };
      label(); bg.append(ftB);
    }
    bg.append(cur(btn("big of", "OFF THE DRIBBLE", () => save({ how: "dribble", fb: st.fb }, st.ft)), edit && pre.how === "dribble"),
      cur(btn("big of", "OFF THE BALL", () => save({ how: "ball", fb: st.fb }, st.ft)), edit && pre.how === "ball"));
    s.append(bg); deleteBtn(s, edit);
  }, sheetOpts(edit));
}

function fcSheet(pre, save, edit, sub) {
  const st = { sh: !!pre.sh, fb: !!pre.fb };
  openSheet(edit ? "Edit foul" : "Foul committed", sub, (s) => {
    s.append(optLabel(), chips([{ id: "sh", label: "Shooting Foul" }, { id: "fb", label: "Fast Break" }], st));
    const h = editHelp(edit); if (h) s.append(h);
    saveChangesBtn(s, edit, () => ({ smart: pre.smart ?? null, sh: st.sh, fb: st.fb }), save);
    const bg = el("div", "bigs");
    bg.append(cur(btn("big df", "SMART FOUL<small>Stopped an easy basket</small>", () => save({ smart: true, sh: st.sh, fb: st.fb })), edit && pre.smart === true),
      cur(btn("big ms", "NOT SMART<small>Reach, gamble, lazy</small>", () => save({ smart: false, sh: st.sh, fb: st.fb })), edit && pre.smart === false),
      cur(btn("big sm nt full", "NEITHER<small>Just a foul</small>", () => save({ smart: null, sh: st.sh, fb: st.fb })), edit && pre.smart == null));
    s.append(bg); deleteBtn(s, edit);
  }, sheetOpts(edit));
}

function oppSheet(pre, save, edit, sub) {
  openSheet(edit ? "Edit opponent shot" : "Opponent shot", sub, (s) => {
    const h = editHelp(edit); if (h) s.append(h);
    const g = el("div", "oppg");
    g.append(el("div", ""), el("div", "colh", "Layup"), el("div", "colh", "Mid"), el("div", "colh", "Three"));
    [["Scored on", "ms", false], ["Stopped", "mk", true]].forEach(([lab, c, stop]) => {
      g.append(el("div", "lab", lab));
      ["Layup", "Mid", "Three"].forEach((k) => g.append(cur(btn("big " + c, stop ? "Stop" : "Scored", () => save({ cat: k, stop })), edit && pre.cat === k && pre.stop === stop)));
    });
    s.append(g); deleteBtn(s, edit);
  }, sheetOpts(edit));
}

const newSave = (type) => (f) => { closeSheet(); const p = mk(type, f); add([p], playText(p)); };
const FLOWS = {
  ftm: () => { const p = mk("ft", { made: true }); add([p], playText(p)); },
  ftx: () => { const p = mk("ft", { made: false }); add([p], playText(p)); },
  ast: () => astSheet({}, newSave("ast"), null, periodL()),
  to: () => toSheet({}, newSave("to"), null, periodL()),
  fd: function fd() {
    fdSheet({}, (f, ft) => {
      const p = mk("fd", f);
      if (ft) return ftPrompt(2, p, fd, (fts) => { closeSheet(); add([p, ...fts], fts.length ? `${playText(p)} + FTs ${fts.filter((x) => x.f.made).length}/2` : playText(p)); });
      closeSheet(); add([p], playText(p));
    }, null, `On the floor · ${periodL()}`, true);
  },
  fc: () => fcSheet({}, newSave("fc"), null, periodL()),
  opp: () => oppSheet({}, newSave("opp"), null, `He was guarding the shooter · ${periodL()}`),
};
Object.keys(SIMPLE).forEach((k) => (FLOWS[k] = () => { const p = mk(k, {}); add([p], playText(p)); }));
document.querySelectorAll("[data-a]").forEach((b) => (b.onclick = () => FLOWS[b.dataset.a]()));

// ---------------------------------------------------------------------------
// Quarters
// ---------------------------------------------------------------------------
const qNum = (q) => { const m = /^OT(\d+)$/.exec(q || ""); return m ? 4 + +m[1] : +String(q || "Q1").slice(1) || 1; };
const qLab = (n) => (n <= 4 ? "Q" + n : "OT" + (n - 4));
const nextQ = (q) => qLab(qNum(q) + 1);
// Quarters to offer: Q1–Q4, any overtime already used, plus one more overtime.
function qChoices(gid) {
  const top = Math.max(4, ...gamePlays(gid).map((x) => qNum(x.q)));
  return Array.from({ length: top + 1 }, (_, i) => qLab(i + 1));
}
// A shot and its free throws are one group; they always move together.
const groupOf = (p) => (p.g ? gamePlays(p.gameId).filter((x) => x.g === p.g) : [p]);
function writePlay(x) { const { id, ...d } = x; put("plays", id, clean(d)); }
function moveToQuarter(p, q) {
  groupOf(p).forEach((x) => { x.q = q; writePlay(x); });
  render();
}
// "Start next quarter here": this play and every play after it move up one quarter,
// and a quarter change is added just before it (so a live game's quarter counter is right too).
function laterPlays(p) {
  const from = Math.min(...groupOf(p).map((x) => x.ts));
  return gamePlays(p.gameId).filter((x) => x.ts >= from);
}
function startNextQuarterAt(p) {
  const list = laterPlays(p), from = Math.min(...list.map((x) => x.ts)), endedQ = p.q;
  list.forEach((x) => { x.q = nextQ(x.q); writePlay(x); });
  savePlay({ type: "period", f: {}, q: endedQ, id: newId("plays"), gameId: p.gameId, ts: from - 1, g: stamp() });
}
function quarterSection(p, back) {
  return (s) => {
    s.append(el("div", "secttl", "Quarter · tap to move this play"));
    const w = el("div", "chips");
    qChoices(p.gameId).forEach((q) => {
      const c = btn("chip sm", q, () => {
        if (q === p.q) return;
        moveToQuarter(p, q); back(); toast(`Moved to ${q}`, false);
      });
      c.setAttribute("aria-pressed", q === p.q); w.append(c);
    });
    s.append(w);
    const n = laterPlays(p).filter((x) => x.type !== "period").length, nq = nextQ(p.q);
    const b = btn("ghost", `Start ${nq} here`, null);
    s.append(armed(b, `Tap again: ${n} play${n === 1 ? "" : "s"} move up one quarter`, () => {
      startNextQuarterAt(p); back(); toast(`${nq} now starts with this play`, false);
    }));
    s.append(el("p", "help", `For a missed Next Q tap. This play and the ${n - 1} after it each move up one quarter (${p.q} becomes ${nq}).`));
  };
}

// ---------------------------------------------------------------------------
// Link free throws that were entered on their own to the foul they came from
// ---------------------------------------------------------------------------
// Free throws with no shot or foul drawn attached.
const loneFT = (x) => x.type === "ft" && groupOf(x).every((y) => y.type === "ft");
// This free throw plus the lone free throws right next to it in the same quarter, up to n.
function ftRun(p, n) {
  const list = gamePlays(p.gameId).filter((x) => x.type !== "period"), i = list.indexOf(p), out = [p];
  for (let j = i + 1; j < list.length && out.length < n && loneFT(list[j]) && list[j].q === p.q; j++) out.push(list[j]);
  for (let j = i - 1; j >= 0 && out.length < n && loneFT(list[j]) && list[j].q === p.q; j--) out.unshift(list[j]);
  return out;
}
// Saves the new shot/foul just before the free throws and groups them together.
function attachFTs(p, play, n) {
  const fts = ftRun(p, n), grp = stamp(), first = Math.min(...fts.map((x) => x.ts));
  savePlay({ ...play, q: p.q, id: newId("plays"), gameId: p.gameId, ts: first - 1, g: grp });
  fts.forEach((x, i) => { x.g = grp; x.f = { ...x.f, i: i + 1, n: fts.length }; writePlay(x); });
  render();
  return fts.length;
}
// Move a saved shot to a new spot on the court. The zone follows the spot.
function moveShot(p, back) {
  openSheet("Move shot", `${playText(p)} · ${p.q}`, (s) => {
    const wrap = el("div", "court"), cvs = el("canvas", "");
    cvs.setAttribute("aria-label", "Half court. Tap where the shot really was.");
    wrap.append(cvs);
    s.append(el("p", "help", p.x != null ? "Tap where the shot really was. This shot is circled; other shots this game are shown." : "Tap where the shot really was. Other shots this game are shown."), wrap);
    requestAnimationFrame(() => paintCourt(cvs, statPlays(p.gameId), null, p));
    cvs.addEventListener("click", (e) => {
      const r = cvs.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * W, y = ((e.clientY - r.top) / r.height) * H, z = ZM[classify(x, y)];
      const f = { ...p.f, zone: z.id };
      if (ZM[p.f.zone].c !== z.c) f.st = null; // shot types differ near the rim vs. farther out
      updPlay(p, { f, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
      back(); toast(`Shot moved · ${z.name}`, false);
    });
  }, { back, backLabel: "Back" });
}

function pickShotSpot(p, back) {
  openSheet("Where was the shot?", `Tap the spot he shot from · ${p.q}`, (s) => {
    const wrap = el("div", "court"), cvs = el("canvas", "");
    cvs.setAttribute("aria-label", "Half court. Tap the spot where he shot.");
    wrap.append(cvs); s.append(wrap, el("p", "help", "Shots already logged this game are shown."));
    requestAnimationFrame(() => paintCourt(cvs, statPlays(p.gameId), null));
    cvs.addEventListener("click", (e) => {
      const r = cvs.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * W, y = ((e.clientY - r.top) / r.height) * H, z = ZM[classify(x, y)];
      const again = () => pickShotSpot(p, back);
      shotSheet({ zone: z.id, fo: true }, (f) => {
        const shot = { type: "shot", f, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
        const n = !f.fo ? 0 : f.res === "make" ? 1 : z.p;
        if (n) attachFTs(p, shot, n);
        else savePlay({ ...shot, q: p.q, id: newId("plays"), gameId: p.gameId, ts: p.ts - 1, g: stamp() });
        back(); toast(`Added: ${playText(shot)}`, false);
      }, null, `${z.p}-pointer · ${p.q} · linking free throws`);
      const bb = $("sin").querySelector(".backb"); bb.textContent = "← Back"; bb.onclick = again;
    });
  }, { back, backLabel: "Back" });
}
function ftLinkSection(p, back) {
  if (!loneFT(p)) return null;
  const w = el("div", "mlist");
  w.append(el("div", "secttl", "Where did this free throw come from?"));
  w.append(btn("ghost", "Fouled on a shot · add where he shot", () => pickShotSpot(p, back)));
  w.append(btn("ghost", "Floor foul (bonus) · add a foul drawn", () => {
    fdSheet({}, (f) => {
      const play = { type: "fd", f };
      attachFTs(p, play, 2); back(); toast(`Added: ${playText(play)}`, false);
    }, null, `${p.q} · linking free throws`);
    const bb = $("sin").querySelector(".backb"); bb.textContent = "← Back"; bb.onclick = back;
  }));
  return w;
}

// ---------------------------------------------------------------------------
// Edit a play
// ---------------------------------------------------------------------------
function editPlay(p, back) {
  const sub = `Editing · ${p.q}`;
  const done = (msg) => { back(); toast(msg, false); };
  const quarters = quarterSection(p, back);
  const extra = p.type !== "shot" ? quarters : (s) => {
    s.append(btn("ghost", "Move on the shot chart", () => moveShot(p, () => editPlay(p, back))));
    quarters(s);
  };
  const edit = { close: back, del: () => { delPlay(p); done("Play deleted"); }, extra };
  const save = (f) => { updPlay(p, { f }); done("Changes saved"); };
  switch (p.type) {
    case "shot": return shotSheet(p.f, shotEditSave(p, () => done("Changes saved"), (f, again) => shotSheet(f, again, edit, sub)), edit, sub);
    case "ast": return astSheet(p.f, save, edit, sub);
    case "to": return toSheet(p.f, save, edit, sub);
    case "fd": return fdSheet(p.f, save, edit, sub);
    case "fc": return fcSheet(p.f, save, edit, sub);
    case "opp": return oppSheet(p.f, save, edit, sub);
    case "ft": return openSheet("Edit free throw", sub, (s) => {
      const bg = el("div", "bigs two");
      bg.append(cur(btn("big mk", "MADE", () => save({ ...p.f, made: true })), p.f.made), cur(btn("big ms", "MISSED", () => save({ ...p.f, made: false })), !p.f.made));
      s.append(bg);
      const link = ftLinkSection(p, back); if (link) s.append(link);
      deleteBtn(s, edit);
    }, { back, backLabel: "Back" });
    default: return openSheet("Edit play", sub, (s) => {
      s.append(el("p", "help", "Tap the correct play to save."));
      const g = el("div", "tgrid");
      Object.entries(SIMPLE).forEach(([k, l]) => g.append(cur(btn("big nt", l, () => { updPlay(p, { type: k }); done("Changes saved"); }), p.type === k)));
      s.append(g); deleteBtn(s, edit);
    }, { back, backLabel: "Back" });
  }
}

// newestFirst: the live Game log (recent plays on top for quick fixes).
// Saved games list plays in game order, Q1 to Q4.
function playList(s, gid, back, newestFirst = false) {
  const l = el("div", "loglist");
  const rows = newestFirst ? statPlays(gid).slice().reverse() : gameOrder(gid);
  if (!rows.length) l.append(el("div", "empty", "No plays logged yet."));
  rows.forEach((p) => {
    const pts = ptsOf(p);
    const r = btn("lrow", "", () => editPlay(p, back));
    r.append(el("div", "q", esc(p.q)), el("div", "t", esc(playText(p)) + (pts ? `<span class="p">+${pts}</span>` : "")), el("span", "ed", "Edit"));
    l.append(r);
  });
  s.append(l);
}

function openLiveLog() {
  const g = liveGame(); if (!g) return;
  openSheet("Game log", `${statPlays(g.id).length} plays · tap any play to fix it`, (s) => {
    playList(s, g.id, openLiveLog, true);
    const d = btn("ghost", "Back to game", () => closeSheet(false)); d.style.marginTop = "auto"; s.append(d);
  }, { back: () => closeSheet(false), backLabel: "Back to game" });
}
$("l-log").onclick = openLiveLog;

// ---------------------------------------------------------------------------
// Start / end a game
// ---------------------------------------------------------------------------
function startGame(g) {
  const live = liveGame();
  if (live && live.id !== g.id) { toast("Finish the game in progress first (End game).", false); return; }
  saveGame({ ...g, status: "live" });
  closeSheet(false); show("v-live");
}

// Final score (optional). Stored on the game as score: { us, them }; blank = not entered.
const hasScore = (g) => g.score && g.score.us != null && g.score.them != null;
const scoreText = (g) => {
  if (!hasScore(g)) return "";
  const { us, them } = g.score;
  return `${us > them ? "W" : us < them ? "L" : "T"} ${us}–${them}`;
};
function scoreFields(s, g) {
  const v = g.score || {};
  const us = inp("number", "sc-us", v.us ?? ""), them = inp("number", "sc-them", v.them ?? "");
  [us, them].forEach((i) => { i.inputMode = "numeric"; i.min = "0"; i.placeholder = "—"; });
  const r = el("div", "row2"); r.append(fld(TEAM_NAME, us, "sc-us"), fld(g.opp.replace(/^(vs|@)\s+/, ""), them, "sc-them"));
  s.append(r);
  const num = (i) => (i.value === "" ? null : Math.max(0, Math.round(+i.value)));
  return () => ({ us: num(us), them: num(them) });
}
function openScore(gid, fromSched) {
  const g = S.games.find((x) => x.id === gid); if (!g) return;
  const back = () => openGame(gid, fromSched);
  openSheet("Final score", `${g.opp} · ${fmtLong(g.date)}`, (s) => {
    s.append(el("p", "help", "Leave both boxes empty if you don't know it."));
    const read = scoreFields(s, g);
    const sv = btn("save", "Save score", () => {
      const sc = read();
      if ((sc.us == null) !== (sc.them == null)) { toast("Enter both scores, or leave both empty.", false); return; }
      saveGame({ ...g, score: sc.us == null ? null : sc });
      back(); toast(sc.us == null ? "Score cleared" : "Score saved", false);
    });
    sv.style.marginTop = "auto"; s.append(sv);
  }, { back, backLabel: "Back" });
}

const BOX_BD = { PTS: "pts", FG: "fg", "3PT": "three", FT: "ft", AST: "ast", TO: "to", REB: "reb", STL: "stl", DEFL: "defl", PF: "pf" };
// onTap(key): when given, each stat with a number opens its breakdown.
function boxEl(stats, onTap = null) {
  const w = el("div", "box");
  boxCells(stats).forEach(([k, v]) => {
    const c = el("div", "", `<b class="${v == null ? "blank" : ""}">${v == null ? "—" : v}</b><span>${k}</span>`);
    if (onTap && v != null && BOX_BD[k]) { c.classList.add("bd-tap"); c.setAttribute("role", "button"); c.onclick = () => onTap(BOX_BD[k]); }
    w.append(c);
  });
  return w;
}

function endGame() {
  const g = liveGame(); if (!g) return;
  const P = statPlays(g.id);
  const trk = Object.fromEntries(CATS.map((c) => [c[0], true]));
  openSheet("End game", `${g.opp} · ${fmtLong(g.date)}`, (s) => {
    const stl = el("div", "statusline"), bx = el("div", "");
    s.append(stl, bx, el("div", "secttl", "What did you track this game?"),
      el("p", "help", "Anything you switch to Not tracked is saved as blank, not zero, and won't affect his averages."));
    const t = el("div", "trk");
    CATS.forEach(([id, name, desc, types]) => {
      const n = P.filter((p) => types.includes(p.type)).length, r = el("div", "trow");
      r.append(el("div", "nm", `${name}<small>${desc ? desc + " · " : ""}${n} logged${n === 0 ? " (a real zero counts)" : ""}</small>`));
      const b = btn("tg", "Tracked", () => { trk[id] = !trk[id]; b.setAttribute("aria-pressed", trk[id]); b.textContent = trk[id] ? "Tracked" : "Not tracked"; upd(); });
      b.setAttribute("aria-pressed", "true"); r.append(b); t.append(r);
    });
    s.append(t);
    s.append(el("div", "secttl", "Final score (optional)"));
    const readScore = scoreFields(s, g);
    const sv = btn("save", "Save game", () => {
      const partial = Object.values(trk).some((v) => !v), sc = readScore();
      if ((sc.us == null) !== (sc.them == null)) { toast("Enter both scores, or leave both empty.", false); return; }
      saveGame({ ...g, status: "done", trk: { ...trk }, partial, sb: false, endedAt: Date.now(), score: sc.us == null ? null : sc });
      home(); toast(`Game saved · ${partial ? "Partial Stats" : "Complete"}`, false);
    });
    sv.style.marginTop = "auto"; s.append(sv, btn("ghost", "Keep tracking", () => closeSheet(false)));
    if (!P.length) {
      s.append(armed(btn("ghost danger", "Stop without saving (no plays logged)"), "Tap again to stop", () => {
        gamePlays(g.id).forEach(delPlay);
        saveGame({ ...g, status: "scheduled" }); home(); toast("Stopped. The game is back on the schedule.", false);
      }));
    }
    function upd() {
      const partial = Object.values(trk).some((v) => !v);
      stl.innerHTML = `<span class="pill ${partial ? "part" : "ok"}">${partial ? "⚠ Partial Stats" : "Complete"}</span> ${P.length} plays logged`;
      bx.innerHTML = ""; bx.append(boxEl(statsFromPlays(P, trk)));
    }
    upd();
  }, { back: () => closeSheet(false), backLabel: "Back to game" });
}
$("l-end").onclick = endGame;

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------
function openSchedule() {
  const list = S.games.slice().sort(byDate), today = todayStr();
  const left = list.filter((g) => !g.cancelled && g.status !== "done" && g.date >= today).length;
  openSheet("Schedule", `${left} game${left === 1 ? "" : "s"} remaining · tap a game to open it · press and hold to edit it`, (s) => {
    const l = el("div", "");
    list.forEach((g) => {
      const tag = g.cancelled ? "Cancelled" : g.status === "live" ? "Live" : g.type;
      const r = btn("srow" + (g.date < today ? " past" : "") + (g.cancelled ? " cx" : ""), "", () => { if (held) { held = false; return; } (g.status === "done" ? openGame(g.id, true) : gameForm(g)); });
      // Press and hold (about half a second) opens Edit game (opponent, date, time, facility), saved games too.
      let held = false, timer = null, x0 = 0, y0 = 0;
      const cancel = () => { clearTimeout(timer); timer = null; };
      r.addEventListener("pointerdown", (e) => { held = false; x0 = e.clientX; y0 = e.clientY; cancel(); timer = setTimeout(() => { held = true; timer = null; if (navigator.vibrate) navigator.vibrate(15); gameForm(g); }, 550); });
      r.addEventListener("pointermove", (e) => { if (timer && Math.hypot(e.clientX - x0, e.clientY - y0) > 10) cancel(); });
      ["pointerup", "pointercancel", "pointerleave"].forEach((ev) => r.addEventListener(ev, cancel));
      r.addEventListener("contextmenu", (e) => e.preventDefault());
      r.append(el("div", "d", fmtShort(g.date)), el("div", "o", esc(g.opp)), el("span", "tag " + tag, tag),
        el("div", "m", `${timeLabel(g.time)} · ${g.ha === "H" ? "Home" : "Away"}${g.fac ? " · " + esc(g.fac) : ""}${g.status === "done" ? " · ✓ stats saved" : ""}`));
      l.append(r);
    });
    s.append(l, btn("ghost", "+ Add a game", () => gameForm(null)));
  }, { back: home, backLabel: "Home" });
}
$("h-sched").onclick = openSchedule;

function segCtl(opts, val, onch) {
  const w = el("div", "seg" + (opts.length === 3 ? " three" : ""));
  opts.forEach(([v, l]) => {
    const b = btn("", l, () => { w.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", "false")); b.setAttribute("aria-pressed", "true"); onch(v); });
    b.setAttribute("aria-pressed", v === val); w.append(b);
  });
  return w;
}
function fld(label, ctl, id) { const f = el("div", "fld"), l = el("label", "", label); if (id) l.htmlFor = id; f.append(l, ctl); return f; }
function inp(type, id, val) { const i = document.createElement("input"); i.type = type; i.id = id; if (val != null) i.value = val; return i; }

function gameForm(orig) {
  const isNew = !orig;
  const g = orig ? { ...orig } : { date: "", time: "TBD", ha: "H", opp: "", type: "Game", fac: "", cancelled: false, status: "scheduled", partial: false, sb: false };
  openSheet(isNew ? "Add a game" : "Edit game", isNew ? "Fill in what you know" : fmtLong(g.date), (s) => {
    const op = inp("text", "gf-opp", g.opp); op.placeholder = "vs Dunellen or @ Rahway HS"; s.append(fld("Opponent", op, "gf-opp"));
    const da = inp("date", "gf-date", g.date), ti = inp("time", "gf-time", to24(g.time));
    const tbd = el("label", "chk"), cb = inp("checkbox", "gf-tbd");
    cb.checked = g.time === "TBD"; ti.disabled = cb.checked; cb.onchange = () => (ti.disabled = cb.checked);
    tbd.append(cb, document.createTextNode("Time TBD"));
    const r2 = el("div", "row2"); r2.append(fld("Date", da, "gf-date"), fld("Time", ti, "gf-time")); s.append(r2, tbd);
    const ha = el("div", "fld"); ha.append(el("div", "lb", "Home or away"), segCtl([["H", "Home"], ["A", "Away"]], g.ha, (v) => (g.ha = v))); s.append(ha);
    const ty = el("div", "fld"); ty.append(el("div", "lb", "Type"), segCtl([["Game", "Game"], ["Scrimmage", "Scrimmage"], ["Tournament", "Tournament"]], g.type, (v) => (g.type = v))); s.append(ty);
    const fa = inp("text", "gf-fac", g.fac); fa.placeholder = "Gym or school"; s.append(fld("Facility", fa, "gf-fac"));
    if (g.status === "done") s.append(btn("ghost", "View and edit stats", () => openGame(g.id, true)));

    const sv = btn("save", isNew ? "Add game" : "Save changes", () => {
      if (!op.value.trim() || !da.value) { toast("Add an opponent and a date to save.", false); return; }
      const out = { ...g, opp: op.value.trim(), date: da.value, time: cb.checked || !ti.value ? "TBD" : to12(ti.value), fac: fa.value.trim(), id: g.id || newId("games") };
      saveGame(out); openSchedule(); toast(isNew ? "Game added" : "Game updated", false);
    });
    sv.style.marginTop = "auto"; s.append(sv);

    if (!isNew && g.status === "scheduled" && !g.cancelled) {
      s.append(btn("ghost", "Track this game live", () => startGame(g)));
    }
    if (!isNew && g.status === "scheduled") {
      if (g.cancelled) s.append(btn("ghost", "Restore this game", () => { saveGame({ ...g, cancelled: false }); openSchedule(); toast("Game restored", false); }));
      else s.append(armed(btn("ghost danger", "Cancel this game"), "Tap again to cancel the game", () => { saveGame({ ...g, cancelled: true }); openSchedule(); toast("Game cancelled", false); }));
      // Only games with no saved stats can be deleted (games with stats: delete the stats first).
      s.append(armed(btn("ghost danger", "Delete from schedule"), "Tap again: remove this game for good", () => {
        gamePlays(g.id).forEach(delPlay); photoIds(g).forEach((id) => remove("gamePhotos", id));
        S.games = S.games.filter((x) => x.id !== g.id); S.rawGames = S.rawGames.filter((x) => x.id !== g.id);
        remove("games", g.id); openSchedule(); toast("Game deleted from the schedule", false);
      }));
    }
  }, { back: openSchedule, backLabel: "Schedule" });
}

// ---------------------------------------------------------------------------
// Game Log (all games)
// ---------------------------------------------------------------------------
function openGames() {
  const list = doneGames().reverse(); // in order played, first game at the top
  openSheet("Game log", list.length ? `${list.length} game${list.length > 1 ? "s" : ""} · tap one to see it` : "", (s) => {
    if (list.length) {
      s.append(btn("save", "Export for scouting report", exportCSV),
        el("p", "help", "Saves every play from every game as a spreadsheet file. Attach it in Claude to get a scouting report, or open it in Excel or Numbers."));
    }
    if (!list.length) s.append(el("div", "empty", "No games yet. A game shows up here after you tap End game on the live screen, or enter one from a scorebook (⋯ menu)."));
    list.forEach((g) => {
      const st = gameStats(g), r = btn("srow", "", () => openGame(g.id));
      r.append(el("div", "d", fmtShort(g.date)), el("div", "o", esc(g.opp)), el("span", `pill ${g.partial ? "part" : "ok"}`, g.partial ? "⚠ Partial" : "Complete"),
        el("div", "m", [st.pts != null && st.pts + " pts", st.ast != null && st.ast + " ast", st.to != null && st.to + " to", g.sb && "from scorebook", g.type === "Scrimmage" && "scrimmage"].filter(Boolean).join(" · ")));
      s.append(r);
    });
  }, { back: home, backLabel: "Home" });
}
$("h-log").onclick = openGames;
// Guarded so a page left over from an older version can't stop the rest of the app.
if ($("h-season")) $("h-season").onclick = () => openSeasonStats();
if ($("h-zones")) $("h-zones").onclick = () => { SZ.back = null; openShotZones(); };
if ($("h-card")) $("h-card").onclick = () => { pcAnimNext = true; openPlayerCard(); };
if ($("h-gallery")) $("h-gallery").onclick = () => openGallery(null);
if ($("h-breakdown")) $("h-breakdown").onclick = () => openBreakdown(null, home, "Home");

let chartQ = { gid: null, q: "All" };
function shotChart(s, g) {
  if (chartQ.gid !== g.id) chartQ = { gid: g.id, q: "All" };
  const shots = statPlays(g.id).filter((p) => p.type === "shot");
  const hdr = el("div", "secttl", ""), w = el("div", "chips");
  const cvs = el("canvas", "chart"); cvs.setAttribute("aria-label", "Shot chart for this game");
  const opts = ["All", ...qChoices(g.id).slice(0, -1)];
  const paint = () => {
    const list = chartQ.q === "All" ? shots : shots.filter((p) => p.q === chartQ.q);
    const made = list.filter((p) => p.f.res === "make").length;
    const fouled = list.filter((p) => p.f.fo && p.f.res !== "make").length;
    hdr.textContent = `Shot chart · ${made} of ${list.length - fouled} made` + (fouled ? ` · ${fouled} fouled miss${fouled > 1 ? "es" : ""}` : "") + (chartQ.q === "All" ? "" : ` in ${chartQ.q}`);
    w.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.q === chartQ.q));
    requestAnimationFrame(() => paintCourt(cvs, list, null));
  };
  opts.forEach((q) => { const b = btn("chip sm", q, () => { chartQ.q = q; paint(); }); b.dataset.q = q; w.append(b); });
  s.append(hdr, w, el("div", "court", ""));
  s.lastChild.append(cvs);
  paint();
}

// ---------------------------------------------------------------------------
// Stat breakdown panel (Dec 21, 2026): tap a main stat (Turnovers, Points, FG...) on a
// game page, Season Stats or the Player Card and this slides up over the screen with
// what it's made of (Bad Pass, 8 Seconds...) and a quarter-by-quarter split.
// Math in js/breakdown.js. Swipe down, tap outside or tap ✕ to close.
// ---------------------------------------------------------------------------
function wireBd(root, games, scope) {
  if (!root) return;
  root.querySelectorAll("[data-bd]").forEach((x) => (x.onclick = (e) => { e.stopPropagation(); openStatPanel(x.dataset.bd, games, scope); }));
}
function openStatPanel(key, games, scope) {
  const B = breakdown(key, games, statPlays, gameStats);
  const season = scope === "Season";
  const sub = season ? `Season totals · ${B.games} tracked game${B.games === 1 ? "" : "s"}` : scope;
  const rowH = (r) => `<div class="ss-row"><div>${esc(r.label)}${r.note ? `<small>${esc(r.note)}</small>` : ""}</div><div class="v">${r.value}${r.em ? `<em>${r.em}</em>` : ""}</div>${r.bar != null ? `<div class="ss-meter${r.em ? "" : " g"}"><i style="width:${Math.min(100, r.bar)}%"></i></div>` : ""}</div>`;
  const Q = B.quarters;
  const qH = `<section class="bdp-sec"><h4>By quarter</h4><table class="pc-form bdp-q"><thead><tr>${Q.cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead>
    <tbody><tr>${Q.vals.map((v) => `<td class="n">${v}</td>`).join("")}</tr>${Q.pcts ? `<tr class="p">${Q.pcts.map((v) => `<td>${v}</td>`).join("")}</tr>` : ""}</tbody></table></section>`;
  const body = B.games
    ? B.sections.filter((x) => x.rows.length).map((x) => `<section class="bdp-sec"><h4>${esc(x.title)}</h4>${x.rows.map(rowH).join("")}${x.note ? `<p class="ss-note">${esc(x.note)}</p>` : ""}</section>`).join("") + qH
    : `<p class="help">No details for this stat yet.</p>`;
  const ov = el("div", "bdp", `<div class="bdp-back"></div><div class="bdp-panel" role="dialog" aria-modal="true" aria-label="${esc(B.title)} breakdown">
    <div class="bdp-top"><i class="bdp-grab"></i><div class="bdp-hd"><div><h3>${esc(B.title)}</h3><p>${esc(sub)}</p></div>
      <div class="bdp-tot"><b>${B.total}</b>${B.totalNote ? `<small>${B.totalNote}</small>` : ""}</div>
      <button type="button" class="bdp-x" aria-label="Close">✕</button></div></div>
    <div class="bdp-body">${body}${B.notes.map((n) => `<p class="ss-note">${esc(n)}</p>`).join("")}</div></div>`);
  document.body.append(ov);
  const panel = ov.querySelector(".bdp-panel"), scroller = ov.querySelector(".bdp-body");
  requestAnimationFrame(() => ov.classList.add("in"));
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const close = () => { document.removeEventListener("keydown", onKey); ov.classList.remove("in"); panel.style.transform = ""; setTimeout(() => ov.remove(), 220); };
  document.addEventListener("keydown", onKey);
  ov.querySelector(".bdp-back").onclick = close;
  ov.querySelector(".bdp-x").onclick = close;
  // Swipe down to close (from the top bar, or from the body when it's scrolled to the top).
  let y0 = null, dy = 0;
  panel.addEventListener("touchstart", (e) => { y0 = (e.target.closest(".bdp-top") || scroller.scrollTop <= 0) ? e.touches[0].clientY : null; dy = 0; panel.style.transition = "none"; }, { passive: true });
  panel.addEventListener("touchmove", (e) => { if (y0 == null) return; dy = Math.max(0, e.touches[0].clientY - y0); if (dy > 0) panel.style.transform = `translateY(${dy}px)`; }, { passive: true });
  panel.addEventListener("touchend", () => { panel.style.transition = ""; if (y0 != null && dy > 90) close(); else panel.style.transform = ""; y0 = null; });
}

const gpTab = {}; // gameId -> "stats" | "recap"
function openGame(gid, fromSched = false) {
  const g = S.games.find((x) => x.id === gid); if (!g) { openGames(); return; }
  openSheet(g.opp, fmtLong(g.date) + (hasScore(g) ? " · " + scoreText(g) : ""), (s) => {
    const tab = gpTab[gid] || "stats", sw = el("div", "seg rc-seg");
    [["stats", "Stats"], ["recap", "Recap"]].forEach(([k, l]) => {
      const b = btn("", l, () => { gpTab[gid] = k; openGame(gid, fromSched); }); b.setAttribute("aria-pressed", tab === k); sw.append(b);
    });
    s.append(sw);
    if (tab === "recap") { recapView(s, g, () => openGame(gid, fromSched)); return; }
    s.append(el("div", "statusline", `<span class="pill ${g.partial ? "part" : "ok"}">${g.partial ? "⚠ Partial Stats" : "Complete"}</span>${g.sb ? " Entered from a scorebook" : ""}`));
    s.append(boxEl(gameStats(g), g.sb ? null : (k) => openStatPanel(k, [g], `${g.opp} · ${fmtShort(g.date)}`)));
    if (g.trk) {
      const nt = CATS.filter((c) => g.trk[c[0]] === false).map((c) => c[1]);
      if (nt.length) s.append(el("p", "help", "Not tracked: " + nt.join(", ") + ". These are left out of his averages."));
    }
    if (g.sb) {
      s.append(el("p", "help", "No play-by-play for scorebook games. Blank boxes weren't tracked."));
      if (!VIEW_KEY) s.append(btn("ghost", "Edit scorebook numbers", () => openScorebook(g.id, fromSched)));
    } else {
      gameExtras(s, g);
      shotChart(s, g);
      if (!VIEW_KEY) {
        s.append(el("div", "secttl", "Plays · tap any play to fix it or change its quarter"));
        playList(s, g.id, () => openGame(gid, fromSched));
      }
    }
    gamePhotoSection(s, g, () => openGame(gid, fromSched));
    if (!VIEW_KEY && (!g.sb || g.sbStats)) cardStatsSection(s, g, () => openGame(gid, fromSched));
    if (!g.sb || g.sbStats) s.append(btn("ghost", "Share game card", () => openShareCard(g.id)));
    if (VIEW_KEY) return; // son's view-only card: no editing below
    s.append(btn("ghost", hasScore(g) ? "Edit final score" : "Enter final score", () => openScore(g.id, fromSched)));
    if (fromSched === true) s.append(btn("ghost", "Edit game details (date, time, opponent)", () => gameForm(g)));
    const del = armed(btn("ghost danger", "Delete this game's stats"), "Tap again to delete all stats for this game", () => {
      gamePlays(g.id).forEach(delPlay);
      saveGame({ ...g, status: "scheduled", trk: null, partial: false, sb: false, sbStats: null, score: null });
      (fromSched === "home" ? home : fromSched === "breakdown" ? () => openBreakdown() : fromSched === "season" ? openSeasonStats : fromSched === "card" ? backToCard : fromSched === "gallery" ? () => openGallery() : fromSched ? openSchedule : openGames)(); toast("Stats deleted. The game is back on the schedule.", false);
    });
    del.style.marginTop = "auto"; s.append(del);
  }, fromSched === "home" ? { back: home, backLabel: "Home" } : fromSched === "breakdown" ? { back: () => openBreakdown(), backLabel: "Player Breakdown" } : fromSched === "season" ? { back: () => openSeasonStats(), backLabel: "Season Stats" }
    : fromSched === "card" ? { back: backToCard, backLabel: "Player Card" }
    : fromSched === "gallery" ? { back: () => openGallery(), backLabel: "Photo Gallery" }
    : fromSched ? { back: openSchedule, backLabel: "Schedule" } : { back: openGames, backLabel: "All games" });
}

// ---------------------------------------------------------------------------
// Shot Zones (Phase 3) — approved design: "Shot Zones Mockup"
// ---------------------------------------------------------------------------
// sel: ids of the checked games (null = every game, "Season"). open: Games dropdown showing.
const SZ = { sel: null, open: false, view: "heat", pick: null, back: null }; // back: { fn, label } when opened from another screen
// FG% -> heat color: blue (cold) through the court's tan (40%, about average) to orange (hot, 60%+).
function heatColor(p) {
  const c0 = [79, 127, 207], c1 = [239, 228, 204], c2 = [224, 83, 45];
  const t = Math.max(0, Math.min(1, p / 0.6)), [a, b, u] = t < 0.667 ? [c0, c1, t / 0.667] : [c1, c2, (t - 0.667) / 0.333];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * u)).join(",")})`;
}
const isAttempt = (p) => !(p.f.fo && p.f.res !== "make");
function zoneStats(shots) {
  const o = {}; ZONES.forEach((z) => (o[z.id] = { m: 0, a: 0 }));
  shots.filter(isAttempt).forEach((p) => { o[p.f.zone].a++; if (p.f.res === "make") o[p.f.zone].m++; });
  return o;
}
function paintHeat(canvas, zs, pick) {
  const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (!w || !h) return;
  canvas.width = w; canvas.height = h;
  const css = getComputedStyle(document.documentElement), v = (n) => css.getPropertyValue(n).trim();
  const ctx = canvas.getContext("2d"), sx = w / W, sy = h / H, px = (x) => (x * sx) / dpr, py = (y) => (y * sy) / dpr;
  const tint = { lay: [v("--z-lay-a"), v("--z-lay-b")], mid: [v("--z-mid-a"), v("--z-mid-b")], three: [v("--z3-a"), v("--z3-b")] };
  ctx.setTransform(sx, 0, 0, sy, 0, 0);
  const st = 1.5, acc = {};
  for (let y = 0; y < H; y += st) for (let x = 0; x < W; x += st) {
    const id = classify(x + st / 2, y + st / 2), z = ZM[id], s = zs[id];
    ctx.globalAlpha = 1; ctx.fillStyle = tint[z.c][z.alt]; ctx.fillRect(x, y, st + 0.06, st + 0.06);
    if (s.a) { ctx.globalAlpha = s.a < 3 ? 0.5 : 0.92; ctx.fillStyle = heatColor(s.m / s.a); ctx.fillRect(x, y, st + 0.06, st + 0.06); }
    if (pick === id) { ctx.globalAlpha = 0.35; ctx.fillStyle = v("--zsel"); ctx.fillRect(x, y, st + 0.06, st + 0.06); }
    const a = acc[id] || (acc[id] = { x: 0, y: 0, n: 0 }); a.x += x; a.y += y; a.n++;
  }
  ctx.globalAlpha = 1; ctx.strokeStyle = v("--cline"); ctx.lineWidth = 1.3;
  ctx.strokeRect(0.7, 0.7, W - 1.4, H - 1.4); ctx.strokeRect(114, 0, 72, 114);
  ctx.beginPath(); ctx.arc(150, 114, 36, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(BX - R3, 0); ctx.lineTo(BX - R3, BY); ctx.arc(BX, BY, R3, Math.PI, 0, true); ctx.lineTo(BX + R3, 0); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(132, 22); ctx.lineTo(168, 22); ctx.lineWidth = 2; ctx.stroke();
  ctx.beginPath(); ctx.lineWidth = 1.3; ctx.arc(BX, BY, 5, 0, Math.PI * 2); ctx.stroke();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = v("--zlabel");
  const nudge = { PA: [0, 12], LC: [0, -4], RC: [0, -4], LB: [0, -6], RB: [0, -6] };
  for (const id in acc) {
    const a = acc[id], nd = nudge[id] || [0, 0], X = px(a.x / a.n + nd[0]), Y = py(a.y / a.n + nd[1]), s = zs[id];
    if (s.a) {
      ctx.font = '700 13px "Barlow Condensed",Arial,sans-serif'; ctx.fillText(`${s.m}/${s.a}`, X, Y - 7);
      ctx.font = '700 11px "Source Sans 3",Arial,sans-serif'; ctx.fillText(`${Math.round((100 * s.m) / s.a)}%`, X, Y + 7);
    } else { ctx.font = '700 11px "Source Sans 3",-apple-system,Arial,sans-serif'; ctx.globalAlpha = 0.55; ctx.fillText(ZM[id].s, X, Y); ctx.globalAlpha = 1; }
  }
}
function openShotZones(keepScroll = false) {
  const top = keepScroll ? $("sheet").scrollTop : 0;
  const all = countedGames().filter((g) => !g.sb); // newest first; scorebook games have no shot spots
  if (SZ.sel) SZ.sel = SZ.sel.filter((id) => all.some((g) => g.id === id)); // drop games no longer counted
  const pickGames = SZ.sel ? all.filter((g) => SZ.sel.includes(g.id)) : all;
  const ids = new Set(pickGames.map((g) => g.id)), gById = Object.fromEntries(all.map((g) => [g.id, g]));
  // Quick picks, and the name of the current selection.
  const quick = [["Season", all], ...(all.length > 5 ? [["Last 5", all.slice(0, 5)]] : []),
    ["Home games", all.filter((g) => g.ha === "H")], ["Away games", all.filter((g) => g.ha !== "H")]];
  const same = (list) => list.length === pickGames.length && list.every((g) => ids.has(g.id));
  const gName = (g) => `${fmtShort(g.date)} · ${g.opp.replace(/\s+HS$/, "")}`;
  const qHit = quick.find(([, list]) => list.length && same(list));
  const selName = qHit ? qHit[0] : pickGames.length === 1 ? gName(pickGames[0]) : pickGames.length ? `${pickGames.length} games` : "No games picked";
  const shots = S.plays.filter((p) => p.type === "shot" && ids.has(p.gameId));
  const att = shots.filter(isAttempt), made = att.filter((p) => p.f.res === "make").length, zs = zoneStats(shots);
  const P = (m, a) => (a ? Math.round((100 * m) / a) : null), gl = (n) => `${n} game${n === 1 ? "" : "s"}`;
  openSheet("Shot Zones", !all.length ? "No games yet" : !pickGames.length ? "No games picked" : `${gl(pickGames.length)} · ${made} of ${att.length} made${att.length ? ` (${P(made, att.length)}%)` : ""}`, (s) => {
    if (!all.length) { s.append(el("p", "help", "Shots show up here after the first live-tracked game is saved.")); return; }
    // Games dropdown: quick picks plus a checkbox for each game (newest first).
    const gw = el("div", "sz-games");
    const tog = btn("sz-gbtn", `Games: <b>${esc(selName)}</b> ${SZ.open ? "▴" : "▾"}`, () => { SZ.open = !SZ.open; openShotZones(true); });
    tog.setAttribute("aria-expanded", SZ.open); gw.append(tog);
    if (SZ.open) {
      const panel = el("div", "sz-pick"), qc = el("div", "chips");
      quick.forEach(([l, list]) => {
        if (!list.length) return;
        const b = btn("chip sm", l, () => { SZ.sel = l === "Season" ? null : list.map((g) => g.id); SZ.pick = null; openShotZones(true); });
        b.setAttribute("aria-pressed", !!qHit && qHit[0] === l); qc.append(b);
      });
      panel.append(qc);
      all.forEach((g) => {
        const row = el("label", "sz-check"), cb = document.createElement("input");
        cb.type = "checkbox"; cb.checked = ids.has(g.id);
        cb.onchange = () => {
          const next = new Set(ids); cb.checked ? next.add(g.id) : next.delete(g.id);
          SZ.sel = next.size === all.length ? null : [...next]; SZ.pick = null; openShotZones(true);
        };
        row.append(cb, el("span", "", `${esc(gName(g))}<small>${g.ha === "H" ? "Home" : "Away"}${hasScore(g) ? " · " + scoreText(g) : ""}</small>`));
        panel.append(row);
      });
      panel.append(btn("save", "Done", () => { SZ.open = false; openShotZones(true); }));
      gw.append(panel);
    }
    const vw = el("div", "chips");
    [["heat", "Heat map"], ["dots", "Every shot"]].forEach(([id, l]) => { const b = btn("chip sm", l, () => { SZ.view = id; openShotZones(true); }); b.setAttribute("aria-pressed", id === SZ.view); vw.append(b); });
    const wrap = el("div", "court"), cvs = el("canvas", ""); cvs.setAttribute("aria-label", "Shot zones on a half court. Tap a zone to see its shots.");
    wrap.append(cvs);
    s.append(gw, vw, wrap);
    if (SZ.view === "heat") s.append(el("div", "sz-legend", "<span>Cold</span><i></i><span>Hot</span>"));
    s.append(el("p", "help", SZ.view === "heat" ? "Tap a zone to see its shots. Light shading = fewer than 3 shots."
      : "Green dot = made · red X = missed. Tap a zone to see its shots."));
    requestAnimationFrame(() => (SZ.view === "heat" ? paintHeat(cvs, zs, SZ.pick) : paintCourt(cvs, shots, SZ.pick)));
    cvs.addEventListener("click", (e) => {
      const r = cvs.getBoundingClientRect(), id = classify(((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H);
      SZ.pick = SZ.pick === id ? null : id; openShotZones(true);
    });
    // Tapped zone: every shot from there.
    if (!pickGames.length) s.append(el("p", "help", "No games are checked. Open Games and check at least one."));
    if (SZ.pick) {
      const z = ZM[SZ.pick], list = shots.filter((p) => p.f.zone === SZ.pick).sort((a, b) => gById[b.gameId].date.localeCompare(gById[a.gameId].date) || qNum(a.q) - qNum(b.q) || a.ts - b.ts);
      const za = list.filter(isAttempt), zm = za.filter((p) => p.f.res === "make").length;
      const box = el("div", "sz-detail", `<b>${esc(z.name)} · ${zm} of ${za.length}${za.length ? ` (${P(zm, za.length)}%)` : ""}</b>`);
      if (!list.length) box.append(el("div", "", "No shots here yet."));
      list.forEach((p) => {
        const g = gById[p.gameId], ty = p.f.st != null ? shotTypes(z)[p.f.st] : "";
        box.append(el("div", "", esc([`${g.opp} · ${fmtShort(g.date)}`, p.q, p.f.res === "make" ? "Made" : p.f.res === "air" ? "Air ball" : "Missed",
          ty, p.f.fb && "Fast Break", p.f.as && "Assisted", p.f.fo && (p.f.res === "make" ? "And-1" : "Fouled (not an attempt)")].filter(Boolean).join(" · "))));
      });
      s.append(box);
    }
    // By area.
    s.append(el("div", "secttl", "By area"));
    s.append(el("div", "sz-areas", [["lay", "At the rim"], ["mid", "Mid-range"], ["three", "Three"]].map(([c, l]) => {
      const a = att.filter((p) => ZM[p.f.zone].c === c), m = a.filter((p) => p.f.res === "make").length, pts = m * (c === "three" ? 3 : 2);
      return `<div class="sz-area"><span>${l}</span><b>${a.length ? P(m, a.length) + "%" : "—"}</b><small>${m}/${a.length} · ${a.length ? (pts / a.length).toFixed(2) : "—"} pts/shot</small><small>${att.length ? Math.round((100 * a.length) / att.length) : 0}% of shots</small></div>`;
    }).join("")));
    // Every zone, most shots first.
    s.append(el("div", "secttl", "Every zone"));
    s.append(el("div", "", ZONES.slice().sort((x, y) => zs[y.id].a - zs[x.id].a).map((z) => {
      const t = zs[z.id], p = P(t.m, t.a);
      return t.a ? `<div class="sz-row"><span>${z.name}</span><span class="bar"><i style="width:${p}%;background:${heatColor(t.m / t.a)}"></i></span><span class="n">${t.m}/${t.a}</span><span class="pct">${p}%</span></div>`
        : `<div class="sz-row none"><span>${z.name}</span><span class="bar"></span><span class="n">0/0</span><span class="pct">—</span></div>`;
    }).join("")));
    // Defense: opponent shots he guarded (games where defense was tracked).
    const opp = S.plays.filter((p) => p.type === "opp" && ids.has(p.gameId) && (!gById[p.gameId].trk || gById[p.gameId].trk.def !== false));
    s.append(el("div", "secttl", "Defense · opponent shots he guarded"));
    s.append(el("div", "", ["Layup", "Mid", "Three"].map((k) => {
      const a = opp.filter((p) => p.f.cat === k), st = a.filter((p) => p.f.stop).length, p = P(st, a.length);
      return `<div class="sz-row ${a.length ? "" : "none"}"><span>${k === "Mid" ? "Mid-range" : k}</span><span class="bar"><i style="width:${p || 0}%;background:var(--def)"></i></span><span class="n">${st}/${a.length}</span><span class="pct">${a.length ? p + "%" : "—"}</span></div>`;
    }).join("") + `<p class="help" style="margin-top:6px">Stopped ÷ shots he guarded.</p>`));
    const fouled = shots.length - att.length;
    s.append(el("p", "help", `Fouled misses aren't counted as attempts${fouled ? ` (${fouled} left out here)` : ""}. Air balls count as misses. Scrimmages ${S.settings.includeScrim ? "are counted" : "are left out"} (⋯ menu setting).`));
  }, SZ.back ? { back: SZ.back.fn, backLabel: SZ.back.label } : { back: home, backLabel: "Home" });
  if (top) $("sheet").scrollTop = top;
}

// ---------------------------------------------------------------------------
// Player Card (Phase 3) — approved design: "Player Card Mockup" (ESPN-style)
// ---------------------------------------------------------------------------
const oppKey = (g) => g.opp.replace(/^(vs\.?|@)\s+/i, "").replace(/\s+(HS|High School)$/i, "").trim();
const posShort = (p) => ({ "point guard": "PG", "shooting guard": "SG", "small forward": "SF", "power forward": "PF", center: "C", guard: "G", forward: "F" })[(p || "").toLowerCase()] || p || "PG";
// Points scored by teammates off his assists in one game (hockey assists not counted).
const assistPts = (gid) => statPlays(gid).filter((p) => p.type === "ast" && !p.f.hk && p.f.res > 0).reduce((n, p) => n + p.f.res, 0);
const prfOK = (g) => !g.sb && (!g.trk || (g.trk.shoot !== false && g.trk.ft !== false && g.trk.ast !== false));
function gameScoreOf(g) {
  if (g.sb || g.partial) return null;
  const b = gameStats(g), pl = statPlays(g.id);
  return b.pts + 0.4 * b.fgm - 0.7 * b.fga - 0.4 * (b.fta - b.ftm) + 0.7 * pl.filter((p) => p.type === "oreb").length
    + 0.3 * pl.filter((p) => p.type === "dreb").length + b.stl + 0.7 * b.ast - 0.4 * b.pf - b.to;
}
const f1 = (v) => (v == null || isNaN(v) ? "—" : v.toFixed(1));

// Game page additions: vs his season average, and advanced stats for this game.
function potAst(g) {
  if (g.sb || (g.trk && g.trk.ast === false)) return null;
  const a = gamePlays(g.id).filter((p) => p.type === "ast" && !(p.f && p.f.hk));
  const made = a.filter((p) => p.f && p.f.res > 0).length;
  return { n: a.length, made, miss: a.length - made };
}
function gameExtras(s, g) {
  const b = gameStats(g), games = countedGames(), box = games.map((x) => gameStats(x));
  const avgK = (k) => { const h = box.filter((x) => x[k] != null); return h.length ? h.reduce((n, x) => n + x[k], 0) / h.length : null; };
  const sumK = (k) => box.reduce((n, x) => n + (x[k] ?? 0), 0);
  const arrow = (d, up) => (d == null || Math.abs(d) < 0.05 ? `<td class="eq2">—</td>` : `<td class="${(up ? d > 0 : d < 0) ? "up" : "dn"}">${d > 0 ? "▲" : "▼"} ${Math.abs(d).toFixed(1)}</td>`);
  const rows = [["Points", "pts", true], ["Assists", "ast", true], ["Rebounds", "reb", true], ["Steals", "stl", true], ["Turnovers", "to", false]]
    .filter(([, k]) => b[k] != null).map(([l, k, up]) => { const a = avgK(k); return `<tr data-bd="${k}"><td>${l}</td><td class="n">${b[k]}</td><td>${f1(a)}</td>${arrow(a == null ? null : b[k] - a, up)}</tr>`; });
  const pa = potAst(g);
  if (pa) {
    const all = games.map(potAst).filter(Boolean), sa = all.length ? all.reduce((n, x) => n + x.n, 0) / all.length : null;
    rows.splice(2, 0, `<tr data-bd="ast"><td>Potential assists</td><td class="n">${pa.n}</td><td>${f1(sa)}</td>${arrow(sa == null ? null : pa.n - sa, true)}</tr>`);
  }
  if (b.fga) { const gp = (100 * b.fgm) / b.fga, sp = sumK("fga") ? (100 * sumK("fgm")) / sumK("fga") : null; rows.push(`<tr data-bd="fg"><td>FG%</td><td class="n">${gp.toFixed(1)}</td><td>${f1(sp)}</td>${arrow(sp == null ? null : gp - sp, true)}</tr>`); }
  if (rows.length) {
    const vs = el("div", "pc-card", `<div class="hd">Vs his season average</div><div class="bd"><table class="pc-form"><thead><tr><th></th><th>This game</th><th>Season</th><th>Diff</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`);
    wireBd(vs, [g], `${g.opp} · ${fmtShort(g.date)}`);
    s.append(vs);
  }
  if (b.fga == null || b.fta == null) return;
  const gs = gameScoreOf(g), den = b.fga + 0.44 * b.fta + (b.ast ?? 0) + (b.to ?? 0), tsa = b.fga + 0.44 * b.fta;
  const r = (l, v, n) => `<div class="ss-row"><div>${l}<small>${n}</small></div><div class="v">${v}</div></div>`;
  s.append(el("div", "pc-card", `<div class="hd">Advanced</div><div class="bd" style="padding-top:4px">` +
    r("Game Score", f1(gs), "One number for his whole game. 10 = solid, 15+ = great") +
    (pa ? r("Potential Assists", pa.n, `${pa.made} assist${pa.made === 1 ? "" : "s"} + ${pa.miss} teammate missed`) : "") +
    (prfOK(g) ? r("Points Responsible For", b.pts + assistPts(g.id), `${b.pts} his points + ${assistPts(g.id)} off his assists`) : "") +
    r("True Shooting %", tsa ? ((100 * b.pts) / (2 * tsa)).toFixed(1) + "%" : "—", "Scoring efficiency with 3s and free throws") +
    r("Effective FG %", b.fga ? ((100 * (b.fgm + 0.5 * b.tpm)) / b.fga).toFixed(1) + "%" : "—", "FG% with extra credit for 3s") +
    (b.ast != null && b.to != null ? r("Assist Ratio", den ? ((b.ast * 100) / den).toFixed(1) : "—", "% of his finished plays that were assists") +
      r("Turnover %", den ? ((b.to * 100) / den).toFixed(1) + "%" : "—", "% of his finished plays that were turnovers") : "") +
    r("Free Throw Rate", b.fga ? (b.fta / b.fga).toFixed(2) : "—", "Free throw attempts per shot") + `</div>`));
}

// ---------------------------------------------------------------------------
// Game card stats (Dec 21, 2026): the one-game share card shows PTS plus the 3 best other
// stats from that game. Who picks, in order: Mark (game.cardMine, set on the game page),
// then Claude (game.cardClaude, from a recap import's "cardStats"), then the app's rule.
// The rule: each stat must reach a minimum, then it's ranked by how far it beat his
// average in his other games. If fewer than 3 qualify, AST, REB, STL fill in.
// ---------------------------------------------------------------------------
const CARD_STATS = {
  // key: [card label, small line under it, minimum to qualify, floor for his average]
  ast: ["AST", "", 2, 2], reb: ["REB", "", 3, 3], stl: ["STL", "", 2, 1.5], defl: ["DEFL", "(Deflections)", 2, 2],
  chg: ["CHG", "(Charges Taken)", 1, 0.5], tpm: ["3PM", "(3-Pointers Made)", 2, 1], fgp: ["FG%", "", 50, 40],
  ftm: ["FTM", "(Free Throws Made)", 3, 2], pa: ["POT AST", "(Potential Assists)", 3, 3],
  gs: ["GmSc", "(Game Score)", 10, 8], prf: ["PRF", "(Points Responsible For)", 10, 10],
};
const CARD_DEFAULT = ["ast", "reb", "stl"];
// This game's value for each card stat (null = not tracked or doesn't apply).
function cardVals(g) {
  const b = gameStats(g), live = !g.sb, pl = live ? statPlays(g.id) : [];
  const pa = potAst(g), gs = gameScoreOf(g);
  return {
    ast: b.ast, reb: b.reb, stl: b.stl, defl: b.defl,
    chg: live && (!g.trk || g.trk.def !== false) ? pl.filter((p) => p.type === "chg").length : null,
    tpm: b.tpm, ftm: b.ftm,
    fgp: b.fga >= 4 ? Math.round((100 * b.fgm) / b.fga) : null,
    pa: pa ? pa.n : null, gs: gs == null ? null : Math.round(gs * 10) / 10,
    prf: prfOK(g) ? b.pts + assistPts(g.id) : null,
  };
}
const cardShow = (k, v) => (v == null ? "—" : k === "fgp" ? v + "%" : k === "gs" ? v.toFixed(1) : String(v));
// The app's own pick for a game: [{ k, v, score }] best first, all candidates.
function cardRank(g) {
  const v = cardVals(g), others = countedGames().filter((x) => x.id !== g.id).map(cardVals);
  return Object.keys(CARD_STATS).filter((k) => v[k] != null).map((k) => {
    const [, , min, floor] = CARD_STATS[k], h = others.filter((o) => o[k] != null);
    const avg = h.length ? h.reduce((n, o) => n + o[k], 0) / h.length : 0;
    return { k, v: v[k], ok: v[k] >= min, score: v[k] / Math.max(avg, floor) };
  }).sort((a, b) => b.score - a.score);
}
function cardPick(g) {
  const valid = (l) => Array.isArray(l) && l.length === 3 && l.every((k) => CARD_STATS[k]);
  if (valid(g.cardMine)) return { keys: g.cardMine, by: "you" };
  if (valid(g.cardClaude)) return { keys: g.cardClaude, by: "Claude" };
  const top = cardRank(g).filter((x) => x.ok).slice(0, 3).map((x) => x.k);
  CARD_DEFAULT.forEach((k) => { if (top.length < 3 && !top.includes(k)) top.push(k); });
  return { keys: top, by: "the app" };
}
// Game page section (Mark's app only): shows the 4 card stats and who picked them.
function cardStatsSection(s, g, reopen) {
  const pk = cardPick(g), v = cardVals(g), b = gameStats(g);
  const chip = (l, val) => `<div><b>${val}</b><span>${l}</span></div>`;
  const box = el("div", "pc-card", `<div class="hd">Game card stats<small>picked by ${pk.by}</small></div><div class="bd">
    <div class="box cs-box">${chip("PTS", b.pts ?? "—")}${pk.keys.map((k) => chip(CARD_STATS[k][0], cardShow(k, v[k]))).join("")}</div></div>`);
  const acts = el("div", "mlist");
  acts.append(btn("ghost", "Change card stats", () => openCardStats(g, reopen)));
  if (g.cardMine) acts.append(btn("ghost", g.cardClaude ? "Go back to Claude's pick" : "Go back to the app's pick", () => { saveGame({ ...latest(g), cardMine: null }); queueShare(); reopen(); }));
  box.querySelector(".bd").append(acts);
  s.append(box);
}
function openCardStats(g, back) {
  const v = cardVals(g), cur = cardPick(g).keys.slice(), rank = cardRank(g).map((x) => x.k);
  const keys = Object.keys(CARD_STATS).filter((k) => v[k] != null).sort((a, b) => rank.indexOf(a) - rank.indexOf(b));
  let picked = cur.filter((k) => keys.includes(k));
  openSheet("Game card stats", `${g.opp} · ${fmtShort(g.date)} · PTS is always on the card. Pick 3 more.`, (s) => {
    // Order on the card (Dec 21, 2026): a preview row like the card, PTS fixed first; drag a stat
    // left or right (or use its arrows) to change the order. The card and the article follow it.
    const row = el("div", "cs-order"), hint = el("p", "help", "On the card, in this order. Drag a stat to move it, or use its arrows.");
    const move = (i, j) => { if (j < 0 || j >= picked.length) return; const [k] = picked.splice(i, 1); picked.splice(j, 0, k); paint(); };
    const paintRow = () => {
      row.innerHTML = `<div class="cs-slot fixed"><b>${b0.pts ?? "—"}</b><span>PTS</span></div>`;
      picked.forEach((k, i) => {
        const slot = el("div", "cs-slot", `<b>${cardShow(k, v[k])}</b><span>${CARD_STATS[k][0]}</span>`);
        slot.dataset.i = i;
        const arr = el("div", "cs-arr");
        const L = btn("", "‹", () => move(i, i - 1)), R = btn("", "›", () => move(i, i + 1));
        L.setAttribute("aria-label", `Move ${CARD_STATS[k][0]} left`); R.setAttribute("aria-label", `Move ${CARD_STATS[k][0]} right`);
        L.disabled = i === 0; R.disabled = i === picked.length - 1;
        arr.append(L, R); slot.append(arr);
        // Drag: follow the finger sideways; on release, drop into the slot under the finger.
        slot.addEventListener("pointerdown", (e) => {
          if (e.target.closest("button")) return;
          const x0 = e.clientX; slot.setPointerCapture(e.pointerId); slot.classList.add("drag");
          const mv = (ev) => { slot.style.transform = `translateX(${ev.clientX - x0}px)`; };
          const up = (ev) => {
            slot.removeEventListener("pointermove", mv); slot.removeEventListener("pointerup", up); slot.removeEventListener("pointercancel", up);
            slot.classList.remove("drag"); slot.style.transform = "";
            const slots = [...row.querySelectorAll(".cs-slot:not(.fixed)")];
            let j = i; slots.forEach((o, n) => { const r = o.getBoundingClientRect(); if (ev.clientX >= r.left && ev.clientX <= r.right) j = n; });
            if (ev.clientX < slots[0].getBoundingClientRect().left) j = 0;
            if (j !== i) move(i, j);
          };
          slot.addEventListener("pointermove", mv); slot.addEventListener("pointerup", up); slot.addEventListener("pointercancel", up);
        });
        row.append(slot);
      });
    };
    const b0 = gameStats(g);
    const list = el("div", "cs-list"), cnt = el("p", "help", ""), save = btn("save", "Save", () => {
      saveGame({ ...latest(g), cardMine: picked.slice() }); queueShare(); back(); toast("Card stats saved", false);
    });
    const paint = () => {
      list.innerHTML = "";
      keys.forEach((k) => {
        const on = picked.includes(k), [l, sub] = CARD_STATS[k];
        const b2 = btn("cs-opt" + (on ? " on" : ""), `<span>${l}${sub ? ` <small>${sub.replace(/[()]/g, "")}</small>` : ""}</span><b>${cardShow(k, v[k])}</b><i>${on ? "✓" : ""}</i>`, () => {
          if (on) picked = picked.filter((x) => x !== k); else if (picked.length < 3) picked.push(k); else { toast("Pick only 3. Tap one to remove it first.", false); return; }
          paint();
        });
        b2.setAttribute("aria-pressed", on); list.append(b2);
      });
      cnt.textContent = `${picked.length} of 3 picked. Listed best first by the app's rule.`;
      save.disabled = picked.length !== 3;
      paintRow();
    };
    s.append(row, hint, cnt, list, save); paint();
  }, { back, backLabel: "Game" });
}

let pcTab = "ov", pcScroll = 0, ovScroll = 0; // ovScroll: where Overview was when another tab was opened from it
// Leaving the card for another screen: remember where it was scrolled, so Back returns to the same spot.
const leaveCard = (go) => () => { pcScroll = $("sheet").scrollTop; go(); };
const backToCard = () => openPlayerCard(null, true);
// Opening animation: plays once when the card is opened from Home (or the son's link), not when coming back to
// it. His cutout fades in, a slow gold light sweeps across him, and if an ending photo is set (Edit player),
// he changes to it as the light passes. The ending photo is what stays on the card.
let pcAnimNext = false;
function openPlayerCard(tab, restore = false) {
  const play = pcAnimNext && !restore; pcAnimNext = false;
  if (tab) pcTab = tab;
  const p = S.profile || {}, name = p.name || "Mark Ward Jr.";
  openSheet("Player Card", null, (s) => {
    s.innerHTML = ""; s.classList.add("pc");
    const meta2 = [p.height, p.weight && `${p.weight} lbs`, p.grade].filter(Boolean).join(" · ");
    const endPh = p.cutout && S.profileAnim && S.profileAnim.cutoutEnd;
    const photo = p.cutout ? `<img class="pc-cut pc-start" src="${esc(p.cutout)}" alt="">${endPh ? `<img class="pc-cut pc-end" src="${esc(endPh)}" alt="">` : ""}<span class="pc-sweep" style="-webkit-mask-image:url('${esc(endPh || p.cutout)}');mask-image:url('${esc(endPh || p.cutout)}')"></span>` : p.photo ? `<img class="pc-round" src="${esc(p.photo)}" alt="">` : `<div class="pc-num">#${esc(p.number || "—")}</div>`;
    const hero = el("header", "pc-hero", `
      <svg class="pc-ball" viewBox="0 0 100 100" aria-hidden="true"><g fill="none" stroke="#f2b705" stroke-width="3"><circle cx="50" cy="50" r="46"/><path d="M4 50h92M50 4v92"/><path d="M18 16c14 12 14 56 0 68M82 16c-14 12-14 56 0 68"/></g></svg>
      <div class="pc-top"><button type="button" class="pc-circ" aria-label="Back to Home">‹</button>
        <div class="pc-acts"><button type="button" class="pc-pill" data-a="share">Share card</button><button type="button" class="pc-pill" data-a="edit">Edit player</button></div></div>
      <h1>${esc(name)}</h1>
      <p class="pc-meta"><span class="pc-team">${TEAM_NAME}</span>#${esc(p.number || "—")} · ${esc(posShort(p.position))} · ${SEASON_LABEL}</p>
      <p class="pc-meta2">${meta2 ? esc(meta2) : "Add height, weight and grade in Edit player"}</p>
      <div class="pc-photo${endPh ? " has-end" : ""}${play && p.cutout ? " play" : ""}">${photo}</div>`);
    hero.querySelector(".pc-circ").onclick = () => {
      if (pcTab === "ov") return home();
      pcTab = "ov"; pcScroll = ovScroll; ovScroll = 0; openPlayerCard(null, true);
    };
    hero.querySelector(".pc-circ").setAttribute("aria-label", pcTab === "ov" ? "Back to Home" : "Back to Overview");
    hero.querySelector('[data-a="share"]').onclick = () => openShareCard();
    hero.querySelector('[data-a="edit"]').onclick = leaveCard(() => openPlayer(backToCard));
    // Son's view-only card: no Back to Home, no Edit player.
    if (VIEW_KEY) {
      hero.querySelector(".pc-circ").style.visibility = "hidden";
      const ed = hero.querySelector('[data-a="edit"]'); ed.textContent = "Photos"; ed.dataset.a = "photos";
      ed.onclick = leaveCard(() => openGallery(backToCard));
    }
    // Tap his photo to see it big.
    const hp = hero.querySelector(".pc-photo .pc-end") || hero.querySelector(".pc-photo img");
    if (hp) { hero.querySelectorAll(".pc-photo img").forEach((im) => { im.style.cursor = "zoom-in"; im.onclick = () => openPhotoViewer([{ src: hp.getAttribute("src"), cap: name }]); }); }
    const tabs = el("nav", "pc-tabs");
    [["ov", "Overview"], ["st", "Stats"], ["gl", "Game Log"], ["sp", "Splits"]].forEach(([id, l]) => {
      const b = btn("", l, () => { if (pcTab === "ov") ovScroll = $("sheet").scrollTop; pcTab = id; openPlayerCard(); }); b.setAttribute("aria-selected", id === pcTab); tabs.append(b);
    });
    const body = el("div", "pc-body");
    s.append(hero, tabs, body);
    ({ ov: pcOverview, st: (c) => seasonStatsInto(c, () => openPlayerCard("st", true)), gl: pcGameLog, sp: pcSplits })[pcTab](body);
  }, { back: home, backLabel: "Home" });
  if (restore && pcScroll) { const y = pcScroll; requestAnimationFrame(() => ($("sheet").scrollTop = y)); }
  pcScroll = 0;
}
function pcCard(title, note, inner, cls = "bd") { return `<section class="pc-card"><div class="hd">${title}${note ? `<small>${note}</small>` : ""}</div>${cls ? `<div class="${cls}">${inner}</div>` : inner}</section>`; }

function pcOverview(c) {
  const games = countedGames(), box = games.map((g) => ({ g, b: gameStats(g) }));
  if (!games.length) { c.append(el("p", "help", "His season numbers show up here after the first game is saved.")); }
  const have = (k) => box.filter((x) => x.b[k] != null);
  const avgK = (k) => { const h = have(k); return h.length ? h.reduce((n, x) => n + x.b[k], 0) / h.length : null; };
  const hiK = (k) => { const h = have(k); return h.length ? Math.max(...h.map((x) => x.b[k])) : null; };
  const fg = box.filter((x) => x.b.fga), fgm = fg.reduce((n, x) => n + x.b.fgm, 0), fga = fg.reduce((n, x) => n + x.b.fga, 0);
  const fgHi = fg.length ? Math.max(...fg.map((x) => x.b.fgm / x.b.fga)) : null;
  let H = "";
  if (games.length) H += pcCard(`${SEASON_LABEL} Season Stats`, `${games.length} game${games.length === 1 ? "" : "s"}`, `<div class="pc-strip">
    <div class="bd-tap" data-bd="pts" role="button"><span>PTS</span><b>${f1(avgK("pts"))}</b><small>High: ${hiK("pts") ?? "—"}</small></div>
    <div class="bd-tap" data-bd="reb" role="button"><span>REB</span><b>${f1(avgK("reb"))}</b><small>High: ${hiK("reb") ?? "—"}</small></div>
    <div class="bd-tap" data-bd="ast" role="button"><span>AST</span><b>${f1(avgK("ast"))}</b><small>High: ${hiK("ast") ?? "—"}</small></div>
    <div class="bd-tap" data-bd="fg" role="button"><span>FG%</span><b>${fga ? ((100 * fgm) / fga).toFixed(1) : "—"}</b><small>High: ${fgHi != null ? Math.round(100 * fgHi) + "%" : "—"}</small></div></div>`, "");
  // Player Breakdown card (not on the son's card).
  if (!VIEW_KEY) {
    const bd = latestBreakdown();
    H += `<button type="button" class="pc-bdbtn"><b>Player Breakdown</b><span>${bd ? `Based on ${bd.gamesCovered || "?"} game${bd.gamesCovered === 1 ? "" : "s"} · updated ${esc(fmtShort(bd.written || todayStr()))}` : "No breakdown yet"}</span><em>${bd ? "Read →" : "How it works →"}</em></button>`;
  }
  // Advanced strip (tap -> Stats tab).
  const X = games.length ? computeSeason(games, statPlays, gameStats) : null, E = X && X.eff;
  if (E) H += `<button type="button" class="pc-advbtn" aria-label="Advanced stats, open the Stats tab">` + pcCard("Advanced", "tap for all stats", `<div class="pc-strip">
    <div><span>TS%</span><b>${E.ts != null ? E.ts.toFixed(1) : "—"}</b><small>True shooting</small></div>
    <div><span>eFG%</span><b>${E.efg != null ? E.efg.toFixed(1) : "—"}</b><small>Effective FG</small></div>
    <div><span>GmSc</span><b>${E.gs != null ? E.gs.toFixed(1) : "—"}</b><small>Game Score</small></div>
    <div><span>AST/TO</span><b>${X.play.ato != null ? X.play.ato.toFixed(1) : "—"}</b><small>per turnover</small></div></div>
    <div class="pc-strip pc-strip2">
    <div><span>FT Rate</span><b>${E.ftr != null ? E.ftr.toFixed(2) : "—"}</b><small>Free throws per shot</small></div>
    <div><span>TO%</span><b>${E.tov != null ? E.tov.toFixed(1) : "—"}</b><small>Turnover %</small></div></div>`, "") + `</button>`;
  // Points Responsible For (live games with shooting, free throws and assists tracked).
  const pr = box.filter((x) => prfOK(x.g)).map((x) => ({ ...x, a: assistPts(x.g.id) }));
  if (pr.length) {
    const pp = pr.reduce((n, x) => n + x.b.pts, 0) / pr.length, ap = pr.reduce((n, x) => n + x.a, 0) / pr.length;
    const best = pr.reduce((m, x) => (!m || x.b.pts + x.a > m.b.pts + m.a ? x : m), null);
    H += pcCard("Points Responsible For", "per game", `<div class="pc-prf"><div class="pc-big">${(pp + ap).toFixed(1)}</div>
      <div class="eq"><b>${pp.toFixed(1)}</b> his points<br>+ <b>${ap.toFixed(1)}</b> scored off his assists</div>
      <div class="hi">Season high: ${best.b.pts + best.a} · ${fmtShort(best.g.date)} ${esc(best.g.opp)} (${best.b.pts} pts, ${best.b.ast} ast).${pr.length < games.length ? " Scorebook games are left out because they don't say what his assists led to." : ""}</div></div>`);
  }
  // Potential assists: his passes that led to a shot (assists + teammate missed).
  const paG = games.map(potAst).filter(Boolean);
  if (paG.length && paG.some((x) => x.n)) {
    const n = paG.length, t = paG.reduce((a, x) => a + x.n, 0), m = paG.reduce((a, x) => a + x.made, 0);
    H += pcCard("Potential Assists", "per game", `<div class="pc-prf"><div class="pc-big">${(t / n).toFixed(1)}</div>
      <div class="eq"><b>${(m / n).toFixed(1)}</b> assists<br>+ <b>${((t - m) / n).toFixed(1)}</b> teammate missed</div>
      <div class="hi">${t ? `${Math.round((100 * m) / t)}% of his passes that led to a shot were scored (${m} of ${t}).` : ""}</div></div>`);
  }
  // Form: last 5 vs season.
  if (games.length > 5) {
    const last = box.slice(0, 5), lastAvg = (k) => { const h = last.filter((x) => x.b[k] != null); return h.length ? h.reduce((n, x) => n + x.b[k], 0) / h.length : null; };
    const row = (l, f, sv, up) => { const d = f == null || sv == null ? null : f - sv; return `<tr><td>${l}</td><td class="n">${f1(f)}</td><td>${f1(sv)}</td>${d == null || Math.abs(d) < 0.05 ? `<td class="eq2">—</td>` : `<td class="${(up ? d > 0 : d < 0) ? "up" : "dn"}">${d > 0 ? "▲" : "▼"} ${Math.abs(d).toFixed(1)}</td>`}</tr>`; };
    const lf = last.filter((x) => x.b.fga), lfp = lf.reduce((n, x) => n + x.b.fga, 0) ? (100 * lf.reduce((n, x) => n + x.b.fgm, 0)) / lf.reduce((n, x) => n + x.b.fga, 0) : null;
    H += pcCard("Form", "last 5 games vs season", `<table class="pc-form"><thead><tr><th></th><th>Last 5</th><th>Season</th><th>Change</th></tr></thead><tbody>
      ${row("Points", lastAvg("pts"), avgK("pts"), true)}${row("Assists", lastAvg("ast"), avgK("ast"), true)}${row("Turnovers", lastAvg("to"), avgK("to"), false)}${row("FG%", lfp, fga ? (100 * fgm) / fga : null, true)}</tbody></table>`);
  } else if (games.length) H += pcCard("Form", "last 5 games vs season", `<p class="help" style="margin:0">Form compares his last 5 games with the season once he has played more than 5.</p>`);
  // Next game, with his numbers against that team.
  const ng = upcoming()[0];
  if (ng) {
    const k = oppKey(ng), prev = box.filter((x) => oppKey(x.g) === k), pv = (key) => { const h = prev.filter((x) => x.b[key] != null); return h.length ? f1(h.reduce((n, x) => n + x.b[key], 0) / h.length) : null; };
    const ini = k.split(/\s+/).length > 1 ? k.split(/\s+/).map((w) => w[0]).join("").slice(0, 3).toUpperCase() : k.slice(0, 3).toUpperCase();
    const lm = prev[0], lmb = lm && lm.b;
    const tile = (l, v) => `<div><span>${l} vs ${esc(k)}</span><b>${v ?? "—"}</b><small>${prev.length ? `${prev.length} game${prev.length === 1 ? "" : "s"} · ${prev.map((x) => fmtShort(x.g.date)).join(", ")}` : "First meeting"}</small></div>`;
    H += pcCard("Next Game", esc(fmtLong(ng.date)), `<div class="pc-ng"><div class="tm">DB<small>${TEAM_NAME}</small></div><div class="when">${esc(timeLabel(ng.time))}<small>${ng.ha === "H" ? "Home" : "Away"}${ng.fac ? " · " + esc(ng.fac) : ""}</small></div><div class="tm">${esc(ini)}<small>${esc(k)}</small></div></div>
      <div class="pc-vs">${tile("PPG", pv("pts"))}${tile("APG", pv("ast"))}</div>
      ${lm ? `<div class="pc-last"><b>Last meeting · ${fmtShort(lm.g.date)}</b>${[lmb.pts != null && lmb.pts + " pts", lmb.ast != null && lmb.ast + " ast", lmb.reb != null && lmb.reb + " reb", lmb.stl != null && lmb.stl + " stl", lmb.fga != null && `${lmb.fgm}-${lmb.fga} FG`].filter(Boolean).join(" · ")}</div>` : ""}`);
  }
  // Mini shot chart (season heat map) and recent games.
  const live = games.filter((g) => !g.sb), ids = new Set(live.map((g) => g.id));
  const areaLine = X ? X.diet.map((d) => `${d.name === "At the rim" ? "Rim" : d.name === "Mid-range" ? "Mid" : "3PT"} ${d.a ? Math.round((100 * d.m) / d.a) + "%" : "—"} <small>(${d.m}/${d.a})</small>`).join(" · ") : "";
  if (live.length) H += `<button type="button" class="pc-advbtn pc-shotcard" aria-label="Shot chart, open Shot Zones">` + pcCard("Shot Chart", "tap for Shot Zones", `<div class="pc-mini"><canvas></canvas></div><div class="sz-legend" style="margin-top:8px"><span>Cold</span><i></i><span>Hot</span></div>${areaLine ? `<p class="pc-areas">${areaLine}</p>` : ""}`) + `</button>`;
  if (games.length) H += pcCard("Recent Games", "", `<div class="ss-scroll" style="margin:0"><table class="ss-tbl"><thead><tr><th>Game</th><th>GmSc</th><th>PTS</th><th>AST</th><th>REB</th><th>FG</th></tr></thead><tbody>
      ${box.slice(0, 3).map((x) => { const gs = gameScoreOf(x.g), b = x.b; return `<tr data-g="${esc(x.g.id)}"><td>${fmtShort(x.g.date)}<span class="op">${esc(x.g.opp)}</span></td><td class="gs">${f1(gs)}</td><td class="b">${b.pts ?? "—"}</td><td>${b.ast ?? "—"}</td><td>${b.reb ?? "—"}</td><td>${b.fga != null ? `${b.fgm}-${b.fga}` : "—"}</td></tr>`; }).join("")}
      </tbody></table></div><button type="button" class="pc-link">Full game log →</button>`, "");
  const w = el("div", "pc-stack", H); c.append(w);
  wireBd(w.querySelector(".pc-strip"), games, "Season");
  const mini = w.querySelector(".pc-mini"), shotCard = w.querySelector(".pc-shotcard");
  if (mini) {
    const shots = S.plays.filter((p) => p.type === "shot" && ids.has(p.gameId));
    requestAnimationFrame(() => paintHeat(mini.querySelector("canvas"), zoneStats(shots), null));
    shotCard.onclick = leaveCard(() => { SZ.sel = null; SZ.pick = null; SZ.open = false; SZ.back = { fn: backToCard, label: "Player Card" }; openShotZones(); });
  }
  w.querySelectorAll("tr[data-g]").forEach((r) => (r.onclick = leaveCard(() => openGame(r.dataset.g, "card"))));
  const lk = w.querySelector(".pc-link"); if (lk) lk.onclick = () => { ovScroll = $("sheet").scrollTop; openPlayerCard("gl"); };
  const adv = w.querySelector(".pc-advbtn"); if (adv) adv.onclick = () => { ovScroll = $("sheet").scrollTop; openPlayerCard("st"); };
  const bdb = w.querySelector(".pc-bdbtn"); if (bdb) bdb.onclick = leaveCard(() => openBreakdown(null, backToCard, "Player Card"));
}

function pcGameLog(c) {
  const games = countedGames();
  if (!games.length) { c.append(el("p", "help", "No saved games yet.")); return; }
  const pr = (m, a) => (m == null || a == null ? "—" : `${m}-${a}`), d = (v) => (v == null ? "—" : v);
  const w = el("div", "pc-stack", pcCard("Game Log", "", `<div class="ss-scroll" style="margin:0"><table class="ss-tbl"><thead><tr><th>Game</th><th>GmSc</th><th>PTS</th><th>AST</th><th>REB</th><th>STL</th><th>TO</th><th>FG</th><th>3PT</th><th>FT</th></tr></thead><tbody>
    ${games.slice().reverse().map((g) => { const b = gameStats(g); return `<tr data-g="${esc(g.id)}" class="${g.sb || g.partial ? "part" : ""}"><td>${fmtShort(g.date)}<span class="op">${esc(g.opp)}${g.sb ? " · ⚠ scorebook" : g.partial ? " · ⚠ partial" : ""}</span></td>
      <td class="gs">${f1(gameScoreOf(g))}</td><td class="b">${d(b.pts)}</td><td>${d(b.ast)}</td><td>${d(b.reb)}</td><td>${d(b.stl)}</td><td>${d(b.to)}</td><td>${pr(b.fgm, b.fga)}</td><td>${pr(b.tpm, b.tpa)}</td><td>${pr(b.ftm, b.fta)}</td></tr>`; }).join("")}
    </tbody></table></div><div class="bd"><p class="help" style="margin:0">GmSc = Game Score: one number for his whole game (10 = solid, 15+ = great). Tap a game to see its box score, shot chart and plays. Swipe the table sideways for more.</p></div>`, ""));
  c.append(w);
  w.querySelectorAll("tr[data-g]").forEach((r) => (r.onclick = leaveCard(() => openGame(r.dataset.g, "card"))));
}

function pcSplits(c) {
  const games = countedGames();
  if (!games.length) { c.append(el("p", "help", "Splits show up after the first game is saved.")); return; }
  const X = computeSeason(games, statPlays, gameStats), F = X.fast;
  const ms = (x) => `${x.a ? Math.round((100 * x.m) / x.a) + "%" : "—"} <small>${x.m}/${x.a}</small>`;
  const sp = (lab, a, b) => `<div class="ss-split"><div class="sa">${a}</div><div class="lab">${lab}</div><div class="sb">${b}</div></div>`;
  const pcol = (t, sum, body) => colCard("sp:" + t, t, sum, body, "pc-card");
  const pcs = (x) => (x.a ? Math.round((100 * x.m) / x.a) + "%" : "—");
  let H = pcol("Fast break vs half court", `FG ${pcs(F.shoot[0])} on the break · ${pcs(F.shoot[1])} half court`, `<div class="ss-split head"><div style="text-align:right">Fast break</div><div></div><div>Half court</div></div>` +
    sp("Shooting", ms(F.shoot[0]), ms(F.shoot[1])) + sp("Assists", F.ast[0], F.ast[1]) + sp("Turnovers", F.to[0], F.to[1]) + sp("Fouls drawn", F.fd[0], F.fd[1]));
  // By quarter (live games with shooting and free throws tracked; overtime left out).
  const live = games.filter((g) => !g.sb && (!g.trk || (g.trk.shoot !== false && g.trk.ft !== false)));
  if (live.length) {
    const Q = [1, 2, 3, 4].map((n) => {
      const pl = live.flatMap((g) => statPlays(g.id).filter((p) => p.q === "Q" + n));
      const sh = pl.filter((p) => p.type === "shot"), att = sh.filter(isAttempt);
      return { pts: pl.reduce((t, p) => t + ptsOf(p), 0), m: att.filter((p) => p.f.res === "make").length, a: att.length,
        to: pl.filter((p) => p.type === "to").length, ast: pl.filter((p) => p.type === "ast" && !p.f.hk && p.f.res > 0).length };
    });
    const n = live.length, e = Q.slice(0, 3).reduce((o, q) => ({ pts: o.pts + q.pts, m: o.m + q.m, a: o.a + q.a, to: o.to + q.to, ast: o.ast + q.ast }), { pts: 0, m: 0, a: 0, to: 0, ast: 0 }), q4 = Q[3];
    H += pcol("4th quarter vs Q1–3", `${(q4.pts / n).toFixed(1)} pts in the 4th vs ${(e.pts / (3 * n)).toFixed(1)} in Q1–3 (per quarter)`, `<div class="ss-split head"><div style="text-align:right">4th quarter</div><div></div><div>Q1–Q3</div></div>` +
      sp("Points", (q4.pts / n).toFixed(1), (e.pts / (3 * n)).toFixed(1)) + sp("FG%", ms({ m: q4.m, a: q4.a }), ms({ m: e.m, a: e.a })) +
      sp("Turnovers", (q4.to / n).toFixed(1), (e.to / (3 * n)).toFixed(1)) + sp("Assists", (q4.ast / n).toFixed(1), (e.ast / (3 * n)).toFixed(1)) +
      `<p class="help" style="margin:8px 0 0">Per quarter, from ${n} game${n === 1 ? "" : "s"}. Overtime isn't included.</p>`);
    const per = Q.map((q) => q.pts / n), mx = Math.max(...per, 0.1);
    H += pcol("Points by quarter", per.map((v, i) => `Q${i + 1} ${v.toFixed(1)}`).join(" · ") + " per game", `<div class="pc-qtr">${per.map((v, i) => `<div><b>${v.toFixed(1)}</b><i style="height:${Math.round((v / mx) * 80)}px"></i><span>Q${i + 1}</span></div>`).join("")}</div>`);
  }
  // Vs each opponent.
  const by = {};
  games.forEach((g) => { const k = oppKey(g); (by[k] = by[k] || []).push(gameStats(g)); });
  const av = (l, k) => { const h = l.filter((b) => b[k] != null); return h.length ? f1(h.reduce((t, b) => t + b[k], 0) / h.length) : "—"; };
  H += pcol("Vs each opponent", `${Object.keys(by).length} opponent${Object.keys(by).length === 1 ? "" : "s"} so far`, `<div class="ss-scroll" style="margin:0 -14px"><table class="ss-tbl"><thead><tr><th>Opponent</th><th>GP</th><th>PPG</th><th>APG</th></tr></thead><tbody>
    ${Object.entries(by).map(([k, l]) => `<tr><td>${esc(k)}</td><td>${l.length}</td><td class="b">${av(l, "pts")}</td><td>${av(l, "ast")}</td></tr>`).join("")}</tbody></table></div>`);
  const stack = el("div", "pc-stack", H);
  c.append(colAllBar(stack), stack);
  wireCols(stack);
}

// ---- Game photos: up to MAX_GAME_PHOTOS per game, each its own doc in gamePhotos (kept out of the game doc
// to stay small). The game doc lists them in photos [ids] and names the card photo in cardPhoto; photoAt
// (time the card photo last changed) tells the rest of the app a card photo exists.
// Games saved before galleries have photoAt only, with the photo in gamePhotos/<gameId>.
const MAX_GAME_PHOTOS = 5;
// Credit line under a photo in a shared recap when it has no caption (the photographer).
const PHOTO_CREDIT = "Photo: Shayla Ward";
const photoDocCache = {};
function photoIds(g) { return g ? (g.photos || (g.photoAt ? [g.id] : [])) : []; }
function cardPhotoId(g) { const ids = photoIds(g); return ids.includes(g && g.cardPhoto) ? g.cardPhoto : ids[0] || null; }
async function getPhotoDoc(id) {
  if (!id) return null;
  if (photoDocCache[id] !== undefined) return photoDocCache[id];
  const d = VIEW_KEY ? await fetchDoc("share", `${VIEW_KEY}_ph_${id}`) : await fetchDoc("gamePhotos", id);
  return (photoDocCache[id] = (d && d.photo) || null);
}
async function getGamePhoto(g) { // the card photo
  if (!g || !g.photoAt) return null;
  return getPhotoDoc(cardPhotoId(g));
}
function resizeGamePhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      let side = 1300, out = "";
      for (; side >= 600; side -= 150) {
        const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); out = c.toDataURL("image/jpeg", 0.84);
        if (out.length < 700000) break; // stay well under the database's size limit
      }
      URL.revokeObjectURL(url); resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That photo couldn't be opened.")); };
    img.src = url;
  });
}
const oppShort = (g) => g.opp.replace(/\s+HS$/, "");
// Game page section: photo grid (star = card photo). Tap a photo to see it big; ★ Use on card and Remove
// are in the big view. The son's view-only card shows the grid without Add / Use on card / Remove.
function gamePhotoSection(s, g, redraw) {
  const ids = photoIds(g), card = cardPhotoId(g);
  if (VIEW_KEY && !ids.length) return;
  // Redraw the game page but stay at the same spot (redrawing normally jumps to the top).
  const reopen = () => { const y = $("sheet").scrollTop; redraw(); $("sheet").scrollTop = y; requestAnimationFrame(() => ($("sheet").scrollTop = y)); };
  s.append(el("div", "secttl", `Game photos${ids.length && !VIEW_KEY ? ` (${ids.length} of ${MAX_GAME_PHOTOS})` : ""}`));
  const save = (photos, cardPhoto, msg, sizes = {}) => {
    const changed = cardPhoto !== card, photoSize = {};
    photos.forEach((id) => { const n = sizes[id] || (g.photoSize && g.photoSize[id]); if (n) photoSize[id] = n; });
    saveGame({ ...latest(g), photos, cardPhoto: cardPhoto || null, photoSize, photoAt: cardPhoto ? (changed ? Date.now() : g.photoAt) : null });
    queueShare(); reopen(); if (msg) toast(msg, false);
  };
  if (ids.length) {
    const grid = el("div", "gp-grid"), cap = `${oppShort(g)} · ${fmtShort(g.date)}`;
    const items = ids.map((id) => ({ id, cap: ((g.photoCaptions || {})[id] || "").trim() || cap, load: () => getPhotoDoc(id) }));
    const actions = VIEW_KEY ? null : (it) => [
      it.id !== card && { label: "★ Use on card", fn: () => save(ids, it.id, "Card photo changed") },
      it.id === card && { label: "★ Card photo", off: true },
      { label: "Remove", confirm: "Tap again to remove", fn: () => {
        const rest = ids.filter((x) => x !== it.id); remove("gamePhotos", it.id); delete photoDocCache[it.id];
        save(rest, it.id === card ? rest[0] || null : card, "Photo removed");
      } },
    ].filter(Boolean);
    ids.forEach((id, i) => {
      const t = el("button", "gp-th"); t.type = "button"; t.textContent = "Loading…";
      getPhotoDoc(id).then((ph) => {
        t.innerHTML = ph ? `<img src="${esc(ph)}" alt="">` : "Missing";
        if (id === card) t.append(el("span", "gp-star", "★ Card"));
      });
      t.onclick = () => openPhotoViewer(items, i, { actions });
      grid.append(t);
    });
    s.append(grid);
  }
  if (VIEW_KEY) return;
  // Captions (Dec 21, 2026): paste the caption Claude writes under each photo. Blank = credit line only.
  if (ids.length) {
    s.append(el("div", "secttl", "Photo captions"));
    const list = el("div", "gp-caps");
    ids.forEach((id) => {
      const row = el("div", "gp-cap"), th = el("div", "gp-cap-th", "");
      getPhotoDoc(id).then((ph) => { if (ph) th.innerHTML = `<img src="${esc(ph)}" alt="">`; });
      const ta = document.createElement("textarea"); ta.rows = 2; ta.placeholder = "Paste a caption (optional)"; ta.value = (g.photoCaptions || {})[id] || "";
      ta.setAttribute("aria-label", "Caption for this photo");
      ta.onchange = () => {
        const cur = S.games.find((z) => z.id === g.id) || g, caps = { ...(cur.photoCaptions || {}) };
        const v = ta.value.trim(); if (v) caps[id] = v; else delete caps[id];
        saveGame({ ...cur, photoCaptions: caps }); queueShare(); toast(v ? "Caption saved" : "Caption cleared", false);
      };
      row.append(th, ta); list.append(row);
    });
    s.append(list, el("p", "help", `Shared recaps show each caption under its photo. A photo with no caption shows "${PHOTO_CREDIT}".`));
  }
  if (ids.length < MAX_GAME_PHOTOS) { const a = btn("ghost", ids.length ? "Add more photos" : "Add photos", () => pickGamePhotos(g, reopen)); a.classList.add("gp-add"); s.append(a); }
  s.append(el("p", "help", ids.length ? "Tap a photo to see it big. ★ Use on card puts it on this game's share card." : "The starred photo goes on this game's share card. The season card keeps his cutout."));
}

// Add photos to a game (used by the game page and the Gallery). Opens the phone's photo picker; done(n) after saving.
function pickGamePhotos(g, done) {
  const ids = photoIds(g), room = MAX_GAME_PHOTOS - ids.length;
  if (room <= 0) { toast(`This game already has ${MAX_GAME_PHOTOS} photos. Remove one first.`, false); return; }
  const f = document.createElement("input"); f.type = "file"; f.accept = "image/*"; f.multiple = true; f.hidden = true; f.id = "gp-file";
  document.body.append(f);
  f.onchange = async () => {
    const files = [...(f.files || [])].slice(0, room); f.remove(); if (!files.length) return;
    try {
      const added = [], photoSize = { ...(g.photoSize || {}) };
      for (const file of files) {
        const ph = await resizeGamePhoto(file), id = `${g.id}_${Date.now()}_${added.length}`;
        put("gamePhotos", id, { photo: ph }); photoDocCache[id] = ph; added.push(id); photoSize[id] = ph.length;
      }
      const all = [...ids, ...added], card = cardPhotoId(g) || all[0];
      saveGame({ ...latest(g), photos: all, cardPhoto: card, photoSize, photoAt: card === cardPhotoId(g) && g.photoAt ? g.photoAt : Date.now() });
      queueShare(); renderSpaceWarn();
      toast(added.length > 1 ? `${added.length} photos added` : "Photo added", false);
      if (done) done(added.length);
    } catch (e) { toast(e.message, false); }
  };
  f.click();
}

// ---- Big photo view, used anywhere photos appear. items: [{ src } or { load: async () => src, cap }].
// Swipe or tap ‹ › for the next photo. opts.actions(item) -> buttons [{label, fn, confirm, off}].
function openPhotoViewer(items, start = 0, opts = {}) {
  if (!items.length) return;
  let i = start, armedAt = null;
  const ov = el("div", "pv"); document.body.append(ov);
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); else if (e.key === "ArrowRight") go(1); else if (e.key === "ArrowLeft") go(-1); };
  document.addEventListener("keydown", onKey);
  const go = (d) => { if (items.length < 2) return; i = (i + d + items.length) % items.length; armedAt = null; paint(); };
  const paint = async () => {
    const it = items[i], many = items.length > 1;
    ov.innerHTML = `<div class="pv-top"><span>${it.cap ? esc(it.cap) : ""}${many ? `<small>${i + 1} of ${items.length}</small>` : ""}</span><button type="button" class="pv-x" aria-label="Close">✕</button></div>
      <div class="pv-stage"><p class="pv-msg">Loading…</p></div>
      ${many ? `<button type="button" class="pv-nav pv-prev" aria-label="Previous photo">‹</button><button type="button" class="pv-nav pv-next" aria-label="Next photo">›</button>` : ""}
      <div class="pv-acts"></div>`;
    ov.querySelector(".pv-x").onclick = close;
    if (many) { ov.querySelector(".pv-prev").onclick = () => go(-1); ov.querySelector(".pv-next").onclick = () => go(1); }
    const acts = ov.querySelector(".pv-acts");
    (opts.actions ? opts.actions(it) : []).forEach((a, n) => {
      const b = el("button", "pv-btn" + (a.off ? " off" : ""), esc(armedAt === n ? a.confirm : a.label)); b.type = "button";
      if (a.off) b.disabled = true;
      else b.onclick = () => { if (a.confirm && armedAt !== n) { armedAt = n; paint(); return; } close(); a.fn(); };
      acts.append(b);
    });
    const sh = el("button", "pv-btn gold", "Share"); sh.type = "button"; acts.append(sh);
    const src = it.src || (it.load ? await it.load() : null);
    if (items[i] !== it || !ov.isConnected) return; // moved on while loading
    const stage = ov.querySelector(".pv-stage");
    stage.innerHTML = src ? `<img src="${esc(src)}" alt="">` : `<p class="pv-msg">This photo couldn't be loaded.</p>`;
    sh.onclick = async () => {
      if (!src) return;
      try {
        const blob = await (await fetch(src)).blob(), ext = blob.type === "image/png" ? "png" : "jpg";
        const file = new File([blob], `photo.${ext}`, { type: blob.type });
        if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
        else toast("Press and hold the photo, then choose Save or Share.", false);
      } catch (e) { if (e && e.name !== "AbortError") toast("Press and hold the photo, then choose Save or Share.", false); }
    };
  };
  let x0 = null, y0 = null;
  ov.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  ov.addEventListener("touchend", (e) => {
    if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
  });
  paint();
}

// Gallery "+ Add photos": pick the game first (most recent first), then the photos.
function pickGalleryGame() {
  const games = S.games.filter((g) => g.status === "done").sort((a, b) => b.date.localeCompare(a.date));
  openSheet("Add photos", "Which game are they from?", (s) => {
    if (!games.length) { s.append(el("p", "help", "No games with saved stats yet. Photos are added to a game after it's played.")); return; }
    const list = el("div", "mlist");
    games.forEach((g) => {
      const n = photoIds(g).length, full = n >= MAX_GAME_PHOTOS;
      const b = btn("ghost", `${esc(oppShort(g))} · ${esc(fmtShort(g.date))}<small>${full ? `Full (${MAX_GAME_PHOTOS} of ${MAX_GAME_PHOTOS})` : n ? `${n} of ${MAX_GAME_PHOTOS} photos` : "No photos yet"}</small>`,
        () => pickGamePhotos(g, () => openGallery()));
      b.classList.add("gal-pick"); if (full) b.disabled = true;
      list.append(b);
    });
    s.append(list);
  }, { back: () => openGallery(), backLabel: "Photo Gallery" });
}

// ---- Photo Gallery: every game's photos, one row per game (in the order played). Tap a photo to see
// it big; tap the game name to open the game page.
let galBack = null;
function openGallery(back) {
  if (back !== undefined) galBack = back;
  const games = S.games.filter((g) => photoIds(g).length && g.status === "done").sort((a, b) => a.date.localeCompare(b.date));
  const n = games.reduce((t, g) => t + photoIds(g).length, 0);
  openSheet("Photo Gallery", n ? `${n} photo${n === 1 ? "" : "s"} · ${games.length} game${games.length === 1 ? "" : "s"}` : "Photos by game", (s) => {
    if (!VIEW_KEY) { const add = btn("save", "+ Add photos", () => pickGalleryGame()); add.classList.add("gal-add"); s.append(add); }
    if (!games.length) {
      s.append(el("p", "help", VIEW_KEY ? "No game photos yet." : "No photos yet. Open a game and use Add photos under Game photos. They'll show up here, organized by game."));
      return;
    }
    games.forEach((g) => {
      const ids = photoIds(g), card = cardPhotoId(g), cap = `${oppShort(g)} · ${fmtShort(g.date)}`;
      const row = el("section", "gal-row");
      const hd = el("button", "gal-hd", `<b>${esc(oppShort(g))}</b><span>${esc(fmtShort(g.date))} · ${ids.length} photo${ids.length === 1 ? "" : "s"} ›</span>`); hd.type = "button";
      hd.onclick = () => openGame(g.id, "gallery");
      const strip = el("div", "gal-strip"), items = ids.map((id) => ({ id, cap, load: () => getPhotoDoc(id) }));
      ids.forEach((id, i) => {
        const t = el("button", "gal-th"); t.type = "button"; t.textContent = "…";
        getPhotoDoc(id).then((ph) => { t.innerHTML = ph ? `<img src="${esc(ph)}" alt="">` : "Missing"; if (id === card && ids.length > 1) t.append(el("span", "gp-star", "★")); });
        t.onclick = () => openPhotoViewer(items, i);
        strip.append(t);
      });
      if (!VIEW_KEY && ids.length < MAX_GAME_PHOTOS) {
        const plus = el("button", "gal-th gal-plus", "+<small>Add</small>"); plus.type = "button"; plus.setAttribute("aria-label", `Add photos to ${oppShort(g)}`);
        plus.onclick = () => pickGamePhotos(g, () => openGallery());
        strip.append(plus);
      }
      row.append(hd, strip); s.append(row);
    });
  }, galBack ? { back: galBack, backLabel: VIEW_KEY ? "Player Card" : "Home" } : { back: home, backLabel: "Home" });
}

// ---- Share card: a trading-card image (drawn on a canvas) sent through the phone's share sheet.
function loadImg(src) { return new Promise((ok) => { if (!src) return ok(null); const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; }); }
// gm: a game for a one-game card (opponent, date, final score, his line); null = season card.
// Which photo the still share card uses when there are two (Smiling / Serious). Remembered on this phone.
const sharePhotoPick = () => { try { return localStorage.getItem("pgSharePhoto") || "smiling"; } catch { return "smiling"; } };
async function drawShareCard(gm = null, opts = {}) {
  const p = S.profile || {}, games = countedGames(), box = games.map((g) => gameStats(g));
  const avgK = (k) => { const h = box.filter((b) => b[k] != null); return h.length ? (h.reduce((n, b) => n + b[k], 0) / h.length).toFixed(1) : "—"; };
  const pr = games.filter(prfOK), prf = pr.length ? (pr.reduce((n, g) => n + gameStats(g).pts + assistPts(g.id), 0) / pr.length).toFixed(1) : "—";
  const gb = gm ? gameStats(gm) : null, dv = (v) => (v == null ? "—" : String(v));
  try { await document.fonts.ready; } catch {}
  const Wd = 1000, Ht = gm ? 1600 : 1440, c = document.createElement("canvas"); c.width = Wd; c.height = Ht;
  const x = c.getContext("2d"), gold = "#f2b705", navy = "#0b2a5b", D = '"Barlow Condensed","Arial Narrow",Arial,sans-serif', B = '"Source Sans 3",Arial,sans-serif';
  const rr = (X, Y, w, h, r) => { x.beginPath(); x.moveTo(X + r, Y); x.arcTo(X + w, Y, X + w, Y + h, r); x.arcTo(X + w, Y + h, X, Y + h, r); x.arcTo(X, Y + h, X, Y, r); x.arcTo(X, Y, X + w, Y, r); x.closePath(); };
  x.fillStyle = gold; rr(0, 0, Wd, Ht, 56); x.fill();
  const g = x.createLinearGradient(0, 0, 0, Ht); g.addColorStop(0, "#123a7a"); g.addColorStop(0.6, navy);
  x.save(); rr(24, 24, Wd - 48, Ht - 48, 36); x.clip(); x.fillStyle = g; x.fillRect(0, 0, Wd, Ht);
  // faint basketball
  x.globalAlpha = 0.12; x.strokeStyle = gold; x.lineWidth = 10; x.beginPath(); x.arc(760, 380, 330, 0, Math.PI * 2); x.stroke();
  x.beginPath(); x.moveTo(430, 380); x.lineTo(1090, 380); x.moveTo(760, 50); x.lineTo(760, 710); x.stroke(); x.globalAlpha = 1;
  x.fillStyle = gold; x.font = `700 34px ${B}`; x.textBaseline = "top"; x.textAlign = "left"; x.fillText(SEASON_LABEL.toUpperCase(), 64, 60);
  x.textAlign = "right"; x.fillText(TEAM_NAME.toUpperCase(), Wd - 64, 60);
  // one-game banner: opponent, date, final score
  const sh = gm ? 120 : 0; // everything below moves down on a game card
  if (gm) {
    x.textAlign = "left"; x.fillStyle = "#ffffff"; let fo = 76; x.font = `800 ${fo}px ${D}`;
    const opp = gm.opp.replace(/\s+(HS|High School)$/i, "").toUpperCase();
    while (x.measureText(opp).width > Wd - 128 && fo > 44) { fo -= 4; x.font = `800 ${fo}px ${D}`; }
    x.fillText(opp, 64, 112);
    x.fillStyle = "#a9bbdb"; x.font = `700 36px ${B}`; x.fillText(fmtLong(gm.date).toUpperCase(), 64, 196);
    if (hasScore(gm) && !gm.scoreOff) { x.textAlign = "right"; x.fillStyle = gold; x.font = `800 64px ${D}`; x.fillText(scoreText(gm), Wd - 64, 186); }
  }
  // photo area: this game's photo if it has one, else his cutout / round photo / number
  const gph = gm ? await loadImg(await getGamePhoto(gm)) : null;
  const endPh = S.profileAnim && S.profileAnim.cutoutEnd, useEnd = p.cutout && endPh && !opts.photoBox && sharePhotoPick() === "serious";
  const ph = gph ? null : await loadImg(useEnd ? endPh : p.cutout || p.photo), top = 120 + sh, bottom = 1000 + sh;
  if (gph) {
    // fit the whole photo in the band (between the banner and the name bar); fill the sides with a dimmed copy
    const bx = 24, by = 250, bw = Wd - 48, bh = 1000 + sh - by;
    const cov = Math.max(bw / gph.width, bh / gph.height), con = Math.min(bw / gph.width, bh / gph.height);
    x.save(); x.beginPath(); x.rect(bx, by, bw, bh); x.clip();
    x.drawImage(gph, bx + (bw - gph.width * cov) / 2, by + (bh - gph.height * cov) / 2, gph.width * cov, gph.height * cov);
    x.fillStyle = "rgba(11,42,91,.72)"; x.fillRect(bx, by, bw, bh);
    const w2 = gph.width * con, h2 = gph.height * con;
    x.drawImage(gph, bx + (bw - w2) / 2, by + (bh - h2) / 2, w2, h2);
    const fade = x.createLinearGradient(0, by + bh - 70, 0, by + bh); fade.addColorStop(0, "rgba(11,42,91,0)"); fade.addColorStop(1, "rgba(11,42,91,.55)");
    x.fillStyle = fade; x.fillRect(bx, by + bh - 70, bw, 70);
    x.restore();
  } else if (ph && p.cutout) { const h = bottom - top, w = (ph.width / ph.height) * h; if (opts.photoBox) opts.photoBox.r = { x: (Wd - w) / 2, y: bottom - h, w, h }; else x.drawImage(ph, (Wd - w) / 2, bottom - h, w, h); }
  else if (ph) { const cy = 560 + sh; x.save(); x.beginPath(); x.arc(Wd / 2, cy, 300, 0, Math.PI * 2); x.clip(); x.drawImage(ph, Wd / 2 - 300, cy - 300, 600, 600); x.restore(); x.strokeStyle = gold; x.lineWidth = 14; x.beginPath(); x.arc(Wd / 2, cy, 300, 0, Math.PI * 2); x.stroke(); }
  else { x.fillStyle = gold; x.textAlign = "center"; x.textBaseline = "middle"; x.font = `800 420px ${D}`; x.fillText(`#${p.number || "—"}`, Wd / 2, 580 + sh); }
  // name bar
  x.fillStyle = gold; x.fillRect(24, 1000 + sh, Wd - 48, 190);
  x.fillStyle = navy; x.textAlign = "center"; x.textBaseline = "alphabetic";
  let fs = 112; x.font = `800 ${fs}px ${D}`; const nm = (p.name || "Mark Ward Jr.").toUpperCase();
  while (x.measureText(nm).width > Wd - 120 && fs > 60) { fs -= 4; x.font = `800 ${fs}px ${D}`; }
  x.fillText(nm, Wd / 2, 1108 + sh);
  x.font = `700 38px ${B}`; x.fillText([`#${p.number || "—"}`, (p.position || "Point Guard").toUpperCase(), p.grade && p.grade.toUpperCase()].filter(Boolean).join(" · "), Wd / 2, 1162 + sh);
  // stat row
  const cv = gm ? cardVals(gm) : null;
  const row = gm ? [["PTS", dv(gb.pts)], ...cardPick(gm).keys.map((k) => [CARD_STATS[k][0], cardShow(k, cv[k]), CARD_STATS[k][1]])]
    : [["PPG", avgK("pts")], ["APG", avgK("ast")], ["RPG", avgK("reb")], ["PRF", prf, "(Points Responsible For)"]];
  row.forEach(([l, v, sub], i) => {
    const cx = 64 + ((Wd - 128) / 4) * (i + 0.5);
    x.fillStyle = "#ffffff"; x.font = `800 88px ${D}`; x.fillText(v, cx, 1290 + sh);
    x.fillStyle = "#a9bbdb"; let lf0 = 30; x.font = `700 ${lf0}px ${B}`; while (x.measureText(l).width > (Wd - 128) / 4 - 8 && lf0 > 20) { lf0 -= 1; x.font = `700 ${lf0}px ${B}`; } x.fillText(l, cx, 1336 + sh);
    if (sub) { // spell it out under the label, sized to fit the column
      let f = 24; x.font = `600 ${f}px ${B}`; const t = sub, colW = (Wd - 128) / 4 - 8;
      while (x.measureText(t).width > colW && f > 15) { f -= 1; x.font = `600 ${f}px ${B}`; }
      x.fillText(t, cx, 1372 + sh);
    }
  });
  if (gm) { // shooting line
    const pr2 = (m, a) => (m == null || a == null ? "—" : `${m}-${a}`);
    x.fillStyle = gold; x.font = `700 40px ${B}`;
    x.fillText(`FG ${pr2(gb.fgm, gb.fga)}  ·  3PT ${pr2(gb.tpm, gb.tpa)}  ·  FT ${pr2(gb.ftm, gb.fta)}`, Wd / 2, 1530);
  }
  x.restore();
  return c;
}
// gid: open on that game's one-game card; otherwise the season card. A switch flips between them.
async function openShareCard(gid = null) {
  const games = countedGames(); // newest first
  let mode = gid ? "game" : "season", pick = gid || (games[0] && games[0].id), canvas = null;
  const ov = el("div", "pc-ovl", `<p class="pc-ovl-msg">Making the card…</p>`); document.body.append(ov);
  const close = () => ov.remove();
  const draw = async () => {
    const gm = mode === "game" ? games.find((g) => g.id === pick) || null : null;
    try { canvas = await drawShareCard(gm); } catch (e) { ov.innerHTML = `<p class="pc-ovl-msg">Couldn't make the card.</p>`; setTimeout(close, 1500); return; }
    const url = canvas.toDataURL("image/png");
    ov.innerHTML = `<div class="pc-ovl-seg seg"><button type="button" data-m="season" aria-pressed="${mode === "season"}">Season</button><button type="button" data-m="game" aria-pressed="${mode === "game"}"${games.length ? "" : " disabled"}>One game</button></div>
      ${mode === "game" ? `<select class="pc-ovl-pick" aria-label="Pick a game">${games.map((g) => `<option value="${esc(g.id)}"${g.id === pick ? " selected" : ""}>${esc(fmtShort(g.date) + " · " + g.opp)}${hasScore(g) ? " · " + esc(scoreText(g)) : ""}</option>`).join("")}</select>` : ""}
      ${gm && hasScore(gm) && !VIEW_KEY ? `<div class="pc-ovl-seg seg pc-ovl-score"><button type="button" data-sc="show" aria-pressed="${!gm.scoreOff}">Show score</button><button type="button" data-sc="hide" aria-pressed="${!!gm.scoreOff}">Hide score</button></div>` : ""}
      ${(S.profile || {}).cutout && S.profileAnim && S.profileAnim.cutoutEnd && !(gm && gm.photoAt) ? `<div class="pc-ovl-seg seg pc-ovl-photo"><button type="button" data-ph="smiling" aria-pressed="${sharePhotoPick() === "smiling"}">Smiling</button><button type="button" data-ph="serious" aria-pressed="${sharePhotoPick() === "serious"}">Serious</button></div>` : ""}
      <img class="pc-tc" src="${url}" alt="Player trading card"><div class="pc-ovl-acts"><button type="button" class="cl">Close</button><button type="button" class="sh">Share image</button></div>${!gm && (S.profile || {}).cutout ? `<div class="pc-anim-acts"><button type="button" class="pc-vidbtn pc-gifbtn">▶ GIF<small>for texts</small></button>${window.MediaRecorder ? `<button type="button" class="pc-vidbtn pc-movbtn">▶ Video<small>for Instagram</small></button>` : ""}</div><p class="pc-anim-help">Both animate smiling to serious and play by themselves.</p>` : ""}<p class="pc-ovl-msg"></p>`;
    ov.querySelectorAll("[data-m]").forEach((b) => (b.onclick = () => { if (b.disabled) return; mode = b.dataset.m; draw(); }));
    const sel = ov.querySelector(".pc-ovl-pick"); if (sel) sel.onchange = () => { pick = sel.value; draw(); };
    // Show / Hide score: remembered on that game (the son's card follows it).
    ov.querySelectorAll("[data-sc]").forEach((b) => (b.onclick = () => {
      const off = b.dataset.sc === "hide"; if (!!gm.scoreOff === off) return;
      const ng = { ...gm, scoreOff: off }; saveGame(ng); queueShare();
      const i = games.findIndex((g) => g.id === gm.id); if (i >= 0) games[i] = ng; draw();
    }));
    wire();
    const vb = ov.querySelector(".pc-movbtn"); if (vb) vb.onclick = () => makeCardVideo(ov, () => draw());
    ov.querySelectorAll("[data-ph]").forEach((b) => (b.onclick = () => { if (sharePhotoPick() === b.dataset.ph) return; try { localStorage.setItem("pgSharePhoto", b.dataset.ph); } catch {} draw(); }));
    const gb2 = ov.querySelector(".pc-gifbtn"); if (gb2) gb2.onclick = () => makeCardGif(ov, () => draw());
  };
  const wire = () => {
  ov.querySelector(".cl").onclick = close;
  ov.querySelector(".sh").onclick = async () => {
    const msg = ov.querySelector(".pc-ovl-msg");
    try {
      const blob = await new Promise((ok) => canvas.toBlob(ok, "image/png"));
      const file = new File([blob], `${((S.profile && S.profile.name) || "player").replace(/[^\w]+/g, "-")}-card.png`, { type: "image/png" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] }); // no title: Messages would put it in the text box
      else msg.textContent = "Press and hold the card, then choose Save or Share.";
    } catch (e) { if (e && e.name !== "AbortError") msg.textContent = "Press and hold the card, then choose Save or Share."; }
  };
  };
  draw();
}

// Full-screen share screens (recap article, breakdown): while one is open, the screen behind it
// can't scroll, so a swipe can't move the wrong layer. When the iPhone keyboard closes after typing
// a caption, the page is put back at the top (iOS can leave it shifted, which stopped the share
// screen from scrolling all the way up). Returns the function that closes the overlay.
function lockForOverlay(ov) {
  const sh = $("sheet"), prev = [sh.style.overflow, document.body.style.overflow];
  sh.style.overflow = "hidden"; document.body.style.overflow = "hidden";
  ov.addEventListener("focusout", () => setTimeout(() => { if (!ov.contains(document.activeElement)) window.scrollTo(0, 0); }, 50));
  return () => { ov.remove(); sh.style.overflow = prev[0]; document.body.style.overflow = prev[1]; };
}
// Share a recap as a news article (look "A · Sports page"): one tall image or three Instagram
// slides, with up to 3 of the game's photos (the first picked is the main photo). Drawing is in
// js/article.js. Works on the son's card too. Nothing is saved.
async function openRecapShare(g) {
  g = latest(g);
  const r = g.recap; if (!r) return;
  const p = S.profile || {};
  const ids = photoIds(g), main = cardPhotoId(g);
  let picked = [main, ...ids.filter((id) => id !== main)].filter(Boolean).slice(0, 3), mode = "article", out = [];
  // "Fill the box" is the default (Mark, Dec 22): each photo is cropped around the spot tapped (saved on the
  // game as photoFocus; on the son's card only for this visit). "Whole photos" shows them uncropped.
  let fill = true; const focus = { ...(g.photoFocus || {}) };
  // Saved layout (Save this layout): photos and their order, Whole/Fill, Article/Slides. The son's
  // card shows the article exactly this way, with nothing to change.
  const L = g.articleLayout;
  if (L) { if (Array.isArray(L.picked)) picked = L.picked.filter((id) => ids.includes(id)).slice(0, 3); fill = !!L.fill; if (L.mode === "slides") mode = "slides"; }
  const layoutNow = () => JSON.stringify({ picked, fill, mode });
  let savedLayout = L ? JSON.stringify({ picked: L.picked || [], fill: !!L.fill, mode: L.mode || "article" }) : null;
  const caps = { ...(g.photoCaptions || {}) }; // captions typed here save to the game (same as the game page)
  const ov = el("div", "pc-ovl ra-ovl", `<p class="pc-ovl-msg">Making the article…</p>`); document.body.append(ov);
  const close = lockForOverlay(ov);
  const thumbs = {}; await Promise.all(ids.map(async (id) => (thumbs[id] = await getPhotoDoc(id))));
  const a = {
    headline: r.headline || "", subhead: r.subhead || "", paragraphs: r.paragraphs || [],
    dateLine: `${fmtLong(g.date)} · ${g.opp}`.toUpperCase(), score: hasScore(g) && !g.scoreOff ? scoreText(g) : "",
    season: SEASON_LABEL, team: TEAM_NAME.toUpperCase(), teamShort: "BREARLEY BEARS",
    player: (p.name || "Mark Ward Jr.").toUpperCase(), number: p.number || "—", position: (p.position || "Point Guard").toUpperCase(),
    stats: [], photos: [],
  };
  // The stat strip follows the game's card stats (Game card stats on the game page), read fresh each time.
  const cardStrip = () => { const gg = latest(g), cv = cardVals(gg); return [["PTS", gameStats(gg).pts ?? "—"], ...cardPick(gg).keys.map((k) => [CARD_STATS[k][0], cardShow(k, cv[k])])]; };
  const draw = async () => {
    try { await document.fonts.ready; } catch {}
    const loaded = await Promise.all(picked.map(async (id) => ({ id, img: await loadImg(thumbs[id]) })));
    const ok = loaded.filter((x) => x.img);
    a.stats = cardStrip();
    a.photos = ok.map((x) => x.img); a.fill = fill; a.focus = ok.map((x) => focus[x.id] || null);
    // The credit shows only under photos with no caption.
    a.caps = ok.map((x) => { const t = (caps[x.id] || "").trim(); return { text: t, credit: t ? "" : PHOTO_CREDIT }; });
    try { out = mode === "article" ? [drawArticle(a)] : drawSlides(a); }
    catch (e) { ov.innerHTML = `<p class="pc-ovl-msg">Couldn't make the article.</p>`; setTimeout(close, 1500); return; }
    const prev = `<div class="ra-prev">${out.map((c, i) => `<img class="pc-tc ra-img" src="${c.toDataURL("image/jpeg", 0.9)}" alt="${mode === "article" ? "Recap article" : `Slide ${i + 1}`}">`).join("")}</div>`;
    const acts = `<div class="pc-ovl-acts"><button type="button" class="cl">Close</button><button type="button" class="sh">${mode === "article" ? "Share image" : "Share 3 slides"}</button></div><p class="pc-ovl-msg ra-msg"></p>`;
    if (VIEW_KEY) { ov.innerHTML = prev + acts; wireShare(); return; } // son's card: just the article and Share
    const same = savedLayout === layoutNow();
    const saveBtn = `<button type="button" class="ra-save${same ? " done" : ""}"${same ? " disabled" : ""}>${same ? "✓ Layout saved" : "Save this layout"}</button>`;
    const pics = ids.length ? `<p class="pc-ovl-msg">Photos: tap to pick up to 3. Number 1 is the main photo.</p><div class="ra-pics">${ids.map((id) => {
      const n = picked.indexOf(id); return `<button type="button" class="ra-pic${n >= 0 ? " on" : ""}" data-id="${esc(id)}" aria-pressed="${n >= 0}" aria-label="Photo${n >= 0 ? `, number ${n + 1}` : ""}"><img src="${esc(thumbs[id] || "")}" alt="">${n >= 0 ? `<i>${n + 1}</i>` : ""}</button>`; }).join("")}</div>` : `<p class="pc-ovl-msg">Add game photos on the game page to put them in the article.</p>`;
    const fit = picked.length ? `<div class="pc-ovl-seg seg"><button type="button" data-f="0" aria-pressed="${!fill}">Whole photos</button><button type="button" data-f="1" aria-pressed="${fill}">Fill the box</button></div>` +
      (fill ? `<p class="pc-ovl-msg">Tap each photo where you want it centered.</p><div class="ra-focus">${ok.map((x) => { const f = focus[x.id] || { x: 0.5, y: 0.5 };
        return `<button type="button" class="ra-fbox" data-id="${esc(x.id)}" aria-label="Set the center of this photo"><img src="${esc(thumbs[x.id] || "")}" alt=""><i style="left:${f.x * 100}%;top:${f.y * 100}%"></i></button>`; }).join("")}</div>` : "") : "";
    const capEd = !VIEW_KEY && ok.length ? `<p class="pc-ovl-msg">Captions (they save to the game). Blank shows "${PHOTO_CREDIT}" only.</p><div class="ra-caps">${ok.map((x, i) =>
      `<div class="ra-cap"><img src="${esc(thumbs[x.id] || "")}" alt=""><textarea rows="2" data-id="${esc(x.id)}" aria-label="Caption for photo ${i + 1}" placeholder="Caption for photo ${i + 1}">${esc(caps[x.id] || "")}</textarea></div>`).join("")}</div>` : "";
    ov.innerHTML = `<div class="pc-ovl-seg seg"><button type="button" data-m="article" aria-pressed="${mode === "article"}">Article</button><button type="button" data-m="slides" aria-pressed="${mode === "slides"}">Instagram slides</button></div>${pics}${capEd}${fit}
      ${prev}${saveBtn}${acts}`;
    ov.querySelectorAll("[data-m]").forEach((x) => (x.onclick = () => { if (mode !== x.dataset.m) { mode = x.dataset.m; draw(); } }));
    ov.querySelectorAll(".ra-cap textarea").forEach((t) => (t.onchange = () => {
      const id = t.dataset.id, v = t.value.trim(); if (v) caps[id] = v; else delete caps[id];
      const cur = S.games.find((z) => z.id === g.id) || g, all = { ...(cur.photoCaptions || {}) };
      if (v) all[id] = v; else delete all[id];
      saveGame({ ...cur, photoCaptions: all }); queueShare(); draw();
    }));
    ov.querySelectorAll("[data-f]").forEach((x) => (x.onclick = () => { const v = x.dataset.f === "1"; if (fill !== v) { fill = v; draw(); } }));
    ov.querySelectorAll(".ra-fbox").forEach((x) => (x.onclick = (e) => {
      const im = x.querySelector("img").getBoundingClientRect();
      const fx = Math.min(1, Math.max(0, (e.clientX - im.left) / im.width)), fy = Math.min(1, Math.max(0, (e.clientY - im.top) / im.height));
      focus[x.dataset.id] = { x: Math.round(fx * 100) / 100, y: Math.round(fy * 100) / 100 };
      if (!VIEW_KEY) { const cur = S.games.find((z) => z.id === g.id) || g; saveGame({ ...cur, photoFocus: { ...focus } }); queueShare(); }
      draw();
    }));
    ov.querySelectorAll(".ra-pic").forEach((x) => (x.onclick = () => {
      const id = x.dataset.id;
      if (picked.includes(id)) picked = picked.filter((y) => y !== id);
      else if (picked.length < 3) picked.push(id);
      else { ov.querySelector(".ra-msg").textContent = "Pick only 3. Tap one to remove it first."; return; }
      draw();
    }));
    const sv = ov.querySelector(".ra-save");
    if (sv) sv.onclick = () => {
      saveGame({ ...latest(g), articleLayout: { picked: picked.slice(), fill, mode } }); queueShare();
      savedLayout = layoutNow(); sv.textContent = "✓ Layout saved"; sv.classList.add("done"); sv.disabled = true;
      ov.querySelector(".ra-msg").textContent = "Saved. Your son's card shows the article this way.";
    };
    wireShare();
  };
  const wireShare = () => {
    ov.querySelector(".cl").onclick = close;
    ov.querySelector(".sh").onclick = async () => {
      const msg = ov.querySelector(".ra-msg");
      try {
        const base = `${(p.name || "player").replace(/[^\w]+/g, "-")}-${g.date}-recap`;
        const files = await Promise.all(out.map((c, i) => new Promise((ok) => c.toBlob((bl) => ok(new File([bl], `${base}${out.length > 1 ? "-" + (i + 1) : ""}.jpg`, { type: "image/jpeg" })), "image/jpeg", 0.92))));
        if (navigator.canShare && navigator.canShare({ files })) await navigator.share({ files });
        else msg.textContent = "Press and hold each image, then choose Save or Share.";
      } catch (e) { if (e && e.name !== "AbortError") msg.textContent = "Press and hold each image, then choose Save or Share."; }
    };
  };
  draw();
}

// Share the Player Breakdown as one tall image in the recap's newspaper look (text it, or Print
// from the share sheet). His Player Card photo at the top and the season strip (PPG, APG, RPG, FG%).
async function openBreakdownShare(bd) {
  const p = S.profile || {}, games = countedGames(), box = games.map((g) => gameStats(g));
  const avg = (k) => { const h = box.filter((x) => x[k] != null); return h.length ? (h.reduce((n, x) => n + x[k], 0) / h.length).toFixed(1) : "—"; };
  const fg = box.filter((x) => x.fga), fgm = fg.reduce((n, x) => n + x.fgm, 0), fga = fg.reduce((n, x) => n + x.fga, 0);
  const ov = el("div", "pc-ovl ra-ovl", `<p class="pc-ovl-msg">Making the image…</p>`); document.body.append(ov);
  const close = lockForOverlay(ov);
  try { await document.fonts.ready; } catch {}
  const photo = await loadImg(p.cutout || p.photo || null);
  const head = [p.position || "Point Guard", TEAM_NAME, p.grade, bd.gamesCovered ? `Based on ${bd.gamesCovered} game${bd.gamesCovered === 1 ? "" : "s"}` : "", `Updated ${fmtLong(bd.written || todayStr())}`].filter(Boolean).join(" · ");
  let c;
  try {
    c = drawBreakdown({
      player: (p.name || "Mark Ward Jr.").toUpperCase(), number: p.number || "—", position: (p.position || "Point Guard").toUpperCase(),
      meta: head, season: SEASON_LABEL, team: TEAM_NAME.toUpperCase(), teamShort: "BREARLEY BEARS",
      stats: [["PPG", avg("pts")], ["APG", avg("ast")], ["RPG", avg("reb")], ["FG%", fga ? ((100 * fgm) / fga).toFixed(1) : "—"]],
      photo, round: !p.cutout,
      sections: (bd.sections || []).map((x) => (Array.isArray(x) ? x : [x.h, x.t])), note: bd.note || "",
    });
  } catch (e) { ov.innerHTML = `<p class="pc-ovl-msg">Couldn't make the image.</p>`; setTimeout(close, 1500); return; }
  ov.innerHTML = `<img class="pc-tc ra-img" src="${c.toDataURL("image/jpeg", 0.9)}" alt="Player Breakdown">
    <div class="pc-ovl-acts"><button type="button" class="cl">Close</button><button type="button" class="sh">Share image</button></div>
    <p class="pc-ovl-msg ra-msg">To print it, tap Share image, then Print.</p>`;
  ov.querySelector(".cl").onclick = close;
  ov.querySelector(".sh").onclick = async () => {
    const msg = ov.querySelector(".ra-msg");
    try {
      const file = await new Promise((ok) => c.toBlob((bl) => ok(new File([bl], `${(p.name || "player").replace(/[^\w]+/g, "-")}-player-breakdown.jpg`, { type: "image/jpeg" })), "image/jpeg", 0.92));
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
      else msg.textContent = "Press and hold the image, then choose Save or Share.";
    } catch (e) { if (e && e.name !== "AbortError") msg.textContent = "Press and hold the image, then choose Save or Share."; }
  };
}

// Animated season card: the same opening animation as the Player Card (fade in, slow gold sweep, change to the
// ending photo), recorded on the phone as a ~4.5 s video (MP4 on iPhone). Nothing is saved to the database.
// Draws the animated season card at time t (ms) onto its own canvas. Used by the video and the GIF.
async function cardAnimator(SC) {
  const p = S.profile || {}, box = {}, base = await drawShareCard(null, { photoBox: box });
  const [st, en] = await Promise.all([loadImg(p.cutout), loadImg(S.profileAnim && S.profileAnim.cutoutEnd)]);
  if (!st || !box.r) return null;
  const W = Math.round(base.width * SC), H = Math.round(base.height * SC), r = box.r;
  const out = document.createElement("canvas"); out.width = W; out.height = H; const x = out.getContext("2d", { willReadFrequently: true });
  const glow = document.createElement("canvas"); glow.width = Math.round(r.w); glow.height = Math.round(r.h); const gx = glow.getContext("2d");
  const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2), clamp = (v) => Math.max(0, Math.min(1, v));
  const FADE = 800, SW0 = 800, SW = 2800, END = 3600, TOTAL = 4600;
  const frame = (t) => {
    x.globalAlpha = 1; x.drawImage(base, 0, 0, W, H);
    x.save(); x.scale(SC, SC);
    x.globalAlpha = clamp(t / FADE); x.drawImage(st, r.x, r.y, r.w, r.h);
    if (en) { x.globalAlpha = ease(clamp((t / END - 0.52) / 0.28)); x.drawImage(en, r.x, r.y, r.w, r.h); }
    const k = (t - SW0) / SW;
    if (k > 0 && k < 1) { // gold light on him only
      const cx = (-0.55 + 2.25 * ease(k)) * r.w, d = [0.966, 0.259], half = 0.2 * r.w, cy = r.h / 2;
      gx.globalCompositeOperation = "source-over"; gx.clearRect(0, 0, glow.width, glow.height); gx.drawImage(en || st, 0, 0, r.w, r.h);
      gx.globalCompositeOperation = "source-in";
      const g = gx.createLinearGradient(cx - d[0] * half, cy - d[1] * half, cx + d[0] * half, cy + d[1] * half);
      g.addColorStop(0, "rgba(255,225,130,0)"); g.addColorStop(0.5, "rgba(255,225,130,.6)"); g.addColorStop(1, "rgba(255,225,130,0)");
      gx.fillStyle = g; gx.fillRect(0, 0, glow.width, glow.height);
      x.globalAlpha = k > 0.85 ? 1 - (k - 0.85) / 0.15 : 1; x.drawImage(glow, r.x, r.y, r.w, r.h);
    }
    x.restore(); x.globalAlpha = 1;
  };
  const pr = { x: Math.floor(r.x * SC), y: Math.floor(r.y * SC), w: Math.ceil(r.w * SC) + 1, h: Math.ceil(r.h * SC) + 1 };
  pr.w = Math.min(pr.w, W - pr.x); pr.h = Math.min(pr.h, H - pr.y);
  return { out, x, W, H, frame, TOTAL, rect: pr, name: (p.name || "player").replace(/[^\w]+/g, "-") };
}

async function makeCardVideo(ov, back) {
  const msg = (t) => { const m = ov.querySelector(".pc-ovl-msg"); if (m) m.textContent = t; };
  const A = await cardAnimator(0.72);
  if (!A) { msg("Add his cutout in Edit player first."); return; }
  const { out, frame, TOTAL } = A, p = { name: A.name };
  const type = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find((m) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m));
  if (!type || !out.captureStream) { msg("This phone can't make videos here. Share image still works."); return; }
  ov.innerHTML = `<p class="pc-ovl-msg">Making the video… (about 5 seconds)</p>`; ov.append(out); out.className = "pc-tc pc-vidrec";
  frame(0);
  const rec = new MediaRecorder(out.captureStream(30), { mimeType: type, videoBitsPerSecond: 2500000 }), parts = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
  const done = new Promise((ok) => (rec.onstop = ok));
  rec.start(250);
  const t0 = performance.now();
  await new Promise((ok) => { const step = () => { const t = performance.now() - t0; frame(Math.min(t, TOTAL)); if (t < TOTAL) requestAnimationFrame(step); else ok(); }; requestAnimationFrame(step); });
  rec.stop(); await done;
  const ext = type.includes("mp4") ? "mp4" : "webm", blob = new Blob(parts, { type: type.split(";")[0] });
  const file = new File([blob], `${p.name}-card.${ext}`, { type: blob.type });
  const url = URL.createObjectURL(blob);
  ov.innerHTML = `<video class="pc-tc" src="${url}" autoplay muted loop playsinline></video>
    <div class="pc-ovl-acts"><button type="button" class="cl">Back</button><button type="button" class="sh">Share video</button></div>
    <p class="pc-ovl-msg">${(blob.size / 1048576).toFixed(1)} MB video</p>`;
  ov.querySelector(".cl").onclick = () => { URL.revokeObjectURL(url); back(); };
  ov.querySelector(".sh").onclick = async () => {
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
      else { const a = document.createElement("a"); a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove(); }
    } catch (e) { if (e && e.name !== "AbortError") msg("Couldn't open the share sheet. Try again."); }
  };
}

// ---- Animated GIF of the season card: plays by itself in Messages, once (no loop). Small GIF encoder below:
// one 255-color palette (median cut over the first, middle and last frames), light ordered dithering, LZW.
// After the first full frame, each frame only stores the photo area (the rest of the card doesn't change).
function gifPalette(samples) { // samples: Uint8 RGB triples -> [[r,g,b] x up to 255]
  let boxes = [Array.from({ length: samples.length / 3 }, (_, i) => i)];
  const ch = (b, c) => { let lo = 255, hi = 0; for (const i of b) { const v = samples[i * 3 + c]; if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo; };
  while (boxes.length < 255) {
    let bi = -1, bc = 0, br = -1;
    boxes.forEach((b, i) => { if (b.length < 2) return; for (let c = 0; c < 3; c++) { const r = ch(b, c); if (r > br) { br = r; bi = i; bc = c; } } });
    if (bi < 0 || br <= 0) break;
    const b = boxes[bi].sort((i, j) => samples[i * 3 + bc] - samples[j * 3 + bc]), m = b.length >> 1;
    boxes.splice(bi, 1, b.slice(0, m), b.slice(m));
  }
  return boxes.map((b) => { const t = [0, 0, 0]; for (const i of b) for (let c = 0; c < 3; c++) t[c] += samples[i * 3 + c]; return t.map((v) => Math.round(v / b.length)); });
}
function gifLZW(idx, minCode = 8) {
  const out = [], clear = 1 << minCode, eoi = clear + 1; let size = minCode + 1, next = eoi + 1, dict = new Map(), cur = 0, bits = 0;
  const emit = (code) => { cur |= code << bits; bits += size; while (bits >= 8) { out.push(cur & 255); cur >>>= 8; bits -= 8; } };
  emit(clear); let w = idx[0];
  for (let i = 1; i < idx.length; i++) {
    const k = idx[i], key = w * 4096 + k, v = dict.get(key);
    if (v !== undefined) { w = v; continue; }
    emit(w);
    if (next < 4096) { dict.set(key, next++); if (next > (1 << size) && size < 12) size++; }
    else { emit(clear); dict = new Map(); size = minCode + 1; next = eoi + 1; }
    w = k;
  }
  emit(w); emit(eoi); if (bits > 0) out.push(cur & 255);
  const blocks = [minCode]; for (let i = 0; i < out.length; i += 255) { const n = Math.min(255, out.length - i); blocks.push(n, ...out.slice(i, i + n)); } blocks.push(0);
  return blocks;
}
async function makeCardGif(ov, back) {
  const msg = (t) => { const m = ov.querySelector(".pc-ovl-msg"); if (m) m.textContent = t; };
  const A = await cardAnimator(0.5);
  if (!A) { msg("Add his cutout in Edit player first."); return; }
  ov.innerHTML = `<p class="pc-ovl-msg">Making the GIF… <span class="gif-pct">0%</span></p>`;
  const pct = (v) => { const e = ov.querySelector(".gif-pct"); if (e) e.textContent = Math.round(v) + "%"; };
  const { x, W, H, frame, TOTAL, rect } = A, FPS = 12, step = 1000 / FPS, times = [];
  for (let t = 0; t <= TOTAL; t += step) times.push(t);
  // palette from a few key frames
  const samp = []; for (const t of [0, 700, 1800, 2600, TOTAL]) { frame(t); const d = x.getImageData(0, 0, W, H).data; for (let i = 0; i < d.length; i += 4 * 7) samp.push(d[i], d[i + 1], d[i + 2]); }
  const pal = gifPalette(Uint8Array.from(samp)), cache = new Int16Array(32768).fill(-1);
  const near = (r, g, b) => { const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3); let v = cache[k]; if (v >= 0) return v; let best = 0, bd = 1e9; for (let i = 0; i < pal.length; i++) { const p = pal[i], dd = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2; if (dd < bd) { bd = dd; best = i; } } cache[k] = best; return best; };
  const BAY = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v / 16 - 0.5) * 10);
  const indexed = (rx, ry, rw, rh) => { const d = x.getImageData(rx, ry, rw, rh).data, o = new Uint8Array(rw * rh);
    for (let y = 0, i = 0; y < rh; y++) for (let xx = 0; xx < rw; xx++, i++) { const q = BAY[((ry + y) & 3) * 4 + ((rx + xx) & 3)], j = i * 4; o[i] = near(Math.max(0, Math.min(255, d[j] + q)), Math.max(0, Math.min(255, d[j + 1] + q)), Math.max(0, Math.min(255, d[j + 2] + q))); }
    return o; };
  const bytes = [], push = (...a) => { for (const v of a) bytes.push(v); }, u16 = (v) => push(v & 255, v >> 8);
  push(...[..."GIF89a"].map((c) => c.charCodeAt(0))); u16(W); u16(H); push(0xf7, 0, 0); // global color table, 256 entries
  for (let i = 0; i < 256; i++) { const p = pal[i] || [0, 0, 0]; push(p[0], p[1], p[2]); }
  // no NETSCAPE loop block: the GIF plays once and stops on the last frame
  const frames = []; let prev = null;
  for (let n = 0; n < times.length; n++) {
    frame(times[n]);
    const full = n === 0, r = full ? { x: 0, y: 0, w: W, h: H } : rect, ix = indexed(r.x, r.y, r.w, r.h);
    if (!full && prev && prev.length === ix.length) { let same = true; for (let i = 0; i < ix.length; i += 7) if (ix[i] !== prev[i]) { same = false; break; } if (same) { frames[frames.length - 1].delay += step; continue; } }
    frames.push({ r, ix, delay: step }); prev = full ? null : ix;
    if (n % 3 === 0) { pct((70 * n) / times.length); await new Promise((ok) => setTimeout(ok, 0)); }
  }
  frames[frames.length - 1].delay += 1500; // rest on the last frame
  for (let f = 0; f < frames.length; f++) {
    const { r, ix, delay } = frames[f], cs = Math.max(2, Math.round(delay / 10));
    push(0x21, 0xf9, 4, 0x04); u16(cs); push(0, 0); // graphic control: leave in place
    push(0x2c); u16(r.x); u16(r.y); u16(r.w); u16(r.h); push(0);
    const lz = gifLZW(ix); for (let i = 0; i < lz.length; i += 65536) push(...lz.slice(i, i + 65536));
    pct(70 + (30 * (f + 1)) / frames.length); await new Promise((ok) => setTimeout(ok, 0));
  }
  push(0x3b);
  const blob = new Blob([Uint8Array.from(bytes)], { type: "image/gif" }), file = new File([blob], `${A.name}-card.gif`, { type: "image/gif" }), url = URL.createObjectURL(blob);
  ov.innerHTML = `<img class="pc-tc" src="${url}" alt="Animated card">
    <div class="pc-ovl-acts"><button type="button" class="cl">Back</button><button type="button" class="sh">Share GIF</button></div>
    <p class="pc-ovl-msg">${(blob.size / 1048576).toFixed(1)} MB GIF</p><button type="button" class="pc-vidbtn gif-again">↻ Play again</button>`;
  ov.querySelector(".gif-again").onclick = () => { const im = ov.querySelector("img.pc-tc"); im.src = ""; im.src = url; };
  ov.querySelector(".cl").onclick = () => { URL.revokeObjectURL(url); back(); };
  ov.querySelector(".sh").onclick = async () => {
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
      else { const a = document.createElement("a"); a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove(); }
    } catch (e) { if (e && e.name !== "AbortError") msg("Couldn't open the share sheet. Try again."); }
  };
}

// ---------------------------------------------------------------------------
// Collapsible sections: a tappable header with a one-line summary; tap to open.
// Which sections are open is remembered on this phone.
// ---------------------------------------------------------------------------
let colOpen = new Set();
try { colOpen = new Set(JSON.parse(localStorage.getItem("pgOpen") || "[]")); } catch {}
const saveCol = () => { try { localStorage.setItem("pgOpen", JSON.stringify([...colOpen])); } catch {} };
// key: unique id for remembering; cls: "ss-card" (stats look) or "pc-card" (navy header look).
function colCard(key, title, summary, body, cls = "ss-card") {
  const head = cls === "pc-card"
    ? `<button type="button" class="hd col-h" aria-expanded="false"><span>${title}<small>${summary}</small></span><i class="chev">▾</i></button>`
    : `<button type="button" class="col-h" aria-expanded="false"><span><b>${title}</b><small>${summary}</small></span><i class="chev">▾</i></button>`;
  return `<section class="${cls} col" data-k="${esc(key)}">${head}<div class="col-b${cls === "pc-card" ? " bd" : ""}">${body}</div></section>`;
}
function wireCols(root) {
  const set = (sec, open) => { sec.classList.toggle("open", open); sec.querySelector(".col-h").setAttribute("aria-expanded", open); };
  root.querySelectorAll(".col").forEach((sec) => {
    const k = sec.dataset.k; set(sec, colOpen.has(k));
    sec.querySelector(".col-h").onclick = () => { const o = !sec.classList.contains("open"); set(sec, o); o ? colOpen.add(k) : colOpen.delete(k); saveCol(); };
  });
}
function colAllBar(root) {
  const bar = el("div", "col-all");
  const go = (open) => { root.querySelectorAll(".col").forEach((sec) => { sec.classList.toggle("open", open); sec.querySelector(".col-h").setAttribute("aria-expanded", open); open ? colOpen.add(sec.dataset.k) : colOpen.delete(sec.dataset.k); }); saveCol(); };
  bar.append(btn("", "Open all", () => go(true)), btn("", "Close all", () => go(false)));
  return bar;
}

// ---------------------------------------------------------------------------
// Son's card link (view-only Player Card, no sign-in)
// Mark's app keeps a copy of the card's data at share/<key> (photos at share/<key>_p).
// Anyone with the exact link can read it; nothing else in the database is reachable.
// ---------------------------------------------------------------------------
const shareUrl = (k) => new URL(`card.html?k=${k}`, location.href.replace(/[?#].*$/, "")).href;
function newShareKey() { const a = new Uint8Array(18); crypto.getRandomValues(a); return Array.from(a, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 28); }
function shareData() {
  const games = S.rawGames.filter((g) => !g.test && !g.cancelled && (g.status === "done" || g.status === "scheduled"));
  const done = new Set(games.filter((g) => g.status === "done").map((g) => g.id));
  const pick = (o, ks) => Object.fromEntries(ks.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
  const p = S.profile || {};
  return {
    v: 1,
    profile: pick(p, ["name", "number", "position", "height", "weight", "grade"]),
    settings: { includeScrim: !!S.settings.includeScrim },
    games: games.map((g) => pick(g, ["id", "date", "time", "ha", "opp", "type", "fac", "status", "partial", "sb", "sbStats", "trk", "score", "cancelled", "photoAt", "scoreOff", "photos", "cardPhoto", "recap", "cardMine", "cardClaude", "photoFocus", "photoCaptions", "articleLayout"])),
    plays: S.rawPlays.filter((x) => done.has(x.gameId) && x.type !== "period").map((x) => pick(x, ["id", "gameId", "q", "type", "f", "x", "y", "ts", "g"])),
  };
}
let shareTimer = null, lastShared = "", lastPhoto = "", lastEndPhoto = null;
// Son's card gets a copy of every game photo at share/<key>_ph_<photoId>. share/<key>_idx lists what's
// been copied, so each photo is uploaded once (not on every app open) and removed photos are deleted.
let pubIdx = null, photoSyncing = false, photoSyncAgain = false;
async function syncSharePhotos(k, force = false) {
  if (photoSyncing) { photoSyncAgain = true; return; }
  photoSyncing = true;
  try {
    if (force) pubIdx = new Set();
    if (!pubIdx) {
      const d = await fetchDoc("share", k + "_idx");
      if (d === undefined) return; // offline: try again next time
      pubIdx = new Set((d && d.ids) || []);
      if (!d) S.rawGames.forEach((g) => { if (g.photoAt) remove("share", `${k}_g_${g.id}`); }); // older one-photo copies
    }
    const want = new Set(S.rawGames.filter((g) => !g.test && g.status === "done").flatMap(photoIds));
    let changed = force;
    for (const id of want) {
      if (pubIdx.has(id)) continue;
      const ph = await getPhotoDoc(id);
      if (ph) { put("share", `${k}_ph_${id}`, { photo: ph }); pubIdx.add(id); changed = true; }
    }
    for (const id of [...pubIdx]) if (!want.has(id)) { remove("share", `${k}_ph_${id}`); pubIdx.delete(id); changed = true; }
    if (changed) put("share", k + "_idx", { ids: [...pubIdx] });
  } finally {
    photoSyncing = false;
    if (photoSyncAgain) { photoSyncAgain = false; syncSharePhotos(k); }
  }
}
function queueShare() {
  if (VIEW_KEY || !S.settings.shareKey || !S.loaded.profile) return;
  clearTimeout(shareTimer); shareTimer = setTimeout(publishShare, 2500);
}
function publishShare(force = false) {
  const k = S.settings.shareKey; if (!k || VIEW_KEY) return;
  const d = shareData(), js = JSON.stringify(d);
  if (force || js !== lastShared) { lastShared = js; put("share", k, { ...d, updated: Date.now() }); }
  const p = S.profile || {}, ph = JSON.stringify([p.photo || "", p.cutout || ""]);
  if (force || ph !== lastPhoto) { lastPhoto = ph; put("share", k + "_p", { photo: p.photo || "", cutout: p.cutout || "" }); }
  const endPh = (S.profileAnim && S.profileAnim.cutoutEnd) || "";
  if (force || endPh !== lastEndPhoto) { lastEndPhoto = endPh; if (endPh) put("share", k + "_p2", { cutoutEnd: endPh }); else remove("share", k + "_p2"); }
  syncSharePhotos(k, force);
}
function openSonLink() {
  const k = S.settings.shareKey;
  openSheet("Son's card link", "A view-only Player Card for his phone", (s) => {
    if (!k) {
      s.append(el("p", "help", "This makes a private link to his Player Card. He opens it on his iPhone and adds it to his home screen. He can see the card, his stats, game pages and shot charts, but can't change anything or open the rest of the app. It updates on its own when you save or fix a game."));
      s.append(el("p", "help", "Anyone who has the link can open it, so send it only to him. You can turn it off any time."));
      const go = btn("save", "Make the link", () => {
        const key = newShareKey();
        S.settings = { ...S.settings, shareKey: key }; merge("settings", "main", { shareKey: key });
        publishShare(true); openSonLink();
      });
      go.style.marginTop = "auto"; s.append(go);
      return;
    }
    const url = shareUrl(k);
    s.append(el("div", "pc-linkbox", esc(url)));
    const send = btn("save", "Send it to him", async () => {
      try { if (navigator.share) { await navigator.share({ title: "Your Player Card", text: "Your Player Card. Open it in Safari, tap Share, then Add to Home Screen.", url }); return; } } catch (e) { if (e && e.name === "AbortError") return; }
      try { await navigator.clipboard.writeText(url); toast("Link copied", false); } catch { toast("Press and hold the link above to copy it", false); }
    });
    const copy = btn("ghost", "Copy link", async () => { try { await navigator.clipboard.writeText(url); toast("Link copied", false); } catch { toast("Press and hold the link above to copy it", false); } });
    s.append(send, copy);
    s.append(el("div", "secttl", "What he does"));
    s.append(el("ol", "help", "<li>Open the link in <b>Safari</b>.</li><li>Tap the <b>Share</b> button, then <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open his card from the new home screen icon any time.</li>"));
    s.append(el("p", "help", "His card updates on its own a few seconds after you save or fix a game (once your phone has a signal)."));
    const off = armed(btn("ghost danger", "Turn off this link"), "Tap again: the link stops working", () => {
      remove("share", k); remove("share", k + "_p"); remove("share", k + "_p2");
      S.rawGames.forEach((g) => { if (g.photoAt) remove("share", `${k}_g_${g.id}`); });
      (pubIdx ? [...pubIdx] : S.rawGames.flatMap(photoIds)).forEach((id) => remove("share", `${k}_ph_${id}`)); remove("share", k + "_idx"); pubIdx = null;
      S.settings = { ...S.settings, shareKey: null }; merge("settings", "main", { shareKey: null });
      lastShared = ""; lastPhoto = ""; openSonLink(); toast("Link turned off", false);
    });
    off.style.marginTop = "auto"; s.append(off);
  }, { back: () => openMenu(), backLabel: "More" });
}

// Son's phone: load the shared copy and show only the Player Card.
async function startViewer() {
  document.title = "Player Card";
  show("v-loading");
  const msg = (t) => { const v = $("v-loading"); if (v) v.innerHTML = `<p>${esc(t)}</p>`; };
  const load = async () => {
    const [d, ph, ph2] = await Promise.all([fetchDoc("share", VIEW_KEY), fetchDoc("share", VIEW_KEY + "_p"), fetchDoc("share", VIEW_KEY + "_p2")]);
    S.profileAnim = ph2 && ph2.cutoutEnd ? ph2 : null;
    if (d === undefined) return "offline";
    if (!d) return "gone";
    S.profile = { ...(d.profile || {}), ...(ph || {}) };
    S.settings = d.settings || {};
    S.rawGames = d.games || []; S.rawPlays = d.plays || []; applyFilter();
    Object.keys(S.loaded).forEach((k) => (S.loaded[k] = true));
    S.viewUpdated = d.updated || null;
    return "ok";
  };
  const r = await load();
  if (r === "gone") return msg("This card link isn't active anymore. Ask your dad for a new one.");
  if (r === "offline") return msg("Can't load the card. Connect to WiFi or data and open it again.");
  show("v-home"); pcAnimNext = true; openPlayerCard("ov");
  // Refresh when he comes back to the app.
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    const before = JSON.stringify([S.rawGames, S.rawPlays, S.profile]);
    if ((await load()) === "ok" && JSON.stringify([S.rawGames, S.rawPlays, S.profile]) !== before && !$("sheet").hidden) openPlayerCard(null, true);
  });
}

// ---------------------------------------------------------------------------
// Recaps and Player Breakdown (written by Claude, imported into the app).
// Plan: claude/recaps-and-player-breakdown.md. Import format version 3:
// { app: "pg-stat-tracker", version: 3, recaps: [...], breakdown: {...} }. Recaps are saved on
// the game (game.recap, also on the son's card); breakdowns in the "breakdowns" collection (his
// dad's only), newest first, earlier ones kept as History.
// ---------------------------------------------------------------------------
const latestBreakdown = () => S.breakdowns.slice().sort((a, b) => (b.added || 0) - (a.added || 0))[0] || null;

function recapView(s, g, reopen) {
  const r = g.recap;
  if (!r) {
    s.append(el("p", "help rc-none", "No recap yet for this game."));
    if (VIEW_KEY) return;
    s.append(btn("save", "Import from Claude", () => openImport(reopen, "Game")));
    return;
  }
  const art = el("article", "rc-art", `<h2>${esc(r.headline || "")}</h2>${r.subhead ? `<p class="rc-sub">${esc(r.subhead)}</p>` : ""}${(r.paragraphs || []).map((p) => `<p>${esc(p)}</p>`).join("")}<p class="rc-date">Added ${esc(fmtLong(r.added || r.written || todayStr()))}</p>`);
  s.append(art);
  s.append(btn("save", "Share as article", () => openRecapShare(g)));
  if (VIEW_KEY) return;
  const acts = el("div", "mlist");
  acts.append(btn("ghost", "Replace (import a new recap)", () => openImport(reopen, "Game")));
  acts.append(armed(btn("ghost danger", "Delete this recap"), "Tap again to delete the recap", () => { saveGame({ ...latest(g), recap: null }); queueShare(); reopen(); toast("Recap deleted", false); }));
  s.append(acts);
}

// Import screen: from a file Claude sent (saved to Files on the phone).
let importBack = null, importBackLabel = "Home";
function openImport(back, label) {
  if (back) { importBack = back; importBackLabel = label || "Back"; }
  openSheet("Import from Claude", "Recaps and Player Breakdowns", (s) => {
    const f = document.createElement("input"); f.type = "file"; f.accept = ".json,application/json,text/plain"; f.hidden = true; f.id = "imp-file";
    f.onchange = async () => { const file = f.files && f.files[0]; if (!file) return; runImport(await file.text(), out, file.name); f.value = ""; };
    s.append(f, btn("save", "Import from file", () => f.click()));
    const out = el("div", "rc-out"); s.append(out);
  }, { back: () => importBack(), backLabel: importBackLabel });
}

const normOpp = (o) => String(o || "").toLowerCase().replace(/^(vs\.?|@|at)\s+/, "").replace(/\s+(hs|high school)$/, "").replace(/[^a-z0-9]+/g, " ").trim();
// Runs the import and always shows the result: a message at the top (toast) and the details
// scrolled into view, so it can't be missed. Any unexpected error is shown instead of failing silently.
function runImport(text, out, fileName = "") {
  try { runImportInner(text, out, fileName); }
  catch (e) { out.innerHTML = `<p class="rc-err">Import didn't work: ${esc(e && e.message ? e.message : e)}. Send Claude a screenshot of this.</p>`; }
  if (out.querySelector(".rc-err") && !out.querySelector(".rc-done")) toast("Import didn't work. See the message below.", false);
  requestAnimationFrame(() => out.scrollIntoView({ block: "center", behavior: "smooth" }));
}
// Breakdown sections are saved as { h, t } objects: Firestore cannot store lists inside lists.
function runImportInner(text, out, fileName = "") {
  const fileLine = fileName ? `<p class="rc-file">File: ${esc(fileName)}</p>` : "";
  let d;
  try {
    const t = String(text).replace(/```[a-z]*/gi, ""), a = t.indexOf("{"), b = t.lastIndexOf("}"), raw = t.slice(a, b + 1);
    // Curly quotes (from copy/paste on a phone) are turned back into straight ones if the text won't read as is.
    try { d = JSON.parse(raw); } catch { d = JSON.parse(raw.replace(/[\u201c\u201d\u201e\u2033]/g, '"').replace(/[\u2018\u2019]/g, "'")); }
  } catch (e) { out.innerHTML = `<p class="rc-err">That file isn't an import from Claude. Pick the .json file Claude sent.</p>` + fileLine; return; }
  if (!d || d.app !== "pg-stat-tracker") { out.innerHTML = `<p class="rc-err">This file isn't for PG Stats. Ask Claude for a PG Stats import (version 3).</p>` + fileLine; return; }
  const placed = [], missed = [];
  let cardSet = 0, cardKept = 0;
  (Array.isArray(d.recaps) ? d.recaps : []).forEach((r) => {
    if (!r || !r.gameDate || !r.headline) { missed.push("a recap with no date or headline"); return; }
    let cands = S.games.filter((g) => g.date === r.gameDate && !g.test);
    if (cands.length > 1 && r.opponent) cands = cands.filter((g) => normOpp(g.opp) === normOpp(r.opponent));
    const g = cands.length === 1 ? cands[0] : null;
    if (!g) { missed.push(`${r.gameDate}${r.opponent ? " " + r.opponent : ""} (${cands.length ? "more than one game that day" : "no game on that date"})`); return; }
    if (r.opponent && normOpp(g.opp) !== normOpp(r.opponent)) { missed.push(`${r.gameDate} ${r.opponent} (that day's game is ${g.opp})`); return; }
    const recap = { headline: wardName(String(r.headline)), subhead: wardName(String(r.subhead || "")), paragraphs: wardFirst((r.paragraphs || []).map((t) => wardName(String(t)))), written: r.written || todayStr(), added: todayStr() };
    // Optional "cardStats": Claude's 3 picks for the game card (besides PTS). Mark's own pick still wins.
    const cs = Array.isArray(r.cardStats) ? r.cardStats.map(String).filter((k) => CARD_STATS[k] && k !== "pts") : [];
    const uniq = [...new Set(cs)].slice(0, 3);
    if (uniq.length === 3) { cardSet++; if (g.cardMine) cardKept++; }
    saveGame({ ...g, recap, ...(uniq.length === 3 ? { cardClaude: uniq } : {}) }); placed.push(g);
  });
  let bdOK = false;
  const bd = d.breakdown;
  if (bd && Array.isArray(bd.sections) && bd.sections.length) {
    const bid = `b${Date.now()}`, rec = { gamesCovered: bd.gamesCovered || null, throughDate: bd.throughDate || null, sections: ((ts) => bd.sections.map((x, i) => ({ h: String(x[0]), t: ts[i] })))(wardFirst(bd.sections.map((x) => wardName(String(x[1]))))), note: wardName(String(bd.note || "")), written: bd.written || todayStr(), added: Date.now() };
    put("breakdowns", bid, rec); S.breakdowns = [...S.breakdowns.filter((x) => x.id !== bid), { id: bid, ...rec }];
    bdOK = true;
  }
  if (placed.length) queueShare();
  const parts = [];
  if (placed.length) parts.push(`${placed.length} recap${placed.length === 1 ? "" : "s"}`);
  const cardNote = cardSet ? `<p class="help">Claude's game card stats added for ${cardSet} game${cardSet === 1 ? "" : "s"}.${cardKept ? ` ${cardKept === 1 ? "One game keeps" : `${cardKept} games keep`} the stats you picked yourself (use "Go back to Claude's pick" on the game page to switch).` : ""}</p>` : "";
  if (bdOK) parts.push("1 Player Breakdown");
  const added = [...placed.map((g) => `Recap: ${esc(g.opp)} · ${esc(fmtShort(g.date))}`), ...(bdOK ? ["Player Breakdown"] : [])];
  out.innerHTML = (parts.length ? `<div class="rc-done"><b>✓ File imported</b>${fileLine}<ul>${added.map((x) => `<li>${x}</li>`).join("")}</ul></div>` : `<p class="rc-err">Nothing was imported.</p>` + fileLine) + cardNote +
    (missed.length ? `<p class="rc-err">Couldn't place: ${missed.map(esc).join("; ")}. Nothing was changed for ${missed.length === 1 ? "it" : "those"}.</p>` : "");
  if (parts.length) toast(`Imported ${parts.join(" and ")}`, false);
}

// Recaps list on the Player Breakdown page: every game with a recap, earliest game first; tap opens its Recap tab.
function recapList(s) {
  const games = S.games.filter((g) => g.recap && !g.test).sort(byDate);
  s.append(el("div", "secttl", `Recaps (${games.length})`));
  if (!games.length) { s.append(el("p", "help", "No recaps yet.")); return; }
  const l = el("div", "mlist");
  games.forEach((g) => l.append(btn("ghost rc-li", `<b>${esc(fmtShort(g.date))} · ${esc(g.opp)}</b><span>${esc(g.recap.headline || "")}</span>`, () => { gpTab[g.id] = "recap"; openGame(g.id, "breakdown"); })));
  s.append(l);
}
// Player Breakdown page: the newest one, or an earlier one from History.
let bdBack = null, bdBackLabel = "Home";
function openBreakdown(id = null, back, label) {
  if (back) { bdBack = back; bdBackLabel = label || "Back"; }
  const list = S.breakdowns.slice().sort((a, b) => (b.added || 0) - (a.added || 0));
  const cur = id ? list.find((x) => x.id === id) : list[0], p = S.profile || {};
  openSheet("Player Breakdown", cur ? (cur === list[0] ? "Strengths and what to work on" : `Earlier breakdown · ${fmtLong(cur.written || todayStr())}`) : "Strengths and what to work on", (s) => {
    if (!cur) {
      s.append(el("p", "help", "No breakdown yet. Claude writes it from his stats: profile, strengths, tendencies, areas to develop, how defenses will play him, and practice focus. It gets more useful after 4 or 5 games."));
        s.append(btn("ghost", "Export stats for Claude", exportCSV));
      s.append(btn("save", "Import from Claude", () => openImport(() => openBreakdown(), "Player Breakdown")));
      recapList(s);
      return;
    }
    const head = [p.position || "Point Guard", TEAM_NAME, p.grade, cur.gamesCovered ? `Based on ${cur.gamesCovered} game${cur.gamesCovered === 1 ? "" : "s"}` : "", `Updated ${fmtLong(cur.written || todayStr())}`].filter(Boolean).join(" · ");
    // Each section is a tappable bar that opens to its paragraph (closed by default; open ones remembered on this phone).
    s.append(el("p", "bd-headline", esc(head)));
    const wrap = el("div", "bd-cols", (cur.sections || []).map((x) => (Array.isArray(x) ? x : [x.h, x.t]))
      .map(([h, t]) => colCard("bd:" + h, esc(h), "", `<p class="bd-p">${esc(t)}</p>`)).join(""));
    s.append(colAllBar(wrap), wrap);
    wireCols(wrap);
    if (cur.note) s.append(el("p", "bd-note", esc(cur.note)));
    if (cur !== list[0]) s.append(btn("ghost", "Back to the newest breakdown", () => openBreakdown()));
    s.append(btn("ghost", "Share breakdown (text or print)", () => openBreakdownShare(cur)));
    s.append(btn("ghost", "Export stats for Claude", exportCSV));
    s.append(btn("save", "Import new breakdown", () => openImport(() => openBreakdown(), "Player Breakdown")));
    recapList(s);
    const older = list.filter((x) => x !== cur);
    if (older.length) {
      s.append(el("div", "secttl", `History (${list.length - 1})`));
      const h = el("div", "mlist");
      list.slice(1).forEach((x) => { if (x === cur) return; h.append(btn("ghost", `${esc(fmtLong(x.written || todayStr()))}${x.gamesCovered ? ` · ${x.gamesCovered} games` : ""}`, () => openBreakdown(x.id))); });
      s.append(h);
    }
    s.append(armed(btn("ghost danger", "Delete this breakdown"), "Tap again to delete it", () => { remove("breakdowns", cur.id); S.breakdowns = S.breakdowns.filter((x) => x.id !== cur.id); openBreakdown(); toast("Breakdown deleted", false); }));
  }, { back: () => bdBack(), backLabel: bdBackLabel });
}

// ---------------------------------------------------------------------------
// Season Stats (Phase 3) — approved design: "Season Stats Mockup"
// ---------------------------------------------------------------------------
let ssMode = "pg";
const countedGames = () => doneGames().filter((g) => g.type !== "Scrimmage" || S.settings.includeScrim);
// Season Stats body, also used by the Player Card's Stats tab. rerender redraws the host screen.
function seasonStatsInto(s, rerender) {
  const games = countedGames();
  const X = computeSeason(games, statPlays, gameStats), pg = ssMode === "pg";
  const name = (S.profile && S.profile.name) || "Mark Ward Jr.";
  const avg = (c) => (!c || !c.g ? "—" : pg ? (c.t / c.g).toFixed(1) : String(c.t));
  const P = (m, a) => (a ? Math.round((100 * m) / a) : null);
  const pctS = (x) => (x.a ? `${P(x.m, x.a)}%` : "—");
  const row = (label, v, o = {}) => `<div class="ss-row${o.bd ? " bd-tap" : ""}"${o.bd ? ` data-bd="${o.bd}" role="button"` : ""}><div>${label}${o.note ? `<small>${o.note}</small>` : ""}</div><div class="v">${v}${o.em ? `<em>${o.em}</em>` : ""}</div>${o.bar != null ? `<div class="ss-meter${o.gold ? " g" : ""}"><i style="width:${Math.max(0, Math.min(100, o.bar))}%"></i></div>` : ""}</div>`;
  // Each section: tappable header with a one-line summary; the note (e.g. "per game") opens the body.
  // Each section: tappable header with a one-line summary (SUM below); its note (e.g. "per game") shows inside.
  let SUM = {};
  const card = (title, note, body) => colCard("ss:" + title, title, SUM[title] || note || "", (note ? `<p class="ss-note" style="padding-top:0">${note}</p>` : "") + body);
  const mrow = (label, x, o = {}) => row(label, pctS(x), { em: `${x.m} / ${x.a}`, bar: x.a ? P(x.m, x.a) : 0, ...o });
  const split = (lab, a, b) => `<div class="ss-split"><div class="sa">${a}</div><div class="lab">${lab}</div><div class="sb">${b}</div></div>`;
  const unit = pg ? "per game" : "total", gl = (n) => `${n} game${n === 1 ? "" : "s"}`;
  const gameLbl = (g) => `${fmtShort(g.date)} · ${g.opp.replace(/^(vs|@)\s+/, "")}`;

  {
    if (!X.n) { s.append(el("p", "help", "No saved games yet. Stats show up here after the first game is saved.")); return; }
    const seg = el("div", "seg");
    [["pg", "Per game"], ["tot", "Season totals"]].forEach(([m, l]) => { const b = btn("", l, () => { ssMode = m; rerender(); }); b.setAttribute("aria-pressed", m === ssMode); seg.append(b); });
    s.append(seg);
    const hero = el("div", "ss-hero", [["PTS", "PPG", X.C.pts, "pts"], ["AST", "APG", X.C.ast, "ast"], ["REB", "RPG", X.C.reb, "reb"], ["STL", "SPG", X.C.stl, "stl"]]
      .map(([t, p, c, k]) => `<div class="bd-tap" data-bd="${k}" role="button"><b>${avg(c)}</b><span>${pg ? p : t}</span></div>`).join(""));
    wireBd(hero, games, "Season");
    s.append(hero);
    const pc = (x) => (x.a ? Math.round((100 * x.m) / x.a) + "%" : "—");
    SUM = {
      Efficiency: X.eff ? `TS ${X.eff.ts != null ? X.eff.ts.toFixed(1) + "%" : "—"} · Game Score ${X.eff.gs != null ? X.eff.gs.toFixed(1) : "—"}` : "",
      Shooting: `FG ${pc(X.shoot.fg)} · 3PT ${pc(X.shoot.three)} · FT ${pc(X.shoot.ft)}`,
      "Shot types": X.types.filter(([, x]) => x.a).map(([l, x]) => `${l} ${x.m}/${x.a}`).join(" · ") || "No shot types picked yet",
      "Shot diet": X.diet.map((d) => `${d.name === "At the rim" ? "Rim" : d.name === "Mid-range" ? "Mid" : "3PT"} ${d.share != null ? d.share + "%" : "—"}`).join(" · ") + " of shots",
      Playmaking: `${avg(X.play.ast)} ast${pg ? " per game" : ""} · AST/TO ${X.play.ato != null ? X.play.ato.toFixed(1) : "—"}`,
      "Fast break vs half court": `FG ${pc(X.fast.shoot[0])} on the break · ${pc(X.fast.shoot[1])} half court`,
      Turnovers: `${avg(X.tos.all)}${pg ? " per game" : " total"} · ${X.tos.unforced} unforced`,
      Fouls: `${avg(X.fouls.pf)} committed · ${avg(X.fouls.fd)} drawn${pg ? " per game" : ""}`,
      Defense: `${avg(X.def.stl)} stl · ${avg(X.def.reb)} reb${pg ? " per game" : ""}`,
      "Defensive impact": `${avg(X.def.disrupt)} disruptions${pg ? " per game" : ""}`,
      "Career highs": X.highs.map(([, h, k]) => `${h ? h.s[k] : "—"} ${k}`).join(" · "),
      "Game by game": `${gl(X.n)} · tap to see each one`,
    };
    const E = X.eff, H = [];
    if (E) H.push(card("Efficiency", gl(E.n),
      row("True Shooting %", E.ts != null ? E.ts.toFixed(1) + "%" : "—", { note: "Scoring efficiency counting 3s and free throws. Around 50% is solid for high school.", bar: E.ts }) +
      row("Effective FG %", E.efg != null ? E.efg.toFixed(1) + "%" : "—", { note: "Field goal % with extra credit for 3s", bar: E.efg }) +
      row("Game Score", E.gs != null ? E.gs.toFixed(1) : "—", { note: `Per game. 10 = solid game, 15+ = great.${E.gsBest ? ` Best: ${E.gsBest.v.toFixed(1)} ${esc(gameLbl(E.gsBest.g))}` : ""}` }) +
      row("Assist Ratio", E.ar != null ? E.ar.toFixed(1) : "—", { note: "Of plays he finished, % that ended in an assist", bar: E.ar }) +
      row("Turnover %", E.tov != null ? E.tov.toFixed(1) + "%" : "—", { note: "Of plays he finished, % that ended in a turnover. Lower is better.", bar: E.tov }) +
      row("Free Throw Rate", E.ftr != null ? E.ftr.toFixed(2) : "—", { note: "Free throw attempts per shot. Higher = attacking the rim more" })));
    const Sh = X.shoot;
    H.push(card("Shooting", gl(Sh.games),
      mrow("Field goals", Sh.fg, { bd: "fg" }) + mrow("3-pointers", Sh.three, { bd: "three" }) + mrow("Free throws", Sh.ft, { bd: "ft" }) +
      row("And-1s", Sh.and1) + row("Air balls", Sh.air) +
      row("Self-created makes", pctS(Sh.self), { note: `${Sh.self.m} of ${Sh.self.a} made shots were unassisted`, bar: Sh.self.a ? P(Sh.self.m, Sh.self.a) : 0 })));
    H.push(card("Shot types", "makes / attempts", X.types.map(([l, x]) => mrow(l, x, { gold: true })).join("") +
      `<p class="ss-note">Only shots where a type was picked.</p>`));
    H.push(card("Shot diet", "where his shots come from", X.diet.map((d) =>
      row(d.name, d.share != null ? d.share + "%" : "—", { em: d.pps != null ? `${d.pps.toFixed(2)} pts/shot` : "", note: `${d.d} · ${d.m}/${d.a}`, bar: d.share || 0, gold: true })).join("") +
      `<p class="ss-note">Points per shot: 1.00+ is a good shot for him.</p>`));
    const Pl = X.play;
    H.push(card("Playmaking", unit,
      row("Assists", avg(Pl.ast), { bd: "ast" }) +
      row("Assist-to-turnover", Pl.ato != null ? Pl.ato.toFixed(1) : "—", { note: `From the ${gl(Pl.atoGames)} where both were tracked` }) +
      row("Points created by assists", avg(Pl.created), { note: `Teammates scored ${Pl.twos} two${Pl.twos === 1 ? "" : "s"} and ${Pl.threes} three${Pl.threes === 1 ? "" : "s"} off his passes` }) +
      row("Hockey assists", avg(Pl.hockey), { note: "The pass before the assist" }) +
      row("Teammate missed", avg(Pl.tmiss), { note: "Good passes that didn't become assists" }) +
      row("Potential assists", avg(Pl.potential), { note: "Assists + teammate missed" }) +
      row("Assist conversion", pctS(Pl.conv), { note: `${Pl.conv.m} of ${Pl.conv.a} potential assists were scored`, bar: Pl.conv.a ? P(Pl.conv.m, Pl.conv.a) : 0 })));
    const F = X.fast, ms = (x) => `${x.a ? P(x.m, x.a) + "%" : "—"} <small>${x.m}/${x.a}</small>`;
    H.push(card("Fast break vs half court", "",
      `<div class="ss-split head"><div style="text-align:right">Fast break</div><div></div><div>Half court</div></div>` +
      split("Shooting", ms(F.shoot[0]), ms(F.shoot[1])) + split("Assists", F.ast[0], F.ast[1]) +
      split("Turnovers", F.to[0], F.to[1]) + split("Fouls drawn", F.fd[0], F.fd[1])));
    const TO = X.tos;
    H.push(card("Turnovers", unit, row("Turnovers", avg(TO.all), { bd: "to" }) +
      `<div class="ss-duo"><div><b>${TO.forced}</b><span>Forced</span></div><div class="bad"><b>${TO.unforced}</b><span>Unforced</span></div></div>` +
      TO.types.map(([k, n]) => row(esc(k), n, { bar: TO.n ? Math.round((100 * n) / TO.n) : 0 })).join("")));
    const Fo = X.fouls;
    H.push(card("Fouls", unit,
      row("Fouls drawn", avg(Fo.fd), { note: `${Fo.dribble} off the dribble · ${Fo.ball} off the ball`, bd: "fd" }) +
      row("Fouls committed", avg(Fo.pf), { note: Fo.off ? `Includes ${Fo.off} offensive foul${Fo.off === 1 ? "" : "s"}` : "", bd: "pf" }) +
      `<div class="ss-tri"><div class="good"><b>${Fo.smart}</b><span>Smart</span></div><div><b>${Fo.neither}</b><span>Neither</span></div><div class="bad" style="color:var(--miss)"><b style="color:var(--miss)">${Fo.notSmart}</b><span>Not smart</span></div></div>` +
      `<div class="ss-duo"><div><b>${Fo.shooting}</b><span>Shooting fouls</span></div><div><b>${Fo.floor}</b><span>Floor fouls</span></div></div>`));
    const Df = X.def;
    H.push(card("Defense", unit,
      row("Steals", avg(Df.stl), { bd: "stl" }) + row("Deflections", avg(Df.defl), { bd: "defl" }) + row("Charges taken", avg(Df.chg), { bd: "chg" }) +
      row("Rebounds", avg(Df.reb), { note: `${Df.orb} offensive · ${Df.drb} defensive (season)`, bd: "reb" }) +
      `<div class="ss-row"><div>Shots he defended<small>How often he stopped the shot</small></div><div class="v"></div></div>` +
      `<div class="ss-tri">${Df.opp.map(([l, x]) => `<div class="good"><b>${x.a ? P(x.m, x.a) + "%" : "—"}</b><span>${l}</span><small>${x.m} of ${x.a}</small></div>`).join("")}</div>`));
    H.push(card("Defensive impact", unit,
      row("Disruptions", avg(Df.disrupt), { note: "Steals + deflections + charges" }) +
      row("Points allowed on shots he defended", avg(Df.allowed), { note: `${Df.guarded} shot${Df.guarded === 1 ? "" : "s"} defended${Df.guarded ? ` · ${(Df.allowed.t / Df.guarded).toFixed(2)} points per shot` : ""}` })));
    H.push(card("Career highs", "", `<div class="ss-tri">${X.highs.map(([l, h, k]) => `<div><b>${h ? h.s[k] : "—"}</b><span>${l}</span><small>${h ? esc(gameLbl(h.g)) : ""}</small></div>`).join("")}</div>`));
    const pr = (m, a) => (m == null || a == null ? "—" : `${m}-${a}`), d = (v) => (v == null ? "—" : v);
    H.push(card("Game by game", "tap a game to open it",
      `<div class="ss-scroll"><table class="ss-tbl"><thead><tr><th>Game</th><th>GmSc</th><th>PTS</th><th>AST</th><th>REB</th><th>STL</th><th>TO</th><th>FG</th><th>3PT</th><th>FT</th><th>TS%</th></tr></thead><tbody>` +
      games.slice().reverse().map((g) => {
        const b = gameStats(g), gs = X.gs[g.id], tsa = b.fga != null && b.fta != null ? b.fga + 0.44 * b.fta : 0;
        const ts = b.pts != null && tsa ? Math.round((100 * b.pts) / (2 * tsa)) + "%" : "—";
        return `<tr data-g="${esc(g.id)}" class="${g.sb || g.partial ? "part" : ""}"><td>${fmtShort(g.date)}<span class="op">${esc(g.opp)}${g.sb ? " · ⚠ scorebook" : g.partial ? " · ⚠ partial" : ""}</span></td>
          <td class="gs">${gs != null ? gs.toFixed(1) : "—"}</td><td class="b">${d(b.pts)}</td><td>${d(b.ast)}</td><td>${d(b.reb)}</td><td>${d(b.stl)}</td><td>${d(b.to)}</td>
          <td>${pr(b.fgm, b.fga)}</td><td>${pr(b.tpm, b.tpa)}</td><td>${pr(b.ftm, b.fta)}</td><td>${ts}</td></tr>`;
      }).join("") + `</tbody></table></div><p class="ss-note">Swipe sideways for more columns.</p>`));
    const wrap = el("div", "", H.join("")); wrap.style.cssText = "display:flex;flex-direction:column;gap:12px";
    s.append(colAllBar(wrap), wrap);
    wireCols(wrap);
    wireBd(wrap, games, "Season");
    wrap.querySelectorAll("tr[data-g]").forEach((r) => (r.onclick = rerender === openSeasonStats ? () => openGame(r.dataset.g, "season") : leaveCard(() => openGame(r.dataset.g, "card"))));
    s.append(el("p", "ss-ex", `Each average uses only the games where that stat was tracked.${X.nSb ? ` ${X.nSb} game${X.nSb === 1 ? " was" : "s were"} entered from a scorebook, so ${X.nSb === 1 ? "it counts" : "they count"} only toward the stats written down.` : ""}${X.shoot.fouledMiss ? ` Fouled misses aren't counted as attempts.` : ""}`));
  }
}
function openSeasonStats() {
  const n = countedGames().length, name = (S.profile && S.profile.name) || "Mark Ward Jr.";
  openSheet("Season Stats", `${esc(name)} · ${SEASON_LABEL} · ${n} game${n === 1 ? "" : "s"} · scrimmages ${S.settings.includeScrim ? "counted" : "not counted"}`,
    (s) => seasonStatsInto(s, openSeasonStats), { back: home, backLabel: "Home" });
}

// ---------------------------------------------------------------------------
// Scorebook entry
// ---------------------------------------------------------------------------
const SB_FIELDS = [["PTS", "pts"], ["FGM", "fgm"], ["FGA", "fga"], ["3PM", "tpm"], ["3PA", "tpa"], ["FTM", "ftm"], ["FTA", "fta"], ["AST", "ast"], ["TO", "to"], ["REB", "reb"], ["STL", "stl"], ["PF", "pf"]];
function openScorebook(gid, origin = false) {
  const choices = S.games.filter((g) => !g.cancelled && (g.status === "scheduled" || (g.status === "done" && g.sb))).sort(byDate);
  let pick = gid || (choices.find((g) => g.date <= todayStr() && g.status === "scheduled") || choices[0] || {}).id;
  const fromGame = !!gid;
  openSheet("Enter from a scorebook", "For a game you didn't track live", (s) => {
    if (!choices.length) { s.append(el("p", "help", "There are no games available. Add one to the schedule first.")); return; }
    const selEl = document.createElement("select"); selEl.id = "sb-game";
    choices.forEach((g) => { const o = document.createElement("option"); o.value = g.id; o.textContent = `${fmtShort(g.date)} · ${g.opp}`; if (g.id === pick) o.selected = true; selEl.append(o); });
    s.append(fld("Game", selEl, "sb-game"), el("p", "help", "Leave a box empty if you don't know it. Empty means not tracked. 0 means it didn't happen."));
    const grid = el("div", "sb"), ins = {};
    const fill = () => { const g = S.games.find((x) => x.id === pick); const v = (g && g.sbStats) || {}; SB_FIELDS.forEach(([, k]) => (ins[k].value = v[k] ?? "")); };
    SB_FIELDS.forEach(([lab, k]) => { const i = inp("number", "sb-" + k); i.inputMode = "numeric"; i.min = "0"; i.placeholder = "—"; ins[k] = i; grid.append(fld(lab, i, "sb-" + k)); });
    selEl.onchange = () => { pick = selEl.value; fill(); };
    s.append(grid); fill();
    const sv = btn("save", "Save game", () => {
      const val = (k) => (ins[k].value === "" ? null : Math.max(0, Math.round(+ins[k].value)));
      if (SB_FIELDS.every(([, k]) => val(k) == null)) { toast("Enter at least one number to save.", false); return; }
      const g = S.games.find((x) => x.id === pick);
      const sbStats = Object.fromEntries(SB_FIELDS.map(([, k]) => [k, val(k)]));
      saveGame({ ...g, status: "done", sb: true, partial: true, trk: null, sbStats, endedAt: Date.now() });
      if (fromGame) openGame(g.id, origin); else home();
      toast("Saved from scorebook · Partial Stats", false);
    });
    sv.style.marginTop = "auto"; s.append(sv);
  }, fromGame ? { back: () => openGame(gid, origin), backLabel: "Back" } : { back: home, backLabel: "Home" });
}

// ---------------------------------------------------------------------------
// Edit player
// ---------------------------------------------------------------------------
function resizePhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const size = 360, c = document.createElement("canvas"); c.width = c.height = size;
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const sx = (img.naturalWidth - side) / 2, sy = (img.naturalHeight - side) / 2;
      c.getContext("2d").drawImage(img, sx, sy, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url); resolve(c.toDataURL("image/jpeg", 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That photo couldn't be opened.")); };
    img.src = url;
  });
}
// Player Card photo: keeps transparency (PNG) so a cutout stands on the card's background.
function resizeCutout(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      let h = Math.min(560, img.naturalHeight), out = "";
      for (; h >= 240; h -= 80) {
        const w = Math.round((img.naturalWidth / img.naturalHeight) * h), c = document.createElement("canvas"); c.width = w; c.height = h;
        c.getContext("2d").drawImage(img, 0, 0, w, h); out = c.toDataURL("image/png");
        if (out.length < 650000) break; // stay well under the database's size limit
      }
      URL.revokeObjectURL(url); resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That photo couldn't be opened.")); };
    img.src = url;
  });
}
function openPlayer(after) {
  const done = typeof after === "function" ? after : home;
  const p = { name: "", number: "", position: "Point Guard", photo: "", cutout: "", height: "", weight: "", grade: "", ...(S.profile || {}) };
  openSheet("Edit player", "Shown on Home and the Player Card", (s) => {
    const row = el("div", "photo"), av = el("div", "av lg", avatarHTML(p));
    av.onclick = () => { if (p.photo) openPhotoViewer([{ src: p.photo, cap: "Player photo" }]); };
    const file = inp("file", "pl-photo"); file.accept = "image/*"; file.hidden = true;
    const pickB = btn("ghost", p.photo ? "Change photo" : "Add photo", () => file.click());
    const rm = btn("ghost", "Remove", () => { p.photo = ""; av.innerHTML = avatarHTML(p); rm.hidden = true; pickB.textContent = "Add photo"; });
    rm.hidden = !p.photo;
    file.onchange = async () => {
      const f = file.files && file.files[0]; if (!f) return;
      try { p.photo = await resizePhoto(f); av.innerHTML = avatarHTML(p); rm.hidden = false; pickB.textContent = "Change photo"; }
      catch (e) { toast(e.message, false); }
    };
    const btns = el("div", "mlist"); btns.append(pickB, rm);
    row.append(av, btns, file); s.append(row);
    const nm = inp("text", "pl-name", p.name), no = inp("text", "pl-num", p.number), po = inp("text", "pl-pos", p.position);
    no.inputMode = "numeric"; no.placeholder = "Not set yet";
    s.append(fld("Name", nm, "pl-name"));
    const r2 = el("div", "row2"); r2.append(fld("Jersey number", no, "pl-num"), fld("Position", po, "pl-pos")); s.append(r2);
    const ht = inp("text", "pl-ht", p.height), wt = inp("text", "pl-wt", p.weight), gr = document.createElement("select");
    ht.placeholder = `e.g. 5' 10"`; wt.inputMode = "numeric"; wt.placeholder = "lbs"; gr.id = "pl-gr";
    ["", "Freshman", "Sophomore", "Junior", "Senior"].forEach((v) => { const o = document.createElement("option"); o.value = v; o.textContent = v || "Not set"; o.selected = v === (p.grade || ""); gr.append(o); });
    const r3 = el("div", "row2"); r3.append(fld("Height", ht, "pl-ht"), fld("Weight", wt, "pl-wt")); s.append(r3, fld("Grade", gr, "pl-gr"));
    // Cutout photo for the Player Card.
    s.append(el("div", "secttl", "Player Card photo (cutout)"));
    const cutRow = el("div", "photo"), cutPrev = el("div", "pc-cutprev", p.cutout ? `<img src="${esc(p.cutout)}" alt="">` : "No cutout yet");
    cutPrev.onclick = () => { if (p.cutout) openPhotoViewer([{ src: p.cutout, cap: "Player Card cutout" }]); };
    const cf = inp("file", "pl-cut"); cf.accept = "image/png,image/*"; cf.hidden = true;
    const cutB = btn("ghost", p.cutout ? "Change cutout" : "Add cutout", () => cf.click());
    const cutRm = btn("ghost", "Remove", () => { p.cutout = ""; cutPrev.innerHTML = "No cutout yet"; cutRm.hidden = true; cutB.textContent = "Add cutout"; });
    cutRm.hidden = !p.cutout;
    cf.onchange = async () => {
      const f = cf.files && cf.files[0]; if (!f) return;
      try { p.cutout = await resizeCutout(f); cutPrev.innerHTML = `<img src="${esc(p.cutout)}" alt="">`; cutRm.hidden = false; cutB.textContent = "Change cutout"; }
      catch (e) { toast(e.message, false); }
    };
    const cb2 = el("div", "mlist"); cb2.append(cutB, cutRm); cutRow.append(cutPrev, cb2, cf); s.append(cutRow);
    s.append(el("p", "help", "To make one on iPhone: open a photo of him in Photos, press and hold on him until he lifts off the background, tap Share, then Save Image. Add that image here. Without a cutout, the card uses his round photo or jersey number."));
    // Ending photo for the opening animation (stored separately to keep the profile under the size limit).
    let endPh = (S.profileAnim && S.profileAnim.cutoutEnd) || "", endChanged = false;
    s.append(el("div", "secttl", "Opening animation · ending photo"));
    const endRow = el("div", "photo"), endPrev = el("div", "pc-cutprev", endPh ? `<img src="${esc(endPh)}" alt="">` : "None");
    endPrev.onclick = () => { if (endPh) openPhotoViewer([{ src: endPh, cap: "Ending photo" }]); };
    const ef = inp("file", "pl-end"); ef.accept = "image/png,image/*"; ef.hidden = true;
    const endB = btn("ghost", endPh ? "Change ending photo" : "Add ending photo", () => ef.click());
    const endRm = btn("ghost", "Remove", () => { endPh = ""; endChanged = true; endPrev.innerHTML = "None"; endRm.hidden = true; endB.textContent = "Add ending photo"; });
    endRm.hidden = !endPh;
    ef.onchange = async () => {
      const f = ef.files && ef.files[0]; if (!f) return;
      try { endPh = await resizeCutout(f); endChanged = true; endPrev.innerHTML = `<img src="${esc(endPh)}" alt="">`; endRm.hidden = false; endB.textContent = "Change ending photo"; }
      catch (e) { toast(e.message, false); }
    };
    const eb2 = el("div", "mlist"); eb2.append(endB, endRm); endRow.append(endPrev, eb2, ef); s.append(endRow);
    s.append(el("p", "help", "When the Player Card opens, a gold light sweeps across his cutout. With an ending photo, he changes to it as the light passes (for example, smiling to serious), and the ending photo stays on the card. Use a cutout made from the same photo so they line up."));
    const sv = btn("save", "Save", () => {
      const out = { name: nm.value.trim() || "Player", number: no.value.trim(), position: po.value.trim(), photo: p.photo || "",
        cutout: p.cutout || "", height: ht.value.trim(), weight: wt.value.trim().replace(/\s*lbs?$/i, ""), grade: gr.value };
      S.profile = out; merge("profile", "main", out);
      if (endChanged) { if (endPh) { S.profileAnim = { cutoutEnd: endPh }; put("profile", "anim", S.profileAnim); } else { S.profileAnim = null; remove("profile", "anim"); } queueShare(); }
      done(); toast("Player saved", false);
    });
    sv.style.marginTop = "auto"; s.append(sv);
  }, { back: done, backLabel: done === home ? "Home" : "Player Card" });
}
$("h-player").onclick = () => openPlayer();

// ---------------------------------------------------------------------------
// ⋯ menu, export, coming-soon tiles
// ---------------------------------------------------------------------------
function openMenu() {
  openSheet("More", null, (s) => {
    const m = el("div", "mlist");
    m.append(btn("ghost", "Enter a game from a scorebook", () => openScorebook()));
    m.append(btn("ghost", "Export stats for Claude", exportCSV));
    m.append(btn("ghost", "Import from Claude (recaps, Player Breakdown)", () => openImport(openMenu, "More")));
    const inc = !!S.settings.includeScrim;
    m.append(btn("ghost", `Include scrimmages in averages: ${inc ? "On" : "Off"}`, () => {
      S.settings = { ...S.settings, includeScrim: !inc }; merge("settings", "main", { includeScrim: !inc }); openMenu();
    }));
    m.append(btn("ghost", "Edit player", () => openPlayer()));
    m.append(btn("ghost", S.settings.shareKey ? "Son's card link (on)" : "Son's card link", openSonLink));
    m.append(btn("ghost", `Storage and archive · ${spaceUse().pct}% used`, () => openStorage(openMenu, "More")));
    m.append(armed(btn("ghost danger", "Sign out"), "Tap again to sign out", async () => { closeSheet(false); S.unsubs.forEach((u) => u()); S.unsubs = []; await signOut(auth); }));
    s.append(m);
    s.append(el("p", "help", `Signed in as ${esc(S.user ? S.user.email : "")}`));
  }, { back: home, backLabel: "Home" });
}
$("h-menu").onclick = openMenu;

// ---------------------------------------------------------------------------
// Storage and archive: the app's own count of how much database space it uses (Firebase's
// free plan has about 1 GB), a warning on Home at 75%, a zip archive of every photo + the
// stats, and Free up space (removes archived photos except each game's card photo).
// ---------------------------------------------------------------------------
const SPACE_LIMIT = 1024 ** 3, SPACE_WARN = 75, PHOTO_GUESS = 300000;
const realGames = () => S.rawGames.filter((g) => !g.test);
function spaceUse() {
  let photos = 0, unknown = 0, count = 0;
  realGames().forEach((g) => photoIds(g).forEach((id) => {
    count++;
    const n = (g.photoSize && g.photoSize[id]) || (photoDocCache[id] && photoDocCache[id].length);
    if (n) photos += n; else { photos += PHOTO_GUESS; unknown++; }
  }));
  const docs = realGames().length + S.rawPlays.length + 3;
  const stats = JSON.stringify(realGames()).length + JSON.stringify(S.rawPlays).length + JSON.stringify(S.profile || {}).length + JSON.stringify(S.profileAnim || {}).length + docs * 300;
  const son = S.settings.shareKey ? photos + stats : 0; // his card keeps its own copy
  const total = photos + stats + son;
  return { photos, stats, son, total, count, unknown, pct: Math.max(0, Math.round((total / SPACE_LIMIT) * 100)) };
}
const mb = (n) => (n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(2) + " GB" : n >= 1024 ** 2 ? (n / 1024 ** 2).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");
function renderSpaceWarn() {
  const box = $("h-space"); if (!box) return;
  const u = VIEW_KEY ? null : spaceUse();
  box.hidden = !u || u.pct < SPACE_WARN; box.innerHTML = "";
  if (box.hidden) return;
  box.append(el("b", "", `Database space is ${u.pct}% full`), el("span", "", "Download an archive, then free up space ›"));
  box.onclick = () => openStorage(home, "Home");
}

// Fill in sizes for photos added before sizes were saved (one game doc write per game).
async function measurePhotos() {
  let changed = false;
  for (const g of realGames()) {
    const miss = photoIds(g).filter((id) => !(g.photoSize && g.photoSize[id]));
    if (!miss.length) continue;
    const photoSize = { ...(g.photoSize || {}) };
    for (const id of miss) { const ph = await getPhotoDoc(id); if (ph) photoSize[id] = ph.length; }
    saveGame({ ...g, photoSize }); changed = true;
  }
  return changed;
}

let storageBack = null, storageBackLabel = "More";
function openStorage(back, label) {
  if (back) { storageBack = back; storageBackLabel = label || "More"; }
  const u = spaceUse(), arc = S.settings.archive || null;
  const arcSet = new Set((arc && arc.ids) || []);
  const extra = []; // archived photos that aren't a card photo
  realGames().forEach((g) => { const card = cardPhotoId(g); photoIds(g).forEach((id) => { if (arcSet.has(id) && id !== card) extra.push({ g, id }); }); });
  const extraBytes = extra.reduce((t, { g, id }) => t + ((g.photoSize && g.photoSize[id]) || PHOTO_GUESS), 0) * (S.settings.shareKey ? 2 : 1);
  openSheet("Storage and archive", "Firebase free plan: about 1 GB", (s) => {
    const meter = el("div", "st-meter" + (u.pct >= SPACE_WARN ? " warn" : ""), `<div class="st-big">${mb(u.total)} <small>of about 1 GB · ${u.pct}%</small></div>
      <div class="st-bar"><i style="width:${Math.min(100, Math.max(1, (u.total / SPACE_LIMIT) * 100)).toFixed(1)}%"></i></div>`);
    s.append(meter);
    s.append(el("div", "st-rows", `<div><span>Game photos (${u.count})</span><b>${mb(u.photos)}</b></div>
      ${S.settings.shareKey ? `<div><span>Son's card copy</span><b>${mb(u.son)}</b></div>` : ""}
      <div><span>Stats and player info</span><b>${mb(u.stats)}</b></div>`));
    if (u.unknown) {
      s.append(el("p", "help st-note", `Checking the size of ${u.unknown} photo${u.unknown === 1 ? "" : "s"}…`));
      measurePhotos().then((ch) => { if (ch && $("sin").querySelector(".st-note")) openStorage(); });
    }
    s.append(el("p", "help", `This is the app's own count. A banner shows on Home if it passes ${SPACE_WARN}%. Firebase's exact numbers are in the Firebase console under Usage.`));

    s.append(el("div", "secttl", "Archive"));
    s.append(el("p", "help", "Downloads one zip file with every game photo (a folder for each game), his player photos, and all stats. Save it to Files, iCloud Drive or your computer."));
    if (arc) s.append(el("p", "help", `Last archive: ${esc(fmtLong(arc.date))} · ${arc.ids.length} photo${arc.ids.length === 1 ? "" : "s"}`));
    const dl = btn("save", "Download archive", () => downloadArchive(dl)); s.append(dl);

    s.append(el("div", "secttl", "Free up space"));
    if (!extra.length) {
      s.append(el("p", "help", arc ? "Nothing to free up. Every archived photo left is a game's card photo." : "Download an archive first. Then this removes the archived photos from the app, except each game's card photo."));
      return;
    }
    s.append(el("p", "help", `Removes ${extra.length} archived photo${extra.length === 1 ? "" : "s"} from the app (about ${mb(extraBytes)}), including your son's copy. Each game keeps its card photo, and all stats stay. The removed photos are in your archive file.`));
    s.append(armed(btn("ghost danger", `Free up ${mb(extraBytes)}`), `Tap again: remove ${extra.length} photo${extra.length === 1 ? "" : "s"}`, () => {
      const byGame = {};
      extra.forEach(({ g, id }) => { (byGame[g.id] = byGame[g.id] || { g, ids: [] }).ids.push(id); remove("gamePhotos", id); delete photoDocCache[id]; });
      Object.values(byGame).forEach(({ g, ids }) => {
        const keep = photoIds(g).filter((x) => !ids.includes(x)), photoSize = {};
        keep.forEach((x) => { if (g.photoSize && g.photoSize[x]) photoSize[x] = g.photoSize[x]; });
        saveGame({ ...g, photos: keep, photoSize });
      });
      queueShare(); renderSpaceWarn(); openStorage(); toast(`${extra.length} photo${extra.length === 1 ? "" : "s"} removed`, false);
    }));
  }, { back: () => storageBack(), backLabel: storageBackLabel });
}

// Minimal zip writer (no compression; photos don't shrink anyway).
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function makeZip(files) { // files: [{ name, data: Uint8Array }]
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  const d = new Date(), dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dosD = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  files.forEach(({ name, data }) => {
    const nm = enc.encode(name), crc = crc32(data), h = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, dosT, 2], [12, dosD, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, nm.length, 2], [28, 0, 2]]
      .forEach(([o, v, n]) => (n === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true)));
    const c = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, dosT, 2], [14, dosD, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, nm.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, off, 4]]
      .forEach(([o, v, n]) => (n === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true)));
    parts.push(new Uint8Array(h.buffer), nm, data); central.push(new Uint8Array(c.buffer), nm);
    off += 30 + nm.length + data.length;
  });
  const cdSize = central.reduce((t, x) => t + x.length, 0), e = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, cdSize, 4], [16, off, 4], [20, 0, 2]]
    .forEach(([o, v, n]) => (n === 4 ? e.setUint32(o, v, true) : e.setUint16(o, v, true)));
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: "application/zip" });
}
const dataUrlBytes = (u) => { const b = atob(u.slice(u.indexOf(",") + 1)), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; };
const safeName = (t) => String(t).replace(/@/g, "at").replace(/[^A-Za-z0-9 .\-]+/g, "").replace(/\s+/g, " ").trim() || "Game";

async function downloadArchive(b) {
  const label = b.textContent; b.disabled = true;
  try {
    const top = `PG Stats Archive ${todayStr()}`, files = [], ids = [];
    files.push({ name: `${top}/Stats/pg-stats-${todayStr()}.csv`, data: new TextEncoder().encode(buildCSV()) });
    const p = S.profile || {};
    if (p.photo) files.push({ name: `${top}/Player/photo.jpg`, data: dataUrlBytes(p.photo) });
    if (p.cutout) files.push({ name: `${top}/Player/cutout.png`, data: dataUrlBytes(p.cutout) });
    const games = realGames().filter((g) => photoIds(g).length).sort((a, c) => a.date.localeCompare(c.date));
    const total = games.reduce((t, g) => t + photoIds(g).length, 0); let n = 0, missing = 0;
    for (const g of games) {
      const card = cardPhotoId(g), folder = `${top}/Photos/${g.date} ${safeName(g.opp)}`;
      let i = 0;
      for (const id of photoIds(g)) {
        b.textContent = `Getting photos ${++n} of ${total}…`;
        const ph = await getPhotoDoc(id);
        if (!ph) { missing++; continue; }
        i++; files.push({ name: `${folder}/photo-${i}${id === card ? "-card" : ""}.jpg`, data: dataUrlBytes(ph) }); ids.push(id);
      }
    }
    b.textContent = "Making the zip…";
    const zip = makeZip(files), name = `pg-stats-archive-${todayStr()}.zip`, file = new File([zip], name, { type: "application/zip" });
    let shared = false;
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); shared = true; }
    } catch (e) { if (e && e.name === "AbortError") { b.disabled = false; b.textContent = label; return; } }
    if (!shared) {
      const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = name;
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 8000);
    }
    const archive = { date: todayStr(), ids };
    S.settings = { ...S.settings, archive }; merge("settings", "main", { archive });
    toast(missing ? `Archive made. ${missing} photo${missing === 1 ? "" : "s"} couldn't be loaded (no signal?) and weren't included.` : `Archive made: ${ids.length} photo${ids.length === 1 ? "" : "s"} + stats (${mb(zip.size)})`, false);
    openStorage();
  } catch (e) {
    b.disabled = false; b.textContent = label; toast("Couldn't make the archive. Try again on WiFi.", false);
  }
}

const PLAY_NAMES = { shot: "Shot", ft: "Free throw", ast: "Assist", to: "Turnover", fd: "Foul drawn", fc: "Foul committed", opp: "Opponent shot", ...SIMPLE };
const AREA = { lay: "Rim", mid: "Mid-range", three: "Three" };
const yes = (v) => (v ? "Yes" : "");
// One row per play with every detail in its own column, so the file can be analyzed
// (scouting report) or opened in a spreadsheet. Scorebook games export as one totals row.
function buildCSV() {
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["Date", "Opponent", "Home/Away", "Game type", "Status", "Not tracked", "Period", "Play #", "Play type", "Description",
    "Points", "Result", "Zone", "Area", "Shot value", "Shot type", "Fast break", "Assisted", "Fouled on shot", "Court X", "Court Y",
    "Assist outcome", "Hockey assist", "Bounce pass", "Turnover type", "Forced", "Foul drawn how", "Smart foul", "Shooting foul",
    "Opp shot area", "Stopped", "Final score"];
  const rows = [head];
  S.games.slice().sort(byDate).forEach((g) => {
    if (g.status !== "done" && g.status !== "live") return;
    const status = g.status === "live" ? "In progress" : g.partial ? "Partial" : "Complete";
    const notTracked = g.trk ? CATS.filter((c) => g.trk[c[0]] === false).map((c) => c[1]).join("; ") : "";
    const base = [g.date, g.opp, g.ha === "H" ? "Home" : "Away", g.type, status];
    const fin = scoreText(g);
    if (g.sb) {
      const v = g.sbStats || {};
      const r = [...base, "Everything except scorebook totals", "", "", "Scorebook totals",
        SB_FIELDS.map(([l, k]) => `${l} ${v[k] ?? "not tracked"}`).join("; "), v.pts ?? ""];
      while (r.length < head.length - 1) r.push("");
      r.push(fin); rows.push(r); return;
    }
    gameOrder(g.id).forEach((p, i) => {
      const f = p.f || {}, z = p.type === "shot" ? ZM[f.zone] : null;
      const result = p.type === "shot" ? (f.res === "make" ? "Made" : f.res === "air" ? "Air ball" : "Missed")
        : p.type === "ft" ? (f.made ? "Made" : "Missed")
        : p.type === "ast" ? (f.res ? `Scored ${f.res}` : "Teammate missed")
        : p.type === "opp" ? (f.stop ? "Stopped" : "Scored on") : "";
      rows.push([...base, notTracked, p.q, i + 1, PLAY_NAMES[p.type] || p.type, playText(p), ptsOf(p), result,
        z ? z.name : "", z ? AREA[z.c] : "", z ? z.p : "", z && f.st != null ? shotTypes(z)[f.st] : "",
        yes(f.fb), p.type === "shot" ? yes(f.as) : "", p.type === "shot" ? yes(f.fo) : "",
        p.x ?? "", p.y ?? "",
        p.type === "ast" ? result : "", p.type === "ast" ? yes(f.hk) : "", p.type === "ast" ? yes(f.bp) : "",
        p.type === "to" ? f.kind : "", p.type === "to" ? yes(f.forced) : "",
        p.type === "fd" ? (f.how === "dribble" ? "Off the dribble" : "Off the ball") : "",
        p.type === "fc" ? (f.smart === true ? "Yes" : f.smart === false ? "No" : "Neither") : "", p.type === "fc" ? yes(f.sh) : "",
        p.type === "opp" ? f.cat : "", p.type === "opp" ? yes(f.stop) : "", fin]);
    });
  });
  return rows.map((r) => r.map(q).join(",")).join("\r\n");
}
async function exportCSV() {
  const csv = buildCSV(), name = `pg-stats-${todayStr()}.csv`;
  const file = new File([csv], name, { type: "text/csv" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: "PG Stats export" }); return; }
  } catch (e) { if (e && e.name === "AbortError") return; }
  const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

document.querySelectorAll("[data-soon]").forEach((t) => (t.onclick = () => toast(`${t.dataset.soon} comes in Phase ${t.dataset.phase}`, false)));

// ---------------------------------------------------------------------------
// Keep the screen awake during a game
// ---------------------------------------------------------------------------
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && "wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null));
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && view === "v-live") keepAwake(true); });

// ---------------------------------------------------------------------------
// Offline app files
// ---------------------------------------------------------------------------
if ("serviceWorker" in navigator) {
  // Updates: check for a new version whenever the app comes back to the screen (switching away
  // and back doesn't reload it), and reload into the new version as soon as it's safe:
  // not during a live game and not while a screen or form is open.
  const reg = navigator.serviceWorker.register("./sw.js").catch(() => null);
  const hadSW = !!navigator.serviceWorker.controller;
  let updateReady = false;
  const safeToReload = () => document.visibilityState === "visible" && $("v-live").hidden && $("sheet").hidden;
  const reloadIfReady = () => { if (updateReady && safeToReload()) location.reload(); };
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadSW) { updateReady = true; reloadIfReady(); } });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    reg.then((r) => r && r.update()).catch(() => {});
    reloadIfReady();
  });
  // A finished update also applies the next time Home shows.
  setInterval(reloadIfReady, 5000);
}
