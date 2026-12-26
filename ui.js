'use strict';
/* 畫面。只負責顯示與按鈕；收音、轉換、播放都在 app.js（live 是正在進行的轉換）。版面和手機 APP 相同。 */
let screen_ = 'home', sheet = '', last = null, other = store.get('voice') === 'voice_b.bin' ? 'voice_b.bin' : 'voice_a.bin';
const put = (i, s) => { if ($(i).textContent !== s) $(i).textContent = s; }, VOICE = { 'voice_a.bin': ['聲音 1', '音調較高'], 'voice_b.bin': ['聲音 2', '音調較低'], me: ['我的聲音', '已錄好'], npy: ['加入的聲音', '音色檔'] };
const OUTS = [['0', '耳機', '邊說邊播，用手機或電腦的麥克風收音'], ['2', '喇叭', '說完停 1 秒再播，避免收到自己的聲音'], ['1', '喇叭邊說邊播（試驗中）', '會消除回聲，但錯字比較多']];
const time = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`, delayText = L => L.delay ? `約 ${L.delay.toFixed(1)} 秒` : '';
function choice(name, about, on, pick) { const b = document.createElement('button'), n = document.createElement('b'), s = document.createElement('span'); b.type = 'button'; b.className = 'pick'; b.setAttribute('aria-pressed', on); n.textContent = name; s.textContent = about; b.append(n, s); b.onclick = pick; return b; }
function go(s) { screen_ = s; sheet = ''; draw(); }
function open_(s) { sheet = s; draw(); const f = s && $('choices').querySelector('[aria-pressed=true]'); if (f) f.focus({ preventScroll: true }); }
function setVoice(v) { $('voice').value = v; store.set('voice', v); if (v !== 'me') other = v; if (live) spk().then(x => call('set', { spk: x })).catch(e => console.error(e)); open_(''); }
function setHow(v) { $('how').value = v; store.set('how', v); if (live && live.phase === 'live' && +v !== live.how) { live.how = +v; live.wake && live.wake(); } open_(''); }
function setDn(on) { $('dn').checked = on; store.set('dn', on ? '1' : null); if (live && live.phase === 'live') call('set', { dn: on, still: live.still }).catch(e => console.error(e)); draw(); }

function draw() { for (const s of ['home', 'call', 'end', 'rec', 'set']) $('s-' + s).hidden = s !== screen_; const v = $('voice').value, all = [...$('voice').options].map(o => o.value), me = all.includes('me'); if (!all.includes(other)) other = 'voice_a.bin';
  $('quick').replaceChildren(me ? choice(...VOICE.me, v === 'me', () => setVoice('me')) : choice('我的聲音', '錄 12 秒', false, () => $('mine').onclick()), choice(...VOICE[other], v === other, () => setVoice(other)), choice('更多', `共 ${all.length} 種`, false, () => open_('voice')));
  put('minename', me ? '重新錄我的聲音' : '錄我的聲音'); const how = $('how').value; put('devtext', ['用耳機，邊說邊播', '用喇叭，邊說邊播（試驗中）', '用喇叭，說完再播'][+how]); put('who', VOICE[v][0]); $('outicon').setAttribute('href', how === '0' ? '#i-head' : '#i-spk'); put('outname', how === '0' ? '耳機' : '喇叭');
  $('b-mute').setAttribute('aria-pressed', !!(live && live.muted)); $('b-dn').setAttribute('aria-pressed', $('dn').checked);
  if (screen_ === 'end' && last) { const L = last; put('etitle', L.title || '轉換結束'); put('eclock', L.seconds ? time(L.seconds) : ''); put('ereason', L.reason || ''); $('etips').hidden = !L.tips; if (L.tips) $('etips').replaceChildren(...['再試一次前', ...L.tips].map(t => Object.assign(document.createElement('p'), { textContent: t })));
    $('facts').hidden = !L.seconds; $('facts').replaceChildren(...[['說話到聽到', L.how === 2 ? '說完再播' : delayText(L) || '–'], ['聲音', VOICE[v][0]], ['耳語音量', L.db < 15 ? '偏小聲' : '足夠'], ['聲音中斷', `${L.breaks} 次`]].map(([k, t]) => { const d = document.createElement('div'); d.append(Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: t })); return d; })); $('info').hidden = !L.seconds; }
  $('sheet').hidden = !sheet; if (sheet) { put('sheettitle', sheet === 'voice' ? '用誰的聲音' : '聲音從哪裡出來'); $('choices').replaceChildren(...(sheet === 'voice' ? all.map(x => choice(...VOICE[x], x === v, () => setVoice(x))) : OUTS.filter(o => !live || o[0] !== '1' || how === '1').map(o => choice(o[1], o[2], o[0] === how, () => setHow(o[0]))))); }
  tick(); }

function rings(a, b, l) { $(a).style.transform = `scale(${.52 + .48 * l})`; $(b).style.transform = `scale(${.52 + .23 * l})`; }
/** 每 0.1 秒更新會跳動的文字與音量 */
function tick() { const now = performance.now(), L = live; $('go').disabled = $('again').disabled = busy; put('golabel', busy ? '準備中…' : '開始');
  if (screen_ === 'rec') { rings('ring3', 'ring4', recording.left > 12 || recording.calc ? 0 : level); put('rclock', recording.calc ? recording.text || '錄好了，正在算聲紋…' : recording.left === null ? '開啟麥克風…' : recording.left > 12 ? `${recording.left - 12} 秒後開始錄` : `還有 ${recording.left} 秒`); $('rstop').disabled = recording.calc; }
  if (screen_ !== 'call' || !L) return; const on = L.phase === 'live'; for (const i of ['b-mute', 'b-dn', 'b-out', 'b-voice']) $(i).disabled = !on;
  put('clock', on ? time((now - L.began) / 1000) : L.phase === 'load' ? '載入中…' : `準備中 ${L.phase === 'quiet' ? 1 : 2}／2`); let n = '', bad = true;
  if (on) { if (L.muted) n = '已靜音，現在說的話不會播出來'; else if (L.broke && now - L.broke < 4000) n = '聲音有點斷續'; else if ($('warn').textContent) n = $('warn').textContent; else { bad = false; n = L.how === 2 ? '喇叭，說完再播' : '順暢' + (L.delay ? `，延遲${delayText(L)}` : ''); }
    put('state', L.playing ? '播放中\n播完再說下一句' : L.muted ? '已靜音\n再按一次「靜音」繼續' : L.how === 2 ? (L.hearing ? '正在聽…\n停 1 秒就會播出來' : '請說話\n停 1 秒就會播出來') : '可以一直說\n不用等講完'); } else if ($('warn').textContent) n = $('warn').textContent;
  put('note', n); $('note').className = bad ? 'bad' : ''; $('s-call').style.setProperty('--v', L.playing ? 'var(--blue)' : 'var(--amber)'); rings('ring1', 'ring2', L.phase === 'load' || L.muted && !L.playing ? 0 : L.playing ? L.outLevel : level); }
setInterval(tick, 100);

/** app.js 轉換結束時呼叫 */
function finished(L) { last = L; if (screen_ === 'call' || screen_ === 'end') go(L.reason || L.seconds ? 'end' : 'home'); else draw(); }
$('go').onclick = $('again').onclick = () => { if (!busy && !live) { run(); go('call'); } };
$('stop').onclick = () => { const L = live; if (!L) return; L.stop = true; if (L.phase === 'live') { L.seconds = (performance.now() - L.began) / 1000; last = L; go('end'); } else go('home'); L.wake && L.wake(); };
$('b-mute').onclick = () => { live.muted = !live.muted; draw(); }; $('b-dn').onclick = () => setDn(!$('dn').checked); $('dn').onchange = () => setDn($('dn').checked); $('b-out').onclick = $('device').onclick = () => open_('out'); $('b-voice').onclick = () => open_('voice');
$('shade').onclick = () => open_(''); $('done').onclick = () => go('home'); $('rstop').onclick = () => { recording.stop = true; recording.wake && recording.wake(); };
/* 設定頁可以用瀏覽器或手機的返回鍵離開 */
$('gear').onclick = () => { history.pushState({ set: 1 }, ''); for (const i of ['msg', 'tstate']) put(i, ''); go('set'); }; $('back').onclick = () => { if (history.state && history.state.set) history.back(); else go('home'); }; addEventListener('popstate', () => { if (screen_ === 'set') go('home'); });
addEventListener('keydown', e => { if (e.key === 'Escape' && sheet) open_(''); });
$('dn').checked = store.get('dn') === '1'; draw();
