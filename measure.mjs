/* measure.mjs — 「再生したときの位置」が、元の記録からどれだけずれるかを測る（convert.mjs --measure <書き先> が呼ぶ・ふだんは動かない）
 *
 * 何便かに1便（--every・既定 25）について、元の点の時刻ごとに、ページと同じつなぎ方で出した位置との差（m）と高度の差（ft）を数える。
 *   before ＝ 2026-12-28 までの間引き（形だけを見る・幅 0.015 度・緯度経度 0.001 度きざみ）
 *   after  ＝ いまの粗い段（hours）
 *   zoom   ＝ 空港まで寄ったとき（細かい段が在る所は細かい段・無ければ粗い段）
 * 高さ別（地上・1万フィート未満・それより上）と地域別に、ふつう（中央値）・10回に9回・100回に99回 を出す */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { between, line, meters, FINE_GAP } from './thin.mjs';

function oldSimplify(pts, eps = 0.015) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let md = 0, mi = -1;
    const [, ay, ax] = pts[a], [, by, bx] = pts[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * (pts[i][2] - ax) - dx * (pts[i][1] - ay)) / L; if (d > md) { md = d; mi = i; } }
    if (md > eps) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  let last = pts[0][0];
  for (let i = 1; i < pts.length; i++) { if (keep[i]) last = pts[i][0]; else if (pts[i][0] - last > 600) { keep[i] = 1; last = pts[i][0]; } }
  return pts.filter((_, i) => keep[i]);
}
const pack = (p) => p.map(([t, la, lo, al]) => [Math.round(t), Math.round(la * 1000), Math.round(lo * 1000), al === null ? -1 : Math.round(al / 100)]);
const open = (p) => p.map(([t, la, lo, al]) => [t, la / 1000, lo / 1000, al < 0 ? null : al * 100]);
export const openFine = (r) => { const o = []; for (let i = 0; i < r.length; i += 6) o.push([r[i], r[i + 1] / 1e5, r[i + 2] / 1e5, r[i + 3] < 0 ? null : r[i + 3] * 25, r[i + 4] < 0 ? null : r[i + 4], r[i + 5] < 0 ? null : r[i + 5]]); return o; };
/* 並んだ点から時刻 t の位置。t が範囲の外・あいだが maxGap 秒を超えたら null */
export function play(p, t, how, maxGap = Infinity) {
  let a = 0, b = p.length - 1; if (b < 1 || t < p[0][0] || t > p[b][0]) return null;
  while (b - a > 1) { const m = (a + b) >> 1; if (p[m][0] <= t) a = m; else b = m; }
  return p[b][0] - p[a][0] > maxGap ? null : how(p[a], p[b], t);
}
const AREA = (la, lo) => (la > 15 && lo < -50 ? '北米' : la <= 15 && lo < -30 ? '中南米' : la > 35 && lo < 45 ? '欧州' : lo < 65 ? 'アフリカ・中東' : la > -10 ? 'アジア' : 'オセアニア');

export function start(every) {
  let n = 0, used = 0; const bins = new Map(), pts = { raw: 0, before: 0, after: 0, fine: 0 };
  const put = (k, m, ft) => { if (!bins.has(k)) bins.set(k, [[], []]); const b = bins.get(k); b[0].push(m); if (ft !== null) b[1].push(ft); };
  return {
    add(raw, f) {
      if (n++ % every) return; used++;
      const before = open(pack(oldSimplify(raw))), after = open(f.p), runs = f.fine.map(openFine);
      pts.raw += raw.length; pts.before += before.length; pts.after += after.length; pts.fine += runs.reduce((x, r) => x + r.length, 0);
      for (const q of raw) {
        const band = q[3] === 0 ? '地上' : q[3] !== null && q[3] < 10000 ? '1万ft未満' : '1万ft以上', area = AREA(q[1], q[2]);
        const c = play(after, q[0], line);
        let z = null; for (const r of runs) if ((z = play(r, q[0], between, FINE_GAP))) break;
        for (const [name, e] of [['before', play(before, q[0], line)], ['after', c], ['zoom', z || c]]) {
          if (!e) continue;
          const m = meters(e[0], e[1], q[1], q[2]), ft = e[2] === null || q[3] === null ? null : Math.abs(e[2] - q[3]);
          put(name + '|' + band + '|全部', m, ft); if (band === '1万ft未満') put(name + '|' + band + '|' + area, m, ft);
        }
      }
    },
    write(file, out) {
      const at = (a, r) => (a.length ? Math.round(a[Math.min(a.length - 1, Math.floor(a.length * r))]) : null), rows = [];
      for (const [k, [m, ft]] of bins) { m.sort((a, b) => a - b); ft.sort((a, b) => a - b); const [when, band, area] = k.split('|'); rows.push({ when, band, area, n: m.length, m50: at(m, 0.5), m90: at(m, 0.9), m99: at(m, 0.99), ft50: at(ft, 0.5), ft90: at(ft, 0.9) }); }
      rows.sort((a, b) => (a.band + a.area).localeCompare(b.band + b.area) || a.when.localeCompare(b.when));
      const gz = (d) => { let n = 0, sum = 0, max = 0, name = ''; const walk = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const f = path.join(x, e.name); if (e.isDirectory()) walk(f); else { const s = zlib.gzipSync(fs.readFileSync(f)).length; n++; sum += s; if (s > max) { max = s; name = path.relative(out, f); } } } }; walk(path.join(out, d)); return { files: n, gzMB: +(sum / 1048576).toFixed(1), gzMaxKB: Math.round(max / 1024), max: name }; };
      const size = Object.fromEntries(['hours', 'tracks', 'fine'].map((d) => [d, gz(d)]));
      fs.writeFileSync(file, JSON.stringify({ flights: used, pts, size, rows }, null, 1));
      console.log('測った便', used, '・点', JSON.stringify(pts)); console.log('大きさ（圧縮後）', JSON.stringify(size));
      for (const r of rows) console.log(`MEASURE ${r.band} ${r.area} ${r.when} n=${r.n} 位置m ${r.m50}/${r.m90}/${r.m99} 高度ft ${r.ft50}/${r.ft90}`);
    },
  };
}
