/* 即時轉換核心（在 worker 裡執行）。算法和手機版 Engine / Talk / Denoise、電腦版 w2n/realtime.py 相同。
   所有聲音都是 16 kHz 單聲道 Float32Array。 */
'use strict';
const HOP = 160, LEFT = 30, LOOK = 4, XF = 320, SEEK = 80, MAXC = 33, NL = 20, BACK = 8;
const T = (d, s) => new ort.Tensor('float32', d, s), I = a => new ort.Tensor('int64', BigInt64Array.from(a, BigInt), [a.length]);
const cat = (a, b) => { const o = new Float32Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
const joinAll = l => { let n = 0; for (const x of l) n += x.length; const o = new Float32Array(n); n = 0; for (const x of l) { o.set(x, n); n += x.length; } return o; };
/** 每段 (outer, hi, d) 沿中間那一維接起來 */
function join(l, outer, d) { let h = 0; for (const x of l) h += x.length / outer; const o = new Float32Array(outer * h); let p = 0; for (const x of l) { const k = x.length / outer; for (let i = 0; i < outer; i++) o.set(x.subarray(i * k, (i + 1) * k), i * h + p); p += k; } return o; }
function head(x, outer, d, keep) { const m = x.length / outer, k = keep * d, o = new Float32Array(outer * k); for (let i = 0; i < outer; i++) o.set(x.subarray(i * m, i * m + k), i * k); return o; }
function tailT(x, outer, d, keep) { const m = x.length / outer, k = Math.min(m, keep * d), o = new Float32Array(outer * k); for (let i = 0; i < outer; i++) o.set(x.subarray((i + 1) * m - k, (i + 1) * m), i * k); return o; }
const mean = a => { let s = 0; for (const x of a) s += x; return s / a.length; };
function pct(a, q) { const b = Float64Array.from(a).sort(), k = q * (b.length - 1), i = Math.floor(k); return i + 1 < b.length ? b[i] + (b[i + 1] - b[i]) * (k - i) : b[i]; }
function gauss(rnd = Math.random) { let u; do u = rnd(); while (u === 0); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); }

/** 估耳語音量；prior = [耳語能量, 底噪能量] 或 null */
class Level {
  constructor(p) { this.prior = p; this.act = p ? new Array(300).fill(p[0]) : []; this.seen = []; }
  update(e) { this.seen = this.seen.concat(e).slice(-1000); const th = Math.max((this.prior ? mean(this.act) : pct(this.seen, .95)) * 1e-2, this.prior ? this.prior[1] * 4 : 0), on = e.filter(x => x > th); this.act = this.act.concat(on).slice(-1000); return on.length > .1 * e.length; }
  gain() { return Math.pow(10, -23 / 20) / Math.sqrt((this.act.length ? mean(this.act) : 1e-6) + 1e-12); }
}

/** 輕度降噪：在 80 維頻譜上扣掉穩定的環境噪音，不增加延遲 */
class Denoise {
  constructor(floor = .5) { this.floor = floor; this.p = this.cur = this.prev = null; this.mins = []; this.n = 0; }
  step(l) { const nc = !this.cur, np = !this.p; if (np) this.p = new Float64Array(80); if (nc) this.cur = new Float64Array(80); const nx = new Float64Array(80);
    for (let b = 0; b < 80; b++) { const e = Math.exp(l[b]) + 1e-10; this.p[b] = np ? e : .85 * this.p[b] + .15 * e; this.cur[b] = nc ? this.p[b] : Math.min(this.cur[b], this.p[b]); let m = this.cur[b]; for (const q of this.mins) m = Math.min(m, q[b]);
      const nz = 1.5 * m; let pri = Math.max(e / nz - 1, 0); if (this.prev) pri = .5 * this.prev[b] / nz + .5 * pri; const g = Math.max(pri / (1 + pri), this.floor); nx[b] = e * g * g; l[b] += 2 * Math.log(g); }
    this.prev = nx; if (++this.n % 30 === 0) { this.mins.push(this.cur); if (this.mins.length > 5) this.mins.shift(); this.cur = null; } }
}

