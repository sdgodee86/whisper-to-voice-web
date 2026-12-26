/* 背景執行緒：載入模型、轉換聲音。訊息依序處理 */
'use strict';
importScripts('lib/ort.wasm.min.js', 'engine.js?v=5');
ort.env.wasm.wasmPaths = new URL('lib/', self.location.href).href; ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) >> 1)) : 1;
const VER = 'v4', S = {}; let eng = null, talk = null, buf = {};
/* 換版本後，刪掉瀏覽器裡的舊模型 */
if (self.caches) caches.keys().then(l => l.forEach(k => { if (k.startsWith('whisper-models-') && k !== 'whisper-models-' + VER) caches.delete(k); })).catch(() => {});
/** 下載一次後存在瀏覽器裡 */
async function get(name, size) { const url = new URL('models/' + name + '?v=' + VER, self.location.href).href; let c = null; try { c = await caches.open('whisper-models-' + VER); const h = await c.match(url); if (h) return new Uint8Array(await h.arrayBuffer()); } catch (e) { c = null; }
  const r = await fetch(url); if (!r.ok) throw new Error('下載失敗：' + name + '（' + r.status + '）'); const rd = r.body.getReader(), l = []; let n = 0; for (;;) { const { done, value } = await rd.read(); if (done) break; l.push(value); n += value.length; if (size) postMessage({ t: 'load', name, n, size }); }
  const o = new Uint8Array(n); n = 0; for (const x of l) { o.set(x, n); n += x.length; } if (size && o.length !== size) throw new Error('下載不完整：' + name); if (c) try { await c.put(url, new Response(o)); } catch (e) { } return o; }
const SIZE = { 'enc_int8.onnx': 69730046, 'ctx_int8.onnx': 24655617, 'dit_f32.onnx': 71244322, 'voc_f32.onnx': 34844199, 'spk_int8.onnx': 98999130 };
const sess = async n => S[n] || (S[n] = await ort.InferenceSession.create(await get(n, SIZE[n]), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }));
const f32 = async n => { if (!buf[n]) { const b = await get(n); buf[n] = new Float32Array(b.slice().buffer); } return buf[n]; };
const H = {
  async init({ ctx, spk }) { if (ctx !== undefined && eng && eng.ctx !== ctx) { for (const o of [ctx ? 'enc_int8.onnx' : 'ctx_int8.onnx']) if (S[o]) { await S[o].release(); delete S[o]; } eng = null; }
    if (!eng) eng = new Engine({ enc: await sess(ctx ? 'ctx_int8.onnx' : 'enc_int8.onnx'), dit: await sess('dit_f32.onnx'), voc: await sess('voc_f32.onnx') }, await f32('mel.bin'), await f32('cmvn.bin'), spk, ctx); eng.spk = spk; eng.dn = null; talk = null;
    eng.reset(null); const x = new Float32Array(32000); for (let i = 0; i < x.length; i++) x[i] = gauss() * 1e-3; await eng.push(x); return { threads: ort.env.wasm.numThreads }; },
  async voice({ file }) { return { spk: (await f32(file)).slice() }; },
  async start({ prior, seed, still, dn }) { eng.dn = dn ? new Denoise(.5) : null; if (still) eng.noise(still); talk = new Talk(eng, prior, seed); return {}; },
  /** 轉換中換聲音、開關降噪 */
  async set({ spk, dn, still }) { if (spk) eng.spk = spk; if (dn !== undefined) { eng.dn = dn ? new Denoise(.5) : null; if (dn && still) eng.noise(still); } return {}; },
  async push({ x }) { const t = performance.now(), y = await talk.push(x); return { y, nIn: talk.nIn, on: talk.on || talk.loud > 0, ms: performance.now() - t }; },
  /** 整段檔案；固定亂數時（seed）結果可重現 */
  async file({ x, dn }) { eng.dn = dn ? new Denoise(.5) : null; talk = new Talk(eng, null, null); const o = [], q = cat(x, room(x, 24000)), t = performance.now(); let mx = 0; for (let i = 0; i + 1600 <= q.length; i += 1600) { const s = performance.now(), y = await talk.push(q.slice(i, i + 1600)); if (y.length) mx = Math.max(mx, performance.now() - s); o.push(y); if (i % 16000 === 0) postMessage({ t: 'file', p: i / q.length }); }
    return { y: joinAll(o).slice(0, x.length), ms: performance.now() - t, max: mx }; },
  async raw({ x, noise, step }) { let p = 0; const keep = eng.rnd; eng.dn = null; eng.reset(null); if (noise) eng.rnd = o => { o.set(noise.subarray(p, p + 1280)); p += 1280; }; const o = []; let n = 0, sum = 0, mx = 0; for (let i = 0; i + step <= x.length; i += step) { const s = performance.now(), y = await eng.push(x.slice(i, i + step)), d = performance.now() - s; if (y.length) { n++; sum += d; mx = Math.max(mx, d); } o.push(y); } eng.rnd = keep; return { y: joinAll(o), n, mean: sum / n, max: mx }; },
  async print({ x }) { const s = await sess('spk_int8.onnx'), t = performance.now(), w = new Float32Array(192000); w.set(x.subarray(0, 192000)); const r = await s.run({ wav: T(w, [1, 192000]) }), e = r.emb.data.slice(); await s.release(); delete S['spk_int8.onnx']; if (!e.every(Number.isFinite)) throw new Error('聲紋計算失敗'); return { spk: e, ms: performance.now() - t }; }
};
/** 用錄音裡最安靜的 0.2 秒做出 n 點環境聲，讓最後一句能轉完 */
function room(w, n) { if (w.length < 4000) return new Float32Array(n); let best = Infinity, k = 0; for (let i = 0; i + 3200 <= w.length; i += 800) { let s = 0; for (let j = 0; j < 3200; j++) s += w[i + j] * w[i + j]; if (s < best) { best = s; k = i; } } const q = w.slice(k, k + 3200), r = q.slice().reverse(), o = new Float32Array(n); for (let i = 0; i < n; i++) { const j = i % 6400; o[i] = j < 3200 ? r[j] : q[j - 3200]; } return o; }
let chain = Promise.resolve();
onmessage = e => { const m = e.data; chain = chain.then(async () => { try { const r = await H[m.t](m); postMessage({ t: 'ok', id: m.id, r }); } catch (x) { console.error(x); postMessage({ t: 'err', id: m.id, e: String(x && x.message || x) }); } }); };
