#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   convert.mjs — PAY RADAR（pilot-value.com/pay-radar.html）が読む「前の日の空」を作る
   元＝ adsb.lol の globe_history（前日の全機の跡・ODbL 1.0）。毎日1回、GitHub の自動の仕組みが流す。

   何をするか
     1) 展開した traces/（機体ごとの1日の跡・gzip の JSON）を1つずつ読む
     2) 便ごとに分け、便名の頭3文字（ICAO の会社記号）が PILOT VALUE の会社の表に在る便だけ残す
     3) 出発・到着の空港を「実際に飛び立った・降りた場所」から決める（地上か低い高度の点 → 20km 以内の空港）
     4) 跡を間引く（再生したときの位置と高度が、元の点から決めた幅に収まる範囲で・10分に1点は残す。thin.mjs）
     5) 受信の届かない所（海の上）を大圏で推定する（estimate.mjs。点の5つ目が 1 ＝ 推定。ページは「推定の位置」と書き、跡の線を引かない）
     6) 書き出す
          hours/HH.json   その UTC の時間（HH）に飛んでいた便と、その時間の前後3分の跡（地図を動かす用）
          tracks/BB.json  便名ごとの1日の跡の全部（押したときに読む用・便名から決まる128の箱）
          fine/HH/升目.json  10,000ft より下の細かい跡（5度の升目ごと・空港まで寄ったときに読む用）。在る升目の名前は hours/HH.json の fine に書く
          index.json      日付・便の数・出どころ
   守ること
     ・機体の識別番号（hex）は書き出さない。登録記号は tracks の各便の6つ目だけに入れる（2026-12-30 オーナー決定。3D の胴体に本物の番号を描く・特別塗装をその機体にだけ付ける）。
       乗っている人とは結ばない。
     ・出どころ（adsb.lol・ODbL）を index.json と README に必ず書く。書き出した表も ODbL。
   使い方
     node convert.mjs --traces <traces のフォルダ> --day 2026-12-04 --codes <pay-radar-codes.txt> --airports <pv-airport-geo.js> --out <出力> [--prev <前の日の出力>]
     （--codes と --airports は URL でもよい）
     --prev を渡すと、日付をまたいで飛んでいた便（UTC の0時より前に出発）を前の日の跡とつなぎ、出発地と跡の頭を入れる
     --routes に VRS standing-data（CC0）の routes/schema-01 のフォルダを渡すと、受信機の届かない所で出発・到着が聞こえなかった便を、
       便名の路線表で埋める。★跡が2つの空港を結ぶ大圏の近くを、その向きに飛んでいる便だけ（合わない・候補が2つ以上なら埋めない）。
       埋めた側には印（e の 1＝出発・2＝到着）を付け、ページは「便名の登録から」と書く（記録と言わない）。e の 4 は、非常事態の番号（7700）を出した便。
       記録の空港が路線表の空港から20km以内（同じ街の古い空港など）なら、路線表の空港にそろえる
   ═══════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { estimate } from './estimate.mjs';
import { dropSpikes, toSeconds, coarse, fine, COARSE } from './thin.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const TRACES = arg('--traces'), DAY = arg('--day'), OUT = arg('--out', 'out'), PREV = arg('--prev'), ROUTES = arg('--routes');
const CODES = arg('--codes', 'https://pilot-value.com/pay-radar-codes.txt');
const AIRPORTS = arg('--airports', 'https://pilot-value.com/pv-airport-geo.js');
if (!TRACES || !/^\d{4}-\d{2}-\d{2}$/.test(DAY || '')) { console.error('使い方: --traces <dir> --day YYYY-MM-DD'); process.exit(2); }
const DAY0 = Date.parse(DAY + 'T00:00:00Z') / 1000;

const load = async (src) => {
  if (!/^https?:/.test(src)) return fs.readFileSync(src, 'utf8');
  const r = await fetch(src);
  if (!r.ok) throw new Error(`読めない（${r.status}）: ${src}`);
  return r.text();
};

/* ---- 会社記号の一覧（1行に1つ） */
const KEEP = new Set((await load(CODES)).split(/\s+/).filter((c) => /^[A-Z]{3}$/.test(c)));
if (!KEEP.size || (/^https?:/.test(CODES) && KEEP.size < 500)) throw new Error(`会社記号が ${KEEP.size} しか無い: ${CODES}`);

