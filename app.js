'use strict';
const $ = i => document.getElementById(i), SR = 16000, NAMES = { 'enc_int8.onnx': '編碼器', 'ctx_int8.onnx': '編碼器', 'dit_f32.onnx': '聲音模型', 'dit_ctx_f32.onnx': '聲音模型', 'voc_f32.onnx': '波形模型', 'spk_int8.onnx': '聲紋模型' };
let W = null, wid = 0, wait = new Map(), busy = false, live = null, say = $('state');
const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) { } } };

/* 跨來源隔離（多執行緒需要）：第一次開啟時註冊並重新整理一次 */
const ready = (async () => { if (window.crossOriginIsolated || !('serviceWorker' in navigator) || !window.isSecureContext) return; try { await navigator.serviceWorker.register('coi-sw.js'); await navigator.serviceWorker.ready; if (!sessionStorage.getItem('coi')) { sessionStorage.setItem('coi', '1'); location.reload(); await new Promise(() => { }); } } catch (e) { console.warn(e); } })();

function call(t, m = {}, tr = []) { if (!W) { W = new Worker('worker.js'); W.onmessage = e => { const d = e.data; if (d.t === 'load') { say.textContent = `下載${NAMES[d.name] || ''}…\n${(d.n / 1e6).toFixed(0)} / ${(d.size / 1e6).toFixed(0)} MB（只有第一次需要）`; if (d.n >= d.size) say.textContent = '準備模型…'; return; } if (d.t === 'file') { say.textContent = `轉換中… ${Math.round(d.p * 100)}%`; return; } const p = wait.get(d.id); wait.delete(d.id); if (p) d.t === 'ok' ? p[0](d.r) : p[1](new Error(d.e)); }; W.onerror = e => { for (const p of wait.values()) p[1](new Error(e.message || '背景程式無法啟動')); wait.clear(); W = null; }; }
  return new Promise((a, b) => { const id = ++wid; wait.set(id, [a, b]); W.postMessage({ t, id, ...m }, tr); }); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const why = e => e && e.name === 'NotAllowedError' ? '沒有麥克風權限。請在瀏覽器的網站設定裡允許麥克風，再試一次' : e && e.name === 'NotFoundError' ? '找不到麥克風' : '發生錯誤：' + (e && e.message || e);

// ---- 聲音 ----
const b64 = f => btoa(String.fromCharCode(...new Uint8Array(f.buffer, f.byteOffset, f.byteLength))), unb64 = s => new Float32Array(Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer);
function voices(pick) { const l = [['voice_a.bin', '預設聲音 1（音調較高）'], ['voice_b.bin', '預設聲音 2（音調較低）']]; if (store.get('me')) l.push(['me', '我的聲音']); if (store.get('npy')) l.push(['npy', '加入的音色檔']); $('voice').replaceChildren(...l.map(([v, n]) => new Option(n, v))); const w = pick || store.get('voice'); if (l.some(x => x[0] === w)) $('voice').value = w; $('forget').hidden = !store.get('me'); }
async function spk() { const v = $('voice').value; return v === 'me' || v === 'npy' ? unb64(store.get(v)) : (await call('voice', { file: v })).spk; }
$('npy').onclick = () => $('npyf').click();
$('npyf').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { const b = new Uint8Array(await f.arrayBuffer()); if (b[0] !== 0x93 || b[1] !== 78) throw 0; const h = 10 + b[8] + (b[9] << 8), m = new TextDecoder().decode(b.slice(10, h)); if (b.length - h !== 1024 || !m.includes('<f4') || !m.includes('(256,)')) throw 0; const v = new Float32Array(b.slice(h).buffer); if (!v.every(Number.isFinite)) throw 0; store.set('npy', b64(v)); voices('npy'); store.set('voice', 'npy'); $('state').textContent = '已加入音色檔'; } catch (x) { $('state').textContent = '這不是有效的音色檔（要 256 個數字的 .npy）'; } };
$('forget').onclick = () => { store.set('me', null); voices(); $('state').textContent = '已刪除你的聲紋'; };

