#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   paths.mjs — 区間ごとに、便が実際に通った道（2027-01-02）
   受信機の届かない所（海の上など）に入った「いまの便」を、最短の道ではなく、前の日に同じ区間の便が通った道に沿って動かすための物。
   閉じている空・航空路のせいで、本物の道は最短の道から大きく離れる。消えてまた見えた382便で測ると、ずれの中央は 104km → 69km
   convert.mjs の出力（tracks）だけを読む ＝ 元の記録を読み直さない
   書き出し：<site>/paths.json  { v, days, src, license, p: { "SINLHR": [[緯度×10, 経度×10, 緯度×10, 経度×10, …], …], … } }
   守ること
     ・推定の点（5つ目の値が1）は使わない。受信した点だけをつなぐ
     ・700km より短い区間は書かない（受信機の届かない所に入らない）
     ・1区間に4本まで・互いに 120km 以上離れている道だけ。途切れの少ない道から選ぶ。新しい日を先に
     ・便名・機体の番号は書かない（道の形だけ）
   使い方： node paths.mjs --site site [--airports <pv-airport-geo.js の場所か URL>]
   ═══════════════════════════════════════════════════════════════ */
import fs from 'node:fs'; import path from 'node:path';
const RAD = Math.PI / 180; export const TOL = 15, MAX = 4, FAR = 700, APART = 120;
export const km = (a, b) => { const x = Math.sin((b[0] - a[0]) * RAD / 2), y = Math.sin((b[1] - a[1]) * RAD / 2); return 12742 * Math.asin(Math.min(1, Math.sqrt(x * x + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * y * y))); };
const vec = (a) => [Math.cos(a[0] * RAD) * Math.cos(a[1] * RAD), Math.cos(a[0] * RAD) * Math.sin(a[1] * RAD), Math.sin(a[0] * RAD)];
/* 点 p が、a と b を結ぶ最短の線から何 km 横に離れているか */
const off = (p, a, b) => { const A = vec(a), B = vec(b), P = vec(p), n = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]], l = Math.hypot(...n); return l < 1e-9 ? km(p, a) : Math.abs(Math.asin(Math.max(-1, Math.min(1, (P[0] * n[0] + P[1] * n[1] + P[2] * n[2]) / l)))) * 6371; };
/* 横に TOL km より離れない範囲で、点を減らす */
export function thin(P) { const K = new Set([0, P.length - 1]), S = [[0, P.length - 1]]; while (S.length) { const [a, b] = S.pop(); let m = 0, k = -1; for (let i = a + 1; i < b; i++) { const d = off(P[i], P[a], P[b]); if (d > m) { m = d; k = i; } } if (k > 0 && m > TOL) { K.add(k); S.push([a, k], [k, b]); } } return [...K].sort((a, b) => a - b).map((i) => P[i]); }
/* 1便の跡 → 受信した点だけ・80km に1点 */
export function real(f) { const P = []; for (const p of f) { if (p[4] === 1) continue; const q = [p[1] / 1000, p[2] / 1000]; if (!P.length || km(P[P.length - 1], q) > 80) P.push(q); } return P; }
/* 同じ区間の便（[跡, 何日前の物か]）→ 書き出す道。A・B ＝ 出発と到着の空港の位置 */
export function pick(L, A, B) {
  const C = L.map(([P, old]) => { const s = km(A, P[0]), e = km(P[P.length - 1], B); let hole = Math.max(0, s - 60) + Math.max(0, e - 60) + old * 20; for (let i = 0; i + 1 < P.length; i++) hole += Math.max(0, km(P[i], P[i + 1]) - 400); return { hole, Q: [...(s > 60 ? [A] : []), ...P, ...(e > 60 ? [B] : [])] }; }).sort((a, b) => a.hole - b.hole), S = [];
  for (const c of C) { if (S.length >= MAX || S.length && c.hole > S[0].hole + 800) break; if (!S.some((s) => c.Q.every((q, i) => i % 3 || s.Q.some((z) => km(z, q) < APART)))) S.push(c); }
  return S.map((s) => thin(s.Q).flatMap((q) => [Math.round(q[0] * 10), Math.round(q[1] * 10)]));
}
export function airports(js) { const G = {}; for (const m of String(js).matchAll(/([A-Z]{3})\|[A-Z0-9]{0,4}\|(-?\d+)\|(-?\d+)\|/g)) G[m[1]] = [+m[2] / 100, +m[3] / 100]; return G; }

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; }, SITE = arg('--site', 'site'), GEO = arg('--airports', 'https://pilot-value.com/pv-airport-geo.js');
  const G = airports(/^https?:/.test(GEO) ? await (await fetch(GEO)).text() : fs.readFileSync(GEO, 'utf8')); if (Object.keys(G).length < 3000) throw new Error('空港の表が読めない');
  const days = fs.readdirSync(SITE).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d) && fs.existsSync(path.join(SITE, d, 'tracks'))).sort().reverse(), L = {};
  days.forEach((d, old) => { for (const f of fs.readdirSync(path.join(SITE, d, 'tracks'))) { const t = JSON.parse(fs.readFileSync(path.join(SITE, d, 'tracks', f), 'utf8')).t; for (const cs in t) for (const s of t[cs]) { const A = G[s[1]], B = G[s[2]]; if (!A || !B || km(A, B) < FAR) continue; const P = real(s[3]); if (P.length > 3) (L[s[1] + s[2]] ??= []).push([P, old]); } } });
  const p = {}; for (const k of Object.keys(L).sort()) p[k] = pick(L[k], G[k.slice(0, 3)], G[k.slice(3)]);
  if (Object.keys(p).length < 5000) throw new Error('区間が少なすぎる：' + Object.keys(p).length);
  const J = JSON.stringify({ v: 1, days, src: 'adsb.lol globe_history (ODbL 1.0) https://github.com/adsblol', license: 'ODbL-1.0', p }); fs.writeFileSync(path.join(SITE, 'paths.json'), J); console.log('区間ごとの道', Object.keys(p).length, '区間', Object.values(p).reduce((a, b) => a + b.length, 0), '本', (J.length / 1e6).toFixed(2) + 'MB');
}