/* ---- 空港（IATA の付いた空港だけ・1度ごとの升目で引く） */
const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(await load(AIRPORTS), ctx);
const G = ctx.window.PV_AIRPORT_GEO;
const grid = new Map(), byIcao = new Map();
{
  /* pv-airport-geo.js は関数だけを出すので、中の表の「IATA|ICAO|緯度×100|経度×100|」を全部拾ってから関数で引く。
     ★空港名に「'」が入っている（Martha's Vineyard など）ので、文字列の引用符で切り出さない（2026-12-05 に約300空港しか読めなかった） */
  const src = await load(AIRPORTS);
  for (const c of src.matchAll(/(?:^|[;'"])([A-Z]{3})\|([A-Z0-9]{0,4})\|-?\d+\|-?\d+\|/g)) {
    const a = G(c[1]); if (!a) continue;
    if (c[2] && !byIcao.has(c[2])) byIcao.set(c[2], a);
    const k = Math.floor(a.lat) + ',' + Math.floor(a.lon);
    if (!grid.has(k)) grid.set(k, []);
    if (!grid.get(k).includes(a)) grid.get(k).push(a);
  }
}
console.log('空港', [...grid.values()].reduce((n, v) => n + v.length, 0));
const RAD = Math.PI / 180;
const km = (la1, lo1, la2, lo2) => { const a = Math.sin((la2 - la1) * RAD / 2) ** 2 + Math.cos(la1 * RAD) * Math.cos(la2 * RAD) * Math.sin((lo2 - lo1) * RAD / 2) ** 2; return 12742 * Math.asin(Math.min(1, Math.sqrt(a))); };
function airportNear(lat, lon, maxKm = 20) {
  let best = null, bd = maxKm;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    for (const a of grid.get((Math.floor(lat) + dy) + ',' + (Math.floor(lon) + dx)) || []) {
      const d = km(lat, lon, a.lat, a.lon); if (d < bd) { bd = d; best = a; }
    }
  }
  return best ? best.iata : null;
}

/* ---- 便名が変わった所で切るとき、どこで切るか（2026-12-21）
   着陸が受信できない空港で折り返す便は、空白の前後がどちらも高いので下の fresh では切れず、帰りの便名が初めて聞こえた点で切っていた。
   便名（p[8] の flight）はほとんどの点に付いていないので、帰りの頭の何点かが行きの便に残り、行きの跡は空の途中で終わり、
   帰りの跡は空の途中から始まっていた（その空白を estimate.mjs が同じ便の空白として大圏で埋め、行きの便に本当は無い道まで付いた）。
   → その便の中を戻って「降りていられた空白」を探し、在ればそこで切る（空白の前＝前の便・空白の後ろ＝次の便）。
     降りていられた空白 ＝ 点の無い時間から、前後の2点の間を巡航の速さ（700km/h）で飛ぶ時間を引いても、20分以上余る空白。
       ★空白の長さだけで決めない。航路の途中で聞こえなかっただけの空白は、進んだ距離で時間を使い切るので当たらない
         ＝ 本当に空の上で便名が変わった便は、今までどおり変わった点で切る（跡が空白のぶんだけ消えない）。
     戻る範囲 ＝ 前の便名が最後に聞こえた点（heardAt）より後ろ。その後ろの点は、どちらの便の物か決める手がかりが無い。
       ★便名の入れ替えが遅れた便（折り返したあとも前の便名のまま飛び、空の上で直す）のために、
         変わり目の手前30分の中に在る空白は、前の便名が聞こえた後でも使う。
   pts ＝ いまの便の点・now ＝ 便名が変わった点 [秒, 緯度, 経度]。返すのは pts の添字（ここから後ろが次の便）。
   見つからないとき・変わった点のすぐ手前が空白のときは pts.length ＝ 今までと同じ所で切る */
const LAND_SPARE = 20 * 60, CRUISE_KM_S = 700 / 3600, LATE_CS = 30 * 60;
function turnedAt(pts, heardAt, now) {
  let b = now;
  for (let k = pts.length; k > 0; k--) {
    const a = pts[k - 1];
    if (k <= heardAt && now[0] - b[0] > LATE_CS) break;
    if (b[0] - a[0] - km(a[1], a[2], b[1], b[2]) / CRUISE_KM_S >= LAND_SPARE) return k;
    b = a;
  }
  return pts.length;
}

/* ---- 1機の1日の跡 → 便（leg）ごと */
function legs(obj) {
  const base = +obj.timestamp, out = [];
  let cur = null, cs = '';
  const close = () => { if (cur && cur.pts.length) out.push(cur); cur = null; };
  for (const p of obj.trace || []) {
    const t = base + +p[0], lat = p[1], lon = p[2];
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const flags = +p[6] || 0, ac = p[8];
    /* 区切るのは「新しい便が始まった」の印（flags の 2）と、便名の変わり目と、3時間を超える空白だけ。
       ★海の上などで受信が途切れる（30分以上）のは普通なので、そこでは切らない（2026-12-05 に長距離便が4つに割れた）。
       ★新しい便に入ったら便名を空に戻し、その便の中で最初に聞こえた便名を使う（前の便名を引きずらない） */
    /* ★空白の前後がどちらも高い所（10,000 フィート超）なら、海の上で聞こえなかっただけ ＝ 同じ便のまま
         （太平洋を渡る便は何時間も空白になる。2026-12-05 に UAL1 サンフランシスコ→シンガポールが3つに割れた） */
    const prev = cur && cur.pts[cur.pts.length - 1];
    const altNow = p[3] === 'ground' ? 0 : (typeof p[3] === 'number' ? p[3] : null);
    const low = (a) => a !== null && a !== undefined && a < 10000;
    const fresh = ((flags & 2) || (prev && t - prev[0] > 3 * 3600)) && (!prev || low(prev[3]) || low(altNow));
    if (fresh) cs = '';
    /* 非常事態の番号（7700）を出した便：3D で、滑走路の脇に消防車を置くための印（e の 4）。1点だけの打ち間違いは数えない */
    const sos = !!ac && typeof ac === 'object' && ac.squawk === '7700';
    const heard = ac && typeof ac === 'object' && typeof ac.flight === 'string' && ac.flight.trim() ? ac.flight.trim().toUpperCase() : '';
    /* ★便名が変わって切るときは、降りていられた空白まで戻り、空白の後ろの点を次の便へ移す（上の turnedAt）。
         h ＝ その便の便名が最後に聞こえた点の添字（fresh で切るときは今までどおり、点を移さない） */
    const changed = !!(cur && !fresh && cur.cs && heard && heard !== cur.cs);
    if (!cur || fresh || changed) {
      const tail = changed ? cur.pts.splice(turnedAt(cur.pts, cur.h, [t, lat, lon])) : [];
      close(); cur = { cs: '', h: -1, pts: tail };
    }
    if (heard) cs = heard;
    if (sos) cur.sos = (cur.sos || 0) + 1;
    if (!cur.cs && cs) cur.cs = cs;
    if (heard && heard === cur.cs) cur.h = cur.pts.length;
    const alt = p[3] === 'ground' ? 0 : (typeof p[3] === 'number' ? Math.max(0, p[3]) : null);   // 気圧の高い日は、降りる直前の高度が負になる ＝ 0 にそろえる（書き出しの −1 は「分からない」の印）
    cur.pts.push([t, lat, lon, alt, typeof p[4] === 'number' ? p[4] : null, typeof p[5] === 'number' ? p[5] : null]);
  }
  close();
  return out;
}

/* 粗い段の幅（ふだんは thin.mjs の COARSE。--coarse 高い所のm,ft,低い所のm,ft は、幅を決めるために測るときだけ） */
const WIDTH = arg('--coarse') ? (([hiM, hiFt, loM, loFt]) => ({ hiM, hiFt, loM, loFt }))(arg('--coarse').split(',').map(Number)) : COARSE;

/* ---- ずれを測る（--measure <書き先>。measure.mjs。ふだんの作り直しでは動かない） */
const measure = arg('--measure') ? (await import('./measure.mjs')).start(+arg('--every', 25)) : null;

/* ---- 読む */
const flights = [];
let files = 0, kept = 0;
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { walk(f); continue; }
    if (!/^trace_full_[0-9a-f~]+\.json$/i.test(e.name)) continue;
    files++;
    let buf = fs.readFileSync(f);
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
    let obj; try { obj = JSON.parse(buf.toString('utf8')); } catch { continue; }
    for (const L of legs(obj)) {
      const m = /^([A-Z]{3})([0-9][0-9A-Z]{0,4})$/.exec(L.cs || '');
      if (!m || !KEEP.has(m[1])) continue;
      const pts = L.pts;
      if (pts.length < 8 || pts[pts.length - 1][0] - pts[0][0] < 300) continue;
      if (!pts.some((q) => q[3] !== null && q[3] >= 1500)) continue;          // 空に上がっていない（駐機・地上走行だけ）は出さない
      const f0 = pts[0], f1 = pts[pts.length - 1];
      const o = (f0[3] !== null && f0[3] < 5000) ? airportNear(f0[1], f0[2]) : null;
      const d = (f1[3] !== null && f1[3] < 5000) ? airportNear(f1[1], f1[2]) : null;
      const base = toSeconds(dropSpikes(pts.map((q) => [q[0] - DAY0, q[1], q[2], q[3], q[4], q[5]])));
      const f = {
        cs: L.cs, ty: typeof obj.t === 'string' ? obj.t.slice(0, 4) : '', o, d, r: /^[A-Z0-9-]{3,10}$/.test(obj.r || '') ? obj.r : '',
        p: coarse(base, WIDTH).map(([t, la, lo, al]) => [t, Math.round(la * 1000), Math.round(lo * 1000), al === null ? -1 : Math.round(al / 100)]),
        /* 細かい段は1便で100点前後になる ＝ 小さい配列を何百万個も作らず、区間ごとに1本の数の列にする（6つで1点） */
        fine: fine(base).map((r) => Int32Array.from(r.flatMap(([t, la, lo, al, gs, trk]) => [t, Math.round(la * 1e5), Math.round(lo * 1e5), al === null ? -1 : Math.round(al / 25), gs === null ? -1 : Math.round(gs), trk === null ? -1 : Math.round(trk) % 360]))),
      };
      if (L.sos >= 3) f.e = 4;
      if (measure) measure.add(pts.map((q) => [q[0] - DAY0, q[1], q[2], q[3]]), f);
      flights.push(f);
      kept++;
    }
    if (files % 20000 === 0) console.log(`  ${files} 機 / 便 ${kept}`);
  }
}
walk(TRACES);
flights.forEach((f, i) => { f.id = i; });
console.log(`読んだ機体 ${files} ・残した便 ${kept}`);

