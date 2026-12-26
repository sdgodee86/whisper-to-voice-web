/* 回聲消除：用喇叭播放轉換後的聲音時，從麥克風聲音扣掉它。
   分段頻域卡爾曼濾波（不怕同時說話）＋殘餘回聲壓低。y = 麥克風，x = 同一時間送去播放的聲音，都是 16 kHz */
'use strict';
const FFT = (() => { const M = 512, c = new Float64Array(M / 2), s = new Float64Array(M / 2), rev = new Uint16Array(M); for (let i = 0; i < M / 2; i++) { c[i] = Math.cos(2 * Math.PI * i / M); s[i] = Math.sin(2 * Math.PI * i / M); } for (let i = 0; i < M; i++) { let r = 0; for (let b = 0; b < 9; b++) if (i >> b & 1) r |= 256 >> b; rev[i] = r; }
  return (re, im) => { for (let i = 0; i < M; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let h = 1; h < M; h *= 2) { const st = M / (2 * h); for (let k = 0; k < h; k++) { const wr = c[k * st], wi = -s[k * st]; for (let i = k; i < M; i += 2 * h) { const j = i + h, a = re[j] * wr - im[j] * wi, b = re[j] * wi + im[j] * wr; re[j] = re[i] - a; im[j] = im[i] - b; re[i] += a; im[i] += b; } } } }; })();