class Engine {
  /** s = {enc, dit, voc} 三個 ort session；ctx = true 時 enc 是 ctx1 */
  constructor(s, mel, cmvn, spk, ctx) { Object.assign(this, { s, mel, cmvn, spk, ctx, dn: null }); this.win = new Float32Array(400);
    for (let i = 0; i < 400; i++) { const c = Math.cos(2 * Math.PI * i / 399); this.win[i] = ctx ? Math.pow(.5 - .5 * c, .85) : .54 - .46 * c; }
    this.lo = new Int32Array(80); this.hi = new Int32Array(80); for (let b = 0; b < 80; b++) { let a = -1, z = 0; for (let i = 0; i < 256; i++) if (mel[b * 256 + i]) { if (a < 0) a = i; z = i + 1; } this.lo[b] = Math.max(a, 0); this.hi[b] = z; }
    this.cs = new Float64Array(256); this.sn = new Float64Array(256); for (let i = 0; i < 256; i++) { this.cs[i] = Math.cos(-2 * Math.PI * i / 512); this.sn[i] = Math.sin(-2 * Math.PI * i / 512); }
    this.rnd = (x, f) => { for (let i = f; i < x.length; i++) x[i] = gauss(); }; this.reset(null); }
  reset(prior) { this.level = new Level(prior); this.nIn = 0; this.restart(); }
  /** 新的一句：清掉前文，但保留音量估計 */
  restart() { this.wav = new Float32Array(0); this.fb = []; this.fb0 = 0; this.en = []; this.nEn = 0; this.c = 0; this.last = new Float32Array(512); this.forget(); this.bn = []; this.bn0 = this.nMel = this.mel0 = this.nOut = 0; this.kk = this.vv = new Float32Array(0); this.tailNoise = this.tail = null; this.mels = []; }
  forget() { this.p0 = this.c; this.ck = new Float32Array(24 * 8 * 64); this.cv = new Float32Array(24 * 8 * 64); this.cc = new Float32Array(6 * 256 * 8); this.ek = []; this.ev = []; this.pk = []; this.pv = []; this.ac = new Float32Array(3 * 256 * 14); }

  // ---- 特徵：和 kaldi 相同的 80 維 fbank ----
  frame(w, o) { const re = new Float64Array(512), im = new Float64Array(512), f = new Float64Array(400); let m = 0; for (let i = 0; i < 400; i++) m += f[i] = w[o + i] * 32768; m /= 400; for (let i = 0; i < 400; i++) f[i] -= m;
    for (let i = 0; i < 400; i++) re[i] = (f[i] - .97 * f[Math.max(0, i - 1)]) * this.win[i]; this.fft(re, im); const y = new Float32Array(80);
    for (let b = 0; b < 80; b++) { let s = 0; for (let i = this.lo[b]; i < this.hi[b]; i++) s += this.mel[b * 256 + i] * (re[i] * re[i] + im[i] * im[i]); y[b] = Math.log(Math.max(s, 1.1920929e-7)); } return y; }
  fft(a, b) { const n = 512; for (let i = 1, j = 0; i < n; i++) { let k = n >> 1; for (; j & k; k >>= 1) j ^= k; j ^= k; if (i < j) { let t = a[i]; a[i] = a[j]; a[j] = t; t = b[i]; b[i] = b[j]; b[j] = t; } }
    for (let s = 2; s <= n; s <<= 1) { const h = s / 2, q = n / s; for (let k = 0; k < h; k++) { const c = this.cs[k * q], d = this.sn[k * q]; for (let i = k; i < n; i += s) { const j = i + h, x = a[j] * c - b[j] * d, y = a[j] * d + b[j] * c; a[j] = a[i] - x; b[j] = b[i] - y; a[i] += x; b[i] += y; } } } }
  fbank(x) { const w = cat(this.wav, x), n = w.length >= 400 ? Math.floor((w.length - 400) / HOP) + 1 : 0; for (let t = 0; t < n; t++) { const o = t * HOP, y = this.frame(w, o); if (this.dn) this.dn.step(y); this.fb.push(y); let e = 0; for (let i = 0; i < HOP; i++) e += w[o + i] * w[o + i]; this.en.push(e / HOP); } this.wav = w.slice(n * HOP); }
  /** 停頓時的聲音：只更新噪音量，不轉換 */
  noise(x) { if (this.dn) for (let o = 0; o + 400 <= x.length; o += HOP) this.dn.step(this.frame(x, o)); }
  drop(cut) { if (cut > 0) { this.fb.splice(0, cut); this.fb0 += cut; } }

