/* thin.mjs — 跡の点をどこまで残すか（2026-12-29）
 *
 * 前の間引き（道の形だけを見るダグラス・ポーカー・幅 0.015 度 ＝ 約1.7km）は、時刻と高度を見ずに点を捨てていた。
 * ページは残った2点のあいだを同じ速さで進めるので、減速しながらまっすぐ降りてくる便が、本当の場所から 1〜3km ずれていた
 * （ヒースローへの到着1機で、ふつう 1.3km・最大 2.7km）。元の記録は約10秒に1点ある ＝ ずれは元のせいではなかった。
 * → **「再生したときの位置」が元の点から決めた幅より離れるなら、その点を残す**（位置は時刻つき・高度も見る）。
 *
 * 2段に分けて出す。
 *   粗い段（hours・tracks）… 世界の地図と跡の線。形は今までと同じ [秒, 緯度×1000, 経度×1000, 高度/100]。2点のあいだは直線
 *   細かい段（fine）       … 10,000ft より下だけ。空港まで寄ったときに読む。[秒, 緯度×1e5, 経度×1e5, 高度/25, 速度kt, 向き度]
 *                            2点のあいだは、速度と向きを使った曲線（between）。
 * ⚠️ between はページ（pay-radar.js の fineAt）と同じ式。片方だけ直すと、ここで測ったずれと画面のずれが食い違う。
 *
 * 点の形（この中だけ）：[秒（小数）, 緯度, 経度, 高度ft（地上は0・分からなければ null）, 速度kt か null, 向き度 か null]
 */
const RAD = Math.PI / 180, M_DEG = 111195, KT = 1852 / 3600;
export const LOW_FT = 10000;                                  // これより下を細かい段にも出す
/* 粗い段の幅（loM・loFt は LOW_FT より下）。2026-12-27 の1日分で決めた：1時間のファイルが圧縮後 最大 2.4MB・2日分で約 720MB（Pages の上限は 1GB）。
   ずれは 1万ft未満で ふつう 67m・10回に9回は 175m 以内（前の間引きは 1,095m・8,471m）。400/300/200/150 にすると 52m だが、いちばん重い時間が 2.6MB */
export const COARSE = { hiM: 500, hiFt: 300, loM: 300, loFt: 200 };
export const FINE = { m: 15, ft: 30 };                        // 細かい段の幅
export const FINE_GAP = 60;                                   // 細かい段は、2点のあいだがこの秒数を超えたら使わない（粗い段に戻る）
const KEEP_S = 600;                                           // 粗い段は10分に1点は残す（前からの決まり）

const dlon = (a, b) => { let d = b - a; if (d > 180) d -= 360; else if (d < -180) d += 360; return d; };
export const meters = (la1, lo1, la2, lo2) => Math.hypot((la2 - la1) * M_DEG, dlon(lo1, lo2) * M_DEG * Math.cos((la1 + la2) / 2 * RAD));

/* 1点だけ飛んだ位置を捨てる ── 前からも次へも音速を大きく超え（450m/s）、その点を抜けば普通の速さに戻るもの */
export function dropSpikes(p) {
  const far = (a, b) => meters(a[1], a[2], b[1], b[2]) - 500 > 450 * Math.max(1, b[0] - a[0]);
  const out = [];
  for (let i = 0; i < p.length; i++) {
    const a = out[out.length - 1], b = p[i + 1];
    if (a && b && far(a, p[i]) && far(p[i], b) && !far(a, b)) continue;
    out.push(p[i]);
  }
  return out;
}

/* 時刻を1秒きざみにそろえる。位置は、そろえた時刻の位置へ動かす（丸めただけだと、1秒で最大 125m 前後にずれる） */
export function toSeconds(p) {
  const out = [];
  for (let i = 0; i < p.length; i++) {
    const q = p[i], t = Math.round(q[0]);
    if (out.length && t <= out[out.length - 1][0]) continue;
    const n = t > q[0] ? p[i + 1] : p[i - 1], dt = n ? n[0] - q[0] : 0;
    let la = q[1], lo = q[2];
    if (n && Math.abs(dt) >= 1 && Math.abs(dt) <= 30) { const k = (t - q[0]) / dt; la += (n[1] - q[1]) * k; lo += dlon(q[2], n[2]) * k; }
    out.push([t, la, lo, q[3], q[4] ?? null, q[5] ?? null]);
  }
  return out;
}