// ---- 收音 ----
/** 任意取樣率 → 16 kHz（窗函數 sinc） */
class Resample { constructor(sr) { this.r = sr / SR; this.w = Math.min(1, SR / sr) * .95; this.h = Math.ceil(16 / this.w); this.b = new Float32Array(this.h); this.p = this.h; }
  push(x) { const b = new Float32Array(this.b.length + x.length); b.set(this.b); b.set(x, this.b.length); const o = []; while (this.p + this.h < b.length) { const c = Math.floor(this.p); let s = 0; for (let i = c - this.h + 1; i <= c + this.h; i++) { const t = i - this.p, a = Math.PI * t * this.w, q = Math.abs(t) / this.h; if (q < 1) s += (b[i] || 0) * (Math.abs(a) < 1e-9 ? 1 : Math.sin(a) / a) * (.5 + .5 * Math.cos(Math.PI * q)); } o.push(s * this.w); this.p += this.r; } const d = Math.max(0, Math.floor(this.p) - this.h); this.b = b.slice(d); this.p -= d; return Float32Array.from(o); } }
const BT = /bluetooth|hands-?free|airpods|buds|headset(?! earpiece)|藍牙|蓝牙|耳機|耳机|免持/i, dev = async k => (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === k && d.deviceId && d.label && d.deviceId !== 'default' && d.deviceId !== 'communications');
const getMic = id => navigator.mediaDevices.getUserMedia({ audio: { deviceId: id ? { exact: id } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });   // 關掉回音消除，手機才比較不會切到通話模式
/** 自動：避開耳機的麥克風，用手機或電腦自己的（耳機麥克風一開，藍牙就會切成通話音質） */
async function pickMic() { let id = $('mic').value; if (!id) { const l = await dev('audioinput'), b = l.find(d => !BT.test(d.label)); if (b) id = b.deviceId; }
  let st; try { st = await getMic(id); } catch (e) { if (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError') throw e; st = await getMic(''); }
  if (!$('mic').value && BT.test(st.getAudioTracks()[0].label)) { const b = (await dev('audioinput')).find(d => !BT.test(d.label)); if (b) { st.getTracks().forEach(t => t.stop()); st = await getMic(b.deviceId); } } return st; }   // 第一次給權限前看不到名稱，所以開了再檢查
async function openMic(onData) { const st = await pickMic(); let ac, src;
  try { ac = new AudioContext({ sampleRate: SR, latencyHint: 'interactive' }); src = ac.createMediaStreamSource(st); } catch (e) { if (ac) ac.close(); ac = new AudioContext({ latencyHint: 'interactive' }); src = ac.createMediaStreamSource(st); }   // Firefox 不能直接用 16 kHz 收音
  await ac.audioWorklet.addModule('audio-worklet.js'); const n = new AudioWorkletNode(ac, 'rec', { numberOfOutputs: 0 }), rs = ac.sampleRate === SR ? null : new Resample(ac.sampleRate); n.port.onmessage = e => { const x = rs ? rs.push(e.data) : e.data; let s = 0; for (const v of x) s += v * v; $('level').style.transform = `scaleX(${Math.max(0, Math.min(1, (70 + 10 * Math.log10(s / Math.max(1, x.length) + 1e-9)) / 60))})`; onData(x); }; src.connect(n); await ac.resume(); await devices();
  const label = st.getAudioTracks()[0].label; return { label, bt: BT.test(label), close() { st.getTracks().forEach(t => t.stop()); ac.close(); $('level').style.transform = 'scaleX(0)'; } }; }
const canSink = 'setSinkId' in (window.AudioContext || {}).prototype;
/** 播放裝置：能選就用選的；不能選（多數手機瀏覽器）就跟著系統，也就是目前連著的耳機 */
async function sinkTo(ac) { const id = $('out').value; if (!canSink || !id) return; try { await ac.setSinkId(id); } catch (e) { console.warn(e); $('warn').textContent = '選的播放裝置用不了，改用系統預設'; } }
const outName = () => canSink && $('out').value ? $('out').selectedOptions[0].text : '系統目前的輸出';
async function devices() { if (!navigator.mediaDevices) return; try { const [i, o] = [await dev('audioinput'), await dev('audiooutput')], fill = (s, first, l, key) => { const v = s.value || store.get(key) || ''; s.replaceChildren(new Option(first, ''), ...l.map(d => new Option(d.label, d.deviceId))); s.value = l.some(d => d.deviceId === v) ? v : ''; };
    fill($('mic'), '自動（手機或電腦自己的麥克風）', i, 'mic'); fill($('out'), '自動（目前連著的耳機）', canSink ? o : [], 'out'); $('outbox').hidden = !canSink || !o.length; } catch (e) { } }
function lock(on) { busy = on; for (const i of ['enc', 'voice', 'mine', 'npy', 'forget', 'mic', 'out', 'try', 'dn', 'pick']) $(i).disabled = on; }
const cat = l => { let n = 0; for (const x of l) n += x.length; const o = new Float32Array(n); n = 0; for (const x of l) { o.set(x, n); n += x.length; } return o; };
const energy = x => { const e = []; for (let i = 0; i + 160 <= x.length; i += 160) { let s = 0; for (let j = 0; j < 160; j++) s += x[i + j] * x[i + j]; e.push(s / 160); } return e; };
const pct = (a, q) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.round(q * (b.length - 1)))]; };