  async push(x) { this.nIn += x.length; this.fbank(x); const out = [];
    if (this.ctx) while (this.fb0 + this.fb.length >= 16 * this.c + 19) { const need = 16 * this.c + 19; this.level.update(this.en.splice(0, need - this.nEn)); this.nEn = need; if (this.c - this.p0 >= 125) this.forget();
      await this.encodeCtx(2 * Math.log(this.level.gain())); await this.generate(); out.push(await this.vocode()); this.drop(16 * this.c - this.fb0); }
    else while (this.fb0 + this.fb.length >= 6 * (this.c * 10 + 14) + 4) { const i0 = this.c * 10, need = 6 * (i0 + 14) + 4, n = this.fb0 + this.fb.length, k = need - this.nEn;
      if (k > 0) { const on = this.level.update(this.en.splice(0, k)); this.nEn = need; if (!on || this.c - this.p0 >= MAXC) this.forget(); }
      const g = 2 * Math.log(this.level.gain()), z = new Float32Array(15 * 560), r = Math.sqrt(512);
      for (let t = 0; t < 15; t++) { const pos = t + 1 + (this.c - this.p0) * 10; for (let s = 0; s < 7; s++) { const f = this.fb[Math.min(Math.max(6 * (i0 + t) + s - 3, 0), n - 1) - this.fb0]; for (let b = 0; b < 80; b++) { const d = s * 80 + b; z[t * 560 + d] = (f[b] + g + this.cmvn[d]) * this.cmvn[560 + d] * r; } }
        for (let d = 0; d < 280; d++) { const a = pos * Math.exp(-d * Math.log(10000) / 279); z[t * 560 + d] += Math.sin(a); z[t * 560 + 280 + d] += Math.cos(a); } }
      await this.encode(z); await this.generate(); out.push(await this.vocode()); this.drop(Math.max(0, 6 * this.c * 10 - 3 - this.fb0)); }
    return joinAll(out); }

  async encodeCtx(g) { const x = new Float32Array(19 * 80); for (let t = 0; t < 19; t++) { const f = this.fb[16 * this.c + t - this.fb0]; for (let b = 0; b < 80; b++) x[t * 80 + b] = f[b] + g; }
    const h = this.ck.length / (24 * 64), ix = []; for (let i = 0; i < h + 4; i++) ix.push(12 + 4 * (this.c - this.p0) - (h + 4) + i);
    const r = await this.s.enc.run({ fb: T(x, [1, 19, 80]), k: T(this.ck, [6, 4, h, 64]), v: T(this.cv, [6, 4, h, 64]), cv: T(this.cc, [6, 256, 8]), idx: I(ix) });
    for (let i = 0; i < 4; i++) this.bn.push(r.bn.data.slice(i * 256, i * 256 + 256)); this.ck = tailT(r.nk.data, 24, 64, 32); this.cv = tailT(r.nv.data, 24, 64, 32); this.cc = r.nc.data.slice(); this.c++; }