/* ---- 日付をまたいだ便をつなぐ（前の日の出力の tracks から）
   前の日の終わり（23:30 より後）まで聞こえていて、まだ降りていない便と、この日の頭（0:30 まで）から飛んでいて出発の無い便を、
   同じ便名・1時間以内・300km 以内でつなぐ。出発地と跡の頭（時刻は −86400 秒）をこちらへ写す
   ★「まだ降りていない」＝ 到着地が無いか、在っても路線表で埋めた物（e の 2）。記録から決まった到着地だけが「降りた」の印。
       2026-12-21：到着地が在れば外していたので、路線表が到着地を埋めるようになってから、空にいる便まで「着いた便」として外れていた
       （12-19 はつないだ便が 17・0時に高い所にいたのにつながらなかった便が 4,328）。
   ★前の日の「最後の点」は、最後に聞こえた点（L.z）で見る。前の日は到着地へ向けて推定の点（5つ目が 1）を 25:00 まで足しているので、
       最後の点そのもので比べると、0時を過ぎた推定の位置とこの日の頭を比べることになり、合わない。
   ★写すのは聞こえた点だけ。前の日の推定の点は1つも写さない（途中の空白は、下の estimate がこの日の決まりで埋め直す）。
       写すと、推定の印（5つ目の 1）が落ちて、ページが推定の位置を記録の跡として線で描く */
