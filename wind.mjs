#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   wind.mjs — 上空の風（2027-01-02）
   受信機の届かない海の上で、「いまの便」の速さと道を出すための物。速さを一定と見なすと、太平洋の東行きは4時間で約300km ずれる（計画の通過時刻と比べた中央）。風を入れると約80km
   元 ＝ 米国の気象局（NOAA）の数値予報 GFS（1度の升目・パブリックドメイン）。要る枚だけを範囲指定で読む（1枚 約50KB）
   書き出し：<site>/wind.bin ＝ 先頭4バイト（見出しの長さ・ビッグエンディアン）＋ 見出し（JSON）＋ 風（m/s を丸めた Int8・時刻 → 高さ300/250/200hPa → u, v の順・2度の升目）＋ 陸（1バイトに1升目・1＝陸）
   使い方： node wind.mjs --site site
   ═══════════════════════════════════════════════════════════════ */
import fs from 'node:fs'; import path from 'node:path';
export const LEV = [300, 250, 200], STEP = 6, LAST = 48;
/* GRIB2 の1枚を読む。形は「複合圧縮＋差分」（5.3）・「複合圧縮」（5.2）・「単純圧縮」（5.0）。知らない形・欠けた値は、黙って進めずに止まる */
export function grib(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), sm16 = (o) => { const v = dv.getUint16(o); return v & 0x8000 ? -(v & 0x7fff) : v; }; if (String.fromCharCode(...u8.slice(0, 4)) !== 'GRIB' || u8[7] !== 2) throw new Error('GRIB2 ではない');
  let o = 16, g = null, s5 = 0;
  while (o < u8.length - 4) {
    const len = dv.getUint32(o), n = u8[o + 4]; if (len < 5) throw new Error('節の長さ');
    if (n === 3) { if (u8[o + 71]) throw new Error('並び順 ' + u8[o + 71]); g = { nx: dv.getUint32(o + 30), ny: dv.getUint32(o + 34), la1: dv.getInt32(o + 46) / 1e6, lo1: dv.getInt32(o + 50) / 1e6 }; }
    if (n === 5) s5 = o; if (n === 6 && u8[o + 5] !== 255) throw new Error('欠けた升目がある'); if (n === 7) return { ...g, v: data(o) }; o += len;
  }
  throw new Error('値の節が無い');
  function data(s7) {
    const s = s5, N = dv.getUint32(s + 5), tpl = dv.getUint16(s + 9), R = dv.getFloat32(s + 11), K = 2 ** sm16(s + 15), T = 10 ** sm16(s + 17), nb = u8[s + 19], X = new Float64Array(N); let bp = (s7 + 5) * 8;
    const bits = (k) => { let v = 0; for (let i = 0; i < k;) { const b = bp & 7, t = Math.min(8 - b, k - i); v = v * 2 ** t + ((u8[bp >> 3] >> (8 - b - t)) & ((1 << t) - 1)); bp += t; i += t; } return v; }, pad = () => { bp = (bp + 7) & ~7; }, out = () => Float32Array.from(X, (x) => (R + x * K) / T);
    if (tpl === 0) { for (let i = 0; i < N; i++) X[i] = bits(nb); return out(); } if (tpl !== 2 && tpl !== 3) throw new Error('圧縮の形 ' + tpl); if (u8[s + 22]) throw new Error('欠けた値がある');
    const NG = dv.getUint32(s + 31), rw = u8[s + 35], bw = u8[s + 36], rl = dv.getUint32(s + 37), il = u8[s + 41], last = dv.getUint32(s + 42), bl = u8[s + 46], ord = tpl === 3 ? u8[s + 47] : 0, oc = tpl === 3 ? u8[s + 48] : 0;
    const sgn = () => { const v = bits(oc * 8), h = 2 ** (oc * 8 - 1); return v >= h ? h - v : v; }, iv = []; for (let i = 0; i < ord; i++) iv.push(sgn()); const mn = ord ? sgn() : 0, col = (k, f) => { const a = Array.from({ length: NG }, () => f(bits(k))); pad(); return a; };
    const gr = col(nb, (x) => x), gw = col(bw, (x) => x + rw), gl = col(bl, (x) => x * il + rl); gl[NG - 1] = last; let n = 0; for (let i = 0; i < NG; i++) for (let j = 0; j < gl[i]; j++) X[n++] = gr[i] + (gw[i] ? bits(gw[i]) : 0); if (n !== N) throw new Error(`値の数 ${n}/${N}`);
    for (let i = 0; i < ord; i++) X[i] = iv[i]; if (ord) for (let i = ord; i < N; i++) X[i] += mn + (ord === 1 ? X[i - 1] : 2 * X[i - 1] - X[i - 2]); return out();
  }
}
const url = (run, fh) => { const d = new Date(run * 1000).toISOString(); return `https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.${d.slice(0, 10).replace(/-/g, '')}/${d.slice(11, 13)}/atmos/gfs.t${d.slice(11, 13)}z.pgrb2.1p00.f${String(fh).padStart(3, '0')}`; };
const get = async (u, h, n = 0) => { try { const r = await fetch(u, { headers: h, signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r; } catch (e) { if (n > 2 || /40[34]/.test(e.message)) throw e; await new Promise((z) => setTimeout(z, 2000 * (n + 1))); return get(u, h, n + 1); } };
/* 1つの時刻の、要る枚だけ */
export async function sheets(run, fh, want) {
  const u = url(run, fh), L = (await (await get(u + '.idx')).text()).trim().split('\n').map((x) => x.split(':'));
  return Promise.all(want.map(async ([v, lev]) => { const i = L.findIndex((x) => x[3] === v && x[4] === lev); if (i < 0) throw new Error('無い：' + v + ' ' + lev); const r = await get(u, { Range: `bytes=${L[i][1]}-${i + 1 < L.length ? L[i + 1][1] - 1 : ''}` }); if (r.status !== 206) throw new Error('範囲指定が効かない'); const g = grib(await r.arrayBuffer()); if (g.nx !== 360 || g.ny !== 181 || g.la1 !== 90 || g.lo1 !== 0) throw new Error('升目の形'); return g.v; }));
}
/* いちばん新しい、最後の時刻まで出そろっている予報。now ＝ 秒 */
export async function newest(now) { for (let k = 0; k < 6; k++) { const run = (Math.floor(now / 21600) - k) * 21600; try { const r = await fetch(url(run, LAST) + '.idx', { method: 'HEAD', signal: AbortSignal.timeout(15000) }); if (r.ok) return run; } catch { /* 次の古い予報へ */ } } throw new Error('予報が見つからない'); }
export const half = (v) => { const O = []; for (let a = 0; a < 181; a += 2) for (let b = 0; b < 360; b += 2) O.push(v[a * 360 + b]); return O; };   // 1度 → 2度の升目
export function check(u) { let m = 0, w = 0, n = 0; u.forEach((x, i) => { if (!Number.isFinite(x)) throw new Error('数でない値'); m = Math.max(m, Math.abs(x)); const la = 90 - Math.floor(i / 360); if (Math.abs(la) >= 30 && Math.abs(la) <= 50) { w += x; n++; } }); if (m < 40 || m > 140 || w / n < 5) throw new Error(`風の値がおかしい：最大 ${m.toFixed(0)}・中緯度の平均 ${(w / n).toFixed(1)} m/s`); }   // 中緯度の上空は、必ず西風が勝つ

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const i = process.argv.indexOf('--site'), SITE = i >= 0 ? process.argv[i + 1] : 'site', run = await newest(Date.now() / 1000), D = []; let land = null;
  for (let fh = 0; fh <= LAST; fh += STEP) { const A = await sheets(run, fh, [...LEV.flatMap((l) => [['UGRD', l + ' mb'], ['VGRD', l + ' mb']]), ...(fh ? [] : [['LAND', 'surface']])]); if (!fh) land = Uint8Array.from(half(A.pop()), (x) => (x >= 0.5 ? 1 : 0)); A.forEach((v, k) => { if (k % 2 === 0) check(v); D.push(Int8Array.from(half(v), (x) => Math.max(-127, Math.min(127, Math.round(x))))); }); }
  const share = land.reduce((a, b) => a + b, 0) / land.length; if (share < 0.25 || share > 0.45) throw new Error('陸の割合 ' + share.toFixed(2));
  const head = Buffer.from(JSON.stringify({ v: 1, run, t0: run, step: STEP * 3600, n: LAST / STEP + 1, lev: LEV, nx: 180, ny: 91, src: 'NOAA/NWS GFS (public domain)' })), len = Buffer.alloc(4); len.writeUInt32BE(head.length);
  const B = Buffer.concat([len, head, ...D.map((x) => Buffer.from(x.buffer)), Buffer.from(land.buffer)]); fs.mkdirSync(SITE, { recursive: true }); fs.writeFileSync(path.join(SITE, 'wind.bin'), B); console.log('上空の風', new Date(run * 1000).toISOString(), 'から', LAST, '時間先まで', (B.length / 1e6).toFixed(2) + 'MB・陸', share.toFixed(2));
}
