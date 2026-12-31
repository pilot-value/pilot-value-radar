#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   test-convert.mjs — convert.mjs の「便の切り方」と「日付またぎのつなぎ」を、小さい作り物の記録で確かめる

   使い方
     node test-convert.mjs                       このフォルダの convert.mjs を確かめる
     node test-convert.mjs --script <convert.mjs>   別の convert.mjs を確かめる（直す前の台本で落ちることを見る用。estimate.mjs が隣に要る）
     node test-convert.mjs --keep <フォルダ>      作り物の入力と出力を、そのフォルダに残す（既定は一時フォルダに作って消す）
     node test-convert.mjs --verbose             convert.mjs の出力も出す

   ネットを使わない・本物の記録を使わない。作り物の空港・会社・路線表・機体の記録を作り、
   convert.mjs を通しで2回（前の日 → その日）流して、書き出された tracks / hours / index.json を読む。
   convert.mjs は同じ node の中で読み込む（別の node を起こさない）。

   作り物の世界（全部、赤道の上・太平洋のまんなか。実在の空港・会社・便名ではない）
     会社記号 ZZZ ／ 空港 ZQA（西の端）・ZQB（その東 約670km・着陸が受信できない空港の役）・ZQC（ずっと東・長い便の行き先）
     点は30秒おき。便名は4点に1回しか付かない（本物の記録も、ほとんどの点は p[8] が null）
   ═══════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const SCRIPT = path.resolve(arg('--script', path.join(HERE, 'convert.mjs')));
const KEEP = arg('--keep'), VERBOSE = process.argv.includes('--verbose');
const NODE = process.argv[0], ARGV0 = process.argv.slice();

const DAY = '2030-01-02', PREV = '2030-01-01';
const D0 = Date.parse(DAY + 'T00:00:00Z') / 1000, P0 = D0 - 86400;
const KM_DEG = 111.195;                                    // 赤道の上の経度1度（km）
const T = (s) => { const [h, m, x = 0] = s.split(':').map(Number); return h * 3600 + m * 60 + x; };
const hms = (t) => { const s = ((t % 86400) + 86400) % 86400; return (t < 0 ? '前日 ' : '') + [Math.floor(s / 3600), Math.floor(s % 3600 / 60), s % 60].map((x) => String(x).padStart(2, '0')).join(':'); };

/* ---- 作り物の入力 */
const AIRPORTS = [['ZQA', 'ZZQA', 0, -160], ['ZQB', 'ZZQB', 0, -154], ['ZQC', 'ZZQC', 0, -100.12]];
const airportsJs = `(function (w) {
  var P = '${AIRPORTS.map(([i, c, la, lo]) => `${i}|${c}|${Math.round(la * 100)}|${Math.round(lo * 100)}||`).join(';')}';
  var M = null;
  w.PV_AIRPORT_GEO = function (code) {
    if (!M) { M = {}; P.split(';').forEach(function (s) { var f = s.split('|'), o = { iata: f[0], lat: +f[2] / 100, lon: +f[3] / 100 }; M[f[0]] = o; if (f[1]) M[f[1]] = o; }); }
    return M[String(code || '').toUpperCase()] || null;
  };
}(typeof window !== 'undefined' ? window : globalThis));
`;
const routesCsv = 'Callsign,Code,Number,AirlineCode,AirportCodes\nZZZ301,ZZZ,301,ZZZ,ZZQA-ZZQC\n';

/* 1機の1日の記録を組む。seg(始まり, 終わり, 始まりの経度, 速さ km/h（東が正）, 高度の始まり, 終わり, 便名, { first, mark })
   first ＝ その区間で便名が初めて付く点（0 始まり。既定 3 ＝ 4点目）。そこから4点に1回。mark ＝ 区間の最初の点に「新しい便」の印（flags の 2）を付ける */
