#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   count-splits.mjs — 公開中の hours のファイルから、跡の切れ方を数える（読むだけ。作り直しの前と後を比べる用）

   使い方
     node count-splits.mjs                          いま出ているいちばん新しい日の 00 時と 12 時（2ファイル・あわせて約7MB）
     node count-splits.mjs --day 2026-12-19 --hour 12
     node count-splits.mjs --file <hours の JSON> [--file <もう1つ>]   手元のファイルを数える（ネットを使わない）
     --site <URL>   読む先（既定は GitHub Pages）

   数えるもの
     A) 空の途中で割れた組 ── 同じ機体の続きの2便（番号が隣）で、前の便の「最後に聞こえた点」と次の便の「最初に聞こえた点」が
        15分以内・100km以内・どちらも 5,000ft 以上。1機の1回の飛行が、空の上で2本に分かれている形。
          ・便名が違う組 ＝ 便名の変わり目で切れた（行って帰る便が、帰りの便名が初めて聞こえた点で切れる、など）
          ・便名が同じ組 ＝ 同じ便が途中で2本に分かれた
          ・前の便の終わりの手前に空白が見える組 ＝ 折り返しの形（空白 ＝ 聞こえた点どうしが20分以上あく、または推定の点が挟まる）
        ★hours のファイルは、その時間の前後3分（2026-12-28 までは15分）の点しか持たない。数は「その時間の窓の中で見える組」。
     B) 日付またぎ（00 時のファイルだけ）
          ・0時より前の聞こえた点を持つ便 ＝ 前の日の跡とつながった便
          ・最初に聞こえた点が 0:00〜0:10 で 10,000ft 以上なのに、0時より前の聞こえた点が無い便 ＝ 前の日から飛んでいたのに、つながっていない便
     「聞こえた点」＝ 推定でない点（5つ目が 1 の点は、受信の届かない所を大圏で推定した点）
   ═══════════════════════════════════════════════════════════════ */
import fs from 'node:fs';

const all = (k) => process.argv.flatMap((a, i) => (a === k && process.argv[i + 1] ? [process.argv[i + 1]] : []));
const arg = (k, d) => all(k)[0] ?? d;
const SITE = arg('--site', 'https://pilot-value.github.io/pilot-value-radar').replace(/\/$/, '');
const NEAR_S = 900, NEAR_KM = 100, AIR = 50, HOLE_S = 1200;      // A) の線
const HEAD_S = 600, HIGH = 100;                                  // B) の線

const RAD = Math.PI / 180;
const km = (a, b) => { const la1 = a[1] / 1000, lo1 = a[2] / 1000, la2 = b[1] / 1000, lo2 = b[2] / 1000, h = Math.sin((la2 - la1) * RAD / 2) ** 2 + Math.cos(la1 * RAD) * Math.cos(la2 * RAD) * Math.sin((lo2 - lo1) * RAD / 2) ** 2; return 12742 * Math.asin(Math.min(1, Math.sqrt(h))); };
const lastHeard = (p) => { for (let i = p.length - 1; i >= 0; i--) if (!p[i][4]) return i; return -1; };
const firstHeard = (p) => { for (let i = 0; i < p.length; i++) if (!p[i][4]) return i; return -1; };

function count(j) {
  const F = j.f, byId = new Map(F.map((f) => [f[0], f]));
  const out = { day: j.day, h: j.h, flights: F.length, pairs: 0, diff: 0, same: 0, hole: 0 };
  for (const A of F) {
    const B = byId.get(A[0] + 1); if (!B) continue;
    const pa = A[5], ia = lastHeard(pa), ib = firstHeard(B[5]); if (ia < 0 || ib < 0) continue;
    const z = pa[ia], a = B[5][ib];
    if (Math.abs(a[0] - z[0]) > NEAR_S || z[3] < AIR || a[3] < AIR || km(z, a) > NEAR_KM) continue;
    out.pairs++; if (A[1] === B[1]) out.same++; else out.diff++;
    for (let k = ia; k > 0; k--) if (pa[k - 1][4] || pa[k][0] - pa[k - 1][0] >= HOLE_S) { out.hole++; break; }
  }
  if (j.h === 0) {
    out.stitched = 0; out.unstitched = 0;
    for (const f of F) {
      const p = f[5], i = firstHeard(p); if (i < 0) continue;
      if (p[i][0] < 0) out.stitched++;
      else if (p[i][0] <= HEAD_S && p[i][3] >= HIGH) out.unstitched++;
    }
  }
  return out;
}
function show(r) {
  const hh = String(r.h).padStart(2, '0');
  console.log(`\n${r.day} ${hh} 時（便 ${r.flights}）`);
  console.log(`  A) 空の途中で割れた組 ${r.pairs}（便名が違う ${r.diff}・便名が同じ ${r.same}）`);
  console.log(`       うち、前の便の終わりの手前に空白が見える組 ${r.hole}`);
  if (r.h === 0) {
    console.log(`  B) 前の日の跡とつながった便 ${r.stitched}`);
    console.log(`       0:00〜0:10 に高い所で聞こえ始めたのに、つながっていない便 ${r.unstitched}`);
  }
}

const files = all('--file');
if (files.length) {
  for (const f of files) show(count(JSON.parse(fs.readFileSync(f, 'utf8'))));
} else {
  const get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
  const day = arg('--day') || (await get(SITE + '/latest.json')).days[0];
  for (const h of String(arg('--hour', '0,12')).split(',')) show(count(await get(`${SITE}/${day}/hours/${String(+h).padStart(2, '0')}.json`)));
}
