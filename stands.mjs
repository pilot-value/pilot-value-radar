#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   stands.mjs — どの機体が・どの空港の・どこに・何時から何時まで止まっていたか（3D の駐機場を本物の機体で埋めるため・2026-12-31）
   convert.mjs の出力（tracks と fine）だけを読む ＝ 元の記録を読み直さない。同じ登録記号の「降りた便」と「次に出た便」の間が、止まっていた時間
   書き出し：stands/<空港>.json  { v, day, s: [[会社, 機種, 緯度e5, 経度e5, 向き（分からなければ −1）, 何秒から, 何秒まで, 降りた便名, 次の便名, 登録記号], …] }
     秒はその日の UTC の 0時から。0 ＝ 前の日から止まっていた・86400 ＝ その日のうちには動かなかった
   守ること
     ・場所は、地上（高度0）で聞こえた点だけを使う。滑走路や誘導路で聞こえなくなっただけの便は、次の便の出だしが在ればそこ、無ければ出さない（推測で置かない）
     ・その空港に居たことは記録で分かるのに、場所が聞こえていない機体は、緯度・経度を 0 にして出す（場所は推定になる ＝ 使う側が決める）
     ・識別番号（hex）は書かない。人とは結ばない
   使い方： node stands.mjs --out <convert.mjs の出力> [--only JFK,LHR]
   ═══════════════════════════════════════════════════════════════ */
import fs from 'node:fs'; import path from 'node:path';
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const OUT = arg('--out', 'out'), ONLY = arg('--only') ? new Set(arg('--only').split(',')) : null;
const M = 111195, RAD = Math.PI / 180, dist = (a, b) => Math.hypot((a[0] - b[0]) / 1e5 * M, (a[1] - b[1]) / 1e5 * M * Math.cos(a[0] / 1e5 * RAD));
export const STILL = 25, SAME = 80, STOP = 3;   /* この距離（m）を動いたら動き出し・これより近ければ同じ場所・この速さ（kt）以下なら止まっている */