const btWarn = m => { if (m.bt) $('warn').textContent = '現在是用耳機的麥克風收音，藍牙會變成通話音質。請在「麥克風」選手機或電腦自己的'; };

// ---- 測試耳機：麥克風開著的同時播三聲，和實際使用時的走法相同 ----
$('try').onclick = async () => { if (busy) return; say = $('state'); lock(true); $('go').disabled = true; $('warn').textContent = $('info').textContent = ''; let ac, m, end; try { ac = new AudioContext(); ac.resume(); say.textContent = '開啟麥克風…'; m = await openMic(() => { }); await sinkTo(ac); btWarn(m); say.textContent = '正在播三聲測試音\n請聽聽看是不是從耳機出來';
    const t = ac.currentTime + .4; for (let i = 0; i < 3; i++) { const o = ac.createOscillator(), g = ac.createGain(), b = t + i * .7; o.frequency.value = 440 * 2 ** (i / 4); g.gain.setValueAtTime(0, b); g.gain.linearRampToValueAtTime(.2, b + .03); g.gain.setValueAtTime(.2, b + .35); g.gain.linearRampToValueAtTime(0, b + .4); o.connect(g).connect(ac.destination); o.start(b); o.stop(b + .45); }
    await sleep(3400); $('info').textContent = `收音：${m.label || '系統預設'}\n播放：${outName()}`; end = '測試完成\n沒從耳機聽到的話，先確認藍牙已連上，再換「麥克風」的選項試一次'; } catch (e) { console.error(e); end = why(e); } finally { if (m) m.close(); if (ac) ac.close(); lock(false); $('go').disabled = false; say.textContent = end; } };
$('mic').onchange = () => store.set('mic', $('mic').value || null); $('out').onchange = () => { store.set('out', $('out').value || null); if ($('player').setSinkId) $('player').setSinkId($('out').value).catch(() => { }); };
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', () => { if (!busy) devices(); });

