// Season Stats math (Phase 3). Pure functions: give it the counted games, a way to get
// each game's plays, and each game's box score; it returns every number the Season
// Stats screen shows. Blank is not zero: each stat only uses games where it was tracked.
import { ZM } from "./data.js";

const T = (g, k) => !g.trk || g.trk[k] !== false; // was category k tracked in game g?
const isAtt = (p) => !(p.f.fo && p.f.res !== "make"); // fouled misses aren't attempts
const pct = (m, a) => (a ? Math.round((100 * m) / a) : null);

// Hollinger Game Score (blocks aren't tracked, so 0). Complete live games only.
export function gameScore(s, orb, drb) {
  return s.pts + 0.4 * s.fgm - 0.7 * s.fga - 0.4 * (s.fta - s.ftm) + 0.7 * orb + 0.3 * drb + s.stl + 0.7 * s.ast - 0.4 * s.pf - s.to;
}

export function computeSeason(games, playsOf, boxOf) {
  const live = games.filter((g) => !g.sb);
  // Counting stats from every game's box score (scorebook games included where tracked).
  const box = games.map((g) => ({ g, s: boxOf(g) }));
  const tot = (k) => {
    const have = box.filter((b) => b.s[k] != null);
    return { t: have.reduce((n, b) => n + b.s[k], 0), g: have.length };
  };
  const C = {};
  ["pts", "ast", "reb", "stl", "to", "pf", "defl", "fgm", "fga", "tpm", "tpa", "ftm", "fta"].forEach((k) => (C[k] = tot(k)));

  // Play-level stats: from live games, per category, only where that category was tracked.
  const P = (cat, type) => live.filter((g) => T(g, cat)).flatMap((g) => playsOf(g.id).filter((p) => p.type === type));
  const gamesWith = (cat) => live.filter((g) => T(g, cat)).length;
  const cnt = (cat, list) => ({ t: list.length, g: gamesWith(cat) });

  const shots = P("shoot", "shot"), att = shots.filter(isAtt), makes = shots.filter((p) => p.f.res === "make");
  const area = (c) => att.filter((p) => ZM[p.f.zone].c === c);
  const ma = (list) => ({ m: list.filter((p) => p.f.res === "make").length, a: list.length });
  const st = (c, i) => ma(att.filter((p) => (ZM[p.f.zone].c === "lay") === (c === "lay") && p.f.st === i));

  const asts = P("ast", "ast"), realA = asts.filter((p) => !p.f.hk);
  const scored = realA.filter((p) => p.f.res > 0), missed = realA.filter((p) => !p.f.res);
  const tos = P("to", "to"), fds = P("fd", "fd"), fcs = P("foul", "fc"), opps = P("def", "opp");
  const orb = P("reb", "oreb"), drb = P("reb", "dreb"), chg = P("def", "chg");

  // Advanced (live games with both shooting and free throws tracked).
  const adv = live.filter((g) => T(g, "shoot") && T(g, "ft")).map((g) => boxOf(g));
  const A = ["pts", "fgm", "fga", "tpm", "fta", "ast", "to"].reduce((o, k) => ((o[k] = adv.reduce((n, s) => n + (s[k] ?? 0), 0)), o), {});
  const poss = A.fga + 0.44 * A.fta + A.ast + A.to;

  // Game Score per complete live game.
  const gs = live.filter((g) => !g.partial).map((g) => {
    const s = boxOf(g), pl = playsOf(g.id);
    return { g, v: gameScore(s, pl.filter((p) => p.type === "oreb").length, pl.filter((p) => p.type === "dreb").length) };
  });
  const gsBest = gs.reduce((b, x) => (!b || x.v > b.v ? x : b), null);

  // Career highs (box score stats, any game where tracked).
  const high = (k) => box.filter((b) => b.s[k] != null).reduce((b, x) => (!b || x.s[k] > b.s[k] ? x : b), null);

  // Fast break vs half court.
  const fb = (list, on) => list.filter((p) => !!p.f.fb === on);

  // Opponent shots he guarded.
  const oppBy = (cat) => { const l = opps.filter((p) => p.f.cat === cat); return { m: l.filter((p) => p.f.stop).length, a: l.length }; };
  const allowed = opps.filter((p) => !p.f.stop).reduce((n, p) => n + (p.f.cat === "Three" ? 3 : 2), 0);

  // AST/TO from games where both were tracked.
  const both = box.filter((b) => b.s.ast != null && b.s.to != null);
  const bA = both.reduce((n, b) => n + b.s.ast, 0), bT = both.reduce((n, b) => n + b.s.to, 0);

  const toTypes = {};
  tos.forEach((p) => (toTypes[p.f.kind] = (toTypes[p.f.kind] || 0) + 1));

  return {
    n: games.length, nLive: live.length, nSb: games.length - live.length, C,
    eff: adv.length ? {
      n: adv.length,
      ts: A.fga + A.fta ? (100 * A.pts) / (2 * (A.fga + 0.44 * A.fta)) : null,
      efg: A.fga ? (100 * (A.fgm + 0.5 * A.tpm)) / A.fga : null,
      ftr: A.fga ? A.fta / A.fga : null,
      ar: poss ? (A.ast * 100) / poss : null,
      tov: poss ? (A.to * 100) / poss : null,
      gs: gs.length ? gs.reduce((n, x) => n + x.v, 0) / gs.length : null, gsBest, nGs: gs.length,
    } : null,
    shoot: {
      fg: ma(att), three: ma(att.filter((p) => ZM[p.f.zone].p === 3)), ft: { m: C.ftm.t, a: C.fta.t },
      and1: makes.filter((p) => p.f.fo).length, air: shots.filter((p) => p.f.res === "air").length,
      self: { m: makes.filter((p) => !p.f.as).length, a: makes.length }, games: gamesWith("shoot"),
      fouledMiss: shots.length - att.length,
    },
    types: [["Layup", st("lay", 1)], ["Floater", st("lay", 0)], ["Catch & Shoot", st("out", 0)], ["Off Dribble", st("out", 1)]],
    diet: [["At the rim", "lay", "Lanes and paint"], ["Mid-range", "mid", "Inside the arc"], ["Three", "three", "Behind the arc"]].map(([name, c, d]) => {
      const x = ma(area(c));
      return { name, d, ...x, share: pct(x.a, att.length), pps: x.a ? (x.m * (c === "three" ? 3 : 2)) / x.a : null };
    }),
    play: {
      ast: C.ast, ato: both.length ? (bT ? bA / bT : null) : null, atoGames: both.length,
      created: { t: scored.reduce((n, p) => n + p.f.res, 0), g: gamesWith("ast") },
      twos: scored.filter((p) => p.f.res === 2).length, threes: scored.filter((p) => p.f.res === 3).length,
      hockey: cnt("ast", asts.filter((p) => p.f.hk)), tmiss: cnt("ast", missed),
      potential: cnt("ast", [...scored, ...missed]), conv: { m: scored.length, a: scored.length + missed.length },
    },
    fast: {
      shoot: [ma(fb(att, true)), ma(fb(att, false))],
      ast: [fb(scored, true).length, fb(scored, false).length],
      to: [fb(tos, true).length, fb(tos, false).length],
      fd: [fb(fds, true).length, fb(fds, false).length],
    },
    tos: { all: C.to, forced: tos.filter((p) => p.f.forced).length, unforced: tos.filter((p) => !p.f.forced).length,
      types: Object.entries(toTypes).sort((a, b) => b[1] - a[1]), n: tos.length },
    fouls: {
      fd: cnt("fd", fds), dribble: fds.filter((p) => p.f.how === "dribble").length, ball: fds.filter((p) => p.f.how === "ball").length,
      pf: C.pf, off: P("to", "to").filter((p) => p.f.kind === "Offensive Foul").length,
      smart: fcs.filter((p) => p.f.smart === true).length, notSmart: fcs.filter((p) => p.f.smart === false).length,
      neither: fcs.filter((p) => p.f.smart == null).length,
      shooting: fcs.filter((p) => p.f.sh).length, floor: fcs.filter((p) => !p.f.sh).length,
    },
    def: {
      stl: C.stl, defl: C.defl, chg: cnt("def", chg), reb: C.reb, orb: orb.length, drb: drb.length,
      opp: [["Layups", oppBy("Layup")], ["Mid range", oppBy("Mid")], ["Threes", oppBy("Three")]],
      disrupt: { t: C.stl.t + C.defl.t + chg.length, g: gamesWith("def") },
      allowed: { t: allowed, g: gamesWith("def") }, guarded: opps.length,
    },
    highs: [["Points", high("pts"), "pts"], ["Assists", high("ast"), "ast"], ["Steals", high("stl"), "stl"]],
    gs: Object.fromEntries(gs.map((x) => [x.g.id, x.v])),
  };
}