/* 地上の点の列 → 止まっていた場所と、動き出し（止まった）時刻。from＝出だし側か、終わり側か */
export function rest(p, from) {
  const g = []; if (from) { for (const q of p) { if (q[3] !== 0) break; g.push(q); } } else { for (let i = p.length - 1; i >= 0; i--) { if (p[i][3] !== 0) break; g.push(p[i]); } }
  if (!g.length) return null;
  const a = g[0]; let t = a[0], n = 0, hd = -1; for (const q of g) { if (dist([a[1], a[2]], [q[1], q[2]]) > STILL) break; t = q[0]; n++; if (hd < 0 && q[5] >= 0 && (q[4] ?? 0) <= STOP) hd = q[5]; }
  if (hd < 0) hd = a[5]; const moving = n < 2 && (a[4] ?? 0) > STOP;   /* 1点しか無く、しかも走っている ＝ 止まっていた場所ではない */
  return { at: [a[1], a[2]], t, hd, moving };
}
/* 1機の便（時刻の順）→ 止まっていた所の列 */
export function episodes(legs) {
  const o = []; for (let i = 0; i <= legs.length; i++) {
    const A = legs[i - 1], B = legs[i], e = A && rest(A.f, false), s = B && rest(B.f, true), ap = (B && B.o) || (A && A.d); if (!ap || (A && B && A.d && B.o && A.d !== B.o)) continue;
    const S = s && !s.moving ? s : null, E = e && !e.moving ? e : null, q = S || E; if (!q) { /* その空港に居たことは確か（降りた記録か、出た記録が在る）だが、地上の電波が届かず場所が分からない ＝ 場所を 0 で出す。置く側が、大きさの合う空いた駐機位置に置く */ const a = A ? A.end + 480 : 0, b = B ? B.beg - 900 : 86400; if (b - a > 600 && (!A || A.d) && (!B || B.o)) o.push({ ap, al: (B || A).cs.slice(0, 3), at: [0, 0], hd: -1, t0: Math.round(a), t1: Math.round(b), a: A ? A.cs : '', b: B ? B.cs : '' }); continue; }
    let t0 = A ? (E ? E.t : A.end) : 0, t1 = B ? (S ? S.t : B.beg) : 86400; if (A && S && E && dist(S.at, E.at) > SAME) t0 = Math.max(t0, t1 - 5400);   /* 降りた所と出た所が違う ＝ 引かれて移った。いつ移ったかは分からないので、出る前の90分だけ */
    if (!A && !S) continue; if (t1 - t0 < 120) continue;
    o.push({ ap, al: (B || A).cs.slice(0, 3), at: q.at, hd: q.hd, t0: Math.max(0, Math.round(t0)), t1: Math.min(86400, Math.round(t1)), a: A ? A.cs : '', b: B ? B.cs : '' });
  } return o;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const T = new Map(), by = new Map(), ty = new Map(); for (const n of fs.readdirSync(path.join(OUT, 'tracks'))) for (const [cs, L] of Object.entries(JSON.parse(fs.readFileSync(path.join(OUT, 'tracks', n), 'utf8')).t)) for (const l of L) if (l[5]) { const r = l[3].filter((q) => !q[4]); if (!r.length) continue; const x = { cs, o: l[4] & 1 ? '' : l[1], d: l[4] & 2 ? '' : l[2], beg: r[0][0], end: r.at(-1)[0], f: [] }; T.set(l[0], x); if (!by.has(l[5])) by.set(l[5], []); by.get(l[5]).push(x); }
  /* 細かい段：地上の点が在る便だけ */ const F = path.join(OUT, 'fine'); for (const h of fs.readdirSync(F).sort()) for (const k of fs.readdirSync(path.join(F, h))) for (const [id, v] of JSON.parse(fs.readFileSync(path.join(F, h, k), 'utf8')).f) { const x = T.get(id); if (!x) continue; let c = [0, 0, 0, 0, 0, 0]; for (let i = 0; i < v.length; i += 6) { c = c.map((y, m) => y + v[i + m]); x.f.push(c); } }
  for (const h of fs.readdirSync(path.join(OUT, 'hours'))) for (const x of JSON.parse(fs.readFileSync(path.join(OUT, 'hours', h), 'utf8')).f) if (x[2]) ty.set(x[0], x[2]);
  for (const [id, x] of T) { x.ty = ty.get(id) || ''; x.f.sort((a, b) => a[0] - b[0]); x.f = x.f.filter((q, i) => !i || q[0] > x.f[i - 1][0]); }
  const AP = new Map(); let n = 0; for (const [reg, L] of by) { L.sort((a, b) => a.beg - b.beg); const y = L.find((x) => x.ty)?.ty || ''; for (const e of episodes(L)) { if (ONLY && !ONLY.has(e.ap)) continue; if (!AP.has(e.ap)) AP.set(e.ap, []); AP.get(e.ap).push([e.al, y, e.at[0], e.at[1], e.hd, e.t0, e.t1, e.a, e.b, reg]); n++; } }
  const dir = path.join(OUT, 'stands'), day = JSON.parse(fs.readFileSync(path.join(OUT, 'index.json'), 'utf8')).day; fs.mkdirSync(dir, { recursive: true }); let b = 0, mx = ['', 0]; for (const [ap, s] of AP) { s.sort((p, q) => p[5] - q[5]); const j = JSON.stringify({ v: 1, day, s }); b += j.length; if (j.length > mx[1]) mx = [ap, j.length]; fs.writeFileSync(path.join(dir, ap + '.json'), j); }
  console.log('止まっていた所', n, '・空港', AP.size, '・合計', (b / 1048576).toFixed(1) + 'MB・最大', mx[0], (mx[1] / 1024).toFixed(0) + 'KB（圧縮前）');
}