const line = (a, b, t) => { const k = (t - a[0]) / (b[0] - a[0]); return [a[1] + (b[1] - a[1]) * k, a[2] + dlon(a[2], b[2]) * k, a[3] === null || b[3] === null ? null : a[3] + (b[3] - a[3]) * k]; };

/* 2点のあいだの位置（細かい段）── 両端の速度と向きから引いた3次の曲線。
   速度・向きが無い、または2点の距離と合わない（ほぼ止まっている・送られた速度が古い）ときは直線 */
export function between(a, b, t) {
  const L = line(a, b, t), dt = b[0] - a[0];
  if (a[4] === null || b[4] === null || a[5] === null || b[5] === null || dt < 2) return L;
  const c = Math.cos((a[1] + b[1]) / 2 * RAD), X = dlon(a[2], b[2]) * M_DEG * c, Y = (b[1] - a[1]) * M_DEG;
  const D = Math.hypot(X, Y), want = (a[4] + b[4]) / 2 * KT * dt;
  if (D < 30 || Math.abs(D - want) > 0.25 * want + 10) return L;
  const k = (t - a[0]) / dt, k2 = k * k, k3 = k2 * k, h1 = k3 - 2 * k2 + k, h2 = k3 - k2, s = -2 * k3 + 3 * k2;
  const va = a[4] * KT * dt, vb = b[4] * KT * dt, A = a[5] * RAD, B = b[5] * RAD;
  const x = h1 * va * Math.sin(A) + s * X + h2 * vb * Math.sin(B), y = h1 * va * Math.cos(A) + s * Y + h2 * vb * Math.cos(B);
  return [a[1] + y / M_DEG, a[2] + x / M_DEG / c, L[2]];
}

/* 残す点を選ぶ。how ＝ 2点のあいだのつなぎ方（line か between）・tol(q) ＝ その点の幅 [m, ft]。
   いちばん離れた点から順に残していき、全部の点が幅に収まったら終わり */
function keepPts(p, how, tol, maxGap) {
  const n = p.length; if (n <= 2) return p.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const st = [[0, n - 1]];
  while (st.length) {
    const [a, b] = st.pop(); if (b - a < 2) continue;
    let md = 1, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const q = p[i], e = how(p[a], p[b], q[0]), [m, ft] = tol(q);
      let d = meters(e[0], e[1], q[1], q[2]) / m;
      if (e[2] !== null && q[3] !== null) d = Math.max(d, Math.abs(e[2] - q[3]) / ft);
      if (d > md) { md = d; mi = i; }
    }
    if (mi < 0 && maxGap && p[b][0] - p[a][0] > maxGap) mi = (a + b) >> 1;
    if (mi >= 0) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return p.filter((_, i) => keep[i]);
}
export const isLow = (q) => q[3] !== null && q[3] < LOW_FT;
export const coarse = (p, c = COARSE) => keepPts(p, line, (q) => (isLow(q) ? [c.loM, c.loFt] : [c.hiM, c.hiFt]), KEEP_S);

/* 細かい段：LOW_FT より下が続く区間ごとに選ぶ（1点だけ外の点も付ける）。返すのは点の列の列 */
export function fine(p, f = FINE) {
  const runs = []; let i = 0;
  while (i < p.length) {
    if (!isLow(p[i])) { i++; continue; }
    let j = i; while (j + 1 < p.length && isLow(p[j + 1]) && p[j + 1][0] - p[j][0] <= FINE_GAP) j++;
    const a = i > 0 && p[i][0] - p[i - 1][0] <= FINE_GAP ? i - 1 : i, b = j + 1 < p.length && p[j + 1][0] - p[j][0] <= FINE_GAP ? j + 1 : j;
    if (b - a >= 2) runs.push(keepPts(p.slice(a, b + 1), between, () => [f.m, f.ft], FINE_GAP));
    i = j + 1;
  }
  return runs;
}
export { line };