  async encode(z) { const c = this.c, j0 = c === 0 ? 0 : 13 + 15 * (c - 1), B = c === 0 ? 13 : 15, H = 10 * this.ek.length, lo = [], hi = [], w = new Float32Array(B);
    for (let j = 0; j < B; j++) { const t = Math.max((4 * (j0 + j) + 3) / 6 - c * 10, c > 0 ? -1 : 0) + 1; lo.push(Math.trunc(t)); hi.push(Math.min(lo[j] + 1, 10)); w[j] = t - lo[j]; }
    const mask = new Float32Array(15 * (H + 15)); for (let i = 10; i < 15; i++) mask.fill(-1e9, i * (H + 15), i * (H + 15) + H); const ak = join(this.pk, 12, 64), av = join(this.pv, 12, 64), ha = ak.length / (12 * 64);
    const r = await this.s.enc.run({ z: T(z, [15, 560]), mask: T(mask, [15, H + 15]), ek: T(join(this.ek, NL, 512), [NL, H, 512]), ev: T(join(this.ev, NL, 512), [NL, H, 512]), last: T(this.last, [1, 512]), lo: I(lo), hi: I(hi), w: T(w, [B, 1]), ak: T(ak, [3, 4, ha, 64]), av: T(av, [3, 4, ha, 64]), ac: T(this.ac, [3, 256, 14]) });
    for (let i = 0; i < B; i++) this.bn.push(r.bn.data.slice(i * 256, i * 256 + 256)); this.last = r.last2.data.slice(); this.ek.push(head(r.nk.data, NL, 512, 10)); this.ev.push(head(r.nv.data, NL, 512, 10)); this.pk.push(r.pk.data.slice()); this.pv.push(r.pv.data.slice()); this.ac = r.pc.data.slice();
    if (this.ek.length > 4) { this.ek.shift(); this.ev.shift(); } if (this.pk.length > BACK) { this.pk.shift(); this.pv.shift(); } this.c++; }

  async generate() { const total = 4 * (this.bn0 + this.bn.length);
    while (this.nMel + 16 <= total) { const cond = new Float32Array(16 * 256), x = new Float32Array(16 * 80);
      for (let j = 0; j < 16; j++) { const p = Math.max((this.nMel + j + 1) / 4 - 1, 0) - this.bn0, lo = Math.trunc(p), w = p - lo, a = this.bn[lo], b = this.bn[Math.min(lo + 1, this.bn.length - 1)]; for (let d = 0; d < 256; d++) cond[j * 256 + d] = a[d] * (1 - w) + b[d] * w; }
      this.rnd(x, 0); if (this.tailNoise) x.set(this.tailNoise); this.tailNoise = x.slice(960, 1280); const h = this.kk.length / (8 * 64);
      const r = await this.s.dit.run({ x: T(x, [1, 16, 80]), cond: T(cond, [1, 16, 256]), spk: T(this.spk, [1, 256]), k: T(this.kk, [4, 2, h, 64]), v: T(this.vv, [4, 2, h, 64]) }), y = r.mel.data;
      for (let j = 0; j < 12; j++) this.mels.push(y.slice(j * 80, j * 80 + 80).map(v => (v + 1) / 2)); this.kk = tailT(r.nk.data, 8, 64, 24); this.vv = tailT(r.nv.data, 8, 64, 24); this.nMel += 12; }
    const k = Math.max(0, Math.floor((this.nMel + 1) / 4) - 2 - this.bn0); this.bn.splice(0, k); this.bn0 += k; }

  async vocode() { const s = this.nOut, e = this.nMel - LOOK; if (e - s < 6) return new Float32Array(0); const N = this.mels.length, x = new Float32Array(80 * N); for (let t = 0; t < N; t++) for (let b = 0; b < 80; b++) x[b * N + t] = this.mels[t][b];
    const z = (await this.s.voc.run({ mel: T(x, [1, 80, N]) })).wav.data, a = (s - this.mel0) * HOP, n = (e - s) * HOP; let k = 0; const q = this.tail;
    if (q) { const lo = Math.max(-SEEK, -a), hi = Math.max(lo, Math.min(SEEK, z.length - a - n - XF)); let best = -1e9; for (let i = lo; i <= hi; i++) { let d = 0, p = 1e-6; for (let j = 0; j < XF; j++) { const v = z[a + i + j]; d += q[j] * v; p += v * v; } d /= Math.sqrt(p); if (d > best) { best = d; k = i; } } }
    const o = z.slice(a + k, a + k + n); if (q) for (let j = 0; j < XF; j++) { const f = j / (XF - 1); o[j] = o[j] * f + q[j] * (1 - f); }
    this.tail = z.slice(a + k + n, a + k + n + XF); this.nOut = e; const d = Math.max(0, e - LEFT - this.mel0); this.mels.splice(0, d); this.mel0 += d; return o; }
}

