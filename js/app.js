// PG Stat Tracker — screens and behavior.
import {
  auth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
  setErrorHandler, newId, put, merge, remove, putMany, watch, removeMany, serverCheck, protectStorage,
} from "./firebase.js";
import {
  ZONES, ZM, W, H, BX, BY, R3, classify, shotTypes, TURNOVERS, SIMPLE, CATS, SEED_SCHEDULE,
  SCHEDULE_VERSION, SCHEDULE_FROM, SCHEDULE_2,
  ptsOf, pfOf, playText, statsFromPlays, boxCells, seasonSnapshot,
  fmtLong, fmtShort, timeLabel, to24, to12, todayStr,
} from "./data.js";
import { computeSeason } from "./season.js";

// This season's team level (shown on Home and Season Stats).
const SEASON_LABEL = "2026–27 JV";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const S = {
  user: null, profile: null, settings: {}, games: [], plays: [], rawGames: [], rawPlays: [],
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

onAuthStateChanged(auth, (user) => {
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
    if (!S.profile && !fromCache) {
      S.profile = { name: "Mark Ward Jr.", number: "", position: "Point Guard", photo: "" };
      merge("profile", "main", S.profile);
    }
    afterData();
  }));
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

function afterData() {
  if (!S.loaded.games || !S.loaded.plays) return;
  applyScheduleUpdate();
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
  $("h-sub").textContent = [p.position || "Point Guard", "David Brearley", SEASON_LABEL].join(" · ");
  syncBadge();
  renderTestBox();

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
  $("h-sched").textContent = `Full schedule (${S.games.length}) →`;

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
  const s = $("sin"); s.innerHTML = "";
  s.append(btn("backb", "← " + esc(backLabel || (back ? "Back" : "Back to game")), () => (back ? back() : closeSheet(true))));
  s.append(el("div", "sh", `<h3>${esc(title)}</h3>${sub ? `<p>${esc(sub)}</p>` : ""}`));
  build(s);
  $("sheet").hidden = false; $("sheet").scrollTop = 0; $("toast").hidden = true;
}
function closeSheet(cancelled) {
  $("sheet").hidden = true; sel = null; draw();
  if (cancelled) toast("Cancelled · nothing logged", false);
}
const home = () => { closeSheet(false); show("v-home"); };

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
  const r = el("div", "row2"); r.append(fld("David Brearley", us, "sc-us"), fld(g.opp.replace(/^(vs|@)\s+/, ""), them, "sc-them"));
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

