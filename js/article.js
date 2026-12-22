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
//   fill: false = show each photo whole (default); true = fill the box, cropped around
//   focus: [{x, y}, ...]  (0–1 each, per photo; where to center the crop when filling)
//   caps: [{ text, credit }, ...]  (per photo: caption, may be empty, and the photo credit line)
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
// Fill the box, cropped so the focus point (0–1) is as close to the middle as the photo allows.
function coverAt(x, img, bx, by, bw, bh, r, f) {
  const s = Math.max(bw / img.width, bh / img.height), w = img.width * s, h = img.height * s;
  const fx = f && f.x != null ? f.x : 0.5, fy = f && f.y != null ? f.y : 0.5;
  const dx = Math.min(0, Math.max(bw - w, bw / 2 - fx * w)), dy = Math.min(0, Math.max(bh - h, bh / 2 - fy * h));
  x.save(); rr(x, bx, by, bw, bh, r); x.clip(); x.drawImage(img, bx + dx, by + dy, w, h); x.restore();
}
// The whole photo, centered in the box, with the background color around it.
function contain(x, img, bx, by, bw, bh, r, bg) {
  const s = Math.min(bw / img.width, bh / img.height), w = img.width * s, h = img.height * s;
  x.save(); rr(x, bx, by, bw, bh, r); x.clip(); x.fillStyle = bg; x.fillRect(bx, by, bw, bh);
  x.drawImage(img, bx + (bw - w) / 2, by + (bh - h) / 2, w, h); x.restore();
}
function place(x, a, i, bx, by, bw, bh, r = 0, bg = NAVY) {
  const img = a.photos[i]; if (!img) return;
  if (a.fill) coverAt(x, img, bx, by, bw, bh, r, (a.focus || [])[i]); else contain(x, img, bx, by, bw, bh, r, bg);
}
// Box height for a photo at this width: its own shape when shown whole (within limits), fixed when filling.
const boxH = (a, i, w, fillRatio, min, max) => {
  const img = a.photos[i]; if (!img) return 0;
  return Math.round(a.fill ? w * fillRatio : w * Math.min(max, Math.max(min, img.height / img.width)));
};
// Newspaper caption under a photo: the caption in italics, then the credit in small capitals.
// With draw=false it only measures. Returns the height used.
function caption(x, cap, bx, by, bw, size, draw = true, light = false) {
  if (!cap || (!cap.text && !cap.credit)) return 0;
  let y = by;
  x.textAlign = "left"; x.textBaseline = "alphabetic";
  if (cap.text) {
    x.font = `italic 400 ${size}px ${B}`;
    const lines = wrap(x, cap.text, bw).slice(0, 4);
    lines.forEach((l) => { if (draw) { x.fillStyle = light ? "#e6ecf7" : INK; x.fillText(l, bx, y + size); } y += size * 1.3; });
  }
  if (cap.credit) {
    const f = Math.round(size * 0.78); x.font = `700 ${f}px ${B}`;
    if (draw) { x.fillStyle = light ? LIGHT : MUTED; x.fillText(cap.credit.toUpperCase(), bx, y + f + 2); }
    y += f * 1.5;
  }
  return Math.ceil(y - by);
}
const capOf = (a, i) => (a.caps || [])[i] || null;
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
  const LH = 42, PGAP = 22;
  const blocks = [];
  (a.paragraphs || []).forEach((p, i) => {
    blocks.push({ lines: wrap(m, p, COL) });
    if (i === 1 && a.photos[1]) blocks.push({ pi: 1 });
    if (i === 3 && a.photos[2]) blocks.push({ pi: 2 });
  });
  [1, 2].forEach((pi) => { if (a.photos[pi] && !blocks.some((b) => b.pi === pi)) blocks.push({ pi }); });
  blocks.forEach((b) => {
    if (!b.pi) { b.h = b.lines.length * LH; return; }
    b.ph = boxH(a, b.pi, COL, 3 / 4, 0.5, 1.3); b.ch = caption(m, capOf(a, b.pi), 0, 0, COL, 23, false);
    b.h = b.ph + (b.ch ? 10 + b.ch : 0);
  });
  // Split the blocks into two columns of about the same height.
  const colH = (list) => list.reduce((n, b) => n + b.h, 0) + Math.max(0, list.length - 1) * PGAP;
  let split = blocks.length, best = Infinity;
  for (let k = 1; k <= blocks.length; k++) {
    const h = Math.max(colH(blocks.slice(0, k)), colH(blocks.slice(k)));
    if (h < best) { best = h; split = k; }
  }
  const cols = [blocks.slice(0, split), blocks.slice(split)];
  const MAST = 132, DATE = 60, mainH = boxH(a, 0, CW, 10 / 16, 0.5, 1.2), mainCap = mainH ? caption(m, capOf(a, 0), 0, 0, CW, 24, false) : 0, STRIP = 132, FOOT = 80;
  const H = MAST + DATE + 40 + hl.length * 98 + (sub.length ? 14 + sub.length * 46 : 0) + (mainH ? 32 + mainH + (mainCap ? 12 + mainCap : 0) : 0) + 28 + STRIP + 40 + best + 48 + FOOT;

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
  if (mainH) { y += 32; place(x, a, 0, P, y, CW, mainH); y += mainH; if (mainCap) { y += 12; caption(x, capOf(a, 0), P, y, CW, 24); y += mainCap; } }
  // Stat strip
  y += 28; statStrip(x, a, P, y, CW, STRIP); y += STRIP + 40;
  // Two columns of story and photos
  cols.forEach((list, ci) => {
    let cy = y; const cx = P + ci * (COL + GUT);
    list.forEach((b) => {
      if (b.pi) { place(x, a, b.pi, cx, cy, COL, b.ph); if (b.ch) caption(x, capOf(a, b.pi), cx, cy + b.ph + 10, COL, 23); }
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
  a = { ...a, caps: [] }; // no captions or photo credits on the Instagram slides (Mark, Dec 21)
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
  if (a.photos[0]) {
    place(x1, a, 0, 0, photoTop, S, photoH);
    const ch = caption(x1, capOf(a, 0), 0, 0, S - 2 * P, 24, false);
    if (ch) { x1.fillStyle = "rgba(11,42,91,.82)"; x1.fillRect(0, photoTop + photoH - ch - 24, S, ch + 24); caption(x1, capOf(a, 0), P, photoTop + photoH - ch - 12, S - 2 * P, 24, true, true); }
  }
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
  if (extra.length === 2) {
    const w = (S - 2 * P - 20) / 2, chs = [1, 2].map((pi) => caption(x3, capOf(a, pi), 0, 0, w, 21, false)), side = Math.min(w, S - 80 - 110 - P - 30 - 170 - 30 - Math.max(...chs) - 12);
    [1, 2].forEach((pi, i) => { const bx = P + i * (w + 20); place(x3, a, pi, bx, y, w, side, 20, "#123a7a"); caption(x3, capOf(a, pi), bx, y + side + 12, w, 21, true, true); });
    y += side + (Math.max(...chs) ? 12 + Math.max(...chs) : 0);
  } else if (extra.length === 1) {
    const ch = caption(x3, capOf(a, 1), 0, 0, S - 2 * P, 22, false), h = Math.min(Math.round((S - 2 * P) * 10 / 16), S - 80 - 110 - P - 30 - 170 - 30 - ch - 12);
    place(x3, a, 1, P, y, S - 2 * P, h, 20, "#123a7a"); caption(x3, capOf(a, 1), P, y + h + 12, S - 2 * P, 22, true, true); y += h + (ch ? 12 + ch : 0);
  }
  const stripY = extra.length ? y + 30 : (S - FOOT + 110 - STRIP) / 2;
  statStrip(x3, a, P, stripY, S - 2 * P, STRIP, true);
  goldBar(x3, a, S - FOOT, S, FOOT, `${a.player} · #${a.number}`);
  return [c1, c2, c3];
}

// ---- Player Breakdown as one tall image (same newspaper look) -------------------
// b = { player, number, position, meta, season, team, teamShort, stats: [[label, value] x4],
//       photo: Image|null, round: true for a round photo (no cutout), sections: [[heading, text]], note }
export function drawBreakdown(b) {
  const W = 1200, P = 56, CW = W - 2 * P;
  const m = canvas(10, 10).getContext("2d");
  const nameW = b.photo ? CW - 340 : CW;
  m.font = `800 96px ${D}`; const name = wrap(m, b.player, nameW);
  m.font = `600 28px ${B}`; const meta = wrap(m, b.meta, nameW);
  m.font = `400 30px ${B}`;
  const secs = (b.sections || []).map(([h, t]) => ({ h, lines: wrap(m, t, CW) }));
  m.font = `italic 400 26px ${B}`; const note = b.note ? wrap(m, b.note, CW) : [];
  const MAST = 132, FOOT = 80, LH = 44, heroText = name.length * 92 + 16 + meta.length * 38, HERO = Math.max(heroText, b.photo ? 360 : 0), STRIP = 132;
  const secH = secs.reduce((n, s2) => n + 60 + s2.lines.length * LH + 26, 0);
  const H = MAST + 44 + HERO + 32 + STRIP + 36 + secH + (note.length ? note.length * 36 + 10 : 0) + 40 + FOOT;
  const c = canvas(W, H), x = c.getContext("2d");
  x.fillStyle = "#ffffff"; x.fillRect(0, 0, W, H);
  x.fillStyle = NAVY; x.fillRect(0, 0, W, MAST - 12); x.fillStyle = GOLD; x.fillRect(0, MAST - 12, W, 12);
  x.textBaseline = "alphabetic"; x.textAlign = "left"; x.fillStyle = "#ffffff"; x.font = `800 68px ${D}`; x.fillText("PLAYER BREAKDOWN", P, 90);
  x.textAlign = "right"; x.fillStyle = GOLD; x.font = `700 24px ${B}`; x.fillText(b.season, W - P, 58); x.fillText(b.team, W - P, 90);
  let y = MAST + 44;
  // Name and details, photo on the right
  if (b.photo) {
    const bx = W - P - 310, by = y, bw = 310, bh = 360;
    if (b.round) { const r = 150, cx = bx + bw / 2, cy = by + bh / 2; x.save(); x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.clip(); coverAt(x, b.photo, cx - r, cy - r, 2 * r, 2 * r, 0); x.restore(); x.strokeStyle = GOLD; x.lineWidth = 10; x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.stroke(); }
    else { x.fillStyle = NAVY; rr(x, bx, by, bw, bh, 24); x.fill(); const s2 = Math.min(bw / b.photo.width, (bh - 10) / b.photo.height), w = b.photo.width * s2, h = b.photo.height * s2; x.save(); rr(x, bx, by, bw, bh, 24); x.clip(); x.drawImage(b.photo, bx + (bw - w) / 2, by + bh - h, w, h); x.restore(); }
  }
  let ty = y + (HERO - heroText) / 2;
  x.textAlign = "left"; x.fillStyle = NAVY; x.font = `800 96px ${D}`; name.forEach((l) => { x.fillText(l, P, ty + 80); ty += 92; });
  ty += 16; x.fillStyle = MUTED; x.font = `600 28px ${B}`; meta.forEach((l) => { x.fillText(l, P, ty + 28); ty += 38; });
  y += HERO + 32;
  statStrip(x, b, P, y, CW, STRIP); y += STRIP + 36;
  secs.forEach((s2) => {
    x.fillStyle = NAVY; x.font = `800 48px ${D}`; x.textAlign = "left"; x.fillText(s2.h, P, y + 44); y += 60;
    x.fillStyle = INK; x.font = `400 30px ${B}`; s2.lines.forEach((l) => { x.fillText(l, P, y + 30); y += LH; }); y += 26;
  });
  if (note.length) { x.fillStyle = MUTED; x.font = `italic 400 26px ${B}`; note.forEach((l) => { x.fillText(l, P, y + 26); y += 36; }); }
  goldBar(x, b, H - FOOT, W, FOOT, `${b.player} · #${b.number} · ${b.position}`);
  return c;
}