let stitched = 0;
if (PREV && fs.existsSync(path.join(PREV, 'tracks'))) {
  const tail = new Map();
  for (const n of fs.readdirSync(path.join(PREV, 'tracks'))) {
    let j; try { j = JSON.parse(fs.readFileSync(path.join(PREV, 'tracks', n), 'utf8')); } catch { continue; }
    for (const [cs, ls] of Object.entries(j.t || {})) for (const L of ls) {
      const p = L[3]; if (!p || !p.length || (L[2] && !(L[4] & 2))) continue;
      let z = p.length - 1; while (z >= 0 && p[z][4]) z--;
      if (z < 0 || p[z][0] < 86400 - 1800) continue;
      if (!tail.has(cs)) tail.set(cs, []);
      tail.get(cs).push({ o: L[1], e: L[4], p, z });
    }
  }
  for (const f of flights) {
    if (f.o || f.p[0][0] > 1800) continue;
    const a = f.p[0];
    const L = (tail.get(f.cs) || []).find((L) => {
      const z = L.p[L.z], gap = a[0] + 86400 - z[0];
      return gap >= 0 && gap <= 3600 && km(z[1] / 1000, z[2] / 1000, a[1] / 1000, a[2] / 1000) < 300;
    });
    if (!L) continue;
    f.o = L.o || null;
    if (f.o && (L.e & 1)) f.e = (f.e || 0) | 1;
    f.p = L.p.filter((q) => !q[4]).map(([t, la, lo, al]) => [t - 86400, la, lo, al]).filter((q) => q[0] < a[0]).concat(f.p);
    stitched++;
  }
  console.log('日付をまたいでつないだ便', stitched);
}