function plane() {
  const trace = [];
  const api = {
    trace,
    seg(t0, t1, lon0, kmh, alt0, alt1, cs, { first = 3, mark = false } = {}) {
      let i = 0;
      for (let t = T(t0); t <= T(t1); t += 30, i++) {
        const k = T(t1) > T(t0) ? (t - T(t0)) / (T(t1) - T(t0)) : 0;
        const alt = alt0 === 'ground' ? 'ground' : Math.round(alt0 + (alt1 - alt0) * k);
        const lon = +(lon0 + kmh * (t - T(t0)) / 3600 / KM_DEG).toFixed(5);
        const heard = cs && i >= first && (i - first) % 4 === 0;
        trace.push([t, 0, lon, alt, null, null, mark && i === 0 ? 2 : 0, null, heard ? { flight: cs.padEnd(8) } : null]);
      }
      return api;
    },
    lon() { return trace[trace.length - 1][2]; },
  };
  return api;
}
const A = -160;                                            // ZQA の経度
/* 行って帰る便：ZQA を出て東へ、高度 19,000ft まで降りた所で聞こえなくなり、gap 分の空白のあと、6km 東で上昇中に聞こえ始めて西へ帰る。
   lateCs ＝ 帰りの頭で、前の便名のまま飛ぶ時間（分）。0 なら帰りの便名が4点目から付く */
function roundTrip(dep, gap, cs1, cs2, lateCs = 0) {
  const t = (min) => { const s = T(dep) + min * 60; return [Math.floor(s / 3600), Math.floor(s % 3600 / 60), s % 60].join(':'); };
  const p = plane();
  p.seg(t(0), t(4.5), A, 0, 'ground', 0, cs1, { mark: true });
  p.seg(t(5), t(25), A, 800, 0, 35000, cs1);
  p.seg(t(25.5), t(35), p.lon(), 800, 35000, 35000, cs1);
  p.seg(t(35.5), t(45), p.lon(), 800, 35000, 19000, cs1);
  const back = t(45 + gap), turn = p.lon() + 6 / KM_DEG;
  if (lateCs) {
    p.seg(back, t(45 + gap + lateCs - 0.5), turn, -800, 15000, 34000, cs1, { mark: true });
    p.seg(t(45 + gap + lateCs), t(45 + gap + lateCs + 20), p.lon(), -800, 34000, 34000, cs2);
  } else {
    p.seg(back, t(45 + gap + 10), turn, -800, 15000, 34000, cs2, { mark: true });
    p.seg(t(45 + gap + 10.5), t(45 + gap + 30), p.lon(), -800, 34000, 34000, cs2);
    p.seg(t(45 + gap + 30.5), t(45 + gap + 40), p.lon(), -800, 34000, 1000, cs2);
    p.seg(t(45 + gap + 40.5), t(45 + gap + 45), A, 0, 'ground', 0, cs2);
  }
  return p.trace;
}
const long = (hhmm) => A + 850 * (T(hhmm) - T('21:00')) / 3600 / KM_DEG;                 // 長い便（前の日 21:00 に ZQA を離陸・東へ 850km/h）
const longNext = (hhmm) => A + 850 * (T(hhmm) + 86400 - T('21:00')) / 3600 / KM_DEG;     // 同じ便の、次の日の時刻での経度

/* ⑨ 減速しながらまっすぐ降りる便：30,000ft・450kt から 25分で 0ft・140kt（10秒おき・速さと向きつき）。
   形だけを見る間引き（2026-12-28 まで）は、まっすぐなので途中の点をほとんど捨て、再生の位置が何 km もずれた。
   低い所で経度 −145（升目の境）をまたぐ */
const DECEL = 1500, KMS = 1.852 / 3600, slowKm = (s) => (450 * s - (310 / DECEL) * s * s / 2) * KMS, slowKt = (s) => 450 - 310 * s / DECEL;
const LON9 = -145 - (slowKm(DECEL) - 25) / KM_DEG;
const slow9 = () => { const tr = []; for (let s = 0; s <= DECEL; s += 10) tr.push([T('6:00') + s + 0.4, 0, +(LON9 + slowKm(s + 0.4) / KM_DEG).toFixed(6), Math.round(30000 * (1 - s / DECEL)) || 'ground', +slowKt(s).toFixed(1), 90, 0, null, s % 40 === 0 ? { flight: 'ZZZ601  ' } : null]); return tr; };