// ---- 即時 ----
$('go').onclick = () => { if (live) { live.stop = true; live.wake && live.wake(); $('go').disabled = true; } else if (!busy) run(); };
async function run() { const L = live = { stop: false }, ctx = $('enc').value === '1'; let mic = null, out = null, end = '已停止', wl = null; say = $('state'); lock(true); $('go').textContent = '停止'; $('go').classList.add('on'); $('warn').textContent = $('info').textContent = '';
  try { if (!navigator.mediaDevices || !window.AudioWorkletNode) throw new Error('這個瀏覽器不支援即時收音，請改用新版 Chrome、Edge、Safari 或 Firefox'); out = new AudioContext({ sampleRate: SR, latencyHint: 'interactive' }); out.resume(); await out.audioWorklet.addModule('audio-worklet.js'); const play = new AudioWorkletNode(out, 'play', { numberOfInputs: 0, outputChannelCount: [2] }); play.connect(out.destination); await sinkTo(out);
    say.textContent = '載入模型…'; const q0 = await call('init', { ctx, spk: await spk() }); if (L.stop) return;
    const warm = await call('raw', { x: Float32Array.from({ length: SR * (ctx ? 2 : 4) }, () => (Math.random() - .5) * .01), step: 320 }), blk = ctx ? 160 : 600; if (L.stop) return;     // 先量這台裝置算得多快
    if (warm.mean > blk * .85) $('warn').textContent = `這台裝置算得不夠快（每 ${blk / 1000} 秒的聲音要算 ${(warm.mean / 1000).toFixed(2)} 秒），即時轉換會斷斷續續。可以改用下面的「轉換檔案」${ctx ? '，或換成 20 層編碼器' : ''}`;
    let sink = null; const take = n => new Promise(r => { const l = []; let k = 0; sink = x => { l.push(x); k += x.length; if (k >= n) { sink = null; r(cat(l)); } }; L.wake = () => { sink = null; r(null); }; });
    mic = await openMic(x => sink && sink(x)); await sinkTo(out); btWarn(mic); try { wl = await navigator.wakeLock.request('screen'); } catch (e) { }
    say.textContent = '校正 1／2\n請保持安靜 2 秒'; await take(SR * .4); const still = await take(SR * 2); if (L.stop) return; const a = energy(still), noise = pct(a, .5) + 1e-12;
    say.textContent = '校正 2／2\n請用平常的耳語說一句話（4 秒）'; const w = await take(SR * 4); if (L.stop) return; const e = energy(w), th = Math.max(pct(e, .95) * 1e-2, noise * 4), on = e.filter(v => v > th); if (on.length < 30) { end = '沒有聽到比環境音明顯大聲的耳語。\n請靠近麥克風，再按一次「開始」'; return; }
    const lv = on.reduce((x, y) => x + y) / on.length, db = Math.round(10 * Math.log10(lv / noise)); if (db < 15 && !$('warn').textContent) $('warn').textContent = `耳語只比環境音大 ${db} dB。請靠近麥克風，或換安靜一點的地方，會比較準`;
    await call('start', { prior: [lv, noise], seed: a.concat(e), still, dn: $('dn').checked }); const delay = Math.round((ctx ? 6900 : 18400) + 640 + Math.min(warm.max * 1.5, blk) * 16); play.port.postMessage({ reset: delay });
    let pos = 0, st = { len: delay, late: 0 }, lens = 0, late0 = 0, nIn = 0, ms = 0, pend = 0, shown = performance.now(); play.port.onmessage = m => { st = m.data; lens = 0; }; say.textContent = '轉換中，可以一直說\n邊說邊轉，不用等講完';
    await new Promise((res, rej) => { L.wake = res; sink = x => { if (L.stop) return; nIn += x.length; pend += x.length; if (pend > SR * 6) { rej(new Error('這台裝置算得太慢，跟不上')); return; }
        call('push', { x }).then(r => { pend -= x.length; if (r.y.length) { ms = Math.max(ms, r.ms); const len = st.len + lens, over = r.nIn - pos - r.y.length + len + r.y.length - delay; let y = r.y; pos += y.length; if (over > 1600 && y.every(v => v === 0)) y = y.slice(Math.min(over, y.length)); if (y.length) { lens += y.length; play.port.postMessage(y, [y.buffer]); } }
          if (performance.now() - shown > 3000) { shown = performance.now(); const lat = (nIn - pos + st.len + lens) / SR + (out.outputLatency || out.baseLatency || 0); $('info').textContent = `收音：${mic.label || '系統預設'}\n播放：${outName()}\n延遲約 ${lat.toFixed(2)} 秒（藍牙耳機會再多一些）\n每 ${blk / 1000} 秒的聲音最多花 ${(ms / 1000).toFixed(2)} 秒計算，${q0.threads} 個執行緒${st.late > late0 + 800 ? '；剛才聲音有中斷' : ''}`; late0 = st.late; ms = 0; } }).catch(rej); }; });
  } catch (x) { console.error(x); end = why(x); } finally { if (mic) mic.close(); if (out) out.close(); if (wl) wl.release().catch(() => { }); live = null; $('state').textContent = end; $('go').textContent = '開始'; $('go').classList.remove('on'); $('go').disabled = false; lock(false); } }
