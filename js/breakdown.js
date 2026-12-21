// Stat breakdowns: what makes up one main stat (Turnovers -> Bad Pass, 8 Seconds...).
// Pure math, no screen code. Used by the slide-up panel in app.js for one game or the season.
// Blank is not zero: a breakdown only uses games where that stat's category was tracked,
// and scorebook games (no play-by-play) only count toward the total.
import { ZM, shotTypes } from "./data.js";

const T = (g, k) => !g.trk || g.trk[k] !== false;
const isAtt = (p) => !(p.f.fo && p.f.res !== "make"); // fouled misses aren't attempts
const pct = (m, a) => (a ? Math.round((100 * m) / a) : null);
const qNum = (q) => { const m = /^OT(\d+)$/.exec(q || ""); return m ? 4 + +m[1] : +String(q || "Q1").slice(1) || 1; };

// key -> [title, tracked categories needed, box score field for the total]
export const BD_KEYS = {
  pts: ["Points", ["shoot", "ft"], "pts"],
  fg: ["Field goals", ["shoot"], "fgm"],
  three: ["3-pointers", ["shoot"], "tpm"],
  ft: ["Free throws", ["ft"], "ftm"],
  ast: ["Assists", ["ast"], "ast"],
  to: ["Turnovers", ["to"], "to"],
  reb: ["Rebounds", ["reb"], "reb"],
  stl: ["Steals", ["def"], "stl"],
  defl: ["Deflections", ["def"], "defl"],
  chg: ["Charges taken", ["def"], null],
  pf: ["Fouls committed", ["foul"], "pf"],
  fd: ["Fouls drawn", ["fd"], null],
};