const today = {
  a00009: slow9(),
  /* ① 行って帰る便・空白25分・帰りの便名は空白のあと4点目で初めて付く（空白のあとの最初の点には「新しい便」の印。前後とも高いので fresh にはならない） */
  a00001: roundTrip('10:00', 25, 'ZZZ101', 'ZZZ102'),
  /* ② 同じ形で空白90分（直す前は estimate.mjs がこの空白を大圏で埋め、行きの便に推定の点が付いた） */
  a00002: roundTrip('14:00', 90, 'ZZZ111', 'ZZZ112'),
  /* ③ 本当に空の上で便名が変わる（空白なし）＝ 今までどおり、変わった便名が聞こえた点で切る */
  a00003: plane().seg('12:00', '12:39:30', -150, 800, 36000, 36000, 'ZZZ201').seg('12:40', '13:20', -150 + 800 * (40 / 60) / KM_DEG, 800, 36000, 36000, 'ZZZ202').trace,
  /* ④ 航路の途中の空白（48分で 640km 進んでいる＝降りていない）のすぐ後で便名が変わる ＝ 今までどおり */
  a00004: plane().seg('8:00', '8:30', -150, 800, 34000, 34000, 'ZZZ211').seg('9:18', '10:00', -150 + (400 + 640) / KM_DEG, 800, 34000, 34000, 'ZZZ212', { first: 2 }).trace,
  /* ⑤ 行って帰る便・空白40分・帰りの頭の10分は前の便名のまま（便名の入れ替えが遅れた）＝ 空白で切る */
  a00005: roundTrip('16:00', 40, 'ZZZ401', 'ZZZ402', 10),
  /* ⑥ 同じ形で、前の便名のまま40分飛んでから変わる（30分を超える）＝ 今までどおり、変わった点で切る */
  a00006: roundTrip('19:00', 40, 'ZZZ501', 'ZZZ502', 40),
  /* ⑦ 前の日から飛んでいる長い便の続き：0:05 から聞こえ、1:00〜4:00 は空白、ZQC に降りる */
  a00007: plane().seg('0:05', '1:00', longNext('0:05'), 850, 37000, 37000, 'ZZZ301')
    .seg('4:00', '4:30', longNext('4:00'), 850, 37000, 37000, 'ZZZ301')
    .seg('4:30:30', '4:50', longNext('4:30:30'), 850, 37000, 1000, 'ZZZ301')
    .seg('4:50:30', '4:55', -100.12, 0, 'ground', 0, 'ZZZ301').trace,
  /* ⑧ 前の日に ZQA へ降りた便と同じ便名が、0:10 に 100km 先の高い所で聞こえ始める ＝ つながない（前の日の便は降りている） */
  a00008: plane().seg('0:10', '0:50', A + 100 / KM_DEG, 800, 30000, 30000, 'ZZZ311').trace,
};
const yesterday = {
  /* ⑦ 20:55 から ZQA の地上・21:00 離陸・21:40〜22:55 は空白（1時間超＝推定で埋まる）・23:45 を最後に聞こえなくなる。
        路線表（ZZZ301 ＝ ZQA→ZQC）が到着地を埋め、estimate.mjs が 24:00 から 25:00 まで推定の点を足す
        （24:00 の点は、次の日の最初の点 0:05 より前 ＝ 写してしまうと、聞こえた点の間に推定の点が挟まる） */
  a00007: plane().seg('20:55', '20:59:30', A, 0, 'ground', 0, 'ZZZ301', { mark: true })
    .seg('21:00', '21:20', long('21:00'), 850, 0, 37000, 'ZZZ301')
    .seg('21:20:30', '21:40', long('21:20:30'), 850, 37000, 37000, 'ZZZ301')
    .seg('22:55', '23:45', long('22:55'), 850, 37000, 37000, 'ZZZ301').trace,
  /* ⑧ 東から来て 23:50 に ZQA へ降り、23:55 まで地上（到着地は記録から決まる） */
  a00008: plane().seg('23:00', '23:30', A + 800 * (50 / 60) / KM_DEG, -800, 30000, 30000, 'ZZZ311')
    .seg('23:30:30', '23:50', A + 800 * (19.5 / 60) / KM_DEG, -800, 30000, 500, 'ZZZ311')
    .seg('23:50:30', '23:55', A, 0, 'ground', 0, 'ZZZ311').trace,
};