/* ---- 聞こえなかった出発・到着を、便名の路線表（VRS standing-data・CC0）で埋める
   跡の点が全部、2つの空港を結ぶ大圏から（距離の15%・最低100km）以内にあり、A から B の向きへ進んでいる便だけ。
   すでに分かっている側と食い違う候補は使わない。合う候補がちょうど1つのときだけ埋める */
let filledO = 0, filledD = 0;
if (ROUTES && fs.existsSync(ROUTES)) {
  const route = new Map();
  for (const code of KEEP) {
    const f = path.join(ROUTES, code[0], code + '-all.csv');
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).slice(1)) {
      const c = line.split(','); if (c.length < 5 || !c[0] || !c[4]) continue;
      route.set(c[0], c[4].split('-'));
    }
  }
  console.log('路線表の便名', route.size);
  const V = (la, lo) => [Math.cos(la * RAD) * Math.cos(lo * RAD), Math.cos(la * RAD) * Math.sin(lo * RAD), Math.sin(la * RAD)];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  function fits(p, A, B) {
    const a = V(A.lat, A.lon), b = V(B.lat, B.lon), ab = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
    if (ab * 6371 < 50) return false;
    let n = cross(a, b); const nl = Math.hypot(...n); n = n.map((x) => x / nl);
    const tol = Math.max(100, 0.15 * ab * 6371) / 6371;
    const s = [];
    for (const q of p) {
      const v = V(q[1] / 1000, q[2] / 1000);
      const xt = Math.asin(Math.max(-1, Math.min(1, dot(v, n))));
      if (Math.abs(xt) > tol) return false;
      const along = Math.atan2(dot(cross(a, v), n), dot(a, v));          // A から B の向きに測った角度（後ろは負）
      s.push(along / ab);
    }
    if (s.some((x) => x < -0.05 || x > 1.05)) return false;
    return s[s.length - 1] - s[0] > 0.03;
  }
  /* 記録の空港と路線表の空港が20km以内（同じ街の古い空港と新しい空港など）なら、路線表の空港にそろえる。
     ★2026-12-05：降りる直前に聞こえなくなった便が、近くの閉じた空港（アテネの旧空港 HEW・ドーハの旧空港 DIA）に当たっていた */
  const close = (x, A) => { if (x === A.iata) return true; const a = x && G(x); return !!a && km(a.lat, a.lon, A.lat, A.lon) <= 20; };
  let fixed = 0;
  for (const f of flights) {
    const r = route.get(f.cs); if (!r) continue;
    const ok = [];
    for (let i = 0; i + 1 < r.length; i++) {
      const A = byIcao.get(r[i]), B = byIcao.get(r[i + 1]);
      if (!A || !B || A === B) continue;
      if (f.o && !close(f.o, A)) continue;
      if (f.d && !close(f.d, B)) continue;
      if (fits(f.p, A, B)) ok.push([A, B]);
    }
    if (ok.length !== 1) continue;
    const [A, B] = ok[0];
    if (!f.o) { f.o = A.iata; f.e = (f.e || 0) | 1; filledO++; } else if (f.o !== A.iata) { f.o = A.iata; fixed++; }
    if (!f.d) { f.d = B.iata; f.e = (f.e || 0) | 2; filledD++; } else if (f.d !== B.iata) { f.d = B.iata; fixed++; }
  }
  console.log('路線表で埋めた 出発', filledO, '到着', filledD, '・同じ街の空港にそろえた', fixed);
}

/* ---- 受信の届かない所（海の上）を大圏で推定（estimate.mjs・2026-12-06）
   推定した点は5つ目に 1 を持つ。ページは「推定の位置」と書き、跡の線を引かない */
const est = estimate(flights, G);
console.log('推定で埋めた 空白', est.gaps, '・聞こえなくなった先', est.fwd, '・聞こえる前', est.back);

/* ---- 書き出し */
fs.mkdirSync(path.join(OUT, 'hours'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'tracks'), { recursive: true });
/* 細かい段：その時間に掛かる点を、5度の升目ごとに分ける。升目の境をまたぐ便は、となりの1点も両方に入れる（境目で途切れない）。
   1便は [番号, [最初の点の6つ, 次の点との差の6つ, …]]。差で書くのは軽くするため（圧縮で約半分） */