class Aec {
  /** delay：喇叭到麥克風的延遲（點數），由 Aec.delay 量出來 */
  constructor(delay = 0, post = true, sec = .3) { const N = this.N = 256, F = this.F = 257, P = this.P = Math.floor(sec * 16000 / N), z = () => Array.from({ length: P }, () => new Float64Array(F)); this.post = post; this.d = Math.max(0, delay - 96);
    this.Xr = z(); this.Xi = z(); this.Wr = z(); this.Wi = z(); this.C = z(); for (const c of this.C) c.fill(.1); this.S = new Float64Array(F).fill(1e-3); this.x0 = new Float64Array(N); this.re = new Float64Array(512); this.im = new Float64Array(512); this.by = []; this.bx = new Array(this.d).fill(0);
    this.win = Float64Array.from({ length: 512 }, (_, i) => Math.sqrt(.5 - .5 * Math.cos(2 * Math.PI * i / 512))); this.leak = new Float64Array(F).fill(.3); this.Pe = new Float64Array(F); this.Pd = new Float64Array(F); this.G = new Float64Array(F).fill(1); this.pe = new Float64Array(N); this.pd = new Float64Array(N); this.ol = new Float64Array(N); }
  /** 半邊頻譜 → 512 點實數（放在 this.re） */
  inv(r, i) { const a = this.re, b = this.im; for (let k = 0; k < 257; k++) { a[k] = r[k]; b[k] = -i[k]; } for (let k = 1; k < 256; k++) { a[512 - k] = r[k]; b[512 - k] = i[k]; } FFT(a, b); for (let k = 0; k < 512; k++) a[k] /= 512; return a; }
  fwd(p, q, w) { const a = this.re, b = this.im; b.fill(0); if (p) a.set(p); else a.fill(0, 0, 256); a.set(q, 256); if (w) for (let k = 0; k < 512; k++) a[k] *= w[k]; FFT(a, b); return [a.slice(0, 257), b.slice(0, 257)]; }
  block(y, x) { const { N, F, P, Xr, Xi, Wr, Wi, C, S } = this, A = .9995; const [r0, i0] = this.fwd(this.x0, x); this.x0 = x; Xr.pop(); Xi.pop(); Xr.unshift(r0); Xi.unshift(i0);
    const Dr = new Float64Array(F), Di = new Float64Array(F), XP = new Float64Array(F); for (let p = 0; p < P; p++) { const a = Xr[p], b = Xi[p], u = Wr[p], v = Wi[p], c = C[p]; for (let k = 0; k < F; k++) { Dr[k] += a[k] * u[k] - b[k] * v[k]; Di[k] += a[k] * v[k] + b[k] * u[k]; XP[k] += (a[k] * a[k] + b[k] * b[k]) * c[k]; } }
    const d = this.inv(Dr, Di).slice(N), e = new Float64Array(N); for (let i = 0; i < N; i++) e[i] = y[i] - d[i]; const [Er, Ei] = this.fwd(null, e), D = new Float64Array(F); for (let k = 0; k < F; k++) { S[k] = .8 * S[k] + .2 * Math.max(Er[k] * Er[k] + Ei[k] * Ei[k], 1e-8); D[k] = .5 * XP[k] + (this.fast || S[k]) + 1e-8; }
    const gr = new Float64Array(F), gi = new Float64Array(F), z = new Float64Array(N); for (let p = 0; p < P; p++) { const a = Xr[p], b = Xi[p], u = Wr[p], v = Wi[p], c = C[p]; for (let k = 0; k < F; k++) { const m = c[k] / D[k]; gr[k] = m * (a[k] * Er[k] + b[k] * Ei[k]); gi[k] = m * (a[k] * Ei[k] - b[k] * Er[k]); }
      const t = this.inv(gr, gi); t.fill(0, N); this.im.fill(0); FFT(t, this.im); for (let k = 0; k < F; k++) { u[k] = A * (u[k] + t[k]); v[k] = A * (v[k] + this.im[k]); c[k] = A * A * Math.max(1 - .5 * c[k] * (a[k] * a[k] + b[k] * b[k]) / D[k], 0) * c[k] + (1 - A * A) * (u[k] * u[k] + v[k] * v[k]) + 1e-10; } }
    if (!this.post) return e; const [ar, ai] = this.fwd(this.pe, e, this.win), [br, bi] = this.fwd(this.pd, d, this.win); this.pe = e; this.pd = d;
    for (let k = 0; k < F; k++) { this.Pe[k] = .6 * this.Pe[k] + .4 * (ar[k] * ar[k] + ai[k] * ai[k]); this.Pd[k] = .6 * this.Pd[k] + .4 * (br[k] * br[k] + bi[k] * bi[k]); const r = this.Pe[k] / (this.Pd[k] + 1e-9), l = this.leak; l[k] = r < l[k] ? .9 * l[k] + .1 * r : Math.min(l[k] * 1.004, .5); const g = this.Pd[k] > 1e-7 ? Math.min(1, Math.max(.03, 1 - 2 * l[k] * this.Pd[k] / (this.Pe[k] + 1e-12))) : 1; this.G[k] = .5 * this.G[k] + .5 * g; ar[k] *= this.G[k]; ai[k] *= this.G[k]; }
    const o = this.inv(ar, ai), q = new Float64Array(N); for (let i = 0; i < N; i++) { q[i] = this.ol[i] + o[i] * this.win[i]; this.ol[i] = o[N + i] * this.win[N + i]; } return q; }
  /** 用測試音快速學會房間和喇叭的特性（這時沒有人說話）；回傳最後一遍扣除後的聲音 */
  train(y, x) { const p = this.post; let o; this.post = false; for (let k = 0; k < 3; k++) { for (const c of this.C) c.fill(1); this.zero(); this.fast = .1; o = this.push(y, x); } this.fast = 0; for (const c of this.C) c.fill(.01); this.zero(); this.S.fill(1e-3); this.post = p; return o; }
  zero() { for (const l of [this.Xr, this.Xi]) for (const c of l) c.fill(0); this.x0 = new Float64Array(256); this.by = []; this.bx = new Array(this.d).fill(0); }
  push(y, x) { for (const v of y) this.by.push(v); for (const v of x) this.bx.push(v); const n = Math.floor(this.by.length / 256), o = new Float32Array(n * 256); for (let i = 0; i < n; i++) o.set(this.block(Float64Array.from(this.by.splice(0, 256)), Float64Array.from(this.bx.splice(0, 256))), i * 256); return o; }
  /** 用測試音找出延遲；沒聽到就回傳 -1 */
  static delay(y, x, max = 12800) { let s = 0, n = Math.min(12000, x.length - 1600); let best = 0, at = -1, tot = 0, m = Math.min(max, y.length - n - 1600); for (let l = 0; l < m; l++) { s = 0; for (let i = 0; i < n; i += 1) s += x[1600 + i] * y[1600 + i + l]; const a = Math.abs(s); tot += a; if (a > best) { best = a; at = l; } } return best > 12 * tot / m ? at : -1; }
  /** 測試音：2 秒沙沙聲，頭尾淡入淡出 */
  static probe() { const x = new Float32Array(32000); for (let i = 0; i < x.length; i++) x[i] = (Math.random() + Math.random() + Math.random() - 1.5) * .16 * Math.min(1, i / 1600, (x.length - i) / 1600); return x; }
}