/** 一句一句轉：停頓就收尾，下一次開口重新對齊分塊。輸出和輸入在同一條時間軸上，停頓處是 0 */
class Talk {
  static RATIO = .35; static HANG = 35; static ON = 3; static PRE = 15; static FADE = 80;
  constructor(e, prior, seed) { this.e = e; e.reset(prior); this.buf = new Float32Array(0); this.base = this.nIn = this.out = this.nf = this.t = 0; this.hist = []; this.five = [0, 0, 0, 0, 0]; this.th = -99; this.on = true; this.quiet = this.loud = this.st = this.nh = 0; if (seed) { for (const x of seed) this.smooth(x); this.on = false; this.thr(); } }
  smooth(x) { this.five.shift(); this.five.push(x); let s = 0; for (const v of this.five) s += v; const l = Math.log(s / 5 + 1e-12); this.hist.push(l); if (this.hist.length > 1500) this.hist.shift(); this.nh++; return l; }
  thr() { const lo = pct(this.hist, .05), hi = pct(this.hist, .9); this.th = Math.max(lo + Talk.RATIO * (hi - lo), lo + .7); }
  cut(a, b) { return this.buf.slice(a - this.base, b - this.base); }
  async push(x) { this.buf = cat(this.buf, x); this.nIn += x.length; const o = []; let fed = this.t * HOP;
    while ((this.t + 1) * HOP <= this.nIn) { let s = 0; const p = this.t * HOP - this.base; for (let i = 0; i < HOP; i++) s += this.buf[p + i] * this.buf[p + i]; const l = this.smooth(s / HOP); if (this.nh >= 60 && this.t % 10 === 0) this.thr(); const a = l > this.th, now = ++this.t * HOP;
      if (this.on) { this.quiet = a ? 0 : this.quiet + 1; if (this.quiet >= Talk.HANG && this.t - this.st / HOP >= 55) { await this.feed(o, fed, now); await this.finish(o, now); fed = now; this.on = false; this.loud = 0; } }
      else { this.loud = a ? this.loud + 1 : 0; const z = Math.max(this.out, (this.t - Talk.ON - Talk.PRE) * HOP); if (z > this.out) { o.push(new Float32Array(z - this.out)); this.out = z; } if (this.loud >= Talk.ON) { this.on = true; this.st = this.out; this.quiet = 0; this.e.restart(); fed = this.out; } } }
    const now = this.t * HOP; if (this.on) { await this.feed(o, fed, now); this.nf = now; } else if (this.loud === 0 && now - this.nf >= 1600) { this.e.noise(this.cut(Math.max(this.nf, this.base), now)); this.nf = now; }
    const keep = Math.max(this.base, Math.min(this.out, now) - 8000); if (keep > this.base) { this.buf = this.cut(keep, this.nIn); this.base = keep; } return joinAll(o); }
  async feed(o, a, b) { if (b > a) this.emit(o, await this.e.push(this.cut(a, b)), Infinity); }
  emit(o, y, end) { if (this.out + y.length > end) y = y.slice(0, Math.max(0, end - this.out)); if (!y.length) return; const k = Math.min(Talk.FADE, y.length); if (this.out === this.st) for (let i = 0; i < k; i++) y[i] *= i / Talk.FADE; this.out += y.length; if (this.out === end) for (let i = 0; i < k; i++) y[y.length - 1 - i] *= i / Talk.FADE; o.push(y); }
  /** 用剛才停頓的聲音補到句尾，讓最後一塊能算完 */
  async finish(o, end) { const q = this.cut(end - 3200, end), p = cat(q.slice().reverse(), q); while (this.out < end) this.emit(o, await this.e.push(p.slice()), end); }
}
