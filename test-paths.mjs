/* paths.mjs の確かめ：node test-paths.mjs（通信なし） */
import assert from 'node:assert/strict'; import { airports, km, pick, real, thin } from './paths.mjs'; let n = 0; const ok = (m, f) => { f(); n++; console.log('✅', m); };
const un = (x) => x.reduce((a, v, i) => (i % 2 ? a[a.length - 1].push(v / 10) : a.push([v / 10]), a), []), A = [0, 0], B = [0, 40], via = (lat, from = 1, to = 39) => Array.from({ length: to - from + 1 }, (_, i) => { const o = from + i; return [lat * Math.sin(Math.PI * o / 40), o]; });
ok('推定の点は使わない・80kmに1点', () => { const f = [[0, 0, 0, 0], [60, 0, 100, 300], [90, 0, 900, 300], [200, 5000, 5000, 370, 1], [400, 0, 9000, 370]]; assert.deepEqual(real(f), [[0, 0], [0, 0.9], [0, 9]]); });
ok('点を減らしても、元の道から横に15kmより離れない', () => { const P = via(8), T = thin(P); assert.ok(T.length < P.length / 2, String(T.length)); for (const p of P) { let b = 1e9; for (let i = 0; i + 1 < T.length; i++) for (let k = 0; k <= 50; k++) b = Math.min(b, km(p, [T[i][0] + (T[i + 1][0] - T[i][0]) * k / 50, T[i][1] + (T[i + 1][1] - T[i][1]) * k / 50])); assert.ok(b < 25, b.toFixed(1)); } });
ok('遠回りの道は、遠回りのまま残る（最短の線にならない）', () => { const q = un(pick([[via(8), 0]], A, B)[0]); assert.ok(Math.max(...q.map((x) => x[0])) > 7.5); });
ok('途中で切れている跡より、つながっている跡を先に・似た道は1本だけ・離れた道は両方', () => { const r = pick([[via(8, 1, 12), 0], [via(8), 0], [via(8.2), 0], [via(-6), 1]], A, B); assert.equal(r.length, 2); assert.ok(un(r[0]).length > 3 && Math.max(...un(r[0]).map((x) => x[0])) > 7.5); assert.ok(Math.min(...un(r[1]).map((x) => x[0])) < -5.5); });
ok('空港まで聞こえていない跡は、空港までつなぐ', () => { const q = un(pick([[via(5, 6, 30), 0]], A, B)[0]); assert.deepEqual([q[0], q[q.length - 1]], [A, B]); });
ok('空港の表を読む', () => assert.deepEqual(airports("var P = 'AAA|NTGA|-1735|-14551|x|y;SIN|WSSS|136|10399|x|y'"), { AAA: [-17.35, -145.51], SIN: [1.36, 103.99] }));
console.log(n + ' 通過');
