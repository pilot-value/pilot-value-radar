/* estimate.mjs — 受信の届かない所（海の上）の位置を、大圏で推定する（2026-12-06）
 *
 * 受信機は陸にしかない。海の真ん中で聞こえなくなった便は、その日のうちに向こう岸で聞こえないと、
 * 最後に聞こえた所で消えていた（オーナー「太平洋に1機もいない」）。フライトレーダーのような衛星の受信は無い。
 *
 * ★推定するのは、出発か到着の空港が分かっていて、聞こえなくなった所が高い空（10,000 フィート以上）の便だけ。
 *   進む向きが空港の方を向いていない便（行き先を取り違えている恐れ）はしない。
 * ★速さは、その便が最後（最初）に聞こえていた30分の速さ（380〜540 ノットに収める・測れなければ 470）。
 * ★空港の 150km 手前で止める（降りたこと・離陸したことにはしない）。1回に足すのは16時間まで。
 * ★推定した点は5つ目に 1 を持つ（[秒, 緯度×1000, 経度×1000, 高度/100, 1]）。ページは「推定の位置」と書き、跡の線を引かない。
 * ★空白（1時間以上・前後とも高い空）の間も、同じ大圏の点で埋める（緯度・経度を直線でつなぐと、高緯度で大圏から外れる）。
 */
const RAD = Math.PI / 180, R_KM = 6371, STEP = 900, KT = 1.852 / 3600;   // KT ＝ 1ノットは毎秒何km
const HIGH = 100;                                   // 高度/100 ＝ 10,000 フィート
const V = (la, lo) => [Math.cos(la * RAD) * Math.cos(lo * RAD), Math.cos(la * RAD) * Math.sin(lo * RAD), Math.sin(la * RAD)];
const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
const pv = (q) => V(q[1] / 1000, q[2] / 1000);
function slerp(a, b, s) {
  const w = ang(a, b); if (w < 1e-9) return a;
  const k1 = Math.sin((1 - s) * w) / Math.sin(w), k2 = Math.sin(s * w) / Math.sin(w);
  return [a[0] * k1 + b[0] * k2, a[1] * k1 + b[1] * k2, a[2] * k1 + b[2] * k2];
}
const ll = (v) => [Math.round(Math.asin(Math.max(-1, Math.min(1, v[2]))) / RAD * 1000), Math.round(Math.atan2(v[1], v[0]) / RAD * 1000)];
function bearing(a, b) {   // a・b は [緯度, 経度]
  const p1 = a[0] * RAD, p2 = b[0] * RAD, dl = (b[1] - a[1]) * RAD;
  return (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / RAD + 360) % 360;
}
const turn = (x, y) => { const d = Math.abs(x - y) % 360; return d > 180 ? 360 - d : d; };
const deg = (q) => [q[1] / 1000, q[2] / 1000];

/* 端の30分の速さ（ノット）。end=true なら最後、false なら最初 */
function speed(p, end) {
  const n = p.length, z = end ? p[n - 1] : p[0];
  for (let i = 1; i < n; i++) {
    const q = end ? p[n - 1 - i] : p[i];
    const dt = Math.abs(z[0] - q[0]);
    if (dt < 1800) continue;
    const kt = ang(pv(q), pv(z)) * R_KM / dt / KT;
    return kt > 200 ? Math.max(380, Math.min(540, kt)) : 470;
  }
  return 470;
}
/* 端の向き（聞こえていた最後／最初の 20km 以上の区間） */
function heading(p, end) {
  const n = p.length, z = end ? p[n - 1] : p[0];
  for (let i = 1; i < n; i++) {
    const q = end ? p[n - 1 - i] : p[i];
    if (ang(pv(q), pv(z)) * R_KM < 20) continue;
    return end ? bearing(deg(q), deg(z)) : bearing(deg(z), deg(q));
  }
  return null;
}

/* flights: [{ o, d, p }]（p は秒・緯度×1000・経度×1000・高度/100）。G(iata) → { lat, lon }。
   until: この秒より先は足さない（その日の終わり）・from: この秒より前は足さない */
export function estimate(flights, G, { from = -3600, until = 86400 + 3600 } = {}) {
  let gaps = 0, fwd = 0, back = 0;
  for (const f of flights) {
    let p = f.p;
    if (!p || p.length < 2) continue;

    /* 1) 空白の間を大圏で埋める */
    const out = [p[0]];
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1], b = p[i], dt = b[0] - a[0];
      if (dt > 3600 && a[3] >= HIGH && b[3] >= HIGH && !a[4] && !b[4]) {
        const A = pv(a), B = pv(b);
        for (let t = a[0] + STEP; t < b[0] - 60; t += STEP) {
          const s = (t - a[0]) / dt, [la, lo] = ll(slerp(A, B, s));
          out.push([t, la, lo, Math.round(a[3] + (b[3] - a[3]) * s), 1]);
        }
        gaps++;
      }
      out.push(b);
    }
    p = out;

    /* 2) 最後に聞こえた所から先（到着の空港へ） */
    const z = p[p.length - 1], D = f.d && G(f.d);
    if (D && z[3] >= HIGH && !z[4] && z[0] < until) {
      const Z = pv(z), Dv = V(D.lat, D.lon), w = ang(Z, Dv), km = w * R_KM, h = heading(p, true);
      if (km > 300 && h !== null && turn(h, bearing(deg(z), [D.lat, D.lon])) <= 60) {
        const v = speed(p, true) * KT, stop = Math.min(km - 150, v * 16 * 3600);
        const add = [];
        for (let t = z[0] + STEP; t <= until; t += STEP) {
          const go = v * (t - z[0]); if (go > stop) break;
          const [la, lo] = ll(slerp(Z, Dv, go / km));
          add.push([t, la, lo, z[3], 1]);
        }
        if (add.length) { p = p.concat(add); fwd++; }
      }
    }

    /* 3) 最初に聞こえた所より前（出発の空港から） */
    const a = p[0], O = f.o && G(f.o);
    if (O && a[3] >= HIGH && !a[4] && a[0] > from) {
      const A = pv(a), Ov = V(O.lat, O.lon), w = ang(Ov, A), km = w * R_KM, h = heading(p, false);
      if (km > 300 && h !== null && turn(h, bearing([O.lat, O.lon], deg(a))) <= 60) {
        const v = speed(p, false) * KT, stop = Math.min(km - 150, v * 16 * 3600);
        const add = [];
        for (let t = a[0] - STEP; t >= from; t -= STEP) {
          const go = v * (a[0] - t); if (go > stop) break;
          const [la, lo] = ll(slerp(A, Ov, go / km));
          add.push([t, la, lo, a[3], 1]);
        }
        if (add.length) { p = add.reverse().concat(p); back++; }
      }
    }
    f.p = p;
  }
  return { gaps, fwd, back };
}