/* ---- 書いて、流す */
const ROOT = KEEP ? path.resolve(KEEP) : fs.mkdtempSync(path.join(os.tmpdir(), 'radar-test-'));
const put = (rel, text) => { const f = path.join(ROOT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const codes = put('in/codes.txt', 'ZZZ\n');
const airports = put('in/airports.js', airportsJs);
put('in/routes/Z/ZZZ-all.csv', routesCsv);
for (const [dir, base, set] of [['in/traces-prev', P0, yesterday], ['in/traces', D0, today]]) {
  for (const [hex, trace] of Object.entries(set)) put(`${dir}/${hex.slice(-2)}/trace_full_${hex}.json`, JSON.stringify({ icao: hex, timestamp: base, r: 'N1' + hex.slice(-2).toUpperCase() + 'PV', t: 'T100', trace }));
}
let runs = 0; const logs = [];
async function convert(args) {
  const log = console.log;
  console.log = (...a) => { logs.push(a.join(' ')); if (VERBOSE) log('   |', ...a); };
  process.argv = [NODE, SCRIPT, ...args];
  try { await import(pathToFileURL(SCRIPT).href + '?run=' + (++runs)); } finally { console.log = log; process.argv = ARGV0; }
}
const common = ['--codes', codes, '--airports', airports, '--routes', path.join(ROOT, 'in/routes')];
fs.rmSync(path.join(ROOT, 'out'), { recursive: true, force: true });
await convert(['--traces', path.join(ROOT, 'in/traces-prev'), '--day', PREV, '--out', path.join(ROOT, 'out', PREV), ...common]);
await convert(['--traces', path.join(ROOT, 'in/traces'), '--day', DAY, '--out', path.join(ROOT, 'out', DAY), '--prev', path.join(ROOT, 'out', PREV), ...common]);

/* ---- 読む */
function read(day) {
  const dir = path.join(ROOT, 'out', day), t = {}, files = fs.readdirSync(path.join(dir, 'tracks')).sort();
  const boxes = files.map((n) => JSON.parse(fs.readFileSync(path.join(dir, 'tracks', n), 'utf8')));
  for (const b of boxes) for (const [cs, ls] of Object.entries(b.t)) t[cs] = ls;
  const hours = fs.readdirSync(path.join(dir, 'hours')).sort().map((n) => JSON.parse(fs.readFileSync(path.join(dir, 'hours', n), 'utf8')));
  return { t, boxes, files, hours, index: JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')) };
}
const now = read(DAY), prev = read(PREV);
const one = (set, cs) => { const ls = set.t[cs] || []; return ls.length === 1 ? { id: ls[0][0], o: ls[0][1], d: ls[0][2], p: ls[0][3], e: ls[0][4] } : null; };
const real = (p) => p.filter((q) => !q[4]);

let bad = 0;
function ok(name, cond, detail) { if (!cond) bad++; console.log((cond ? '  ✅ ' : '  ❌ ') + name + (!cond && detail ? '\n       ' + detail : '')); }
/* 便 cs の跡の、最初と最後の点の時刻（その日の秒）が思ったとおりか */
function ends(label, cs, first, last) {
  const f = one(now, cs);
  if (!f) { ok(`${label}：${cs} が1便だけ出ている`, false, `出ている数 ${(now.t[cs] || []).length}`); return null; }
  const a = f.p[0][0], z = f.p[f.p.length - 1][0];
  ok(`${label}：${cs} は ${hms(T(first))} に始まり ${hms(T(last))} に終わる`, a === T(first) && z === T(last), `実際は ${hms(a)} 〜 ${hms(z)}`);
  return f;
}

console.log(`\n確かめる台本: ${path.relative(process.cwd(), SCRIPT) || SCRIPT}`);
console.log('\n▼1 行って帰る便は、降りていられた空白で切る');
{
  const out = ends('① 空白25分', 'ZZZ101', '10:00', '10:45'), ret = ends('① 空白25分', 'ZZZ102', '11:10', '11:55');
  if (out && ret) ok('① 行きの最後は高い所（19,000ft）・帰りの最初も高い所（15,000ft）＝ 空白の前後で分かれた', out.p[out.p.length - 1][3] === 190 && ret.p[0][3] === 150);
  const out2 = ends('② 空白90分', 'ZZZ111', '14:00', '14:45'); ends('② 空白90分', 'ZZZ112', '16:15', '17:00');
  if (out2) ok('② 行きの便に、空白を埋めた推定の点が1つも付いていない', out2.p.every((q) => !q[4]), `推定の点 ${out2.p.filter((q) => q[4]).length}`);
  ends('⑤ 便名の入れ替えが10分遅れた便', 'ZZZ401', '16:00', '16:45'); ends('⑤ 便名の入れ替えが10分遅れた便', 'ZZZ402', '17:25', '17:55');
}
console.log('\n▼2 降りていない所では、今までどおり便名が変わった点で切る');
{
  ends('③ 空白なしで便名が変わる', 'ZZZ201', '12:00', '12:41'); ends('③ 空白なしで便名が変わる', 'ZZZ202', '12:41:30', '13:20');
  ends('④ 航路の途中の空白（48分で640km）のあと', 'ZZZ211', '8:00', '9:18:30'); ends('④ 航路の途中の空白（48分で640km）のあと', 'ZZZ212', '9:19', '10:00');
  ends('⑥ 前の便名のまま40分飛んでから変わる', 'ZZZ501', '19:00', '21:06'); ends('⑥ 前の便名のまま40分飛んでから変わる', 'ZZZ502', '21:06:30', '21:25');
}
console.log('\n▼3 日付をまたぐ便に、0時より前の跡が付く');
{
  const y = one(prev, 'ZZZ301'), f = one(now, 'ZZZ301');
  let z = y ? y.p.length - 1 : -1; while (z >= 0 && y.p[z][4]) z--;
  ok('⑦ 前の日：路線表が到着地を埋めている（ZQC・e の 2）＝ 記録では降りていない便', !!y && y.d === 'ZQC' && (y.e & 2) === 2 && y.o === 'ZQA' && !(y.e & 1), y && `o=${y.o} d=${y.d} e=${y.e}`);
  ok('⑦ 前の日：最後に聞こえたのは 23:45・その後ろに推定の点が 24:00 を超えて在る', !!y && z >= 0 && y.p[z][0] === T('23:45') && z < y.p.length - 1 && y.p[y.p.length - 1][0] > 86400 && y.p.slice(z + 1).every((q) => q[4] === 1), y && `最後に聞こえた点 ${hms(y.p[z][0])}・最後の点 ${y.p[y.p.length - 1][0]}`);
  ok('⑦ 前の日：途中の空白（21:40〜22:55）が推定の点で埋まっている', !!y && y.p.slice(0, z).some((q) => q[4] === 1));
  if (!y || !f) ok('⑦ その日：ZZZ301 が1便だけ出ている', false, `出ている数 ${(now.t.ZZZ301 || []).length}`);
  else {
    const before = f.p.filter((q) => q[0] < T('0:05'));
    const want = y.p.slice(0, z + 1).map((q) => (q[4] ? [q[0] - 86400, q[1], q[2], q[3], 1] : [q[0] - 86400, q[1], q[2], q[3]]));
    ok('⑦ その日：0時より前の聞こえた点が付いている（跡は前日 20:55 の ZQA の地上から始まる）', real(f.p)[0][0] === T('20:55') - 86400 && real(f.p)[0][3] === 0, `最初の聞こえた点 ${hms(real(f.p)[0][0])}`);
    ok('⑦ その日：0:05 より前の点 ＝ 前の日の聞こえた点（時刻だけ −86400）と、途中の空白を同じ場所に埋め直した推定の点', JSON.stringify(before) === JSON.stringify(want), `点の数 ${before.length} / ${want.length}`);
    ok('⑦ その日：前の日が到着地へ向けて足した推定の点（24:00〜）を写していない', !f.p.some((q) => q[0] > T('23:45') - 86400 && q[0] < T('0:05')), `間の点 ${JSON.stringify(f.p.filter((q) => q[0] > T('23:45') - 86400 && q[0] < T('0:05')))}`);
    ok('⑦ その日：途中の空白（前日 21:40〜22:55）の点は、推定の印（5つ目の 1）を持っている', before.filter((q) => q[0] > T('21:40') - 86400 && q[0] < T('22:55') - 86400).length > 0 && before.filter((q) => q[0] > T('21:40') - 86400 && q[0] < T('22:55') - 86400).every((q) => q[4] === 1));
    ok('⑦ その日：出発地は前の日の記録の ZQA（路線表から、の印は付かない）・到着地は記録の ZQC', f.o === 'ZQA' && f.d === 'ZQC' && f.e === 0, `o=${f.o} d=${f.d} e=${f.e}`);
  }
  ok('⑦ index.json の stitched（つないだ便の数）が 1', now.index.stitched === 1, `stitched=${now.index.stitched}`);
  const g = one(now, 'ZZZ311'), gy = one(prev, 'ZZZ311');
  ok('⑧ 前の日：ZQA に降りている（到着地は記録から・e の 2 は無い）・最後の点は 23:55', !!gy && gy.d === 'ZQA' && !(gy.e & 2) && gy.p[gy.p.length - 1][0] === T('23:55'), gy && `d=${gy.d} e=${gy.e}`);
  ok('⑧ その日：降りた便とはつながない（0:10 に始まり、0時より前の点が無い・出発地は空）', !!g && g.p[0][0] === T('0:10') && g.o === '', g && `最初の点 ${hms(g.p[0][0])} o=${g.o}`);
}
console.log('\n▼5 再生したときの位置が、元の記録から離れない');
{
  const f = one(now, 'ZZZ601'), true9 = (t) => LON9 + slowKm(t - T('6:00')) / KM_DEG;
  let worst = 0, hi = 0;
  if (f) for (let t = f.p[0][0]; t <= f.p[f.p.length - 1][0]; t += 5) {
    let i = 0; while (i + 2 < f.p.length && f.p[i + 1][0] <= t) i++;
    const a = f.p[i], b = f.p[i + 1], k = (t - a[0]) / (b[0] - a[0]);
    worst = Math.max(worst, Math.abs((a[2] + (b[2] - a[2]) * k) / 1000 - true9(t)) * KM_DEG * 1000);
    hi = Math.max(hi, Math.abs((a[3] + (b[3] - a[3]) * k) * 100 - 30000 * (1 - (t - T('6:00')) / DECEL)));
  }
  ok('⑨ 減速しながら降りる便：粗い段の位置のずれが 650m 以内・高度のずれが 400ft 以内', !!f && worst < 650 && hi < 400, `位置 ${Math.round(worst)}m・高度 ${Math.round(hi)}ft・点 ${f && f.p.length}`);
  const dir = path.join(ROOT, 'out', DAY, 'fine', '06'), names = fs.existsSync(dir) ? fs.readdirSync(dir).map((n) => n.replace('.json', '')).sort() : [];
  ok('⑨ 細かい段：低い所が2つの升目（経度 −145 の西と東）に分かれて出て、その名前が hours の fine に在る', names.length === 2 && JSON.stringify(now.hours[6].fine) === JSON.stringify(names), JSON.stringify([names, now.hours[6].fine]));
  let far = 0, seen = 0, first = Infinity, last = 0;
  if (names.length) {
    const { between } = await import('./thin.mjs');
    for (const n of names) for (const [id, v] of JSON.parse(fs.readFileSync(path.join(dir, n + '.json'), 'utf8')).f) {
      if (!f || id !== f.id) continue;
      const p = []; for (let i = 0; i < v.length; i += 6) p.push(v.slice(i, i + 6).map((x, c) => x + (i ? p[p.length - 1][c] : 0)));
      const q = p.map((x) => [x[0], x[1] / 1e5, x[2] / 1e5, x[3] * 25, x[4], x[5]]);
      first = Math.min(first, q[0][0]); last = Math.max(last, q[q.length - 1][0]);
      for (let i = 0; i + 1 < q.length; i++) for (let t = q[i][0]; t <= q[i + 1][0]; t++) { far = Math.max(far, Math.abs(between(q[i], q[i + 1], t)[1] - true9(t)) * KM_DEG * 1000); seen++; }
    }
  }
  ok('⑨ 細かい段：10,000ft より下のあいだ、位置のずれが 25m 以内・途中が抜けていない', seen >= last - first && last - first > 450 && far < 25, `ずれ ${Math.round(far)}m・${Math.round(last - first)}秒ぶん`);
}
{
  /* ページ（pay-radar.js の fineAt）も同じ式を持つ。向こうの検査 assert-pay-radar.mjs も、同じ入力でこの4つの答えを見る ＝ 片方だけ直すと、どちらかが落ちる */
  const { between } = await import('./thin.mjs'), a = [100, 51.47, -0.6, 2000, 140, 40], b = [125, 51.4785, -0.5745, 1500, 138, 85], c = [125, 51.4785, -0.5745, 1500, 300, 85];
  const got = [105, 112, 120].map((t) => between(a, b, t)).concat([between(a, c, 112)]).map((q) => q.map((x) => +x.toFixed(6)));
  ok('2点のあいだの曲線が、ページと取り決めた答えと同じ', JSON.stringify(got) === '[[51.472427,-0.596026,1900],[51.475438,-0.588904,1760],[51.477835,-0.579885,1600],[51.47408,-0.58776,1760]]', JSON.stringify(got));
}
console.log('\n▼4 書き出す形は今までと同じ');
{
  const pt = (q) => Array.isArray(q) && (q.length === 4 || (q.length === 5 && q[4] === 1)) && q.every(Number.isInteger);
  let shape = true, why = '';
  const fail = (s) => { shape = false; why = why || s; };
  for (const day of [prev, now]) {
    if (day.files.length !== 128 || day.hours.length !== 24) fail('tracks は128・hours は24');
    for (const b of day.boxes) {
      if (Object.keys(b).join() !== 'v,day,t' || b.v !== 1) fail('tracks の鍵');
      for (const [cs, ls] of Object.entries(b.t)) for (const L of ls) {
        if (L.length !== 6 || !/^(N1[0-9A-F]{2}PV)?$/.test(L[5]) || !Number.isInteger(L[0]) || typeof L[1] !== 'string' || typeof L[2] !== 'string' || !Number.isInteger(L[4]) || !L[3].every(pt)) fail('tracks の1便 ' + cs);
        if (L[3].some((q, i) => i && q[0] <= L[3][i - 1][0])) fail('点の時刻が前へ進んでいない ' + cs);
      }
    }
    for (const h of day.hours) {
      if (Object.keys(h).join() !== 'v,day,h,f,fine' || h.v !== 1) fail('hours の鍵');
      for (const f of h.f) if (f.length !== 7 || !Number.isInteger(f[0]) || typeof f[1] !== 'string' || typeof f[2] !== 'string' || typeof f[3] !== 'string' || typeof f[4] !== 'string' || !f[5].every(pt) || !Number.isInteger(f[6])) fail('hours の1便 ' + f[1]);
    }
    if (Object.keys(day.index).join() !== 'v,day,day0,generated,flights,stitched,filledO,filledD,estimated,perHour,src,license') fail('index.json の鍵 ' + Object.keys(day.index).join());
  }
  ok('tracks（128の箱・[番号, 出発, 到着, 点, e, 登録記号]）・hours（24・[番号, 便名, 機種, 出発, 到着, 点, e]）・index.json の鍵・点は整数4つか、5つ目が 1', shape, why);
  ok('登録記号は tracks の6つ目だけ（hours・fine・index には出ない）', now.boxes.some((b) => Object.values(b.t).flat().some((L) => /^N1/.test(L[5]))) && !now.hours.some((x) => /N1[0-9A-F]{2}PV/.test(JSON.stringify(x))));
  ok('機体の識別番号（作り物の a0000…）がどこにも書き出されていない', ![...now.boxes, ...now.hours, ...prev.boxes, ...prev.hours].some((x) => /a0000\d/.test(JSON.stringify(x))) && !/a0000\d/.test((fs.existsSync(path.join(ROOT, 'out', DAY, 'fine')) ? fs.readdirSync(path.join(ROOT, 'out', DAY, 'fine')) : []).map((h) => fs.readdirSync(path.join(ROOT, 'out', DAY, 'fine', h)).map((n) => fs.readFileSync(path.join(ROOT, 'out', DAY, 'fine', h, n), 'utf8')).join('')).join('')));
}

console.log('\n▼6 止まっていた所（stands.mjs）');
{
  const { episodes, rest } = await import('./stands.mjs'), G = (t, la, lo, gs = 0, trk = 90) => [t, la, lo, 0, gs, trk], air = (t) => [t, 5147000, -45000, 200, 160, 270];
  const A = { cs: 'BAW1', o: 'JFK', d: 'LHR', beg: 0, end: 4000, f: [air(3000), G(3600, 5147000, -45400, 20), G(3900, 5147100, -45800, 8), G(3960, 5147200, -46000, 0, 180), G(4000, 5147201, -46001, 0, 180)] };
  const B = { cs: 'BAW2', o: 'LHR', d: 'JFK', beg: 9000, end: 30000, f: [G(9000, 5147202, -46000, 0, 181), G(9300, 5147203, -46001, 0, 181), G(9330, 5147300, -46100, 5, 181), air(10000)] };
  const mid = episodes([A, B]).find((e) => e.b === 'BAW2');
  ok('降りた便と次に出た便のあいだが、止まっていた時間になる（着いた便名・出た便名・場所・向き）', !!mid && mid.ap === 'LHR' && mid.a === 'BAW1' && mid.b === 'BAW2' && mid.t0 === 3960 && mid.t1 === 9300 && mid.hd === 181 && Math.abs(mid.at[0] - 5147202) < 3, JSON.stringify(mid));
  ok('その日の最初の便が地上から始まれば、0時から止まっていた', episodes([B])[0]?.t0 === 0 && episodes([B])[0]?.t1 === 9300, JSON.stringify(episodes([B])[0]));
  const C = { ...A, cs: 'BAW3', f: [air(3000), G(3600, 5147000, -45400, 90)] };
  ok('滑走路で聞こえなくなった便は、走っていた点を「止まっていた場所」にしない（場所は 0 で出す）', rest(C.f, false).moving && episodes([C]).every((e) => e.at[0] === 0), JSON.stringify(episodes([C])));
}

if (!KEEP) fs.rmSync(ROOT, { recursive: true, force: true });
if (bad && !VERBOSE) console.log('\n--- convert.mjs の出力\n' + logs.map((l) => '   | ' + l).join('\n'));
console.log(bad ? `\n❌ ${bad} 項目が落ちた` : '\n✅ 全部通った');
process.exit(bad ? 1 : 0);