// games: the games in scope. playsOf(gid): that game's stat plays. boxOf(g): its box score.
export function breakdown(key, games, playsOf, boxOf) {
  const [title, cats, boxKey] = BD_KEYS[key];
  const ok = (g) => cats.every((c) => T(g, c)) || (key === "pf" && T(g, "to"));
  const live = games.filter((g) => !g.sb && ok(g));
  const sbGames = games.filter((g) => g.sb && boxKey && boxOf(g)[boxKey] != null);
  const all = live.flatMap((g) => playsOf(g.id).map((p) => ({ ...p, f: p.f || {} })));
  const of = (...types) => all.filter((p) => types.includes(p.type));
  const ma = (list) => ({ m: list.filter((p) => p.f.res === "make").length, a: list.length });
  const mrow = (label, x, note) => ({ label, value: x.a ? `${x.m}/${x.a}` : "0/0", em: x.a ? pct(x.m, x.a) + "%" : "", bar: x.a ? pct(x.m, x.a) : 0, note });
  const nrow = (label, n, of_, note) => ({ label, value: n, bar: of_ ? Math.round((100 * n) / of_) : null, note });
  const sections = [];
  let total, totalNote = "";

  // Quarter split from a list of plays (made = which ones count as makes, for shooting stats).
  const quarters = (plays, madeFn, valueFn = () => 1) => {
    const top = Math.max(4, ...plays.map((p) => qNum(p.q)));
    const cols = [1, 2, 3, 4].map((n) => "Q" + n).concat(top > 4 ? ["OT"] : []);
    const idx = (p) => Math.min(qNum(p.q), 5) - 1;
    const v = cols.map(() => ({ n: 0, m: 0, a: 0 }));
    plays.forEach((p) => { const c = v[idx(p)]; c.n += valueFn(p); c.a++; if (madeFn && madeFn(p)) c.m++; });
    return { cols, vals: v.map((c) => (madeFn ? (c.a ? `${c.m}/${c.a}` : "—") : c.n)), pcts: madeFn ? v.map((c) => (c.a ? pct(c.m, c.a) + "%" : "")) : null };
  };

  const shots = of("shot"), att = shots.filter(isAtt);
  const area = (list_, c) => list_.filter((p) => ZM[p.f.zone].c === c);
  const typeOf = (p) => (p.f.st == null ? null : shotTypes(ZM[p.f.zone])[p.f.st]);

  switch (key) {
    case "pts": {
      const makes = shots.filter((p) => p.f.res === "make"), fts = of("ft").filter((p) => p.f.made);
      const val = (p) => (p.type === "ft" ? 1 : ZM[p.f.zone].p);
      const twos = makes.filter((p) => ZM[p.f.zone].p === 2), threes = makes.filter((p) => ZM[p.f.zone].p === 3);
      total = makes.reduce((n, p) => n + val(p), 0) + fts.length;
      sections.push({ title: "By shot", rows: [
        nrow("2-pointers", twos.length * 2, total, `${twos.length} made`),
        nrow("3-pointers", threes.length * 3, total, `${threes.length} made`),
        nrow("Free throws", fts.length, total, `${fts.length} made`)] });
      const ap = (c) => area(makes, c).reduce((n, p) => n + val(p), 0);
      sections.push({ title: "Where", rows: [nrow("At the rim", ap("lay"), total), nrow("Mid-range", ap("mid"), total), nrow("Three", ap("three"), total), nrow("Free throw line", fts.length, total)] });
      const fb = makes.filter((p) => p.f.fb), as = makes.filter((p) => p.f.as);
      const sum = (l) => l.reduce((n, p) => n + val(p), 0), fgPts = sum(makes);
      sections.push({ title: "How", rows: [
        nrow("Fast break", sum(fb), fgPts, "Field goal points only"),
        nrow("Half court", fgPts - sum(fb), fgPts, "Field goal points only"),
        nrow("Off a teammate's pass", sum(as), fgPts, "Made shots tagged Assisted"),
        nrow("Self-created", fgPts - sum(as), fgPts),
        nrow("And-1s", makes.filter((p) => p.f.fo).length, 0, "Made the shot and was fouled")] });
      return finish(quarters([...makes, ...fts], null, val));
    }
    case "fg": case "three": {
      const A = key === "three" ? area(att, "three") : att, S_ = key === "three" ? area(shots, "three") : shots;
      const x = ma(A); total = `${x.m}/${x.a}`; totalNote = x.a ? `${pct(x.m, x.a)}%` : "";
      if (key === "fg") sections.push({ title: "Where", rows: [mrow("At the rim", ma(area(A, "lay")), "Lanes and paint"), mrow("Mid-range", ma(area(A, "mid"))), mrow("Three", ma(area(A, "three")))] });
      else sections.push({ title: "By spot", rows: ["LC", "LW", "TC", "RW", "RC"].map((z) => mrow(ZM[z].name.replace(/ 3$/, ""), ma(A.filter((p) => p.f.zone === z)))) });
      const types = (key === "fg" ? ["Layup", "Floater", "Catch & Shoot", "Off Dribble"] : ["Catch & Shoot", "Off Dribble"])
        .map((t) => [t, ma(A.filter((p) => typeOf(p) === t))]).filter(([, y]) => y.a);
      if (types.length) sections.push({ title: "Shot type", rows: types.map(([t, y]) => mrow(t, y)), note: "Only shots where a type was picked." });
      sections.push({ title: "Situation", rows: [mrow("Fast break", ma(A.filter((p) => p.f.fb))), mrow("Half court", ma(A.filter((p) => !p.f.fb)))] });
      const mk = A.filter((p) => p.f.res === "make");
      const fouledMiss = S_.length - A.length;
      sections.push({ title: "More", rows: [
        nrow("Assisted makes", mk.filter((p) => p.f.as).length, mk.length),
        nrow("Self-created makes", mk.filter((p) => !p.f.as).length, mk.length),
        nrow("And-1s", mk.filter((p) => p.f.fo).length, 0),
        nrow("Air balls", A.filter((p) => p.f.res === "air").length, 0),
        ...(fouledMiss ? [nrow("Missed while fouled", fouledMiss, 0, "Not counted as attempts (free throws instead)")] : [])] });
      return finish(quarters(A, (p) => p.f.res === "make"));
    }
    case "ft": {
      const fts = of("ft"), x = { m: fts.filter((p) => p.f.made).length, a: fts.length };
      total = `${x.m}/${x.a}`; totalNote = x.a ? `${pct(x.m, x.a)}%` : "";
      // Free throws are saved in a group with the shot or foul that caused them.
      const grp = (p) => (p.g ? all.filter((y) => y.g === p.g && y.gameId === p.gameId && y.type !== "ft") : []);
      const kind = (p) => { const o = grp(p)[0]; return !o ? "o" : o.type === "fd" ? "b" : o.type === "shot" && o.f.res === "make" ? "a" : o.type === "shot" ? "s" : "o"; };
      const mx = (k) => { const l = fts.filter((p) => kind(p) === k); return { m: l.filter((p) => p.f.made).length, a: l.length }; };
      sections.push({ title: "Why he went to the line", rows: [
        mrow("And-1s", mx("a"), "Made the shot and was fouled"), mrow("Shooting fouls", mx("s"), "Fouled on a missed shot"),
        mrow("Bonus (floor fouls)", mx("b"), "Foul drawn with free throws"), mrow("FT buttons", mx("o"), "Entered with FT ✓ / FT ✕")].filter((r) => r.value !== "0/0") });
      return finish(quarters(fts, (p) => p.f.made));
    }
    case "ast": {
      const a = of("ast"), real = a.filter((p) => !p.f.hk && p.f.res > 0);
      total = real.length;
      sections.push({ title: "What his passes led to", rows: [
        nrow("Scored 2", real.filter((p) => p.f.res === 2).length, total), nrow("Scored 3", real.filter((p) => p.f.res === 3).length, total)] });
      sections.push({ title: "The pass", rows: [
        nrow("Bounce pass", real.filter((p) => p.f.bp).length, total), nrow("Fast break", real.filter((p) => p.f.fb).length, total),
        nrow("Half court", real.filter((p) => !p.f.fb).length, total)] });
      const tm = a.filter((p) => !p.f.hk && !p.f.res).length;
      sections.push({ title: "Not counted as assists", rows: [
        nrow("Teammate missed", tm, 0, "Good pass, shot didn't go in"), nrow("Hockey assists", a.filter((p) => p.f.hk).length, 0, "The pass before the assist")] });
      return finish(quarters(real));
    }
    case "to": {
      const t = of("to"); total = t.length;
      const by = {}; t.forEach((p) => (by[p.f.kind || "Other"] = (by[p.f.kind || "Other"] || 0) + 1));
      sections.push({ title: "By type", rows: Object.entries(by).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([k, n]) => nrow(k, n, total)) });
      sections.push({ title: "Forced or not", rows: [nrow("Forced", t.filter((p) => p.f.forced).length, total, "Caused by defensive pressure"), nrow("Unforced", t.filter((p) => !p.f.forced).length, total)] });
      sections.push({ title: "Situation", rows: [nrow("Fast break", t.filter((p) => p.f.fb).length, total), nrow("Half court", t.filter((p) => !p.f.fb).length, total)] });
      return finish(quarters(t));
    }
    case "reb": {
      const o = of("oreb"), d = of("dreb"); total = o.length + d.length;
      sections.push({ title: "By type", rows: [nrow("Offensive", o.length, total), nrow("Defensive", d.length, total)] });
      return finish(quarters([...o, ...d]));
    }
    case "stl": case "defl": case "chg": {
      const l = of(key === "defl" ? "dfl" : key); total = l.length;
      return finish(quarters(l), "The app doesn't record details for this stat, so it's split by quarter only.");
    }
    case "pf": {
      const fc = live.filter((g) => T(g, "foul")).flatMap((g) => playsOf(g.id)).filter((p) => p.type === "fc").map((p) => ({ ...p, f: p.f || {} }));
      const off = live.filter((g) => T(g, "to")).flatMap((g) => playsOf(g.id)).filter((p) => p.type === "to" && p.f && p.f.kind === "Offensive Foul");
      total = fc.length + off.length;
      sections.push({ title: "By type", rows: [nrow("Floor fouls", fc.filter((p) => !p.f.sh).length, total), nrow("Shooting fouls", fc.filter((p) => p.f.sh).length, total), nrow("Offensive fouls", off.length, total, "Also counted as turnovers")] });
      if (fc.length) sections.push({ title: "Smart or not", rows: [nrow("Smart", fc.filter((p) => p.f.smart === true).length, fc.length), nrow("Not smart", fc.filter((p) => p.f.smart === false).length, fc.length), nrow("Neither", fc.filter((p) => p.f.smart == null).length, fc.length, "Just a foul")], note: "Offensive fouls aren't rated." });
      return finish(quarters([...fc, ...off]));
    }
    case "fd": {
      const l = of("fd"); total = l.length;
      const withFT = l.filter((p) => p.g && all.some((y) => y.type === "ft" && y.g === p.g && y.gameId === p.gameId)).length;
      sections.push({ title: "How", rows: [nrow("Off the dribble", l.filter((p) => p.f.how === "dribble").length, total), nrow("Off the ball", l.filter((p) => p.f.how === "ball").length, total)] });
      sections.push({ title: "Situation", rows: [nrow("Fast break", l.filter((p) => p.f.fb).length, total), nrow("Half court", l.filter((p) => !p.f.fb).length, total), nrow("Sent him to the line", withFT, 0, "Bonus free throws")] });
      return finish(quarters(l), "Shooting fouls on his shots show under Free throws.");
    }
  }

  function finish(q, extra) {
    // The number he tapped includes scorebook games; their details aren't known.
    let sbNote = "";
    if (sbGames.length && boxKey) {
      const sbT = sbGames.reduce((n, g) => n + boxOf(g)[boxKey], 0);
      if (sbT) sbNote = `${sbGames.length} scorebook game${sbGames.length === 1 ? "" : "s"} (${sbT} more) ${sbGames.length === 1 ? "has" : "have"} no details, so ${sbGames.length === 1 ? "it's" : "they're"} not in this breakdown.`;
    }
    return { key, title, total, totalNote, sections, quarters: q, games: live.length, notes: [extra, sbNote].filter(Boolean) };
  }
}
