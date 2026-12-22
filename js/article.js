// Recap as a news article (Dec 21, 2026; Mark picked look "A · Sports page").
// Pure canvas drawing, no app state: the app passes in everything to draw.
// Two outputs: one tall article image, or three square Instagram slides.
//
// a = {
//   headline, subhead, paragraphs[],
//   dateLine: "SAT, DEC 19 · @ RAHWAY", score: "L 34–63" or "",
//   season: "2026–27 JV", team: "DAVID BREARLEY BEARS", teamShort: "BREARLEY BEARS",
//   player: "MARK WARD JR.", number: "5", position: "POINT GUARD",
//   stats: [[label, value], x4]  (first one gold),
//   photos: [Image, ...]  (0–3; the first is the main photo)
// }

const NAVY = "#0b2a5b", GOLD = "#f2b705", INK = "#14213d", MUTED = "#4a5a78", LIGHT = "#a9bbdb", RULE = "#d5dbe6";
const D = '"Barlow Condensed","Arial Narrow",Arial,sans-serif', B = '"Source Sans 3",Arial,sans-serif';

function wrap(x, text, width) {
  const out = [];
  String(text || "").split(/\n/).forEach((para) => {
    let line = "";
    para.split(/\s+/).filter(Boolean).forEach((w) => {
      const t = line ? line + " " + w : w;
      if (line && x.measureText(t).width > width) { out.push(line); line = w; } else line = t;
    });
    out.push(line);
  });
  return out;
}
// Draw img to fill the box (cropped from the center).
function cover(x, img, bx, by, bw, bh, r = 0) {
  const s = Math.max(bw / img.width, bh / img.height), w = img.width * s, h = img.height * s;
  x.save(); rr(x, bx, by, bw, bh, r); x.clip();
  x.drawImage(img, bx + (bw - w) / 2, by + (bh - h) / 2, w, h);
  x.restore();
}
function rr(x, X, Y, w, h, r) {
  x.beginPath();
  if (!r) { x.rect(X, Y, w, h); return; }
  x.moveTo(X + r, Y); x.arcTo(X + w, Y, X + w, Y + h, r); x.arcTo(X + w, Y + h, X, Y + h, r); x.arcTo(X, Y + h, X, Y, r); x.arcTo(X, Y, X + w, Y, r); x.closePath();
}
function canvas(w, h) { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
function statStrip(x, a, X, Y, W, H, onNavy) {
  x.fillStyle = NAVY; rr(x, X, Y, W, H, onNavy ? 0 : 20); x.fill();
  const col = W / 4;
  a.stats.slice(0, 4).forEach(([l, v], i) => {
    const cx = X + col * (i + 0.5);
    x.textAlign = "center"; x.textBaseline = "alphabetic";
    x.fillStyle = i === 0 ? GOLD : "#ffffff"; x.font = `800 ${Math.round(H * 0.5)}px ${D}`; x.fillText(String(v), cx, Y + H * 0.6);
    let f = Math.round(H * 0.16); x.font = `700 ${f}px ${B}`;
    while (x.measureText(l).width > col - 10 && f > 12) { f--; x.font = `700 ${f}px ${B}`; }
    x.fillStyle = LIGHT; x.fillText(l, cx, Y + H * 0.84);
  });
}
function goldBar(x, a, Y, W, H, left) {
  x.fillStyle = GOLD; x.fillRect(0, Y, W, H);
  x.fillStyle = NAVY; x.textBaseline = "middle";
  // Shrink both sides together until they fit side by side with a gap.
  let f = Math.round(H * 0.5); x.font = `800 ${f}px ${D}`;
  while (x.measureText(left).width + x.measureText(a.teamShort).width > W - 112 - 40 && f > 16) { f--; x.font = `800 ${f}px ${D}`; }
  x.textAlign = "left"; x.fillText(left, 56, Y + H / 2);
  x.textAlign = "right"; x.fillText(a.teamShort, W - 56, Y + H / 2);
}

// ---- One tall article image ----------------------------------------------
export function drawArticle(a) {
  const W = 1200, P = 56, CW = W - 2 * P, GUT = 44, COL = (CW - GUT) / 2;
  const m = canvas(10, 10).getContext("2d");
  // Measure the text first so the image is exactly as tall as it needs to be.
  m.font = `800 100px ${D}`; const hl = wrap(m, a.headline, CW);
  m.font = `italic 400 34px ${B}`; const sub = a.subhead ? wrap(m, a.subhead, CW) : [];
  m.font = `400 29px ${B}`;
  const LH = 42, PGAP = 22, photoH = Math.round(COL * 3 / 4);
  const blocks = [];
  (a.paragraphs || []).forEach((p, i) => {
    blocks.push({ lines: wrap(m, p, COL) });
    if (i === 1 && a.photos[1]) blocks.push({ img: a.photos[1] });
    if (i === 3 && a.photos[2]) blocks.push({ img: a.photos[2] });
  });
  if (blocks.length && !blocks.some((b) => b.img === a.photos[1]) && a.photos[1]) blocks.push({ img: a.photos[1] });
  if (blocks.length && !blocks.some((b) => b.img === a.photos[2]) && a.photos[2]) blocks.push({ img: a.photos[2] });
  blocks.forEach((b) => (b.h = b.img ? photoH : b.lines.length * LH));
  // Split the blocks into two columns of about the same height.
  const colH = (list) => list.reduce((n, b) => n + b.h, 0) + Math.max(0, list.length - 1) * PGAP;
  let split = blocks.length, best = Infinity;
  for (let k = 1; k <= blocks.length; k++) {
    const h = Math.max(colH(blocks.slice(0, k)), colH(blocks.slice(k)));
    if (h < best) { best = h; split = k; }
  }
  const cols = [blocks.slice(0, split), blocks.slice(split)];
  const MAST = 132, DATE = 60, mainH = a.photos[0] ? Math.round(CW * 10 / 16) : 0, STRIP = 132, FOOT = 80;
  const H = MAST + DATE + 40 + hl.length * 98 + (sub.length ? 14 + sub.length * 46 : 0) + (mainH ? 32 + mainH : 0) + 28 + STRIP + 40 + best + 48 + FOOT;

  const c = canvas(W, H), x = c.getContext("2d");
  x.fillStyle = "#ffffff"; x.fillRect(0, 0, W, H);
  // Masthead
  x.fillStyle = NAVY; x.fillRect(0, 0, W, MAST - 12); x.fillStyle = GOLD; x.fillRect(0, MAST - 12, W, 12);
  x.textBaseline = "alphabetic"; x.textAlign = "left"; x.fillStyle = "#ffffff"; x.font = `800 68px ${D}`; x.fillText("BEARS GAME RECAP", P, 90);
  x.textAlign = "right"; x.fillStyle = GOLD; x.font = `700 24px ${B}`; x.fillText(a.season, W - P, 58); x.fillText(a.team, W - P, 90);
  // Date line
  let y = MAST;
  x.fillStyle = MUTED; x.font = `700 24px ${B}`; x.textAlign = "left"; x.fillText(a.dateLine, P, y + 40);
  if (a.score) { x.textAlign = "right"; x.fillText("FINAL · " + a.score, W - P, y + 40); }
  x.fillStyle = RULE; x.fillRect(0, y + DATE - 2, W, 2);
  y += DATE + 40;
  // Headline and subhead
  x.textAlign = "left"; x.fillStyle = NAVY; x.font = `800 100px ${D}`;
  hl.forEach((l) => { x.fillText(l, P, y + 80); y += 98; });
  if (sub.length) { y += 14; x.fillStyle = MUTED; x.font = `italic 400 34px ${B}`; sub.forEach((l) => { x.fillText(l, P, y + 34); y += 46; }); }
  // Main photo
  if (mainH) { y += 32; cover(x, a.photos[0], P, y, CW, mainH); y += mainH; }
  // Stat strip
  y += 28; statStrip(x, a, P, y, CW, STRIP); y += STRIP + 40;
  // Two columns of story and photos
  cols.forEach((list, ci) => {
    let cy = y; const cx = P + ci * (COL + GUT);
    list.forEach((b) => {
      if (b.img) cover(x, b.img, cx, cy, COL, photoH);
      else { x.fillStyle = INK; x.font = `400 29px ${B}`; x.textAlign = "left"; b.lines.forEach((l, i) => x.fillText(l, cx, cy + 30 + i * LH)); }
      cy += b.h + PGAP;
    });
  });
  // Footer
  goldBar(x, a, H - FOOT, W, FOOT, `${a.player} · #${a.number} · ${a.position}`);
  return c;
}

// ---- Three square Instagram slides ------------------------------------------
export function drawSlides(a) {
  const S = 1080, P = 40;
  const head = (x, title, right, onNavy) => {
    x.fillStyle = NAVY; x.fillRect(0, 0, S, 100); x.fillStyle = GOLD; x.fillRect(0, 100, S, 10);
    x.textBaseline = "middle"; x.textAlign = "left"; x.fillStyle = "#ffffff"; x.font = `800 52px ${D}`; x.fillText(title, P, 52);
    x.textAlign = "right"; x.fillStyle = GOLD; x.font = `700 22px ${B}`; x.fillText(right, S - P, 52);
  };
  // 1: cover — main photo and headline
  const c1 = canvas(S, S), x1 = c1.getContext("2d");
  x1.fillStyle = "#ffffff"; x1.fillRect(0, 0, S, S);
  head(x1, "BEARS GAME RECAP", a.dateLine);
  let f = 80, hl;
  do { x1.font = `800 ${f}px ${D}`; hl = wrap(x1, a.headline, S - 2 * P); if (hl.length <= 3) break; f -= 4; } while (f > 48);
  const lh = Math.round(f * 0.98), textH = hl.length * lh + 30 + 60;
  const photoTop = 110, photoH = S - photoTop - textH;
  if (a.photos[0]) cover(x1, a.photos[0], 0, photoTop, S, photoH);
  else { x1.fillStyle = NAVY; x1.fillRect(0, photoTop, S, photoH); x1.fillStyle = GOLD; x1.textAlign = "center"; x1.textBaseline = "middle"; x1.font = `800 ${Math.round(photoH * 0.55)}px ${D}`; x1.fillText(`#${a.number}`, S / 2, photoTop + photoH / 2); }
  let y = photoTop + photoH + 30;
  x1.textBaseline = "alphabetic"; x1.textAlign = "left"; x1.fillStyle = NAVY; x1.font = `800 ${f}px ${D}`;
  hl.forEach((l) => { x1.fillText(l, P, y + f * 0.8); y += lh; });
  x1.fillStyle = MUTED; x1.font = `700 26px ${B}`; x1.fillText("Swipe for the story →", P, S - 28); x1.textAlign = "right"; x1.fillText("1 / 3", S - P, S - 28);

  // 2: the story, sized to fit
  const c2 = canvas(S, S), x2 = c2.getContext("2d");
  x2.fillStyle = "#ffffff"; x2.fillRect(0, 0, S, S);
  head(x2, "THE STORY", "2 / 3");
  const box = S - 110 - 2 * P;
  let fs = 32, paras;
  for (; fs >= 18; fs--) {
    x2.font = `400 ${fs}px ${B}`;
    paras = (a.paragraphs || []).map((p) => wrap(x2, p, S - 2 * P));
    const h = paras.reduce((n, l) => n + l.length, 0) * fs * 1.42 + (paras.length - 1) * fs * 0.7;
    if (h <= box) break;
  }
  y = 110 + P; x2.fillStyle = INK; x2.textAlign = "left"; x2.textBaseline = "alphabetic"; x2.font = `400 ${fs}px ${B}`;
  paras.forEach((ls) => { ls.forEach((l) => { x2.fillText(l, P, y + fs); y += fs * 1.42; }); y += fs * 0.7; });

  // 3: other photos and the stat strip
  const c3 = canvas(S, S), x3 = c3.getContext("2d");
  x3.fillStyle = NAVY; x3.fillRect(0, 0, S, S);
  head(x3, "BY THE NUMBERS", "3 / 3");
  const extra = a.photos.slice(1, 3), FOOT = 80, STRIP = extra.length ? 170 : 260;
  y = 110 + P;
  if (extra.length === 2) { const w = (S - 2 * P - 20) / 2; extra.forEach((im, i) => cover(x3, im, P + i * (w + 20), y, w, w, 20)); y += w; }
  else if (extra.length === 1) { const h = Math.round((S - 2 * P) * 10 / 16); cover(x3, extra[0], P, y, S - 2 * P, h, 20); y += h; }
  const stripY = extra.length ? y + 40 : (S - FOOT + 110 - STRIP) / 2;
  statStrip(x3, a, P, stripY, S - 2 * P, STRIP, true);
  goldBar(x3, a, S - FOOT, S, FOOT, `${a.player} · #${a.number}`);
  return [c1, c2, c3];
}