function boxEl(stats) {
  const w = el("div", "box");
  boxCells(stats).forEach(([k, v]) => w.append(el("div", "", `<b class="${v == null ? "blank" : ""}">${v == null ? "—" : v}</b><span>${k}</span>`)));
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
  openSheet("Schedule", `${list.length} entries · tap a game to open it`, (s) => {
    const l = el("div", "");
    list.forEach((g) => {
      const tag = g.cancelled ? "Cancelled" : g.status === "live" ? "Live" : g.type;
      const r = btn("srow" + (g.date < today ? " past" : "") + (g.cancelled ? " cx" : ""), "", () => (g.status === "done" ? openGame(g.id, true) : gameForm(g)));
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
        gamePlays(g.id).forEach(delPlay);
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
  const list = doneGames();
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
if ($("h-zones")) $("h-zones").onclick = () => openShotZones();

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

function openGame(gid, fromSched = false) {
  const g = S.games.find((x) => x.id === gid); if (!g) { openGames(); return; }
  openSheet(g.opp, fmtLong(g.date) + (hasScore(g) ? " · " + scoreText(g) : ""), (s) => {
    s.append(el("div", "statusline", `<span class="pill ${g.partial ? "part" : "ok"}">${g.partial ? "⚠ Partial Stats" : "Complete"}</span>${g.sb ? " Entered from a scorebook" : ""}`));
    s.append(boxEl(gameStats(g)));
    if (g.trk) {
      const nt = CATS.filter((c) => g.trk[c[0]] === false).map((c) => c[1]);
      if (nt.length) s.append(el("p", "help", "Not tracked: " + nt.join(", ") + ". These are left out of his averages."));
    }
    if (g.sb) {
      s.append(el("p", "help", "No play-by-play for scorebook games. Blank boxes weren't tracked."));
      s.append(btn("ghost", "Edit scorebook numbers", () => openScorebook(g.id)));
    } else {
      shotChart(s, g);
      s.append(el("div", "secttl", "Plays · tap any play to fix it or change its quarter"));
      playList(s, g.id, () => openGame(gid, fromSched));
    }
    s.append(btn("ghost", hasScore(g) ? "Edit final score" : "Enter final score", () => openScore(g.id, fromSched)));
    if (fromSched === true) s.append(btn("ghost", "Edit game details (date, time, opponent)", () => gameForm(g)));
    const del = armed(btn("ghost danger", "Delete this game's stats"), "Tap again to delete all stats for this game", () => {
      gamePlays(g.id).forEach(delPlay);
      saveGame({ ...g, status: "scheduled", trk: null, partial: false, sb: false, sbStats: null, score: null });
      (fromSched === "home" ? home : fromSched === "season" ? openSeasonStats : fromSched ? openSchedule : openGames)(); toast("Stats deleted. The game is back on the schedule.", false);
    });
    del.style.marginTop = "auto"; s.append(del);
  }, fromSched === "home" ? { back: home, backLabel: "Home" } : fromSched === "season" ? { back: () => openSeasonStats(), backLabel: "Season Stats" }
    : fromSched ? { back: openSchedule, backLabel: "Schedule" } : { back: openGames, backLabel: "All games" });
}

// ---------------------------------------------------------------------------
// Shot Zones (Phase 3) — approved design: "Shot Zones Mockup"
// ---------------------------------------------------------------------------
// sel: ids of the checked games (null = every game, "Season"). open: Games dropdown showing.
const SZ = { sel: null, open: false, view: "heat", pick: null };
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
  }, { back: home, backLabel: "Home" });
  if (top) $("sheet").scrollTop = top;
}

// ---------------------------------------------------------------------------
// Season Stats (Phase 3) — approved design: "Season Stats Mockup"
// ---------------------------------------------------------------------------
let ssMode = "pg";
const countedGames = () => doneGames().filter((g) => g.type !== "Scrimmage" || S.settings.includeScrim);
function openSeasonStats() {
  const games = countedGames();
  const X = computeSeason(games, statPlays, gameStats), pg = ssMode === "pg";
  const name = (S.profile && S.profile.name) || "Mark Ward Jr.";
  const avg = (c) => (!c || !c.g ? "—" : pg ? (c.t / c.g).toFixed(1) : String(c.t));
  const P = (m, a) => (a ? Math.round((100 * m) / a) : null);
  const pctS = (x) => (x.a ? `${P(x.m, x.a)}%` : "—");
  const row = (label, v, o = {}) => `<div class="ss-row"><div>${label}${o.note ? `<small>${o.note}</small>` : ""}</div><div class="v">${v}${o.em ? `<em>${o.em}</em>` : ""}</div>${o.bar != null ? `<div class="ss-meter${o.gold ? " g" : ""}"><i style="width:${Math.max(0, Math.min(100, o.bar))}%"></i></div>` : ""}</div>`;
  const card = (title, note, body) => `<section class="ss-card"><h2>${title}${note ? `<small>${note}</small>` : ""}</h2>${body}</section>`;
  const mrow = (label, x, o = {}) => row(label, pctS(x), { em: `${x.m} / ${x.a}`, bar: x.a ? P(x.m, x.a) : 0, ...o });
  const split = (lab, a, b) => `<div class="ss-split"><div class="a">${a}</div><div class="lab">${lab}</div><div class="b">${b}</div></div>`;
  const unit = pg ? "per game" : "total", gl = (n) => `${n} game${n === 1 ? "" : "s"}`;
  const gameLbl = (g) => `${fmtShort(g.date)} · ${g.opp.replace(/^(vs|@)\s+/, "")}`;

  openSheet("Season Stats", `${esc(name)} · ${SEASON_LABEL} · ${gl(X.n)} · scrimmages ${S.settings.includeScrim ? "counted" : "not counted"}`, (s) => {
    if (!X.n) { s.append(el("p", "help", "No saved games yet. Stats show up here after the first game is saved.")); return; }
    const seg = el("div", "seg");
    [["pg", "Per game"], ["tot", "Season totals"]].forEach(([m, l]) => { const b = btn("", l, () => { ssMode = m; openSeasonStats(); }); b.setAttribute("aria-pressed", m === ssMode); seg.append(b); });
    s.append(seg);
    s.append(el("div", "ss-hero", [["PTS", "PPG", X.C.pts], ["AST", "APG", X.C.ast], ["REB", "RPG", X.C.reb], ["STL", "SPG", X.C.stl]]
      .map(([t, p, c]) => `<div><b>${avg(c)}</b><span>${pg ? p : t}</span></div>`).join("")));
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
      mrow("Field goals", Sh.fg) + mrow("3-pointers", Sh.three) + mrow("Free throws", Sh.ft) +
      row("And-1s", Sh.and1) + row("Air balls", Sh.air) +
      row("Self-created makes", pctS(Sh.self), { note: `${Sh.self.m} of ${Sh.self.a} made shots were unassisted`, bar: Sh.self.a ? P(Sh.self.m, Sh.self.a) : 0 })));
    H.push(card("Shot types", "makes / attempts", X.types.map(([l, x]) => mrow(l, x, { gold: true })).join("") +
      `<p class="ss-note">Only shots where a type was picked.</p>`));
    H.push(card("Shot diet", "where his shots come from", X.diet.map((d) =>
      row(d.name, d.share != null ? d.share + "%" : "—", { em: d.pps != null ? `${d.pps.toFixed(2)} pts/shot` : "", note: `${d.d} · ${d.m}/${d.a}`, bar: d.share || 0, gold: true })).join("") +
      `<p class="ss-note">Points per shot: 1.00+ is a good shot for him.</p>`));
    const Pl = X.play;
    H.push(card("Playmaking", unit,
      row("Assists", avg(Pl.ast)) +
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
    H.push(card("Turnovers", unit, row("Turnovers", avg(TO.all)) +
      `<div class="ss-duo"><div><b>${TO.forced}</b><span>Forced</span></div><div class="bad"><b>${TO.unforced}</b><span>Unforced</span></div></div>` +
      TO.types.map(([k, n]) => row(esc(k), n, { bar: TO.n ? Math.round((100 * n) / TO.n) : 0 })).join("")));
    const Fo = X.fouls;
    H.push(card("Fouls", unit,
      row("Fouls drawn", avg(Fo.fd), { note: `${Fo.dribble} off the dribble · ${Fo.ball} off the ball` }) +
      row("Fouls committed", avg(Fo.pf), { note: Fo.off ? `Includes ${Fo.off} offensive foul${Fo.off === 1 ? "" : "s"}` : "" }) +
      `<div class="ss-tri"><div class="good"><b>${Fo.smart}</b><span>Smart</span></div><div><b>${Fo.neither}</b><span>Neither</span></div><div class="bad" style="color:var(--miss)"><b style="color:var(--miss)">${Fo.notSmart}</b><span>Not smart</span></div></div>` +
      `<div class="ss-duo"><div><b>${Fo.shooting}</b><span>Shooting fouls</span></div><div><b>${Fo.floor}</b><span>Floor fouls</span></div></div>`));
    const Df = X.def;
    H.push(card("Defense", unit,
      row("Steals", avg(Df.stl)) + row("Deflections", avg(Df.defl)) + row("Charges taken", avg(Df.chg)) +
      row("Rebounds", avg(Df.reb), { note: `${Df.orb} offensive · ${Df.drb} defensive (season)` }) +
      `<div class="ss-row"><div>Shots he defended<small>How often he stopped the shot</small></div><div class="v"></div></div>` +
      `<div class="ss-tri">${Df.opp.map(([l, x]) => `<div class="good"><b>${x.a ? P(x.m, x.a) + "%" : "—"}</b><span>${l}</span><small>${x.m} of ${x.a}</small></div>`).join("")}</div>`));
    H.push(card("Defensive impact", unit,
      row("Disruptions", avg(Df.disrupt), { note: "Steals + deflections + charges" }) +
      row("Points allowed on shots he defended", avg(Df.allowed), { note: `${Df.guarded} shot${Df.guarded === 1 ? "" : "s"} defended${Df.guarded ? ` · ${(Df.allowed.t / Df.guarded).toFixed(2)} points per shot` : ""}` })));
    H.push(card("Career highs", "", `<div class="ss-tri">${X.highs.map(([l, h, k]) => `<div><b>${h ? h.s[k] : "—"}</b><span>${l}</span><small>${h ? esc(gameLbl(h.g)) : ""}</small></div>`).join("")}</div>`));
    const pr = (m, a) => (m == null || a == null ? "—" : `${m}-${a}`), d = (v) => (v == null ? "—" : v);
    H.push(card("Game by game", "newest first · tap a game",
      `<div class="ss-scroll"><table class="ss-tbl"><thead><tr><th>Game</th><th>GmSc</th><th>PTS</th><th>AST</th><th>REB</th><th>STL</th><th>TO</th><th>FG</th><th>3PT</th><th>FT</th><th>TS%</th></tr></thead><tbody>` +
      games.map((g) => {
        const b = gameStats(g), gs = X.gs[g.id], tsa = b.fga != null && b.fta != null ? b.fga + 0.44 * b.fta : 0;
        const ts = b.pts != null && tsa ? Math.round((100 * b.pts) / (2 * tsa)) + "%" : "—";
        return `<tr data-g="${esc(g.id)}" class="${g.sb || g.partial ? "part" : ""}"><td>${fmtShort(g.date)}<span class="op">${esc(g.opp)}${g.sb ? " · ⚠ scorebook" : g.partial ? " · ⚠ partial" : ""}</span></td>
          <td class="gs">${gs != null ? gs.toFixed(1) : "—"}</td><td class="b">${d(b.pts)}</td><td>${d(b.ast)}</td><td>${d(b.reb)}</td><td>${d(b.stl)}</td><td>${d(b.to)}</td>
          <td>${pr(b.fgm, b.fga)}</td><td>${pr(b.tpm, b.tpa)}</td><td>${pr(b.ftm, b.fta)}</td><td>${ts}</td></tr>`;
      }).join("") + `</tbody></table></div><p class="ss-note">Swipe sideways for more columns.</p>`));
    const wrap = el("div", "", H.join("")); wrap.style.cssText = "display:flex;flex-direction:column;gap:12px";
    s.append(wrap);
    wrap.querySelectorAll("tr[data-g]").forEach((r) => (r.onclick = () => openGame(r.dataset.g, "season")));
    s.append(el("p", "ss-ex", `Each average uses only the games where that stat was tracked.${X.nSb ? ` ${X.nSb} game${X.nSb === 1 ? " was" : "s were"} entered from a scorebook, so ${X.nSb === 1 ? "it counts" : "they count"} only toward the stats written down.` : ""}${X.shoot.fouledMiss ? ` Fouled misses aren't counted as attempts.` : ""}`));
  }, { back: home, backLabel: "Home" });
}

// ---------------------------------------------------------------------------
// Scorebook entry
// ---------------------------------------------------------------------------
const SB_FIELDS = [["PTS", "pts"], ["FGM", "fgm"], ["FGA", "fga"], ["3PM", "tpm"], ["3PA", "tpa"], ["FTM", "ftm"], ["FTA", "fta"], ["AST", "ast"], ["TO", "to"], ["REB", "reb"], ["STL", "stl"], ["PF", "pf"]];
function openScorebook(gid) {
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
      if (fromGame) openGame(g.id); else home();
      toast("Saved from scorebook · Partial Stats", false);
    });
    sv.style.marginTop = "auto"; s.append(sv);
  }, fromGame ? { back: () => openGame(gid), backLabel: "Back" } : { back: home, backLabel: "Home" });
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
function openPlayer() {
  const p = { name: "", number: "", position: "Point Guard", photo: "", ...(S.profile || {}) };
  openSheet("Edit player", "Shown on the home screen", (s) => {
    const row = el("div", "photo"), av = el("div", "av lg", avatarHTML(p));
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
    const sv = btn("save", "Save", () => {
      const out = { name: nm.value.trim() || "Player", number: no.value.trim(), position: po.value.trim(), photo: p.photo || "" };
      S.profile = out; merge("profile", "main", out); home(); toast("Player saved", false);
    });
    sv.style.marginTop = "auto"; s.append(sv);
  }, { back: home, backLabel: "Home" });
}
$("h-player").onclick = openPlayer;

// ---------------------------------------------------------------------------
// ⋯ menu, export, coming-soon tiles
// ---------------------------------------------------------------------------
function openMenu() {
  openSheet("More", null, (s) => {
    const m = el("div", "mlist");
    m.append(btn("ghost", "Enter a game from a scorebook", () => openScorebook()));
    m.append(btn("ghost", "Export all stats (for scouting report)", exportCSV));
    const inc = !!S.settings.includeScrim;
    m.append(btn("ghost", `Include scrimmages in averages: ${inc ? "On" : "Off"}`, () => {
      S.settings = { ...S.settings, includeScrim: !inc }; merge("settings", "main", { includeScrim: !inc }); openMenu();
    }));
    m.append(btn("ghost", "Edit player", openPlayer));
    m.append(armed(btn("ghost danger", "Sign out"), "Tap again to sign out", async () => { closeSheet(false); S.unsubs.forEach((u) => u()); S.unsubs = []; await signOut(auth); }));
    s.append(m);
    s.append(el("p", "help", `Signed in as ${esc(S.user ? S.user.email : "")}`));
  }, { back: home, backLabel: "Home" });
}
$("h-menu").onclick = openMenu;

const PLAY_NAMES = { shot: "Shot", ft: "Free throw", ast: "Assist", to: "Turnover", fd: "Foul drawn", fc: "Foul committed", opp: "Opponent shot", ...SIMPLE };
const AREA = { lay: "Rim", mid: "Mid-range", three: "Three" };
const yes = (v) => (v ? "Yes" : "");
// One row per play with every detail in its own column, so the file can be analyzed
// (scouting report) or opened in a spreadsheet. Scorebook games export as one totals row.
async function exportCSV() {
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
  const csv = rows.map((r) => r.map(q).join(",")).join("\r\n");
  const name = `pg-stats-${todayStr()}.csv`;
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
if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