const EDGE = 180;   // 1時間のファイルに入れる、前後の余分（秒）。ページは15秒ごとに時間の変わり目を見るので3分で足りる（2026-12-28 までは15分 ＝ 点の4分の1が余分だった）
const TILE = 5, tileOf = (la, lo) => Math.floor((la / 1e5 + 90) / TILE) + '_' + Math.floor((((lo / 1e5 + 180) % 360 + 360) % 360) / TILE);
let fineBytes = 0, fineFiles = 0, fineMax = 0;
function writeFine(h) {
  const a = h * 3600 - EDGE, b = (h + 1) * 3600 + EDGE, tiles = new Map();
  for (const f of flights) for (const r of f.fine) {
    const n = r.length / 6; if (r[0] > b || r[(n - 1) * 6] < a) continue;
    let i0 = 0; while (i0 + 1 < n && r[(i0 + 1) * 6] < a) i0++;
    let i1 = n - 1; while (i1 - 1 >= 0 && r[(i1 - 1) * 6] > b) i1--;
    for (let i = i0; i <= i1;) {
      const k = tileOf(r[i * 6 + 1], r[i * 6 + 2]);
      let j = i; while (j < i1 && tileOf(r[(j + 1) * 6 + 1], r[(j + 1) * 6 + 2]) === k) j++;
      const from = Math.max(i0, i - 1), to = Math.min(i1, j + 1), out = [];
      for (let q = from; q <= to; q++) for (let c = 0; c < 6; c++) out.push(q === from ? r[q * 6 + c] : r[q * 6 + c] - r[(q - 1) * 6 + c]);
      if (to > from) { if (!tiles.has(k)) tiles.set(k, []); tiles.get(k).push([f.id, out]); }
      i = j + 1;
    }
  }
  const dir = path.join(OUT, 'fine', String(h).padStart(2, '0')); fs.mkdirSync(dir, { recursive: true });
  for (const [k, f] of tiles) { const s = JSON.stringify({ v: 1, day: DAY, h, f }); fineBytes += s.length; fineFiles++; fineMax = Math.max(fineMax, s.length); fs.writeFileSync(path.join(dir, k + '.json'), s); }
  return [...tiles.keys()].sort();
}
const counts = [];
for (let h = 0; h < 24; h++) {
  const a = h * 3600 - EDGE, b = (h + 1) * 3600 + EDGE, list = [];
  for (const f of flights) {
    const p = f.p; if (p[0][0] > b || p[p.length - 1][0] < a) continue;
    let i0 = 0; while (i0 + 1 < p.length && p[i0 + 1][0] < a) i0++;
    let i1 = p.length - 1; while (i1 - 1 >= 0 && p[i1 - 1][0] > b) i1--;
    list.push([f.id, f.cs, f.ty, f.o || '', f.d || '', p.slice(i0, i1 + 1), f.e || 0]);
  }
  counts.push(list.length);
  fs.writeFileSync(path.join(OUT, 'hours', String(h).padStart(2, '0') + '.json'), JSON.stringify({ v: 1, day: DAY, h, f: list, fine: writeFine(h) }));
}
const bucket = (cs) => { let x = 0; for (const c of cs) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x % 128; };
const boxes = Array.from({ length: 128 }, () => ({}));
for (const f of flights) { const b = boxes[bucket(f.cs)]; (b[f.cs] = b[f.cs] || []).push([f.id, f.o || '', f.d || '', f.p, f.e || 0, f.r || '']); }
boxes.forEach((b, i) => fs.writeFileSync(path.join(OUT, 'tracks', String(i).padStart(3, '0') + '.json'), JSON.stringify({ v: 1, day: DAY, t: b })));
fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({
  v: 1, day: DAY, day0: DAY0, generated: new Date().toISOString(), flights: flights.length, stitched, filledO, filledD, estimated: est, perHour: counts,
  src: 'adsb.lol globe_history (ODbL 1.0) https://github.com/adsblol', license: 'ODbL-1.0',
}));
console.log('細かい段', fineFiles, '枚・合計', (fineBytes / 1048576).toFixed(0) + 'MB・最大の1枚', (fineMax / 1024).toFixed(0) + 'KB（圧縮前）');
if (measure) measure.write(arg('--measure'), OUT);
console.log('書いた:', OUT, '便', kept, '・1時間ごと', counts.join(' '));