document.addEventListener('visibilitychange', () => { if (document.hidden && live) { live.stop = true; live.wake && live.wake(); } });   // 離開頁面就停止收音

// ---- 錄我的聲音 ----
$('mine').onclick = () => { $('agree').checked = false; $('rec').disabled = true; $('dlg').returnValue = ''; $('dlg').showModal(); }; $('agree').onchange = () => $('rec').disabled = !$('agree').checked;
$('dlg').onclose = async () => { if ($('dlg').returnValue !== 'ok' || busy) return; say = $('state'); lock(true); $('go').disabled = true; let mic = null, end; try { const l = []; let k = 0; await new Promise((res, rej) => openMic(x => { l.push(x); k += x.length; say.textContent = `錄音中，請正常說話\n還有 ${Math.max(0, 12 - Math.floor(k / SR))} 秒`; if (k >= SR * 12 + 3200) res(); }).then(m => { mic = m; }, rej)); mic.close(); mic = null; const x = cat(l).slice(3200, 3200 + SR * 12); let s = 0, c = 0; for (const v of x) { s += v * v; if (Math.abs(v) > .98) c++; }
    if (10 * Math.log10(s / x.length + 1e-9) < -50) end = '聲音太小，沒有採用。請靠近一點再錄一次'; else if (c > x.length / 500) end = '聲音太大破音了，沒有採用。請離遠一點再錄一次'; else { say.textContent = '正在算聲紋…'; const r = await call('print', { x }); store.set('me', b64(r.spk)); voices('me'); store.set('voice', 'me'); end = '已換成你自己的聲音\n按「開始」就能用'; } } catch (x) { console.error(x); end = why(x); } finally { if (mic) mic.close(); lock(false); $('go').disabled = false; say.textContent = end; } };

// ---- 檔案 ----
function wavBlob(y) { const b = new DataView(new ArrayBuffer(44 + y.length * 2)), s = (o, t) => { for (let i = 0; i < 4; i++) b.setUint8(o + i, t.charCodeAt(i)); }; s(0, 'RIFF'); b.setUint32(4, 36 + y.length * 2, true); s(8, 'WAVE'); s(12, 'fmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, SR, true); b.setUint32(28, SR * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, y.length * 2, true); for (let i = 0; i < y.length; i++) b.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(y[i] * 32767))), true); return new Blob([b], { type: 'audio/wav' }); }
$('pick').onclick = () => $('wav').click();
$('wav').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) convert(f); };
async function convert(f) { if (busy) return; say = $('fstate'); lock(true); $('go').disabled = true; $('result').hidden = true; let r = null; try { say.textContent = '讀取錄音…'; let a; try { a = await new OfflineAudioContext(1, 1, SR).decodeAudioData(await f.arrayBuffer()); } catch (x) { throw new Error('無法讀取這個檔案，請換成 wav、mp3 或 m4a'); } if (a.duration > 60) throw new Error('錄音超過 60 秒，請剪短一點'); if (a.duration < .5) throw new Error('錄音太短'); const x = new Float32Array(a.length); for (let c = 0; c < a.numberOfChannels; c++) { const d = a.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] += d[i] / a.numberOfChannels; }
    say.textContent = '載入模型…'; await call('init', { ctx: $('enc').value === '1', spk: await spk() }); r = await call('file', { x, dn: $('dn').checked }); const u = URL.createObjectURL(wavBlob(r.y)); if ($('player').src) URL.revokeObjectURL($('player').src); $('player').src = u; $('dl').href = u; $('result').hidden = false; say.textContent = `完成：${(x.length / SR).toFixed(1)} 秒的錄音花了 ${(r.ms / 1000).toFixed(1)} 秒`; } catch (x) { console.error(x); say.textContent = why(x); } finally { lock(false); $('go').disabled = false; } return r; }

voices(); $('enc').value = store.get('enc') === '1' ? '1' : '0'; $('enc').onchange = () => store.set('enc', $('enc').value); $('voice').onchange = () => store.set('voice', $('voice').value); devices();
