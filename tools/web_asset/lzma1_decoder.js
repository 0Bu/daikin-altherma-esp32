// Pure-TypedArray standalone LZMA1 (.lzma FORMAT_ALONE) decoder.
// Zero globals, zero 64-bit array pairs, strict 13-byte header and bounds checks.
function lzma1Decompress(p, M) {
  "use strict";
  const F = () => { throw Error("corrupted input"); };
  if (!p || (!(p instanceof Uint8Array) && Object.prototype.toString.call(p) !== "[object Uint8Array]") || p.length < 18) F();
  const q = p[0];
  if (q >= 225) F();
  const lc = q % 9, rm = (q / 9) | 0, lp = rm % 5, pb = (rm / 5) | 0;
  const U = (i) => (p[i] | (p[i + 1] << 8) | (p[i + 2] << 16) | (p[i + 3] << 24)) >>> 0;
  const D = U(1), O = U(5), L = M > 0 ? M : 3 << 19;
  if (!D || D > (1 << 20) || U(9) || !O || O > L) F();

  const B = 1846;
  const P = new Uint16Array(B + (768 << (lc + lp))).fill(1024);
  const o = new Uint8Array(O), I = p.length;
  let n = 13, R = -1, C = 0;
  for (let i = 0; i < 5; i++) C = (C << 8) | p[n++];

  const N = () => {
    if ((R >>> 24) === 0) {
      if (n >= I) F();
      C = (C << 8) | p[n++];
      R <<= 8;
    }
  };
  const K = 1 << 31;
  const b = (x) => {
    const t = P[x], u = ((R >>> 11) * t) | 0;
    if ((C ^ K) < (u ^ K)) {
      R = u;
      P[x] = t + ((2048 - t) >>> 5);
      N();
      return 0;
    }
    R = (R - u) | 0;
    C = (C - u) | 0;
    P[x] = t - (t >>> 5);
    N();
    return 1;
  };
  const T = (a, k) => {
    let m = 1;
    const c = 1 << k;
    while (k--) m = (m << 1) | b(a + m);
    return m - c;
  };
  const V = (a, k) => {
    let m = 1, s = 0;
    for (let i = 0; i < k; i++) {
      const d = b(a + m);
      m = (m << 1) | d;
      s |= d << i;
    }
    return s;
  };
  const E = (k) => {
    let r = 0;
    while (k--) {
      R >>>= 1;
      r <<= 1;
      if ((C ^ K) >= (R ^ K)) {
        C = (C - R) | 0;
        r |= 1;
      }
      N();
    }
    return r >>> 0;
  };
  const G = (a, s) =>
    b(a) === 0 ? T(a + 2 + (s << 3), 3) :
    b(a + 1) === 0 ? 8 + T(a + 130 + (s << 3), 3) :
    16 + T(a + 258, 8);

  const pm = (1 << pb) - 1, lm = (1 << lp) - 1, ls = 8 - lc;
  let st = 0, r0 = 0, r1 = 0, r2 = 0, r3 = 0, w = 0;

  while (w < O) {
    const ps = w & pm;
    if (b((st << 4) + ps) === 0) {
      const lb = B + (((w & lm) << lc) + ((w ? o[w - 1] : 0) >>> ls)) * 768;
      let y = 1;
      if (st >= 7) {
        if (r0 >= w) F();
        let mb = o[w - r0 - 1];
        while (y < 256) {
          const m = (mb >>> 7) & 1;
          mb = (mb << 1) & 0xff;
          const d = b(lb + ((1 + m) << 8) + y);
          y = (y << 1) | d;
          if (m !== d) break;
        }
      }
      while (y < 256) y = (y << 1) | b(lb + y);
      o[w++] = y & 0xff;
      st = st < 4 ? 0 : st < 10 ? st - 3 : st - 6;
    } else {
      let l = 0;
      if (b(192 + st)) {
        if (b(204 + st) === 0) {
          if (b(240 + (st << 4) + ps) === 0) {
            st = st < 7 ? 9 : 11;
            l = 1;
          }
        } else {
          let d = r1;
          if (b(216 + st)) {
            if (b(228 + st) === 0) d = r2;
            else { d = r3; r3 = r2; }
            r2 = r1;
          }
          r1 = r0;
          r0 = d;
        }
        if (!l) {
          l = 2 + G(1332, ps);
          st = st < 7 ? 8 : 11;
        }
      } else {
        r3 = r2; r2 = r1; r1 = r0;
        l = 2 + G(818, ps);
        st = st < 7 ? 7 : 10;
        const sl = T(432 + ((l - 2 < 4 ? l - 2 : 3) << 6), 6);
        if (sl >= 4) {
          const db = (sl >> 1) - 1;
          r0 = ((2 | (sl & 1)) << db) >>> 0;
          r0 = sl < 14
            ? r0 + V(688 + r0 - sl - 1, db)
            : (r0 + (E(db - 4) << 4) + V(802, 4)) >>> 0;
        } else {
          r0 = sl;
        }
      }
      if (r0 >= w || r0 >= D || w + l > O) F();
      let s = w - r0 - 1;
      while (l--) o[w++] = o[s++];
    }
  }
  return o;
}
