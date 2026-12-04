"use strict";
(() => {
  // ../../packages/core/src/encoding.ts
  var DecodeError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "DecodeError";
    }
  };
  var enc = new TextEncoder();
  var dec = new TextDecoder("utf-8", { fatal: true });
  function pushVarint(out, n) {
    if (!Number.isSafeInteger(n) || n < 0) throw new TypeError(`not a uint: ${n}`);
    while (n >= 128) {
      out.push(n % 128 | 128);
      n = Math.floor(n / 128);
    }
    out.push(n);
  }
  function compareBytes(a, b) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const d = a[i] - b[i];
      if (d !== 0) return d;
    }
    return a.length - b.length;
  }
  function write(out, v) {
    if (v === null) {
      out.push(0);
    } else if (typeof v === "number") {
      out.push(1);
      pushVarint(out, v);
    } else if (typeof v === "string") {
      const b = enc.encode(v);
      out.push(3);
      pushVarint(out, b.length);
      for (const x of b) out.push(x);
    } else if (v instanceof Uint8Array) {
      out.push(2);
      pushVarint(out, v.length);
      for (const x of v) out.push(x);
    } else if (Array.isArray(v)) {
      out.push(4);
      pushVarint(out, v.length);
      for (const item of v) write(out, item);
    } else if (typeof v === "object") {
      const keys = Object.keys(v).map((k) => ({ k, b: enc.encode(k) }));
      keys.sort((x, y) => compareBytes(x.b, y.b));
      out.push(5);
      pushVarint(out, keys.length);
      for (const { k } of keys) {
        write(out, k);
        write(out, v[k]);
      }
    } else {
      throw new TypeError(`unencodable value: ${String(v)}`);
    }
  }
  function encode(v) {
    const out = [];
    write(out, v);
    return Uint8Array.from(out);
  }
  var Reader = class {
    constructor(buf) {
      this.buf = buf;
    }
    pos = 0;
    byte() {
      if (this.pos >= this.buf.length) throw new DecodeError("unexpected end");
      return this.buf[this.pos++];
    }
    varint() {
      let result = 0;
      let mul = 1;
      for (let i = 0; ; i++) {
        const b = this.byte();
        result += (b & 127) * mul;
        if (!Number.isSafeInteger(result)) throw new DecodeError("varint overflow");
        if ((b & 128) === 0) {
          if (b === 0 && i > 0) throw new DecodeError("non-minimal varint");
          return result;
        }
        mul *= 128;
      }
    }
    take(n) {
      if (n > this.buf.length - this.pos) throw new DecodeError("unexpected end");
      const s = this.buf.subarray(this.pos, this.pos + n);
      this.pos += n;
      return s;
    }
  };
  function readString(r) {
    const len = r.varint();
    try {
      return dec.decode(r.take(len));
    } catch (e) {
      if (e instanceof DecodeError) throw e;
      throw new DecodeError("invalid utf8");
    }
  }
  function read(r, depth) {
    if (depth > 64) throw new DecodeError("too deep");
    const tag = r.byte();
    switch (tag) {
      case 0:
        return null;
      case 1:
        return r.varint();
      case 2:
        return r.take(r.varint()).slice();
      case 3:
        return readString(r);
      case 4: {
        const n = r.varint();
        const arr = [];
        for (let i = 0; i < n; i++) arr.push(read(r, depth + 1));
        return arr;
      }
      case 5: {
        const n = r.varint();
        const obj = {};
        let prev = null;
        for (let i = 0; i < n; i++) {
          if (r.byte() !== 3) throw new DecodeError("map key must be string");
          const k = readString(r);
          const kb = enc.encode(k);
          if (prev && compareBytes(prev, kb) >= 0) throw new DecodeError("map keys unsorted or duplicate");
          prev = kb;
          Object.defineProperty(obj, k, { value: read(r, depth + 1), enumerable: true, writable: true, configurable: true });
        }
        return obj;
      }
      default:
        throw new DecodeError(`unknown tag ${tag}`);
    }
  }
  function decode(buf) {
    const r = new Reader(buf);
    const v = read(r, 0);
    if (r.pos !== buf.length) throw new DecodeError("trailing bytes");
    return v;
  }

  // ../../node_modules/.pnpm/@noble+ed25519@2.3.0/node_modules/@noble/ed25519/index.js
  var ed25519_CURVE = {
    p: 0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffedn,
    n: 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn,
    h: 8n,
    a: 0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffecn,
    d: 0x52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3n,
    Gx: 0x216936d3cd6e53fec0a4e231fdd6dc5c692cc7609525a7b2c9562d608f25d51an,
    Gy: 0x6666666666666666666666666666666666666666666666666666666666666658n
  };
  var { p: P, n: N, Gx, Gy, a: _a, d: _d } = ed25519_CURVE;
  var h = 8n;
  var L = 32;
  var L2 = 64;
  var err = (m = "") => {
    throw new Error(m);
  };
  var isBig = (n) => typeof n === "bigint";
  var isStr = (s) => typeof s === "string";
  var isBytes = (a) => a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
  var abytes = (a, l) => !isBytes(a) || typeof l === "number" && l > 0 && a.length !== l ? err("Uint8Array expected") : a;
  var u8n = (len) => new Uint8Array(len);
  var u8fr = (buf) => Uint8Array.from(buf);
  var padh = (n, pad) => n.toString(16).padStart(pad, "0");
  var bytesToHex = (b) => Array.from(abytes(b)).map((e) => padh(e, 2)).join("");
  var C = { _0: 48, _9: 57, A: 65, F: 70, a: 97, f: 102 };
  var _ch = (ch) => {
    if (ch >= C._0 && ch <= C._9)
      return ch - C._0;
    if (ch >= C.A && ch <= C.F)
      return ch - (C.A - 10);
    if (ch >= C.a && ch <= C.f)
      return ch - (C.a - 10);
    return;
  };
  var hexToBytes = (hex) => {
    const e = "hex invalid";
    if (!isStr(hex))
      return err(e);
    const hl = hex.length;
    const al = hl / 2;
    if (hl % 2)
      return err(e);
    const array = u8n(al);
    for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
      const n1 = _ch(hex.charCodeAt(hi));
      const n2 = _ch(hex.charCodeAt(hi + 1));
      if (n1 === void 0 || n2 === void 0)
        return err(e);
      array[ai] = n1 * 16 + n2;
    }
    return array;
  };
  var toU8 = (a, len) => abytes(isStr(a) ? hexToBytes(a) : u8fr(abytes(a)), len);
  var cr = () => globalThis?.crypto;
  var subtle = () => cr()?.subtle ?? err("crypto.subtle must be defined");
  var concatBytes = (...arrs) => {
    const r = u8n(arrs.reduce((sum, a) => sum + abytes(a).length, 0));
    let pad = 0;
    arrs.forEach((a) => {
      r.set(a, pad);
      pad += a.length;
    });
    return r;
  };
  var randomBytes = (len = L) => {
    const c = cr();
    return c.getRandomValues(u8n(len));
  };
  var big = BigInt;
  var arange = (n, min, max2, msg = "bad number: out of range") => isBig(n) && min <= n && n < max2 ? n : err(msg);
  var M = (a, b = P) => {
    const r = a % b;
    return r >= 0n ? r : b + r;
  };
  var modN = (a) => M(a, N);
  var invert = (num, md) => {
    if (num === 0n || md <= 0n)
      err("no inverse n=" + num + " mod=" + md);
    let a = M(num, md), b = md, x = 0n, y = 1n, u = 1n, v = 0n;
    while (a !== 0n) {
      const q = b / a, r = b % a;
      const m = x - u * q, n = y - v * q;
      b = a, a = r, x = u, y = v, u = m, v = n;
    }
    return b === 1n ? M(x, md) : err("no inverse");
  };
  var callHash = (name) => {
    const fn = etc[name];
    if (typeof fn !== "function")
      err("hashes." + name + " not set");
    return fn;
  };
  var apoint = (p) => p instanceof Point ? p : err("Point expected");
  var B256 = 2n ** 256n;
  var Point = class _Point {
    static BASE;
    static ZERO;
    ex;
    ey;
    ez;
    et;
    constructor(ex, ey, ez, et2) {
      const max2 = B256;
      this.ex = arange(ex, 0n, max2);
      this.ey = arange(ey, 0n, max2);
      this.ez = arange(ez, 1n, max2);
      this.et = arange(et2, 0n, max2);
      Object.freeze(this);
    }
    static fromAffine(p) {
      return new _Point(p.x, p.y, 1n, M(p.x * p.y));
    }
    /** RFC8032 5.1.3: Uint8Array to Point. */
    static fromBytes(hex, zip215 = false) {
      const d = _d;
      const normed = u8fr(abytes(hex, L));
      const lastByte = hex[31];
      normed[31] = lastByte & ~128;
      const y = bytesToNumLE(normed);
      const max2 = zip215 ? B256 : P;
      arange(y, 0n, max2);
      const y2 = M(y * y);
      const u = M(y2 - 1n);
      const v = M(d * y2 + 1n);
      let { isValid, value: x } = uvRatio(u, v);
      if (!isValid)
        err("bad point: y not sqrt");
      const isXOdd = (x & 1n) === 1n;
      const isLastByteOdd = (lastByte & 128) !== 0;
      if (!zip215 && x === 0n && isLastByteOdd)
        err("bad point: x==0, isLastByteOdd");
      if (isLastByteOdd !== isXOdd)
        x = M(-x);
      return new _Point(x, y, 1n, M(x * y));
    }
    /** Checks if the point is valid and on-curve. */
    assertValidity() {
      const a = _a;
      const d = _d;
      const p = this;
      if (p.is0())
        throw new Error("bad point: ZERO");
      const { ex: X, ey: Y, ez: Z, et: T } = p;
      const X2 = M(X * X);
      const Y2 = M(Y * Y);
      const Z2 = M(Z * Z);
      const Z4 = M(Z2 * Z2);
      const aX2 = M(X2 * a);
      const left = M(Z2 * M(aX2 + Y2));
      const right = M(Z4 + M(d * M(X2 * Y2)));
      if (left !== right)
        throw new Error("bad point: equation left != right (1)");
      const XY = M(X * Y);
      const ZT = M(Z * T);
      if (XY !== ZT)
        throw new Error("bad point: equation left != right (2)");
      return this;
    }
    /** Equality check: compare points P&Q. */
    equals(other) {
      const { ex: X1, ey: Y1, ez: Z1 } = this;
      const { ex: X2, ey: Y2, ez: Z2 } = apoint(other);
      const X1Z2 = M(X1 * Z2);
      const X2Z1 = M(X2 * Z1);
      const Y1Z2 = M(Y1 * Z2);
      const Y2Z1 = M(Y2 * Z1);
      return X1Z2 === X2Z1 && Y1Z2 === Y2Z1;
    }
    is0() {
      return this.equals(I);
    }
    /** Flip point over y coordinate. */
    negate() {
      return new _Point(M(-this.ex), this.ey, this.ez, M(-this.et));
    }
    /** Point doubling. Complete formula. Cost: `4M + 4S + 1*a + 6add + 1*2`. */
    double() {
      const { ex: X1, ey: Y1, ez: Z1 } = this;
      const a = _a;
      const A = M(X1 * X1);
      const B = M(Y1 * Y1);
      const C2 = M(2n * M(Z1 * Z1));
      const D = M(a * A);
      const x1y1 = X1 + Y1;
      const E = M(M(x1y1 * x1y1) - A - B);
      const G2 = D + B;
      const F = G2 - C2;
      const H = D - B;
      const X3 = M(E * F);
      const Y3 = M(G2 * H);
      const T3 = M(E * H);
      const Z3 = M(F * G2);
      return new _Point(X3, Y3, Z3, T3);
    }
    /** Point addition. Complete formula. Cost: `8M + 1*k + 8add + 1*2`. */
    add(other) {
      const { ex: X1, ey: Y1, ez: Z1, et: T1 } = this;
      const { ex: X2, ey: Y2, ez: Z2, et: T2 } = apoint(other);
      const a = _a;
      const d = _d;
      const A = M(X1 * X2);
      const B = M(Y1 * Y2);
      const C2 = M(T1 * d * T2);
      const D = M(Z1 * Z2);
      const E = M((X1 + Y1) * (X2 + Y2) - A - B);
      const F = M(D - C2);
      const G2 = M(D + C2);
      const H = M(B - a * A);
      const X3 = M(E * F);
      const Y3 = M(G2 * H);
      const T3 = M(E * H);
      const Z3 = M(F * G2);
      return new _Point(X3, Y3, Z3, T3);
    }
    /**
     * Point-by-scalar multiplication. Scalar must be in range 1 <= n < CURVE.n.
     * Uses {@link wNAF} for base point.
     * Uses fake point to mitigate side-channel leakage.
     * @param n scalar by which point is multiplied
     * @param safe safe mode guards against timing attacks; unsafe mode is faster
     */
    multiply(n, safe = true) {
      if (!safe && (n === 0n || this.is0()))
        return I;
      arange(n, 1n, N);
      if (n === 1n)
        return this;
      if (this.equals(G))
        return wNAF(n).p;
      let p = I;
      let f = G;
      for (let d = this; n > 0n; d = d.double(), n >>= 1n) {
        if (n & 1n)
          p = p.add(d);
        else if (safe)
          f = f.add(d);
      }
      return p;
    }
    /** Convert point to 2d xy affine point. (X, Y, Z) ∋ (x=X/Z, y=Y/Z) */
    toAffine() {
      const { ex: x, ey: y, ez: z } = this;
      if (this.equals(I))
        return { x: 0n, y: 1n };
      const iz = invert(z, P);
      if (M(z * iz) !== 1n)
        err("invalid inverse");
      return { x: M(x * iz), y: M(y * iz) };
    }
    toBytes() {
      const { x, y } = this.assertValidity().toAffine();
      const b = numTo32bLE(y);
      b[31] |= x & 1n ? 128 : 0;
      return b;
    }
    toHex() {
      return bytesToHex(this.toBytes());
    }
    // encode to hex string
    clearCofactor() {
      return this.multiply(big(h), false);
    }
    isSmallOrder() {
      return this.clearCofactor().is0();
    }
    isTorsionFree() {
      let p = this.multiply(N / 2n, false).double();
      if (N % 2n)
        p = p.add(this);
      return p.is0();
    }
    static fromHex(hex, zip215) {
      return _Point.fromBytes(toU8(hex), zip215);
    }
    get x() {
      return this.toAffine().x;
    }
    get y() {
      return this.toAffine().y;
    }
    toRawBytes() {
      return this.toBytes();
    }
  };
  var G = new Point(Gx, Gy, 1n, M(Gx * Gy));
  var I = new Point(0n, 1n, 1n, 0n);
  Point.BASE = G;
  Point.ZERO = I;
  var numTo32bLE = (num) => hexToBytes(padh(arange(num, 0n, B256), L2)).reverse();
  var bytesToNumLE = (b) => big("0x" + bytesToHex(u8fr(abytes(b)).reverse()));
  var pow2 = (x, power) => {
    let r = x;
    while (power-- > 0n) {
      r *= r;
      r %= P;
    }
    return r;
  };
  var pow_2_252_3 = (x) => {
    const x2 = x * x % P;
    const b2 = x2 * x % P;
    const b4 = pow2(b2, 2n) * b2 % P;
    const b5 = pow2(b4, 1n) * x % P;
    const b10 = pow2(b5, 5n) * b5 % P;
    const b20 = pow2(b10, 10n) * b10 % P;
    const b40 = pow2(b20, 20n) * b20 % P;
    const b80 = pow2(b40, 40n) * b40 % P;
    const b160 = pow2(b80, 80n) * b80 % P;
    const b240 = pow2(b160, 80n) * b80 % P;
    const b250 = pow2(b240, 10n) * b10 % P;
    const pow_p_5_8 = pow2(b250, 2n) * x % P;
    return { pow_p_5_8, b2 };
  };
  var RM1 = 0x2b8324804fc1df0b2b4d00993dfbd7a72f431806ad2fe478c4ee1b274a0ea0b0n;
  var uvRatio = (u, v) => {
    const v3 = M(v * v * v);
    const v7 = M(v3 * v3 * v);
    const pow = pow_2_252_3(u * v7).pow_p_5_8;
    let x = M(u * v3 * pow);
    const vx2 = M(v * x * x);
    const root1 = x;
    const root2 = M(x * RM1);
    const useRoot1 = vx2 === u;
    const useRoot2 = vx2 === M(-u);
    const noRoot = vx2 === M(-u * RM1);
    if (useRoot1)
      x = root1;
    if (useRoot2 || noRoot)
      x = root2;
    if ((M(x) & 1n) === 1n)
      x = M(-x);
    return { isValid: useRoot1 || useRoot2, value: x };
  };
  var modL_LE = (hash) => modN(bytesToNumLE(hash));
  var sha512s = (...m) => callHash("sha512Sync")(...m);
  var hash2extK = (hashed) => {
    const head = hashed.slice(0, L);
    head[0] &= 248;
    head[31] &= 127;
    head[31] |= 64;
    const prefix = hashed.slice(L, L2);
    const scalar = modL_LE(head);
    const point = G.multiply(scalar);
    const pointBytes = point.toBytes();
    return { head, prefix, scalar, point, pointBytes };
  };
  var getExtendedPublicKey = (priv) => hash2extK(sha512s(toU8(priv, L)));
  var getPublicKey = (priv) => getExtendedPublicKey(priv).pointBytes;
  var hashFinishS = (res) => res.finish(sha512s(res.hashable));
  var _sign = (e, rBytes, msg) => {
    const { pointBytes: P2, scalar: s } = e;
    const r = modL_LE(rBytes);
    const R = G.multiply(r).toBytes();
    const hashable = concatBytes(R, P2, msg);
    const finish = (hashed) => {
      const S = modN(r + modL_LE(hashed) * s);
      return abytes(concatBytes(R, numTo32bLE(S)), L2);
    };
    return { hashable, finish };
  };
  var sign = (msg, privKey) => {
    const m = toU8(msg);
    const e = getExtendedPublicKey(privKey);
    const rBytes = sha512s(e.prefix, m);
    return hashFinishS(_sign(e, rBytes, m));
  };
  var veriOpts = { zip215: true };
  var _verify = (sig, msg, pub, opts = veriOpts) => {
    sig = toU8(sig, L2);
    msg = toU8(msg);
    pub = toU8(pub, L);
    const { zip215 } = opts;
    let A;
    let R;
    let s;
    let SB;
    let hashable = Uint8Array.of();
    try {
      A = Point.fromHex(pub, zip215);
      R = Point.fromHex(sig.slice(0, L), zip215);
      s = bytesToNumLE(sig.slice(L, L2));
      SB = G.multiply(s, false);
      hashable = concatBytes(R.toBytes(), A.toBytes(), msg);
    } catch (error) {
    }
    const finish = (hashed) => {
      if (SB == null)
        return false;
      if (!zip215 && A.isSmallOrder())
        return false;
      const k = modL_LE(hashed);
      const RkA = R.add(A.multiply(k, false));
      return RkA.add(SB.negate()).clearCofactor().is0();
    };
    return { hashable, finish };
  };
  var verify = (s, m, p, opts = veriOpts) => hashFinishS(_verify(s, m, p, opts));
  var etc = {
    sha512Async: async (...messages) => {
      const s = subtle();
      const m = concatBytes(...messages);
      return u8n(await s.digest("SHA-512", m.buffer));
    },
    sha512Sync: void 0,
    bytesToHex,
    hexToBytes,
    concatBytes,
    mod: M,
    invert,
    randomBytes
  };
  var W = 8;
  var scalarBits = 256;
  var pwindows = Math.ceil(scalarBits / W) + 1;
  var pwindowSize = 2 ** (W - 1);
  var precompute = () => {
    const points = [];
    let p = G;
    let b = p;
    for (let w = 0; w < pwindows; w++) {
      b = p;
      points.push(b);
      for (let i = 1; i < pwindowSize; i++) {
        b = b.add(p);
        points.push(b);
      }
      p = b.double();
    }
    return points;
  };
  var Gpows = void 0;
  var ctneg = (cnd, p) => {
    const n = p.negate();
    return cnd ? n : p;
  };
  var wNAF = (n) => {
    const comp = Gpows || (Gpows = precompute());
    let p = I;
    let f = G;
    const pow_2_w = 2 ** W;
    const maxNum = pow_2_w;
    const mask = big(pow_2_w - 1);
    const shiftBy = big(W);
    for (let w = 0; w < pwindows; w++) {
      let wbits2 = Number(n & mask);
      n >>= shiftBy;
      if (wbits2 > pwindowSize) {
        wbits2 -= maxNum;
        n += 1n;
      }
      const off = w * pwindowSize;
      const offF = off;
      const offP = off + Math.abs(wbits2) - 1;
      const isEven = w % 2 !== 0;
      const isNeg = wbits2 < 0;
      if (wbits2 === 0) {
        f = f.add(ctneg(isEven, comp[offF]));
      } else {
        p = p.add(ctneg(isNeg, comp[offP]));
      }
    }
    return { p, f };
  };

  // ../../node_modules/.pnpm/@noble+hashes@1.8.0/node_modules/@noble/hashes/esm/utils.js
  function isBytes2(a) {
    return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
  }
  function abytes2(b, ...lengths) {
    if (!isBytes2(b))
      throw new Error("Uint8Array expected");
    if (lengths.length > 0 && !lengths.includes(b.length))
      throw new Error("Uint8Array expected of length " + lengths + ", got length=" + b.length);
  }
  function aexists(instance, checkFinished = true) {
    if (instance.destroyed)
      throw new Error("Hash instance has been destroyed");
    if (checkFinished && instance.finished)
      throw new Error("Hash#digest() has already been called");
  }
  function aoutput(out, instance) {
    abytes2(out);
    const min = instance.outputLen;
    if (out.length < min) {
      throw new Error("digestInto() expects output buffer of length at least " + min);
    }
  }
  function clean(...arrays) {
    for (let i = 0; i < arrays.length; i++) {
      arrays[i].fill(0);
    }
  }
  function createView(arr) {
    return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
  }
  function rotr(word, shift) {
    return word << 32 - shift | word >>> shift;
  }
  var hasHexBuiltin = /* @__PURE__ */ (() => (
    // @ts-ignore
    typeof Uint8Array.from([]).toHex === "function" && typeof Uint8Array.fromHex === "function"
  ))();
  var hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
  function bytesToHex2(bytes) {
    abytes2(bytes);
    if (hasHexBuiltin)
      return bytes.toHex();
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += hexes[bytes[i]];
    }
    return hex;
  }
  var asciis = { _0: 48, _9: 57, A: 65, F: 70, a: 97, f: 102 };
  function asciiToBase16(ch) {
    if (ch >= asciis._0 && ch <= asciis._9)
      return ch - asciis._0;
    if (ch >= asciis.A && ch <= asciis.F)
      return ch - (asciis.A - 10);
    if (ch >= asciis.a && ch <= asciis.f)
      return ch - (asciis.a - 10);
    return;
  }
  function hexToBytes2(hex) {
    if (typeof hex !== "string")
      throw new Error("hex string expected, got " + typeof hex);
    if (hasHexBuiltin)
      return Uint8Array.fromHex(hex);
    const hl = hex.length;
    const al = hl / 2;
    if (hl % 2)
      throw new Error("hex string expected, got unpadded hex of length " + hl);
    const array = new Uint8Array(al);
    for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
      const n1 = asciiToBase16(hex.charCodeAt(hi));
      const n2 = asciiToBase16(hex.charCodeAt(hi + 1));
      if (n1 === void 0 || n2 === void 0) {
        const char = hex[hi] + hex[hi + 1];
        throw new Error('hex string expected, got non-hex character "' + char + '" at index ' + hi);
      }
      array[ai] = n1 * 16 + n2;
    }
    return array;
  }
  function utf8ToBytes(str) {
    if (typeof str !== "string")
      throw new Error("string expected");
    return new Uint8Array(new TextEncoder().encode(str));
  }
  function toBytes(data) {
    if (typeof data === "string")
      data = utf8ToBytes(data);
    abytes2(data);
    return data;
  }
  var Hash = class {
  };
  function createHasher(hashCons) {
    const hashC = (msg) => hashCons().update(toBytes(msg)).digest();
    const tmp = hashCons();
    hashC.outputLen = tmp.outputLen;
    hashC.blockLen = tmp.blockLen;
    hashC.create = () => hashCons();
    return hashC;
  }

  // ../../node_modules/.pnpm/@noble+hashes@1.8.0/node_modules/@noble/hashes/esm/_md.js
  function setBigUint64(view, byteOffset, value, isLE) {
    if (typeof view.setBigUint64 === "function")
      return view.setBigUint64(byteOffset, value, isLE);
    const _32n2 = BigInt(32);
    const _u32_max = BigInt(4294967295);
    const wh = Number(value >> _32n2 & _u32_max);
    const wl = Number(value & _u32_max);
    const h2 = isLE ? 4 : 0;
    const l = isLE ? 0 : 4;
    view.setUint32(byteOffset + h2, wh, isLE);
    view.setUint32(byteOffset + l, wl, isLE);
  }
  function Chi(a, b, c) {
    return a & b ^ ~a & c;
  }
  function Maj(a, b, c) {
    return a & b ^ a & c ^ b & c;
  }
  var HashMD = class extends Hash {
    constructor(blockLen, outputLen, padOffset, isLE) {
      super();
      this.finished = false;
      this.length = 0;
      this.pos = 0;
      this.destroyed = false;
      this.blockLen = blockLen;
      this.outputLen = outputLen;
      this.padOffset = padOffset;
      this.isLE = isLE;
      this.buffer = new Uint8Array(blockLen);
      this.view = createView(this.buffer);
    }
    update(data) {
      aexists(this);
      data = toBytes(data);
      abytes2(data);
      const { view, buffer, blockLen } = this;
      const len = data.length;
      for (let pos = 0; pos < len; ) {
        const take = Math.min(blockLen - this.pos, len - pos);
        if (take === blockLen) {
          const dataView = createView(data);
          for (; blockLen <= len - pos; pos += blockLen)
            this.process(dataView, pos);
          continue;
        }
        buffer.set(data.subarray(pos, pos + take), this.pos);
        this.pos += take;
        pos += take;
        if (this.pos === blockLen) {
          this.process(view, 0);
          this.pos = 0;
        }
      }
      this.length += data.length;
      this.roundClean();
      return this;
    }
    digestInto(out) {
      aexists(this);
      aoutput(out, this);
      this.finished = true;
      const { buffer, view, blockLen, isLE } = this;
      let { pos } = this;
      buffer[pos++] = 128;
      clean(this.buffer.subarray(pos));
      if (this.padOffset > blockLen - pos) {
        this.process(view, 0);
        pos = 0;
      }
      for (let i = pos; i < blockLen; i++)
        buffer[i] = 0;
      setBigUint64(view, blockLen - 8, BigInt(this.length * 8), isLE);
      this.process(view, 0);
      const oview = createView(out);
      const len = this.outputLen;
      if (len % 4)
        throw new Error("_sha2: outputLen should be aligned to 32bit");
      const outLen = len / 4;
      const state = this.get();
      if (outLen > state.length)
        throw new Error("_sha2: outputLen bigger than state");
      for (let i = 0; i < outLen; i++)
        oview.setUint32(4 * i, state[i], isLE);
    }
    digest() {
      const { buffer, outputLen } = this;
      this.digestInto(buffer);
      const res = buffer.slice(0, outputLen);
      this.destroy();
      return res;
    }
    _cloneInto(to) {
      to || (to = new this.constructor());
      to.set(...this.get());
      const { blockLen, buffer, length, finished, destroyed, pos } = this;
      to.destroyed = destroyed;
      to.finished = finished;
      to.length = length;
      to.pos = pos;
      if (length % blockLen)
        to.buffer.set(buffer);
      return to;
    }
    clone() {
      return this._cloneInto();
    }
  };
  var SHA256_IV = /* @__PURE__ */ Uint32Array.from([
    1779033703,
    3144134277,
    1013904242,
    2773480762,
    1359893119,
    2600822924,
    528734635,
    1541459225
  ]);
  var SHA512_IV = /* @__PURE__ */ Uint32Array.from([
    1779033703,
    4089235720,
    3144134277,
    2227873595,
    1013904242,
    4271175723,
    2773480762,
    1595750129,
    1359893119,
    2917565137,
    2600822924,
    725511199,
    528734635,
    4215389547,
    1541459225,
    327033209
  ]);

  // ../../node_modules/.pnpm/@noble+hashes@1.8.0/node_modules/@noble/hashes/esm/_u64.js
  var U32_MASK64 = /* @__PURE__ */ BigInt(2 ** 32 - 1);
  var _32n = /* @__PURE__ */ BigInt(32);
  function fromBig(n, le = false) {
    if (le)
      return { h: Number(n & U32_MASK64), l: Number(n >> _32n & U32_MASK64) };
    return { h: Number(n >> _32n & U32_MASK64) | 0, l: Number(n & U32_MASK64) | 0 };
  }
  function split(lst, le = false) {
    const len = lst.length;
    let Ah = new Uint32Array(len);
    let Al = new Uint32Array(len);
    for (let i = 0; i < len; i++) {
      const { h: h2, l } = fromBig(lst[i], le);
      [Ah[i], Al[i]] = [h2, l];
    }
    return [Ah, Al];
  }
  var shrSH = (h2, _l, s) => h2 >>> s;
  var shrSL = (h2, l, s) => h2 << 32 - s | l >>> s;
  var rotrSH = (h2, l, s) => h2 >>> s | l << 32 - s;
  var rotrSL = (h2, l, s) => h2 << 32 - s | l >>> s;
  var rotrBH = (h2, l, s) => h2 << 64 - s | l >>> s - 32;
  var rotrBL = (h2, l, s) => h2 >>> s - 32 | l << 64 - s;
  function add(Ah, Al, Bh, Bl) {
    const l = (Al >>> 0) + (Bl >>> 0);
    return { h: Ah + Bh + (l / 2 ** 32 | 0) | 0, l: l | 0 };
  }
  var add3L = (Al, Bl, Cl) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0);
  var add3H = (low, Ah, Bh, Ch) => Ah + Bh + Ch + (low / 2 ** 32 | 0) | 0;
  var add4L = (Al, Bl, Cl, Dl) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0) + (Dl >>> 0);
  var add4H = (low, Ah, Bh, Ch, Dh) => Ah + Bh + Ch + Dh + (low / 2 ** 32 | 0) | 0;
  var add5L = (Al, Bl, Cl, Dl, El) => (Al >>> 0) + (Bl >>> 0) + (Cl >>> 0) + (Dl >>> 0) + (El >>> 0);
  var add5H = (low, Ah, Bh, Ch, Dh, Eh) => Ah + Bh + Ch + Dh + Eh + (low / 2 ** 32 | 0) | 0;

  // ../../node_modules/.pnpm/@noble+hashes@1.8.0/node_modules/@noble/hashes/esm/sha2.js
  var SHA256_K = /* @__PURE__ */ Uint32Array.from([
    1116352408,
    1899447441,
    3049323471,
    3921009573,
    961987163,
    1508970993,
    2453635748,
    2870763221,
    3624381080,
    310598401,
    607225278,
    1426881987,
    1925078388,
    2162078206,
    2614888103,
    3248222580,
    3835390401,
    4022224774,
    264347078,
    604807628,
    770255983,
    1249150122,
    1555081692,
    1996064986,
    2554220882,
    2821834349,
    2952996808,
    3210313671,
    3336571891,
    3584528711,
    113926993,
    338241895,
    666307205,
    773529912,
    1294757372,
    1396182291,
    1695183700,
    1986661051,
    2177026350,
    2456956037,
    2730485921,
    2820302411,
    3259730800,
    3345764771,
    3516065817,
    3600352804,
    4094571909,
    275423344,
    430227734,
    506948616,
    659060556,
    883997877,
    958139571,
    1322822218,
    1537002063,
    1747873779,
    1955562222,
    2024104815,
    2227730452,
    2361852424,
    2428436474,
    2756734187,
    3204031479,
    3329325298
  ]);
  var SHA256_W = /* @__PURE__ */ new Uint32Array(64);
  var SHA256 = class extends HashMD {
    constructor(outputLen = 32) {
      super(64, outputLen, 8, false);
      this.A = SHA256_IV[0] | 0;
      this.B = SHA256_IV[1] | 0;
      this.C = SHA256_IV[2] | 0;
      this.D = SHA256_IV[3] | 0;
      this.E = SHA256_IV[4] | 0;
      this.F = SHA256_IV[5] | 0;
      this.G = SHA256_IV[6] | 0;
      this.H = SHA256_IV[7] | 0;
    }
    get() {
      const { A, B, C: C2, D, E, F, G: G2, H } = this;
      return [A, B, C2, D, E, F, G2, H];
    }
    // prettier-ignore
    set(A, B, C2, D, E, F, G2, H) {
      this.A = A | 0;
      this.B = B | 0;
      this.C = C2 | 0;
      this.D = D | 0;
      this.E = E | 0;
      this.F = F | 0;
      this.G = G2 | 0;
      this.H = H | 0;
    }
    process(view, offset) {
      for (let i = 0; i < 16; i++, offset += 4)
        SHA256_W[i] = view.getUint32(offset, false);
      for (let i = 16; i < 64; i++) {
        const W15 = SHA256_W[i - 15];
        const W2 = SHA256_W[i - 2];
        const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
        const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;
        SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;
      }
      let { A, B, C: C2, D, E, F, G: G2, H } = this;
      for (let i = 0; i < 64; i++) {
        const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
        const T1 = H + sigma1 + Chi(E, F, G2) + SHA256_K[i] + SHA256_W[i] | 0;
        const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
        const T2 = sigma0 + Maj(A, B, C2) | 0;
        H = G2;
        G2 = F;
        F = E;
        E = D + T1 | 0;
        D = C2;
        C2 = B;
        B = A;
        A = T1 + T2 | 0;
      }
      A = A + this.A | 0;
      B = B + this.B | 0;
      C2 = C2 + this.C | 0;
      D = D + this.D | 0;
      E = E + this.E | 0;
      F = F + this.F | 0;
      G2 = G2 + this.G | 0;
      H = H + this.H | 0;
      this.set(A, B, C2, D, E, F, G2, H);
    }
    roundClean() {
      clean(SHA256_W);
    }
    destroy() {
      this.set(0, 0, 0, 0, 0, 0, 0, 0);
      clean(this.buffer);
    }
  };
  var K512 = /* @__PURE__ */ (() => split([
    "0x428a2f98d728ae22",
    "0x7137449123ef65cd",
    "0xb5c0fbcfec4d3b2f",
    "0xe9b5dba58189dbbc",
    "0x3956c25bf348b538",
    "0x59f111f1b605d019",
    "0x923f82a4af194f9b",
    "0xab1c5ed5da6d8118",
    "0xd807aa98a3030242",
    "0x12835b0145706fbe",
    "0x243185be4ee4b28c",
    "0x550c7dc3d5ffb4e2",
    "0x72be5d74f27b896f",
    "0x80deb1fe3b1696b1",
    "0x9bdc06a725c71235",
    "0xc19bf174cf692694",
    "0xe49b69c19ef14ad2",
    "0xefbe4786384f25e3",
    "0x0fc19dc68b8cd5b5",
    "0x240ca1cc77ac9c65",
    "0x2de92c6f592b0275",
    "0x4a7484aa6ea6e483",
    "0x5cb0a9dcbd41fbd4",
    "0x76f988da831153b5",
    "0x983e5152ee66dfab",
    "0xa831c66d2db43210",
    "0xb00327c898fb213f",
    "0xbf597fc7beef0ee4",
    "0xc6e00bf33da88fc2",
    "0xd5a79147930aa725",
    "0x06ca6351e003826f",
    "0x142929670a0e6e70",
    "0x27b70a8546d22ffc",
    "0x2e1b21385c26c926",
    "0x4d2c6dfc5ac42aed",
    "0x53380d139d95b3df",
    "0x650a73548baf63de",
    "0x766a0abb3c77b2a8",
    "0x81c2c92e47edaee6",
    "0x92722c851482353b",
    "0xa2bfe8a14cf10364",
    "0xa81a664bbc423001",
    "0xc24b8b70d0f89791",
    "0xc76c51a30654be30",
    "0xd192e819d6ef5218",
    "0xd69906245565a910",
    "0xf40e35855771202a",
    "0x106aa07032bbd1b8",
    "0x19a4c116b8d2d0c8",
    "0x1e376c085141ab53",
    "0x2748774cdf8eeb99",
    "0x34b0bcb5e19b48a8",
    "0x391c0cb3c5c95a63",
    "0x4ed8aa4ae3418acb",
    "0x5b9cca4f7763e373",
    "0x682e6ff3d6b2b8a3",
    "0x748f82ee5defb2fc",
    "0x78a5636f43172f60",
    "0x84c87814a1f0ab72",
    "0x8cc702081a6439ec",
    "0x90befffa23631e28",
    "0xa4506cebde82bde9",
    "0xbef9a3f7b2c67915",
    "0xc67178f2e372532b",
    "0xca273eceea26619c",
    "0xd186b8c721c0c207",
    "0xeada7dd6cde0eb1e",
    "0xf57d4f7fee6ed178",
    "0x06f067aa72176fba",
    "0x0a637dc5a2c898a6",
    "0x113f9804bef90dae",
    "0x1b710b35131c471b",
    "0x28db77f523047d84",
    "0x32caab7b40c72493",
    "0x3c9ebe0a15c9bebc",
    "0x431d67c49c100d4c",
    "0x4cc5d4becb3e42b6",
    "0x597f299cfc657e2a",
    "0x5fcb6fab3ad6faec",
    "0x6c44198c4a475817"
  ].map((n) => BigInt(n))))();
  var SHA512_Kh = /* @__PURE__ */ (() => K512[0])();
  var SHA512_Kl = /* @__PURE__ */ (() => K512[1])();
  var SHA512_W_H = /* @__PURE__ */ new Uint32Array(80);
  var SHA512_W_L = /* @__PURE__ */ new Uint32Array(80);
  var SHA512 = class extends HashMD {
    constructor(outputLen = 64) {
      super(128, outputLen, 16, false);
      this.Ah = SHA512_IV[0] | 0;
      this.Al = SHA512_IV[1] | 0;
      this.Bh = SHA512_IV[2] | 0;
      this.Bl = SHA512_IV[3] | 0;
      this.Ch = SHA512_IV[4] | 0;
      this.Cl = SHA512_IV[5] | 0;
      this.Dh = SHA512_IV[6] | 0;
      this.Dl = SHA512_IV[7] | 0;
      this.Eh = SHA512_IV[8] | 0;
      this.El = SHA512_IV[9] | 0;
      this.Fh = SHA512_IV[10] | 0;
      this.Fl = SHA512_IV[11] | 0;
      this.Gh = SHA512_IV[12] | 0;
      this.Gl = SHA512_IV[13] | 0;
      this.Hh = SHA512_IV[14] | 0;
      this.Hl = SHA512_IV[15] | 0;
    }
    // prettier-ignore
    get() {
      const { Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl } = this;
      return [Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl];
    }
    // prettier-ignore
    set(Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl) {
      this.Ah = Ah | 0;
      this.Al = Al | 0;
      this.Bh = Bh | 0;
      this.Bl = Bl | 0;
      this.Ch = Ch | 0;
      this.Cl = Cl | 0;
      this.Dh = Dh | 0;
      this.Dl = Dl | 0;
      this.Eh = Eh | 0;
      this.El = El | 0;
      this.Fh = Fh | 0;
      this.Fl = Fl | 0;
      this.Gh = Gh | 0;
      this.Gl = Gl | 0;
      this.Hh = Hh | 0;
      this.Hl = Hl | 0;
    }
    process(view, offset) {
      for (let i = 0; i < 16; i++, offset += 4) {
        SHA512_W_H[i] = view.getUint32(offset);
        SHA512_W_L[i] = view.getUint32(offset += 4);
      }
      for (let i = 16; i < 80; i++) {
        const W15h = SHA512_W_H[i - 15] | 0;
        const W15l = SHA512_W_L[i - 15] | 0;
        const s0h = rotrSH(W15h, W15l, 1) ^ rotrSH(W15h, W15l, 8) ^ shrSH(W15h, W15l, 7);
        const s0l = rotrSL(W15h, W15l, 1) ^ rotrSL(W15h, W15l, 8) ^ shrSL(W15h, W15l, 7);
        const W2h = SHA512_W_H[i - 2] | 0;
        const W2l = SHA512_W_L[i - 2] | 0;
        const s1h = rotrSH(W2h, W2l, 19) ^ rotrBH(W2h, W2l, 61) ^ shrSH(W2h, W2l, 6);
        const s1l = rotrSL(W2h, W2l, 19) ^ rotrBL(W2h, W2l, 61) ^ shrSL(W2h, W2l, 6);
        const SUMl = add4L(s0l, s1l, SHA512_W_L[i - 7], SHA512_W_L[i - 16]);
        const SUMh = add4H(SUMl, s0h, s1h, SHA512_W_H[i - 7], SHA512_W_H[i - 16]);
        SHA512_W_H[i] = SUMh | 0;
        SHA512_W_L[i] = SUMl | 0;
      }
      let { Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl } = this;
      for (let i = 0; i < 80; i++) {
        const sigma1h = rotrSH(Eh, El, 14) ^ rotrSH(Eh, El, 18) ^ rotrBH(Eh, El, 41);
        const sigma1l = rotrSL(Eh, El, 14) ^ rotrSL(Eh, El, 18) ^ rotrBL(Eh, El, 41);
        const CHIh = Eh & Fh ^ ~Eh & Gh;
        const CHIl = El & Fl ^ ~El & Gl;
        const T1ll = add5L(Hl, sigma1l, CHIl, SHA512_Kl[i], SHA512_W_L[i]);
        const T1h = add5H(T1ll, Hh, sigma1h, CHIh, SHA512_Kh[i], SHA512_W_H[i]);
        const T1l = T1ll | 0;
        const sigma0h = rotrSH(Ah, Al, 28) ^ rotrBH(Ah, Al, 34) ^ rotrBH(Ah, Al, 39);
        const sigma0l = rotrSL(Ah, Al, 28) ^ rotrBL(Ah, Al, 34) ^ rotrBL(Ah, Al, 39);
        const MAJh = Ah & Bh ^ Ah & Ch ^ Bh & Ch;
        const MAJl = Al & Bl ^ Al & Cl ^ Bl & Cl;
        Hh = Gh | 0;
        Hl = Gl | 0;
        Gh = Fh | 0;
        Gl = Fl | 0;
        Fh = Eh | 0;
        Fl = El | 0;
        ({ h: Eh, l: El } = add(Dh | 0, Dl | 0, T1h | 0, T1l | 0));
        Dh = Ch | 0;
        Dl = Cl | 0;
        Ch = Bh | 0;
        Cl = Bl | 0;
        Bh = Ah | 0;
        Bl = Al | 0;
        const All = add3L(T1l, sigma0l, MAJl);
        Ah = add3H(All, T1h, sigma0h, MAJh);
        Al = All | 0;
      }
      ({ h: Ah, l: Al } = add(this.Ah | 0, this.Al | 0, Ah | 0, Al | 0));
      ({ h: Bh, l: Bl } = add(this.Bh | 0, this.Bl | 0, Bh | 0, Bl | 0));
      ({ h: Ch, l: Cl } = add(this.Ch | 0, this.Cl | 0, Ch | 0, Cl | 0));
      ({ h: Dh, l: Dl } = add(this.Dh | 0, this.Dl | 0, Dh | 0, Dl | 0));
      ({ h: Eh, l: El } = add(this.Eh | 0, this.El | 0, Eh | 0, El | 0));
      ({ h: Fh, l: Fl } = add(this.Fh | 0, this.Fl | 0, Fh | 0, Fl | 0));
      ({ h: Gh, l: Gl } = add(this.Gh | 0, this.Gl | 0, Gh | 0, Gl | 0));
      ({ h: Hh, l: Hl } = add(this.Hh | 0, this.Hl | 0, Hh | 0, Hl | 0));
      this.set(Ah, Al, Bh, Bl, Ch, Cl, Dh, Dl, Eh, El, Fh, Fl, Gh, Gl, Hh, Hl);
    }
    roundClean() {
      clean(SHA512_W_H, SHA512_W_L);
    }
    destroy() {
      clean(this.buffer);
      this.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    }
  };
  var sha256 = /* @__PURE__ */ createHasher(() => new SHA256());
  var sha512 = /* @__PURE__ */ createHasher(() => new SHA512());

  // ../../node_modules/.pnpm/@noble+hashes@1.8.0/node_modules/@noble/hashes/esm/sha256.js
  var sha2562 = sha256;

  // ../../node_modules/.pnpm/@noble+hashes@1.8.0/node_modules/@noble/hashes/esm/sha512.js
  var sha5122 = sha512;

  // ../../packages/core/src/crypto.ts
  function ensureSyncHasher() {
    if (etc.sha512Sync === void 0) {
      etc.sha512Sync = (...m) => sha5122(etc.concatBytes(...m));
    }
  }
  var HEX_ID = /^[0-9a-f]{64}$/;
  var HEX_SIG = /^[0-9a-f]{128}$/;
  function hashHex(data) {
    return bytesToHex2(sha2562(data));
  }
  function createIdentity(seed) {
    if (seed.length !== 32) throw new RangeError("seed must be 32 bytes");
    ensureSyncHasher();
    const secret = seed.slice();
    const id = bytesToHex2(getPublicKey(secret));
    return { id, sign: (m) => bytesToHex2(sign(m, secret)) };
  }
  function verifySignature(sigHex, message, authorHex) {
    if (!HEX_SIG.test(sigHex) || !HEX_ID.test(authorHex)) return false;
    ensureSyncHasher();
    try {
      return verify(hexToBytes2(sigHex), message, hexToBytes2(authorHex));
    } catch {
      return false;
    }
  }

  // ../../packages/core/src/entry.ts
  function cachedVerifySignature(sigHex, message, authorHex, cache) {
    if (!cache) return verifySignature(sigHex, message, authorHex);
    const key = `${sigHex}|${authorHex}|${bytesToHex3(message)}`;
    const hit = cache.get(key);
    if (hit !== void 0) return hit;
    const ok = verifySignature(sigHex, message, authorHex);
    cache.set(key, ok);
    return ok;
  }
  function bytesToHex3(b) {
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }
  function emptyStore() {
    return { entries: /* @__PURE__ */ new Map() };
  }
  function signingBytes(e) {
    return encode({
      author: e.author,
      seq: e.seq,
      prev: e.prev,
      deps: e.deps,
      kind: e.kind,
      body: e.body,
      hlc: { wall: e.hlc.wall, counter: e.hlc.counter }
    });
  }
  function computeId(e) {
    return hashHex(signingBytes(e));
  }
  function headOf(store, author) {
    let best;
    for (const e of store.entries.values()) {
      if (e.author !== author) continue;
      if (!best || e.seq > best.seq || e.seq === best.seq && e.id < best.id) best = e;
    }
    return best;
  }
  function append(store, identity, input) {
    const head = headOf(store, identity.id);
    const deps = {};
    for (const [author, id2] of Object.entries(input.deps ?? {})) {
      const dep = store.entries.get(id2);
      if (!dep || dep.author !== author) throw new Error(`unknown dependency ${author}:${id2}`);
      if (author === identity.id) throw new Error("deps must reference other authors");
      deps[author] = id2;
    }
    const unsigned = {
      author: identity.id,
      seq: head ? head.seq + 1 : 0,
      prev: head ? head.id : null,
      deps,
      kind: input.kind,
      body: input.body.slice(),
      hlc: { wall: input.hlc.wall, counter: input.hlc.counter }
    };
    const id = computeId(unsigned);
    const entry = { ...unsigned, id, sig: identity.sign(hexToBytes2(id)) };
    const entries = new Map(store.entries);
    entries.set(id, entry);
    return { store: { entries }, entry };
  }
  var CHECKPOINT_KIND = "checkpoint";
  function checkpoint(store, identity, theirHead, hlc) {
    const head = store.entries.get(theirHead);
    if (!head) throw new Error(`unknown head ${theirHead}`);
    if (head.author === identity.id) throw new Error("checkpoint must reference another author's head");
    return append(store, identity, { kind: CHECKPOINT_KIND, body: new Uint8Array(0), hlc, deps: { [head.author]: theirHead } });
  }
  var isUint = (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  function wellFormed(e) {
    if (!isUint(e.seq) || typeof e.kind !== "string" || !(e.body instanceof Uint8Array)) return false;
    if (!e.hlc || !isUint(e.hlc.wall) || !isUint(e.hlc.counter)) return false;
    if (!HEX_ID.test(e.author) || !HEX_ID.test(e.id) || !HEX_SIG.test(e.sig)) return false;
    if (e.prev !== null && !HEX_ID.test(e.prev)) return false;
    if (!e.deps || typeof e.deps !== "object") return false;
    return Object.entries(e.deps).every(([a, d]) => HEX_ID.test(a) && HEX_ID.test(d));
  }
  function verifyEntry(e, cache) {
    const out = [];
    const id = typeof e?.id === "string" ? e.id : "";
    let ok;
    try {
      ok = wellFormed(e);
    } catch {
      ok = false;
    }
    if (!ok) return [{ type: "bad-id", id }];
    if (computeId(e) !== e.id) out.push({ type: "bad-id", id: e.id });
    if (!cachedVerifySignature(e.sig, hexToBytes2(e.id), e.author, cache)) out.push({ type: "bad-signature", id: e.id });
    if (e.seq === 0 !== (e.prev === null)) out.push({ type: "broken-link", id: e.id });
    return out;
  }

  // ../../packages/core/src/store.ts
  function storeOf(entries) {
    const m = /* @__PURE__ */ new Map();
    for (const e of entries) m.set(e.id, e);
    return { entries: m };
  }
  function authors(store) {
    return [...new Set([...store.entries.values()].map((e) => e.author))].sort();
  }
  function chainOf(store, author) {
    return [...store.entries.values()].filter((e) => e.author === author).sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  function evidenceKey(ev) {
    return ev.type === "equivocation" ? `equivocation|${ev.author}|${ev.seq}|${ev.ids.join(",")}` : ev.type === "contradicts-checkpoint" ? `contradicts-checkpoint|${ev.author}|${ev.checkpoint}|${ev.head}` : `${ev.type}|${ev.id}`;
  }
  function linkBroken(store, e) {
    if (typeof e.author !== "string" || typeof e.seq !== "number" || typeof e.prev !== "string") return false;
    const p = store.entries.get(e.prev);
    return !p || p.id !== e.prev || p.author !== e.author || p.seq + 1 !== e.seq;
  }
  function equivocations(valid) {
    const bySeq = /* @__PURE__ */ new Map();
    for (const e of valid) {
      const key = `${e.author}|${e.seq}`;
      const group = bySeq.get(key);
      if (group) group.push(e);
      else bySeq.set(key, [e]);
    }
    const out = [];
    for (const group of bySeq.values()) {
      if (group.length < 2) continue;
      const sorted = [...group].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) {
          out.push({ type: "equivocation", author: sorted[i].author, seq: sorted[i].seq, ids: [sorted[i].id, sorted[j].id] });
        }
      }
    }
    return out;
  }
  function chainIncludes(byId2, from, target) {
    let cur = from;
    while (cur) {
      if (cur === target) return true;
      cur = byId2.get(cur)?.prev;
    }
    return false;
  }
  function contradictsCheckpoint(valid) {
    const byId2 = new Map(valid.map((e) => [e.id, e]));
    const validStore = { entries: byId2 };
    const out = [];
    for (const e of valid) {
      if (e.kind !== CHECKPOINT_KIND) continue;
      const entries = Object.entries(e.deps);
      if (entries.length !== 1) continue;
      const [author, head] = entries[0];
      const currentHead = headOf(validStore, author);
      if (!currentHead) continue;
      if (!chainIncludes(byId2, currentHead.id, head)) {
        out.push({ type: "contradicts-checkpoint", author, checkpoint: e.id, head: currentHead.id });
      }
    }
    return out;
  }
  function verifyStore(store, cache) {
    const found = /* @__PURE__ */ new Map();
    const add2 = (ev) => found.set(evidenceKey(ev), ev);
    const valid = [];
    for (const [key, e] of store.entries) {
      if (!e || key !== e.id) {
        add2({ type: "bad-id", id: key });
        continue;
      }
      const problems = verifyEntry(e, cache);
      for (const ev of problems) add2(ev);
      if (linkBroken(store, e)) add2({ type: "broken-link", id: e.id });
      if (problems.length === 0) valid.push(e);
    }
    for (const ev of equivocations(valid)) add2(ev);
    for (const ev of contradictsCheckpoint(valid)) add2(ev);
    return [...found.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, v]) => v);
  }

  // ../../packages/core/src/merge.ts
  function merge(a, b, cache) {
    const accepted = /* @__PURE__ */ new Map();
    const rejected = /* @__PURE__ */ new Map();
    const reject = (ev) => rejected.set(evidenceKey(ev), ev);
    for (const src of [a, b]) {
      for (const [key, e] of src.entries) {
        if (!e || key !== e.id) {
          reject({ type: "bad-id", id: key });
          continue;
        }
        const problems = verifyEntry(e, cache);
        if (problems.length > 0) {
          problems.forEach(reject);
          continue;
        }
        const have = accepted.get(e.id);
        if (!have || e.sig < have.sig) accepted.set(e.id, e);
      }
    }
    const ids = [...accepted.keys()].sort();
    const entries = new Map(ids.map((id) => [id, accepted.get(id)]));
    const sortedEvidence = [...rejected.entries()].sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0).map(([, v]) => v);
    return { store: { entries }, rejected: sortedEvidence };
  }

  // ../../packages/core/src/order.ts
  function byHlcThenId(a, b) {
    if (a.hlc.wall !== b.hlc.wall) return a.hlc.wall - b.hlc.wall;
    if (a.hlc.counter !== b.hlc.counter) return a.hlc.counter - b.hlc.counter;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  function parentsOf(store, e) {
    const parents = [];
    if (e.prev !== null && store.entries.has(e.prev)) parents.push(e.prev);
    for (const dep of Object.values(e.deps)) if (store.entries.has(dep)) parents.push(dep);
    return parents;
  }
  function order(store) {
    const remaining = /* @__PURE__ */ new Map();
    const children = /* @__PURE__ */ new Map();
    for (const [id, e] of store.entries) {
      const parents = parentsOf(store, e);
      remaining.set(id, parents.length);
      for (const p of parents) {
        const list = children.get(p);
        if (list) list.push(id);
        else children.set(p, [id]);
      }
    }
    const ready = [];
    for (const [id, count] of remaining) if (count === 0) ready.push(store.entries.get(id));
    ready.sort(byHlcThenId);
    const out = [];
    while (ready.length > 0) {
      const next = ready.shift();
      out.push(next);
      for (const childId of children.get(next.id) ?? []) {
        const left = remaining.get(childId) - 1;
        remaining.set(childId, left);
        if (left === 0) {
          const child = store.entries.get(childId);
          const insertAt = lowerBound(ready, child);
          ready.splice(insertAt, 0, child);
        }
      }
    }
    if (out.length < store.entries.size) {
      const placed = new Set(out.map((e) => e.id));
      const stuck = [...store.entries.values()].filter((e) => !placed.has(e.id)).sort(byHlcThenId);
      out.push(...stuck);
    }
    return out;
  }
  function lowerBound(sorted, e) {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      if (byHlcThenId(sorted[mid], e) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // ../../packages/core/src/memo.ts
  function boundedMemo(max2) {
    if (!Number.isInteger(max2) || max2 < 1) throw new RangeError("max must be a positive integer");
    const m = /* @__PURE__ */ new Map();
    return {
      get(key) {
        if (!m.has(key)) return void 0;
        const v = m.get(key);
        m.delete(key);
        m.set(key, v);
        return v;
      },
      set(key, value) {
        m.delete(key);
        if (m.size >= max2) m.delete(m.keys().next().value);
        m.set(key, value);
      },
      get size() {
        return m.size;
      }
    };
  }

  // ../../packages/sync/src/summary.ts
  function frontier(store, author) {
    const chain = chainOf(store, author);
    if (chain.length === 0) return [];
    const maxSeq = chain[chain.length - 1].seq;
    return chain.filter((e) => e.seq === maxSeq);
  }
  function summarize(store) {
    const out = {};
    for (const author of authors(store)) {
      const front = frontier(store, author);
      if (front.length === 0) continue;
      out[author] = { seq: front[0].seq, ids: front.map((e) => e.id).sort() };
    }
    return out;
  }
  function delta(store, theirSummary) {
    const out = [];
    for (const author of authors(store)) {
      const mine = frontier(store, author);
      if (mine.length === 0) continue;
      const theirs = theirSummary[author];
      for (const e of chainOf(store, author)) {
        if (!theirs) {
          out.push(e);
        } else if (e.seq > theirs.seq) {
          out.push(e);
        } else if (e.seq === theirs.seq && !theirs.ids.includes(e.id)) {
          out.push(e);
        }
      }
    }
    return out;
  }

  // ../../packages/sync/src/message.ts
  var PROTOCOL_VERSION = 1;
  function fullMessage(store) {
    return { v: PROTOCOL_VERSION, type: "full", entries: [...store.entries.values()] };
  }
  var UnsupportedVersionError = class extends Error {
    constructor(version) {
      super(`unsupported protocol version: ${JSON.stringify(version)}`);
      this.version = version;
      this.name = "UnsupportedVersionError";
    }
  };
  function assertMessage(value) {
    if (typeof value !== "object" || value === null) throw new TypeError("message must be an object");
    const v = value.v;
    if (v !== PROTOCOL_VERSION) throw new UnsupportedVersionError(v);
    const type = value.type;
    if (type !== "summary" && type !== "delta" && type !== "full") {
      throw new TypeError(`unknown message type: ${JSON.stringify(type)}`);
    }
    return value;
  }

  // ../../packages/sync/src/frame.ts
  function frame(blob, maxPayload, msgId) {
    if (maxPayload < 1) throw new RangeError("maxPayload must be at least 1");
    const total = Math.max(1, Math.ceil(blob.length / maxPayload));
    const frames = [];
    for (let index = 0; index < total; index++) {
      const start2 = index * maxPayload;
      frames.push({ msgId, index, total, payload: blob.slice(start2, start2 + maxPayload) });
    }
    return frames;
  }
  var FrameError = class extends RangeError {
    constructor(message) {
      super(message);
      this.name = "FrameError";
    }
  };
  var Reassembler = class {
    pending = /* @__PURE__ */ new Map();
    totals = /* @__PURE__ */ new Map();
    add(f) {
      if (!Number.isInteger(f.total) || f.total < 1) throw new FrameError("Frame.total must be a positive integer");
      if (!Number.isInteger(f.index) || f.index < 0 || f.index >= f.total) {
        throw new FrameError("Frame.index must be in [0, total)");
      }
      const knownTotal = this.totals.get(f.msgId);
      if (knownTotal !== void 0 && knownTotal !== f.total) {
        throw new FrameError(`frame for msgId ${JSON.stringify(f.msgId)} disagrees on total: had ${knownTotal}, got ${f.total}`);
      }
      this.totals.set(f.msgId, f.total);
      let parts = this.pending.get(f.msgId);
      if (!parts) {
        parts = /* @__PURE__ */ new Map();
        this.pending.set(f.msgId, parts);
      }
      parts.set(f.index, f.payload);
      if (parts.size < f.total) return null;
      const chunks = [];
      for (let i = 0; i < f.total; i++) {
        const chunk = parts.get(i);
        if (!chunk) return null;
        chunks.push(chunk);
      }
      this.pending.delete(f.msgId);
      this.totals.delete(f.msgId);
      const length = chunks.reduce((n, c) => n + c.length, 0);
      const out = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      return out;
    }
  };

  // ../../packages/sync/src/base64url.ts
  var CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  var CHAR_INDEX = new Map(Array.from(CHARS, (c, i) => [c, i]));
  function toBase64Url(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      out += CHARS[b0 >> 2];
      out += CHARS[(b0 & 3) << 4 | (b1 ?? 0) >> 4];
      if (b1 !== void 0) out += CHARS[(b1 & 15) << 2 | (b2 ?? 0) >> 6];
      if (b2 !== void 0) out += CHARS[b2 & 63];
    }
    return out;
  }
  function fromBase64Url(text) {
    const clean2 = text.replace(/=+$/, "");
    const out = [];
    let buffer = 0;
    let bits2 = 0;
    for (const ch of clean2) {
      const value = CHAR_INDEX.get(ch);
      if (value === void 0) throw new Error(`invalid base64url character: ${JSON.stringify(ch)}`);
      buffer = buffer << 6 | value;
      bits2 += 6;
      if (bits2 >= 8) {
        bits2 -= 8;
        out.push(buffer >> bits2 & 255);
      }
    }
    return Uint8Array.from(out);
  }

  // ../../packages/sync/src/crc32.ts
  var TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let crc = 4294967295;
    for (const b of bytes) crc = TABLE[(crc ^ b) & 255] ^ crc >>> 8;
    return (crc ^ 4294967295) >>> 0;
  }
  function crc32Hex(bytes) {
    return crc32(bytes).toString(16).padStart(8, "0");
  }

  // ../../node_modules/.pnpm/fflate@0.8.3/node_modules/fflate/esm/browser.js
  var u8 = Uint8Array;
  var u16 = Uint16Array;
  var i32 = Int32Array;
  var fleb = new u8([
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    1,
    1,
    1,
    1,
    2,
    2,
    2,
    2,
    3,
    3,
    3,
    3,
    4,
    4,
    4,
    4,
    5,
    5,
    5,
    5,
    0,
    /* unused */
    0,
    0,
    /* impossible */
    0
  ]);
  var fdeb = new u8([
    0,
    0,
    0,
    0,
    1,
    1,
    2,
    2,
    3,
    3,
    4,
    4,
    5,
    5,
    6,
    6,
    7,
    7,
    8,
    8,
    9,
    9,
    10,
    10,
    11,
    11,
    12,
    12,
    13,
    13,
    /* unused */
    0,
    0
  ]);
  var clim = new u8([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);
  var freb = function(eb, start2) {
    var b = new u16(31);
    for (var i = 0; i < 31; ++i) {
      b[i] = start2 += 1 << eb[i - 1];
    }
    var r = new i32(b[30]);
    for (var i = 1; i < 30; ++i) {
      for (var j = b[i]; j < b[i + 1]; ++j) {
        r[j] = j - b[i] << 5 | i;
      }
    }
    return { b, r };
  };
  var _a2 = freb(fleb, 2);
  var fl = _a2.b;
  var revfl = _a2.r;
  fl[28] = 258, revfl[258] = 28;
  var _b = freb(fdeb, 0);
  var fd = _b.b;
  var revfd = _b.r;
  var rev = new u16(32768);
  for (i = 0; i < 32768; ++i) {
    x = (i & 43690) >> 1 | (i & 21845) << 1;
    x = (x & 52428) >> 2 | (x & 13107) << 2;
    x = (x & 61680) >> 4 | (x & 3855) << 4;
    rev[i] = ((x & 65280) >> 8 | (x & 255) << 8) >> 1;
  }
  var x;
  var i;
  var hMap = function(cd, mb, r) {
    var s = cd.length;
    var i = 0;
    var l = new u16(mb);
    for (; i < s; ++i) {
      if (cd[i])
        ++l[cd[i] - 1];
    }
    var le = new u16(mb);
    for (i = 1; i < mb; ++i) {
      le[i] = le[i - 1] + l[i - 1] << 1;
    }
    var co;
    if (r) {
      co = new u16(1 << mb);
      var rvb = 15 - mb;
      for (i = 0; i < s; ++i) {
        if (cd[i]) {
          var sv = i << 4 | cd[i];
          var r_1 = mb - cd[i];
          var v = le[cd[i] - 1]++ << r_1;
          for (var m = v | (1 << r_1) - 1; v <= m; ++v) {
            co[rev[v] >> rvb] = sv;
          }
        }
      }
    } else {
      co = new u16(s);
      for (i = 0; i < s; ++i) {
        if (cd[i]) {
          co[i] = rev[le[cd[i] - 1]++] >> 15 - cd[i];
        }
      }
    }
    return co;
  };
  var flt = new u8(288);
  for (i = 0; i < 144; ++i)
    flt[i] = 8;
  var i;
  for (i = 144; i < 256; ++i)
    flt[i] = 9;
  var i;
  for (i = 256; i < 280; ++i)
    flt[i] = 7;
  var i;
  for (i = 280; i < 288; ++i)
    flt[i] = 8;
  var i;
  var fdt = new u8(32);
  for (i = 0; i < 32; ++i)
    fdt[i] = 5;
  var i;
  var flm = /* @__PURE__ */ hMap(flt, 9, 0);
  var flrm = /* @__PURE__ */ hMap(flt, 9, 1);
  var fdm = /* @__PURE__ */ hMap(fdt, 5, 0);
  var fdrm = /* @__PURE__ */ hMap(fdt, 5, 1);
  var max = function(a) {
    var m = a[0];
    for (var i = 1; i < a.length; ++i) {
      if (a[i] > m)
        m = a[i];
    }
    return m;
  };
  var bits = function(d, p, m) {
    var o = p / 8 | 0;
    return (d[o] | d[o + 1] << 8) >> (p & 7) & m;
  };
  var bits16 = function(d, p) {
    var o = p / 8 | 0;
    return (d[o] | d[o + 1] << 8 | d[o + 2] << 16) >> (p & 7);
  };
  var shft = function(p) {
    return (p + 7) / 8 | 0;
  };
  var slc = function(v, s, e) {
    if (s == null || s < 0)
      s = 0;
    if (e == null || e > v.length)
      e = v.length;
    return new u8(v.subarray(s, e));
  };
  var ec = [
    "unexpected EOF",
    "invalid block type",
    "invalid length/literal",
    "invalid distance",
    "stream finished",
    "no stream handler",
    ,
    // determined by compression function
    "no callback",
    "invalid UTF-8 data",
    "extra field too long",
    "date not in range 1980-2099",
    "filename too long",
    "stream finishing",
    "invalid zip data"
    // determined by unknown compression method
  ];
  var err2 = function(ind, msg, nt) {
    var e = new Error(msg || ec[ind]);
    e.code = ind;
    if (Error.captureStackTrace)
      Error.captureStackTrace(e, err2);
    if (!nt)
      throw e;
    return e;
  };
  var inflt = function(dat, st, buf, dict) {
    var sl = dat.length, dl = dict ? dict.length : 0;
    if (!sl || st.f && !st.l)
      return buf || new u8(0);
    var noBuf = !buf;
    var resize = noBuf || st.i != 2;
    var noSt = st.i;
    if (noBuf)
      buf = new u8(sl * 3);
    var cbuf = function(l2) {
      var bl = buf.length;
      if (l2 > bl) {
        var nbuf = new u8(Math.max(bl * 2, l2));
        nbuf.set(buf);
        buf = nbuf;
      }
    };
    var final = st.f || 0, pos = st.p || 0, bt = st.b || 0, lm = st.l, dm = st.d, lbt = st.m, dbt = st.n;
    var tbts = sl * 8;
    do {
      if (!lm) {
        final = bits(dat, pos, 1);
        var type = bits(dat, pos + 1, 3);
        pos += 3;
        if (!type) {
          var s = shft(pos) + 4, l = dat[s - 4] | dat[s - 3] << 8, t = s + l;
          if (t > sl) {
            if (noSt)
              err2(0);
            break;
          }
          if (resize)
            cbuf(bt + l);
          buf.set(dat.subarray(s, t), bt);
          st.b = bt += l, st.p = pos = t * 8, st.f = final;
          continue;
        } else if (type == 1)
          lm = flrm, dm = fdrm, lbt = 9, dbt = 5;
        else if (type == 2) {
          var hLit = bits(dat, pos, 31) + 257, hcLen = bits(dat, pos + 10, 15) + 4;
          var tl = hLit + bits(dat, pos + 5, 31) + 1;
          pos += 14;
          var ldt = new u8(tl);
          var clt = new u8(19);
          for (var i = 0; i < hcLen; ++i) {
            clt[clim[i]] = bits(dat, pos + i * 3, 7);
          }
          pos += hcLen * 3;
          var clb = max(clt), clbmsk = (1 << clb) - 1;
          var clm = hMap(clt, clb, 1);
          for (var i = 0; i < tl; ) {
            var r = clm[bits(dat, pos, clbmsk)];
            pos += r & 15;
            var s = r >> 4;
            if (s < 16) {
              ldt[i++] = s;
            } else {
              var c = 0, n = 0;
              if (s == 16)
                n = 3 + bits(dat, pos, 3), pos += 2, c = ldt[i - 1];
              else if (s == 17)
                n = 3 + bits(dat, pos, 7), pos += 3;
              else if (s == 18)
                n = 11 + bits(dat, pos, 127), pos += 7;
              while (n--)
                ldt[i++] = c;
            }
          }
          var lt = ldt.subarray(0, hLit), dt = ldt.subarray(hLit);
          lbt = max(lt);
          dbt = max(dt);
          lm = hMap(lt, lbt, 1);
          dm = hMap(dt, dbt, 1);
        } else
          err2(1);
        if (pos > tbts) {
          if (noSt)
            err2(0);
          break;
        }
      }
      if (resize)
        cbuf(bt + 131072);
      var lms = (1 << lbt) - 1, dms = (1 << dbt) - 1;
      var lpos = pos;
      for (; ; lpos = pos) {
        var c = lm[bits16(dat, pos) & lms], sym = c >> 4;
        pos += c & 15;
        if (pos > tbts) {
          if (noSt)
            err2(0);
          break;
        }
        if (!c)
          err2(2);
        if (sym < 256)
          buf[bt++] = sym;
        else if (sym == 256) {
          lpos = pos, lm = null;
          break;
        } else {
          var add2 = sym - 254;
          if (sym > 264) {
            var i = sym - 257, b = fleb[i];
            add2 = bits(dat, pos, (1 << b) - 1) + fl[i];
            pos += b;
          }
          var d = dm[bits16(dat, pos) & dms], dsym = d >> 4;
          if (!d)
            err2(3);
          pos += d & 15;
          var dt = fd[dsym];
          if (dsym > 3) {
            var b = fdeb[dsym];
            dt += bits16(dat, pos) & (1 << b) - 1, pos += b;
          }
          if (pos > tbts) {
            if (noSt)
              err2(0);
            break;
          }
          if (resize)
            cbuf(bt + 131072);
          var end = bt + add2;
          if (bt < dt) {
            var shift = dl - dt, dend = Math.min(dt, end);
            if (shift + bt < 0)
              err2(3);
            for (; bt < dend; ++bt)
              buf[bt] = dict[shift + bt];
          }
          for (; bt < end; ++bt)
            buf[bt] = buf[bt - dt];
        }
      }
      st.l = lm, st.p = lpos, st.b = bt, st.f = final;
      if (lm)
        final = 1, st.m = lbt, st.d = dm, st.n = dbt;
    } while (!final);
    return bt != buf.length && noBuf ? slc(buf, 0, bt) : buf.subarray(0, bt);
  };
  var wbits = function(d, p, v) {
    v <<= p & 7;
    var o = p / 8 | 0;
    d[o] |= v;
    d[o + 1] |= v >> 8;
  };
  var wbits16 = function(d, p, v) {
    v <<= p & 7;
    var o = p / 8 | 0;
    d[o] |= v;
    d[o + 1] |= v >> 8;
    d[o + 2] |= v >> 16;
  };
  var hTree = function(d, mb) {
    var t = [];
    for (var i = 0; i < d.length; ++i) {
      if (d[i])
        t.push({ s: i, f: d[i] });
    }
    var s = t.length;
    var t2 = t.slice();
    if (!s)
      return { t: et, l: 0 };
    if (s == 1) {
      var v = new u8(t[0].s + 1);
      v[t[0].s] = 1;
      return { t: v, l: 1 };
    }
    t.sort(function(a, b) {
      return a.f - b.f;
    });
    t.push({ s: -1, f: 25001 });
    var l = t[0], r = t[1], i0 = 0, i1 = 1, i2 = 2;
    t[0] = { s: -1, f: l.f + r.f, l, r };
    while (i1 != s - 1) {
      l = t[t[i0].f < t[i2].f ? i0++ : i2++];
      r = t[i0 != i1 && t[i0].f < t[i2].f ? i0++ : i2++];
      t[i1++] = { s: -1, f: l.f + r.f, l, r };
    }
    var maxSym = t2[0].s;
    for (var i = 1; i < s; ++i) {
      if (t2[i].s > maxSym)
        maxSym = t2[i].s;
    }
    var tr = new u16(maxSym + 1);
    var mbt = ln(t[i1 - 1], tr, 0);
    if (mbt > mb) {
      var i = 0, dt = 0;
      var lft = mbt - mb, cst = 1 << lft;
      t2.sort(function(a, b) {
        return tr[b.s] - tr[a.s] || a.f - b.f;
      });
      for (; i < s; ++i) {
        var i2_1 = t2[i].s;
        if (tr[i2_1] > mb) {
          dt += cst - (1 << mbt - tr[i2_1]);
          tr[i2_1] = mb;
        } else
          break;
      }
      dt >>= lft;
      while (dt > 0) {
        var i2_2 = t2[i].s;
        if (tr[i2_2] < mb)
          dt -= 1 << mb - tr[i2_2]++ - 1;
        else
          ++i;
      }
      for (; i >= 0 && dt; --i) {
        var i2_3 = t2[i].s;
        if (tr[i2_3] == mb) {
          --tr[i2_3];
          ++dt;
        }
      }
      mbt = mb;
    }
    return { t: new u8(tr), l: mbt };
  };
  var ln = function(n, l, d) {
    return n.s == -1 ? Math.max(ln(n.l, l, d + 1), ln(n.r, l, d + 1)) : l[n.s] = d;
  };
  var lc = function(c) {
    var s = c.length;
    while (s && !c[--s])
      ;
    var cl = new u16(++s);
    var cli = 0, cln = c[0], cls = 1;
    var w = function(v) {
      cl[cli++] = v;
    };
    for (var i = 1; i <= s; ++i) {
      if (c[i] == cln && i != s)
        ++cls;
      else {
        if (!cln && cls > 2) {
          for (; cls > 138; cls -= 138)
            w(32754);
          if (cls > 2) {
            w(cls > 10 ? cls - 11 << 5 | 28690 : cls - 3 << 5 | 12305);
            cls = 0;
          }
        } else if (cls > 3) {
          w(cln), --cls;
          for (; cls > 6; cls -= 6)
            w(8304);
          if (cls > 2)
            w(cls - 3 << 5 | 8208), cls = 0;
        }
        while (cls--)
          w(cln);
        cls = 1;
        cln = c[i];
      }
    }
    return { c: cl.subarray(0, cli), n: s };
  };
  var clen = function(cf, cl) {
    var l = 0;
    for (var i = 0; i < cl.length; ++i)
      l += cf[i] * cl[i];
    return l;
  };
  var wfblk = function(out, pos, dat) {
    var s = dat.length;
    var o = shft(pos + 2);
    out[o] = s & 255;
    out[o + 1] = s >> 8;
    out[o + 2] = out[o] ^ 255;
    out[o + 3] = out[o + 1] ^ 255;
    for (var i = 0; i < s; ++i)
      out[o + i + 4] = dat[i];
    return (o + 4 + s) * 8;
  };
  var wblk = function(dat, out, final, syms, lf, df, eb, li, bs, bl, p) {
    wbits(out, p++, final);
    ++lf[256];
    var _a3 = hTree(lf, 15), dlt = _a3.t, mlb = _a3.l;
    var _b2 = hTree(df, 15), ddt = _b2.t, mdb = _b2.l;
    var _c = lc(dlt), lclt = _c.c, nlc = _c.n;
    var _d2 = lc(ddt), lcdt = _d2.c, ndc = _d2.n;
    var lcfreq = new u16(19);
    for (var i = 0; i < lclt.length; ++i)
      ++lcfreq[lclt[i] & 31];
    for (var i = 0; i < lcdt.length; ++i)
      ++lcfreq[lcdt[i] & 31];
    var _e = hTree(lcfreq, 7), lct = _e.t, mlcb = _e.l;
    var nlcc = 19;
    for (; nlcc > 4 && !lct[clim[nlcc - 1]]; --nlcc)
      ;
    var flen = bl + 5 << 3;
    var ftlen = clen(lf, flt) + clen(df, fdt) + eb;
    var dtlen = clen(lf, dlt) + clen(df, ddt) + eb + 14 + 3 * nlcc + clen(lcfreq, lct) + 2 * lcfreq[16] + 3 * lcfreq[17] + 7 * lcfreq[18];
    if (bs >= 0 && flen <= ftlen && flen <= dtlen)
      return wfblk(out, p, dat.subarray(bs, bs + bl));
    var lm, ll, dm, dl;
    wbits(out, p, 1 + (dtlen < ftlen)), p += 2;
    if (dtlen < ftlen) {
      lm = hMap(dlt, mlb, 0), ll = dlt, dm = hMap(ddt, mdb, 0), dl = ddt;
      var llm = hMap(lct, mlcb, 0);
      wbits(out, p, nlc - 257);
      wbits(out, p + 5, ndc - 1);
      wbits(out, p + 10, nlcc - 4);
      p += 14;
      for (var i = 0; i < nlcc; ++i)
        wbits(out, p + 3 * i, lct[clim[i]]);
      p += 3 * nlcc;
      var lcts = [lclt, lcdt];
      for (var it = 0; it < 2; ++it) {
        var clct = lcts[it];
        for (var i = 0; i < clct.length; ++i) {
          var len = clct[i] & 31;
          wbits(out, p, llm[len]), p += lct[len];
          if (len > 15)
            wbits(out, p, clct[i] >> 5 & 127), p += clct[i] >> 12;
        }
      }
    } else {
      lm = flm, ll = flt, dm = fdm, dl = fdt;
    }
    for (var i = 0; i < li; ++i) {
      var sym = syms[i];
      if (sym > 255) {
        var len = sym >> 18 & 31;
        wbits16(out, p, lm[len + 257]), p += ll[len + 257];
        if (len > 7)
          wbits(out, p, sym >> 23 & 31), p += fleb[len];
        var dst = sym & 31;
        wbits16(out, p, dm[dst]), p += dl[dst];
        if (dst > 3)
          wbits16(out, p, sym >> 5 & 8191), p += fdeb[dst];
      } else {
        wbits16(out, p, lm[sym]), p += ll[sym];
      }
    }
    wbits16(out, p, lm[256]);
    return p + ll[256];
  };
  var deo = /* @__PURE__ */ new i32([65540, 131080, 131088, 131104, 262176, 1048704, 1048832, 2114560, 2117632]);
  var et = /* @__PURE__ */ new u8(0);
  var dflt = function(dat, lvl, plvl, pre, post, st) {
    var s = st.z || dat.length;
    var o = new u8(pre + s + 5 * (1 + Math.ceil(s / 7e3)) + post);
    var w = o.subarray(pre, o.length - post);
    var lst = st.l;
    var pos = (st.r || 0) & 7;
    if (lvl) {
      if (pos)
        w[0] = st.r >> 3;
      var opt = deo[lvl - 1];
      var n = opt >> 13, c = opt & 8191;
      var msk_1 = (1 << plvl) - 1;
      var prev = st.p || new u16(32768), head = st.h || new u16(msk_1 + 1);
      var bs1_1 = Math.ceil(plvl / 3), bs2_1 = 2 * bs1_1;
      var hsh = function(i2) {
        return (dat[i2] ^ dat[i2 + 1] << bs1_1 ^ dat[i2 + 2] << bs2_1) & msk_1;
      };
      var syms = new i32(25e3);
      var lf = new u16(288), df = new u16(32);
      var lc_1 = 0, eb = 0, i = st.i || 0, li = 0, wi = st.w || 0, bs = 0;
      for (; i + 2 < s; ++i) {
        var hv = hsh(i);
        var imod = i & 32767, pimod = head[hv];
        prev[imod] = pimod;
        head[hv] = imod;
        if (wi <= i) {
          var rem = s - i;
          if ((lc_1 > 7e3 || li > 24576) && (rem > 423 || !lst)) {
            pos = wblk(dat, w, 0, syms, lf, df, eb, li, bs, i - bs, pos);
            li = lc_1 = eb = 0, bs = i;
            for (var j = 0; j < 286; ++j)
              lf[j] = 0;
            for (var j = 0; j < 30; ++j)
              df[j] = 0;
          }
          var l = 2, d = 0, ch_1 = c, dif = imod - pimod & 32767;
          if (rem > 2 && hv == hsh(i - dif)) {
            var maxn = Math.min(n, rem) - 1;
            var maxd = Math.min(32767, i);
            var ml = Math.min(258, rem);
            while (dif <= maxd && --ch_1 && imod != pimod) {
              if (dat[i + l] == dat[i + l - dif]) {
                var nl = 0;
                for (; nl < ml && dat[i + nl] == dat[i + nl - dif]; ++nl)
                  ;
                if (nl > l) {
                  l = nl, d = dif;
                  if (nl > maxn)
                    break;
                  var mmd = Math.min(dif, nl - 2);
                  var md = 0;
                  for (var j = 0; j < mmd; ++j) {
                    var ti = i - dif + j & 32767;
                    var pti = prev[ti];
                    var cd = ti - pti & 32767;
                    if (cd > md)
                      md = cd, pimod = ti;
                  }
                }
              }
              imod = pimod, pimod = prev[imod];
              dif += imod - pimod & 32767;
            }
          }
          if (d) {
            syms[li++] = 268435456 | revfl[l] << 18 | revfd[d];
            var lin = revfl[l] & 31, din = revfd[d] & 31;
            eb += fleb[lin] + fdeb[din];
            ++lf[257 + lin];
            ++df[din];
            wi = i + l;
            ++lc_1;
          } else {
            syms[li++] = dat[i];
            ++lf[dat[i]];
          }
        }
      }
      for (i = Math.max(i, wi); i < s; ++i) {
        syms[li++] = dat[i];
        ++lf[dat[i]];
      }
      pos = wblk(dat, w, lst, syms, lf, df, eb, li, bs, i - bs, pos);
      if (!lst) {
        st.r = pos & 7 | w[pos / 8 | 0] << 3;
        pos -= 7;
        st.h = head, st.p = prev, st.i = i, st.w = wi;
      }
    } else {
      for (var i = st.w || 0; i < s + lst; i += 65535) {
        var e = i + 65535;
        if (e >= s) {
          w[pos / 8 | 0] = lst;
          e = s;
        }
        pos = wfblk(w, pos + 1, dat.subarray(i, e));
      }
      st.i = s;
    }
    return slc(o, 0, pre + shft(pos) + post);
  };
  var dopt = function(dat, opt, pre, post, st) {
    if (!st) {
      st = { l: 1 };
      if (opt.dictionary) {
        var dict = opt.dictionary.subarray(-32768);
        var newDat = new u8(dict.length + dat.length);
        newDat.set(dict);
        newDat.set(dat, dict.length);
        dat = newDat;
        st.w = dict.length;
      }
    }
    return dflt(dat, opt.level == null ? 6 : opt.level, opt.mem == null ? st.l ? Math.ceil(Math.max(8, Math.min(13, Math.log(dat.length))) * 1.5) : 20 : 12 + opt.mem, pre, post, st);
  };
  function deflateSync(data, opts) {
    return dopt(data, opts || {}, 0, 0);
  }
  function inflateSync(data, opts) {
    return inflt(data, { i: 2 }, opts && opts.out, opts && opts.dictionary);
  }
  var td = typeof TextDecoder != "undefined" && /* @__PURE__ */ new TextDecoder();
  var tds = 0;
  try {
    td.decode(et, { stream: true });
    tds = 1;
  } catch (e) {
  }

  // ../../packages/sync/src/token.ts
  var TOKEN_PREFIX = `OUIJA${PROTOCOL_VERSION}`;
  var TokenError = class extends Error {
    constructor(message, options) {
      super(message, options);
      this.name = "TokenError";
    }
  };
  function encodeToken(msg) {
    const bytes = encode(msg);
    const compressed = deflateSync(bytes);
    const payload = toBase64Url(compressed);
    return `${TOKEN_PREFIX}.${payload}.${crc32Hex(new TextEncoder().encode(payload))}`;
  }
  function decodeToken(text) {
    const parts = text.split(".");
    if (parts.length !== 3) throw new TokenError(`malformed token: expected 3 dot-separated parts, got ${parts.length}`);
    const [prefix, payload, checksum] = parts;
    if (prefix !== TOKEN_PREFIX) throw new TokenError(`unrecognized token prefix: ${JSON.stringify(prefix)}`);
    let expectedChecksum;
    try {
      expectedChecksum = crc32Hex(new TextEncoder().encode(payload));
    } catch (cause) {
      throw new TokenError("could not checksum payload", { cause });
    }
    if (checksum !== expectedChecksum) throw new TokenError("checksum mismatch: token is corrupted or truncated");
    let compressed;
    try {
      compressed = fromBase64Url(payload);
    } catch (cause) {
      throw new TokenError("invalid base64url payload", { cause });
    }
    let bytes;
    try {
      bytes = inflateSync(compressed);
    } catch (cause) {
      throw new TokenError("payload did not inflate to a valid deflate stream", { cause });
    }
    let value;
    try {
      value = decode(bytes);
    } catch (cause) {
      throw new TokenError("inflated payload is not valid canonical encoding", { cause });
    }
    try {
      return assertMessage(value);
    } catch (cause) {
      throw new TokenError("decoded value is not a valid message", { cause });
    }
  }

  // ../../packages/transports/src/token.ts
  var CHUNK_PREFIX = "OUIJA-CHUNK";
  function tokenChunks(msg, maxChars) {
    if (maxChars < 1) throw new RangeError("maxChars must be at least 1");
    const token = encodeToken(msg);
    const bytes = new TextEncoder().encode(token);
    const msgId = crypto.randomUUID();
    const overhead = `${CHUNK_PREFIX}.${msgId}.9999.9999.`.length + 16;
    const maxPayloadChars = Math.max(1, maxChars - overhead);
    const maxPayloadBytes = Math.max(1, Math.floor(maxPayloadChars * 3 / 4));
    const frames = frame(bytes, maxPayloadBytes, msgId);
    return frames.map((f) => {
      const payload = toBase64Url(f.payload);
      return `${CHUNK_PREFIX}.${f.msgId}.${f.index}.${f.total}.${payload}`;
    });
  }
  var TokenChunkAssembler = class {
    reassembler = new Reassembler();
    add(chunk) {
      const parts = chunk.split(".");
      if (parts.length !== 5) {
        throw new TokenChunkError(`malformed chunk: expected 5 dot-separated parts, got ${parts.length}`);
      }
      const [prefix, msgId, indexText, totalText, payloadText] = parts;
      if (prefix !== CHUNK_PREFIX) throw new TokenChunkError(`unrecognized chunk prefix: ${JSON.stringify(prefix)}`);
      const index = Number(indexText);
      const total = Number(totalText);
      if (!Number.isInteger(index) || !Number.isInteger(total)) {
        throw new TokenChunkError("chunk index/total must be integers");
      }
      let payload;
      try {
        payload = fromBase64Url(payloadText);
      } catch (cause) {
        throw new TokenChunkError("invalid base64url chunk payload", { cause });
      }
      let bytes;
      try {
        bytes = this.reassembler.add({ msgId, index, total, payload });
      } catch (cause) {
        if (cause instanceof FrameError) throw new TokenChunkError(cause.message, { cause });
        throw cause;
      }
      if (bytes === null) return null;
      const token = new TextDecoder().decode(bytes);
      return decodeToken(token);
    }
  };
  var TokenChunkError = class extends Error {
    constructor(message, options) {
      super(message, options);
      this.name = "TokenChunkError";
    }
  };

  // ../../packages/transports/src/wire.ts
  var ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$%*+-./:";
  var BASE = ALPHABET.length;
  var INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));

  // ../../packages/transports/src/haunt.ts
  var HAUNT_MAGIC = "HAUNT1";
  var MAGIC_BYTES = new TextEncoder().encode(HAUNT_MAGIC);

  // ../../packages/transports/src/acoustic.ts
  var SYMBOL_SEC = 0.04;
  var BASE_HZ = 1500;
  var STEP_HZ = 100;
  var TONES = 16;
  var PREAMBLE = [3, 12, 0, 15, 6, 9];
  var MAX_BODY = 255;
  var MIN_BODY = 5;
  var LEAD_SEC = 0.1;
  var TAIL_SEC = 0.1;
  var AMPLITUDE = 0.8;
  var symbolLen = (rate) => Math.round(rate * SYMBOL_SEC);
  var crc16 = (bytes) => parseInt(crc32Hex(bytes), 16) & 65535;
  function frameToBody(f) {
    const id = new TextEncoder().encode(f.msgId);
    if (id.length > 255) throw new RangeError("msgId too long for acoustic transport");
    if (f.index > 65535 || f.total > 65535) throw new RangeError("index/total exceed 16 bits");
    const body = new Uint8Array(1 + id.length + 4 + f.payload.length);
    if (body.length > MAX_BODY) throw new RangeError(`acoustic frame is ${body.length} bytes, max ${MAX_BODY}`);
    body[0] = id.length;
    body.set(id, 1);
    const v = new DataView(body.buffer);
    v.setUint16(1 + id.length, f.index);
    v.setUint16(3 + id.length, f.total);
    body.set(f.payload, 5 + id.length);
    return body;
  }
  function bodyToFrame(body) {
    const idLen = body[0];
    if (idLen === void 0 || body.length < 5 + idLen) return null;
    let msgId;
    try {
      msgId = new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(1, 1 + idLen));
    } catch {
      return null;
    }
    const v = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const index = v.getUint16(1 + idLen);
    const total = v.getUint16(3 + idLen);
    if (total < 1 || index >= total) return null;
    return { msgId, index, total, payload: body.slice(5 + idLen) };
  }
  function packetSymbols(body) {
    const inner = new Uint8Array(1 + body.length);
    inner[0] = body.length;
    inner.set(body, 1);
    const crc = crc16(inner);
    const bytes = [...inner, crc >> 8, crc & 255];
    const out = [...PREAMBLE];
    for (const b of bytes) out.push(b >> 4, b & 15);
    return out;
  }
  function acousticDuration(f) {
    const body = frameToBody(f);
    return LEAD_SEC + TAIL_SEC + (PREAMBLE.length + 2 * (body.length + 3)) * SYMBOL_SEC;
  }
  function modulateFrame(f, rate) {
    const symbols = packetSymbols(frameToBody(f));
    const n = symbolLen(rate);
    const lead = Math.round(rate * LEAD_SEC);
    const tail = Math.round(rate * TAIL_SEC);
    const out = new Float32Array(lead + symbols.length * n + tail);
    const ramp = Math.round(rate * 3e-3);
    symbols.forEach((s, i) => {
      const w = 2 * Math.PI * (BASE_HZ + s * STEP_HZ) / rate;
      const base = lead + i * n;
      for (let k = 0; k < n; k++) {
        const edge = Math.min(k, n - 1 - k);
        const env = edge < ramp ? 0.5 - 0.5 * Math.cos(Math.PI * edge / ramp) : 1;
        out[base + k] = AMPLITUDE * env * Math.sin(w * k);
      }
    });
    return out;
  }
  var AcousticDemodulator = class _AcousticDemodulator {
    constructor(rate) {
      this.rate = rate;
      this.n = symbolLen(rate);
      this.coeff = new Float64Array(TONES);
      for (let t = 0; t < TONES; t++) this.coeff[t] = 2 * Math.cos(2 * Math.PI * (BASE_HZ + t * STEP_HZ) / rate);
    }
    buf = new Float32Array(0);
    pos = 0;
    /** True once `pos` sits exactly on a packet start; later blocks then only wait for the rest of it. */
    locked = false;
    n;
    coeff;
    /** Forget buffered audio, e.g. after the device played its own sound. */
    reset() {
      this.buf = new Float32Array(0);
      this.pos = 0;
      this.locked = false;
    }
    power(start2) {
      const out = new Float64Array(TONES);
      const { n, buf } = this;
      for (let t = 0; t < TONES; t++) {
        const c = this.coeff[t];
        let s1 = 0;
        let s2 = 0;
        for (let k = 0; k < n; k++) {
          const s0 = buf[start2 + k] + c * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        out[t] = s1 * s1 + s2 * s2 - c * s1 * s2;
      }
      return out;
    }
    static share(p, tone) {
      let sum = 0;
      for (const x of p) sum += x;
      return sum > 0 ? p[tone] / sum : 0;
    }
    preambleScore(start2) {
      let score = 0;
      for (let i = 0; i < PREAMBLE.length; i++) score += _AcousticDemodulator.share(this.power(start2 + i * this.n), PREAMBLE[i]);
      return score / PREAMBLE.length;
    }
    static nibble(p) {
      let best = 0;
      for (let t = 1; t < TONES; t++) if (p[t] > p[best]) best = t;
      return best;
    }
    push(samples) {
      const joined = new Float32Array(this.buf.length - this.pos + samples.length);
      joined.set(this.buf.subarray(this.pos));
      joined.set(samples, this.buf.length - this.pos);
      this.buf = joined;
      this.pos = 0;
      const { n } = this;
      const quarter = Math.max(1, n >> 2);
      const out = [];
      const coarse = PREAMBLE.length * n + n;
      for (; ; ) {
        if (!this.locked) {
          if (this.pos + n > this.buf.length) break;
          let rms = 0;
          for (let k = 0; k < n; k++) rms += this.buf[this.pos + k] ** 2;
          rms = Math.sqrt(rms / n);
          if (rms < 5e-3 || _AcousticDemodulator.share(this.power(this.pos), PREAMBLE[0]) < 0.5) {
            this.pos += quarter;
            continue;
          }
          if (this.pos + coarse + n > this.buf.length) break;
          let start3 = this.pos;
          let best = -1;
          const fine = Math.max(1, n >> 4);
          for (let s = this.pos; s < this.pos + n; s += fine) {
            const sc = this.preambleScore(s);
            if (sc > best) {
              best = sc;
              start3 = s;
            }
          }
          const tight = Math.max(1, n >> 6);
          for (let s = Math.max(0, start3 - fine); s <= start3 + fine; s += tight) {
            if (s + coarse > this.buf.length) break;
            const sc = this.preambleScore(s);
            if (sc > best) {
              best = sc;
              start3 = s;
            }
          }
          if (best < 0.6) {
            this.pos += quarter;
            continue;
          }
          this.pos = start3;
          this.locked = true;
        }
        const start2 = this.pos;
        const headerEnd = start2 + (PREAMBLE.length + 2) * n;
        if (headerEnd > this.buf.length) break;
        const sym = (i) => _AcousticDemodulator.nibble(this.power(start2 + i * n));
        const p0 = PREAMBLE.length;
        const len = sym(p0) << 4 | sym(p0 + 1);
        if (len < MIN_BODY) {
          this.locked = false;
          this.pos = start2 + n;
          continue;
        }
        const total = p0 + 2 + 2 * (len + 2);
        if (start2 + total * n > this.buf.length) break;
        const bytes = new Uint8Array(len + 3);
        bytes[0] = len;
        for (let i = 0; i < len + 2; i++) bytes[1 + i] = sym(p0 + 2 + 2 * i) << 4 | sym(p0 + 3 + 2 * i);
        const inner = bytes.subarray(0, len + 1);
        const crc = bytes[len + 1] << 8 | bytes[len + 2];
        const f = crc === crc16(inner) ? bodyToFrame(inner.subarray(1)) : null;
        this.locked = false;
        if (f) {
          out.push(f);
          this.pos = start2 + total * n;
        } else {
          this.pos = start2 + n;
        }
      }
      return out;
    }
  };
  var AcousticTransport = class {
    constructor(io) {
      this.io = io;
      this.demod = new AcousticDemodulator(io.sampleRate);
      this.unsubscribe = io.onSamples((block) => {
        if (this.closed || this.playing) return;
        for (const f of this.demod.push(block)) {
          const w = this.waiters.shift();
          if (w) w(f);
          else this.queue.push(f);
        }
      });
    }
    closed = false;
    playing = false;
    chain = Promise.resolve();
    queue = [];
    waiters = [];
    demod;
    unsubscribe;
    send(f) {
      if (this.closed) return Promise.reject(new TransportClosedError());
      let samples;
      try {
        samples = modulateFrame(f, this.io.sampleRate);
      } catch (e) {
        return Promise.reject(e);
      }
      const run = async () => {
        if (this.closed) throw new TransportClosedError();
        this.playing = true;
        try {
          await this.io.play(samples);
        } finally {
          this.demod.reset();
          this.playing = false;
        }
      };
      const result = this.chain.then(run);
      this.chain = result.catch(() => {
      });
      return result;
    }
    receive() {
      const self = this;
      return {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              if (self.closed && self.queue.length === 0) return { value: void 0, done: true };
              const queued = self.queue.shift();
              if (queued) return { value: queued, done: false };
              const f = await new Promise((resolve) => self.waiters.push(resolve));
              return f === null ? { value: void 0, done: true } : { value: f, done: false };
            }
          };
        }
      };
    }
    async close() {
      if (this.closed) return;
      this.closed = true;
      this.unsubscribe();
      const waiters = this.waiters;
      this.waiters = [];
      for (const w of waiters) w(null);
    }
  };

  // ../../packages/transports/src/app-shell.ts
  function byId(id) {
    const node = document.getElementById(id);
    if (!node) throw new Error(`missing element #${id}`);
    return node;
  }
  function registerServiceWorker(options = {}) {
    if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
    const sw = navigator.serviceWorker;
    const hadController = !!sw.controller;
    if (options.onUpdate) {
      const onUpdate = options.onUpdate;
      sw.addEventListener("controllerchange", () => {
        if (hadController) onUpdate();
      });
    }
    sw.register("./sw.js").then((reg) => {
      const every = options.checkEveryMs;
      if (every === void 0) return;
      const check = () => {
        reg.update().catch(() => {
        });
      };
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) check();
      });
      setInterval(check, every);
      check();
    }).catch(() => {
    });
  }

  // ../../packages/transports/src/audio-device.ts
  async function openAudio() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser cannot use the microphone here. Open the page from localhost or https.");
    }
    const Ctx = window.AudioContext ?? window.webkitAudioContext;
    const ctx = new Ctx();
    await ctx.resume();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
    });
    const source = ctx.createMediaStreamSource(stream);
    const tap = ctx.createScriptProcessor(4096, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    const out = ctx.createGain();
    out.gain.value = 0.7;
    out.connect(ctx.destination);
    const listeners = /* @__PURE__ */ new Set();
    let level = 0;
    tap.onaudioprocess = (e) => {
      const block = new Float32Array(e.inputBuffer.getChannelData(0));
      let peak = 0;
      for (const v of block) peak = Math.max(peak, Math.abs(v));
      level = peak;
      for (const cb of listeners) cb(block);
    };
    source.connect(tap);
    tap.connect(mute);
    mute.connect(ctx.destination);
    return {
      sampleRate: ctx.sampleRate,
      level: () => level,
      setVolume: (v) => {
        out.gain.value = Math.min(1, Math.max(0, v));
      },
      play(samples) {
        return new Promise((resolve) => {
          const buf = ctx.createBuffer(1, samples.length, ctx.sampleRate);
          buf.getChannelData(0).set(samples);
          const node = ctx.createBufferSource();
          node.buffer = buf;
          node.connect(out);
          node.onended = () => setTimeout(resolve, 150);
          node.start();
        });
      },
      onSamples(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      close() {
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close();
      }
    };
  }

  // ../../packages/transports/src/byte-codec.ts
  var enc2 = new TextEncoder();
  var dec2 = new TextDecoder("utf-8", { fatal: true });
  var ByteWriter = class {
    bytes = [];
    varint(n) {
      if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("varint must be a non-negative safe integer");
      while (n >= 128) {
        this.bytes.push(n % 128 | 128);
        n = Math.floor(n / 128);
      }
      this.bytes.push(n);
    }
    raw(b) {
      for (const x of b) this.bytes.push(x);
    }
    string(s) {
      const b = enc2.encode(s);
      this.varint(b.length);
      this.raw(b);
    }
    done() {
      return Uint8Array.from(this.bytes);
    }
  };
  var ByteReader = class {
    /** `fail` builds the error thrown for malformed input, so an app can keep its own error type. */
    constructor(buf, fail = (m) => new Error(m)) {
      this.buf = buf;
      this.fail = fail;
    }
    pos = 0;
    byte() {
      if (this.pos >= this.buf.length) throw this.fail("unexpected end");
      return this.buf[this.pos++];
    }
    varint() {
      let result = 0;
      let mul = 1;
      for (; ; ) {
        const b = this.byte();
        result += (b & 127) * mul;
        if (!Number.isSafeInteger(result)) throw this.fail("number too large");
        if ((b & 128) === 0) return result;
        mul *= 128;
      }
    }
    take(n) {
      if (n > this.buf.length - this.pos) throw this.fail("unexpected end");
      const s = this.buf.slice(this.pos, this.pos + n);
      this.pos += n;
      return s;
    }
    string() {
      const bytes = this.take(this.varint());
      try {
        return dec2.decode(bytes);
      } catch {
        throw this.fail("invalid text");
      }
    }
    /** A count that must fit in what is left of the buffer (each item takes at least one byte). */
    count() {
      const n = this.varint();
      if (n > this.buf.length - this.pos) throw this.fail("count larger than message");
      return n;
    }
    get done() {
      return this.pos === this.buf.length;
    }
  };

  // ../../packages/transports/src/link.ts
  var LinkError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "LinkError";
    }
  };
  var DEFAULT_LINK = {
    payloadBytes: 96,
    idleMs: 2500,
    ackWaitMs: 6e3,
    maxPolls: 6,
    listenMs: 9e4,
    random: Math.random
  };
  var MAX_FRAMES = 1024;
  var bitmapOf = (total, have) => {
    const b = new Uint8Array(Math.ceil(total / 8));
    for (const i of have) b[i >> 3] |= 1 << (i & 7);
    return b;
  };
  var SoundLink = class {
    constructor(transport2, options = {}) {
      this.transport = transport2;
      this.o = { ...DEFAULT_LINK, ...options };
      void this.pump();
    }
    o;
    incoming = /* @__PURE__ */ new Map();
    /** blob -> bitmap of frames the peer says it holds, and how many acks have arrived. */
    acks = /* @__PURE__ */ new Map();
    waiters = /* @__PURE__ */ new Set();
    closed = false;
    /** Forgets every blob heard or acknowledged so far. Call before starting a new sync on a link that has been used. */
    reset() {
      for (const s of this.incoming.values()) if (s.idle) clearTimeout(s.idle);
      this.incoming.clear();
      this.acks.clear();
      this.wake();
    }
    /** Stops timers. The caller still owns (and closes) the transport. */
    close() {
      this.closed = true;
      for (const s of this.incoming.values()) if (s.idle) clearTimeout(s.idle);
      this.wake();
    }
    wake() {
      const w = this.waiters;
      this.waiters = /* @__PURE__ */ new Set();
      for (const f of w) f();
    }
    /** Resolves true once `pred` holds, false after `ms` without it. */
    async until(pred, ms) {
      const end = Date.now() + ms;
      while (!pred()) {
        if (this.closed) throw new TransportClosedError();
        const left = end - Date.now();
        if (left <= 0) return false;
        await new Promise((resolve) => {
          const t = setTimeout(done, left);
          const self = this;
          function done() {
            clearTimeout(t);
            self.waiters.delete(done);
            resolve();
          }
          this.waiters.add(done);
        });
      }
      return true;
    }
    async pump() {
      try {
        for await (const f of this.transport.receive()) this.hear(f);
      } catch {
      }
    }
    hear(f) {
      const kind = f.msgId[0];
      const blob = Number(f.msgId.slice(1));
      if (!Number.isInteger(blob) || blob < 0) return;
      if (kind === "a") {
        const prev = this.acks.get(blob);
        const merged = new Uint8Array(Math.max(prev?.bitmap.length ?? 0, f.payload.length));
        merged.set(prev?.bitmap ?? []);
        f.payload.forEach((b, i) => merged[i] |= b);
        this.acks.set(blob, { bitmap: merged, count: (prev?.count ?? 0) + 1 });
        this.wake();
      } else if (kind === "d" || kind === "e") {
        this.hearData(blob, f, kind === "e");
      }
    }
    hearData(blob, f, endOfBurst) {
      if (f.total < 1 || f.total > MAX_FRAMES || f.index >= f.total) return;
      let st = this.incoming.get(blob);
      if (!st) this.incoming.set(blob, st = { total: f.total, parts: /* @__PURE__ */ new Map(), done: null, idle: null });
      if (st.total !== f.total) return;
      const dup = st.parts.has(f.index);
      if (!dup) st.parts.set(f.index, f.payload);
      if (st.idle) clearTimeout(st.idle);
      st.idle = null;
      this.o.onProgress?.({ type: "receive", blob, have: st.parts.size, total: st.total });
      const complete = st.parts.size === st.total;
      if (complete && !st.done) {
        const chunks = [...st.parts.entries()].sort(([a], [b]) => a - b).map(([, p]) => p);
        const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
        let at = 0;
        for (const c of chunks) {
          out.set(c, at);
          at += c.length;
        }
        st.done = out;
        this.o.onProgress?.({ type: "received", blob, bytes: out.length });
      }
      if (complete || endOfBurst || dup) {
        this.answer(blob, st);
      } else {
        const s = st;
        st.idle = setTimeout(() => {
          s.idle = null;
          this.answer(blob, s);
        }, this.o.idleMs);
      }
      this.wake();
    }
    answer(blob, st) {
      if (this.closed) return;
      const payload = bitmapOf(st.total, st.parts.keys());
      this.transport.send({ msgId: `a${blob}`, index: 0, total: 1, payload }).catch(() => {
      });
    }
    peerPast(blob) {
      for (const b of this.incoming.keys()) if (b > blob) return true;
      for (const b of this.acks.keys()) if (b > blob) return true;
      return false;
    }
    /**
     * Sends `bytes` as blob `blob` until the listener holds every frame.
     * Returns the number of rounds used. Throws LinkError after `maxPolls`
     * unanswered waits.
     */
    async send(blob, bytes) {
      const frames = frame(bytes, this.o.payloadBytes, `d${blob}`);
      if (frames.length > MAX_FRAMES) throw new LinkError("message too large for the sound link; use a token");
      let want = frames.map((f) => f.index);
      let polls = 0;
      let round = 0;
      for (; ; ) {
        const before = this.acks.get(blob)?.count ?? 0;
        let n = 0;
        for (const i of want) {
          const f = frames[i];
          const last = n === want.length - 1;
          await this.transport.send({ ...f, msgId: `${last ? "e" : "d"}${blob}` });
          this.o.onProgress?.({ type: "send", blob, frames: ++n, total: want.length, round });
        }
        const wait = this.o.ackWaitMs * (1 + this.o.random() / 2);
        const answered = await this.until(() => (this.acks.get(blob)?.count ?? 0) > before || this.peerPast(blob), wait);
        if (this.peerPast(blob)) {
          this.o.onProgress?.({ type: "sent", blob, bytes: bytes.length, rounds: round + 1 });
          return round + 1;
        }
        if (!answered) {
          if (++polls > this.o.maxPolls) throw new LinkError("the other phone did not answer");
          this.o.onProgress?.({ type: "poll", blob, polls });
          want = [want[want.length - 1]];
          round++;
          continue;
        }
        polls = 0;
        const bitmap = this.acks.get(blob).bitmap;
        const missing = frames.map((f) => f.index).filter((i) => !((bitmap[i >> 3] ?? 0) & 1 << (i & 7)));
        this.o.onProgress?.({ type: "acked", blob, have: frames.length - missing.length, total: frames.length });
        if (missing.length === 0) {
          this.o.onProgress?.({ type: "sent", blob, bytes: bytes.length, rounds: round + 1 });
          return round + 1;
        }
        want = missing;
        round++;
      }
    }
    /** Waits for blob `blob` to arrive complete. Throws LinkError after `listenMs` of silence. */
    async receive(blob) {
      for (; ; ) {
        const st = this.incoming.get(blob);
        if (st?.done) return st.done;
        const had = st?.parts.size ?? 0;
        const advanced = await this.until(() => (this.incoming.get(blob)?.parts.size ?? 0) > had, this.o.listenMs);
        if (!advanced) throw new LinkError("nothing heard from the other phone");
      }
    }
  };

  // ../../packages/transports/src/index.ts
  var TransportClosedError = class extends Error {
    constructor(message = "transport is closed") {
      super(message);
      this.name = "TransportClosedError";
    }
  };

  // src/kinds.ts
  var CLAIM = "claim";
  var ACK = "ack";
  var DISPUTE = "dispute";
  var MAX_NOTE = 80;
  var MAX_REASON = 80;
  var isId = (v) => v instanceof Uint8Array && v.length === 32;
  var isAmount = (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  function claimBody(b) {
    if (!isAmount(b.amount)) throw new RangeError("amount must be a non-negative whole number");
    if (b.note.length > MAX_NOTE) throw new RangeError(`note is longer than ${MAX_NOTE} characters`);
    const v = { a: b.amount, n: b.note };
    if (b.to !== null) v.t = hexToBytes2(b.to);
    return encode(v);
  }
  function parse(body) {
    try {
      const v = decode(body);
      return v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array) ? v : null;
    } catch {
      return null;
    }
  }
  function readClaim(body) {
    const v = parse(body);
    if (!v || !isAmount(v.a) || typeof v.n !== "string" || v.n.length > MAX_NOTE) return null;
    if (v.t !== void 0 && !isId(v.t)) return null;
    return { amount: v.a, note: v.n, to: v.t === void 0 ? null : bytesToHex2(v.t) };
  }
  function ackBody(claimId) {
    return encode({ c: hexToBytes2(claimId) });
  }
  function disputeBody(claimId, reason) {
    if (reason.length > MAX_REASON) throw new RangeError(`reason is longer than ${MAX_REASON} characters`);
    return encode({ c: hexToBytes2(claimId), r: reason });
  }
  function readResponse(kind, body) {
    const v = parse(body);
    if (!v || !isId(v.c)) return null;
    if (kind === ACK) return Object.keys(v).length === 1 ? { claim: bytesToHex2(v.c), reason: "" } : null;
    if (kind === DISPUTE) return typeof v.r === "string" && v.r.length <= MAX_REASON ? { claim: bytesToHex2(v.c), reason: v.r } : null;
    return null;
  }
  function nextHlc(store, identity, wallNow) {
    const wall0 = Math.max(0, Math.floor(wallNow));
    const last = headOf(store, identity.id);
    if (!last || wall0 > last.hlc.wall) return { wall: wall0, counter: 0 };
    return { wall: last.hlc.wall, counter: last.hlc.counter + 1 };
  }
  function addClaim(store, me, body, wallNow) {
    return append(store, me, { kind: CLAIM, body: claimBody(body), hlc: nextHlc(store, me, wallNow) });
  }
  function requireClaim(store, claimId) {
    const c = store.entries.get(claimId);
    if (!c || c.kind !== CLAIM || !readClaim(c.body)) throw new Error("no such claim");
    return c;
  }
  function addAck(store, me, claimId, wallNow) {
    const c = requireClaim(store, claimId);
    if (c.author === me.id) throw new Error("you cannot acknowledge your own claim");
    return append(store, me, { kind: ACK, body: ackBody(claimId), hlc: nextHlc(store, me, wallNow) });
  }
  function addDispute(store, me, claimId, reason, wallNow) {
    const c = requireClaim(store, claimId);
    if (c.author === me.id) throw new Error("you cannot dispute your own claim");
    return append(store, me, { kind: DISPUTE, body: disputeBody(claimId, reason), hlc: nextHlc(store, me, wallNow) });
  }

  // src/derive.ts
  function deriveClaims(store) {
    const claims = /* @__PURE__ */ new Map();
    for (const e of store.entries.values()) {
      if (e.kind !== CLAIM) continue;
      const body = readClaim(e.body);
      if (body) claims.set(e.id, { entry: e, body });
    }
    const latest = /* @__PURE__ */ new Map();
    for (const e of store.entries.values()) {
      if (e.kind !== ACK && e.kind !== DISPUTE) continue;
      const r = readResponse(e.kind, e.body);
      const c = r && claims.get(r.claim);
      if (!r || !c || e.author === c.entry.author) continue;
      if (c.body.to !== null && e.author !== c.body.to) continue;
      let byAuthor = latest.get(r.claim);
      if (!byAuthor) latest.set(r.claim, byAuthor = /* @__PURE__ */ new Map());
      const cur = byAuthor.get(e.author);
      if (!cur || e.seq > cur.seq || e.seq === cur.seq && e.id < cur.id) {
        byAuthor.set(e.author, { seq: e.seq, id: e.id, kind: e.kind, reason: r.reason });
      }
    }
    const position = new Map(order(store).map((e, i) => [e.id, i]));
    const out = [];
    for (const { entry, body } of claims.values()) {
      const answers = [...(latest.get(entry.id) ?? /* @__PURE__ */ new Map()).entries()].sort(([a], [b]) => a < b ? -1 : 1);
      const ackedBy = answers.filter(([, a]) => a.kind === ACK).map(([k]) => k);
      const disputedBy = answers.filter(([, a]) => a.kind === DISPUTE).map(([k, a]) => ({ author: k, reason: a.reason }));
      out.push({
        id: entry.id,
        author: entry.author,
        to: body.to,
        counterparty: body.to ?? ackedBy[0] ?? disputedBy[0]?.author ?? null,
        amount: body.amount,
        note: body.note,
        status: disputedBy.length > 0 ? "disputed" : ackedBy.length > 0 ? "agreed" : "pending",
        ackedBy,
        disputedBy,
        hlc: { wall: entry.hlc.wall, counter: entry.hlc.counter }
      });
    }
    return out.sort((a, b) => position.get(a.id) - position.get(b.id));
  }
  function balance(claims, me) {
    let owedToMe = 0;
    let iOwe = 0;
    const byPeer = {};
    for (const c of claims) {
      if (c.status !== "agreed") continue;
      if (c.author === me && c.counterparty !== null) {
        owedToMe += c.amount;
        byPeer[c.counterparty] = (byPeer[c.counterparty] ?? 0) + c.amount;
      } else if (c.counterparty === me) {
        iOwe += c.amount;
        byPeer[c.author] = (byPeer[c.author] ?? 0) - c.amount;
      }
    }
    return { owedToMe, iOwe, net: owedToMe - iOwe, byPeer };
  }

  // src/report.ts
  function classify(ev) {
    switch (ev.type) {
      case "equivocation":
        return { kind: "equivocation", evidence: ev, culprit: ev.author };
      case "contradicts-checkpoint":
        return { kind: "rewrote-history", evidence: ev, culprit: ev.author };
      case "broken-link":
        return { kind: "missing-link", evidence: ev, culprit: null };
      default:
        return { kind: "tampered", evidence: ev, culprit: null };
    }
  }
  function findings(store, rejected, cache) {
    const all = /* @__PURE__ */ new Map();
    for (const ev of [...rejected, ...verifyStore(store, cache)]) all.set(evidenceKey(ev), ev);
    return [...all.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([, ev]) => classify(ev));
  }
  function sealPeer(store, identity, peer, wallNow) {
    const theirs = chainOf(store, peer).filter((e) => e.kind !== CHECKPOINT_KIND);
    const head = theirs[theirs.length - 1];
    if (!head) return { store, entry: null };
    const done = chainOf(store, identity.id).some((e) => e.kind === CHECKPOINT_KIND && e.deps[peer] === head.id);
    if (done) return { store, entry: null };
    return checkpoint(store, identity, head.id, nextHlc(store, identity, wallNow));
  }
  function accept(store, entries, cache) {
    const r = merge(store, storeOf(entries), cache);
    return { store: r.store, rejected: r.rejected, added: r.store.entries.size - store.entries.size };
  }
  function describe(f, label) {
    const ev = f.evidence;
    switch (ev.type) {
      case "equivocation":
        return `${label(ev.author)} signed two different entries at position ${ev.seq}. Both are kept as proof.`;
      case "contradicts-checkpoint":
        return `${label(ev.author)}'s log no longer contains a head that was counter-signed earlier. History was rewritten after that point.`;
      case "broken-link":
        return `Entry ${ev.id.slice(0, 8)} points at a predecessor that is missing.`;
      case "bad-signature":
        return `Entry ${ev.id.slice(0, 8)} was refused: its signature does not match its content. It was altered or forged.`;
      case "bad-id":
        return `Entry ${ev.id.slice(0, 8)} was refused: it does not match its own id, so it was altered or is malformed.`;
    }
  }

  // src/wire.ts
  var WireError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "WireError";
    }
  };
  var KINDS = ["", "claim", "ack", "dispute", "checkpoint"];
  var PREFIX = 8;
  var Out = class extends ByteWriter {
    hex(h2, len) {
      const b = hexToBytes2(h2);
      this.raw(len === void 0 ? b : b.subarray(0, len));
    }
  };
  var In = class extends ByteReader {
    constructor(buf) {
      super(buf, (message) => new WireError(message));
    }
    hex(n) {
      return bytesToHex2(this.take(n));
    }
  };
  function writeEntries(o, entries) {
    const sorted = [...entries].sort((a, b) => a.author < b.author ? -1 : a.author > b.author ? 1 : a.seq - b.seq);
    const table = [];
    const idx = (a) => {
      let i = table.indexOf(a);
      if (i < 0) i = table.push(a) - 1;
      return i;
    };
    for (const e of sorted) {
      idx(e.author);
      for (const a of Object.keys(e.deps).sort()) idx(a);
    }
    o.varint(table.length);
    for (const a of table) o.hex(a);
    o.varint(sorted.length);
    const lastOf = /* @__PURE__ */ new Map();
    for (const e of sorted) {
      o.varint(idx(e.author));
      o.varint(e.seq);
      if (e.seq > 0) {
        const last = lastOf.get(e.author);
        if (last && last.seq === e.seq - 1 && last.id === e.prev) {
          o.bytes.push(2);
        } else {
          o.bytes.push(1);
          o.hex(e.prev ?? "00".repeat(32));
        }
      }
      const deps = Object.keys(e.deps).sort();
      o.varint(deps.length);
      for (const a of deps) {
        o.varint(idx(a));
        o.hex(e.deps[a]);
      }
      const code = KINDS.indexOf(e.kind);
      if (code > 0) {
        o.varint(code);
      } else {
        o.varint(0);
        o.string(e.kind);
      }
      o.varint(e.body.length);
      o.raw(e.body);
      o.varint(e.hlc.wall);
      o.varint(e.hlc.counter);
      o.hex(e.sig);
      lastOf.set(e.author, { seq: e.seq, id: e.id });
    }
  }
  function readEntries(r) {
    const table = [];
    for (let i = r.count(); i > 0; i--) table.push(r.hex(32));
    const author = () => {
      const a = table[r.varint()];
      if (a === void 0) throw new WireError("author index out of range");
      return a;
    };
    const out = [];
    const lastOf = /* @__PURE__ */ new Map();
    for (let n = r.count(); n > 0; n--) {
      const a = author();
      const seq = r.varint();
      let prev = null;
      if (seq > 0) {
        const flag = r.byte();
        if (flag === 1) {
          prev = r.hex(32);
        } else if (flag === 2) {
          const last = lastOf.get(a);
          if (!last || last.seq !== seq - 1) throw new WireError("prev points outside the message");
          prev = last.id;
        } else {
          throw new WireError("bad prev flag");
        }
      }
      const deps = {};
      for (let d = r.count(); d > 0; d--) {
        const da = author();
        if (da in deps) throw new WireError("duplicate dep");
        deps[da] = r.hex(32);
      }
      const code = r.varint();
      let kind;
      if (code === 0) kind = r.string();
      else if (code < KINDS.length) kind = KINDS[code];
      else throw new WireError("unknown kind code");
      const body = r.take(r.varint());
      const wall = r.varint();
      const counter = r.varint();
      const sig = r.hex(64);
      const unsigned = { author: a, seq, prev, deps, kind, body, hlc: { wall, counter } };
      const id = computeId(unsigned);
      out.push({ ...unsigned, id, sig });
      lastOf.set(a, { seq, id });
    }
    return out;
  }
  function encodeEntries(entries) {
    const o = new Out();
    writeEntries(o, entries);
    return o.done();
  }
  function decodeEntries(bytes) {
    const r = new In(bytes);
    const out = readEntries(r);
    if (!r.done) throw new WireError("trailing bytes");
    return out;
  }
  function contiguous(store) {
    const kept = /* @__PURE__ */ new Map();
    const bySeq = [...store.entries.values()].sort((a, b) => a.seq - b.seq);
    for (const e of bySeq) {
      if (e.seq === 0 ? e.prev === null : e.prev !== null && kept.get(e.prev)?.author === e.author && kept.get(e.prev)?.seq === e.seq - 1) kept.set(e.id, e);
    }
    return { entries: kept };
  }
  function compactSummary(store) {
    return Object.entries(summarize(contiguous(store))).map(([author, s]) => ({
      author: author.slice(0, PREFIX * 2),
      seq: s.seq,
      ids: s.ids.map((i) => i.slice(0, PREFIX * 2))
    }));
  }
  function expandSummary(store, compact) {
    const mine = summarize(store);
    const out = {};
    for (const c of compact) {
      for (const author of Object.keys(mine)) {
        if (!author.startsWith(c.author)) continue;
        const have = [...store.entries.values()].filter((e) => e.author === author && e.seq === c.seq);
        out[author] = { seq: c.seq, ids: have.filter((e) => c.ids.some((p) => e.id.startsWith(p))).map((e) => e.id).sort() };
      }
    }
    return out;
  }
  function writeHello(o, h2) {
    o.hex(h2.me, 32);
    o.string(h2.name);
    o.varint(h2.summary.length);
    for (const s of h2.summary) {
      o.hex(s.author, PREFIX);
      o.varint(s.seq);
      o.varint(s.ids.length);
      for (const i of s.ids) o.hex(i, PREFIX);
    }
  }
  function readHello(r) {
    const me = r.hex(32);
    const name = r.string();
    const summary = [];
    for (let n = r.count(); n > 0; n--) {
      const author = r.hex(PREFIX);
      const seq = r.varint();
      const ids = [];
      for (let k = r.count(); k > 0; k--) ids.push(r.hex(PREFIX));
      summary.push({ author, seq, ids });
    }
    return { me, name, summary };
  }
  function encodeHello(h2) {
    const o = new Out();
    writeHello(o, h2);
    return o.done();
  }
  function decodeHello(bytes) {
    const r = new In(bytes);
    const h2 = readHello(r);
    if (!r.done) throw new WireError("trailing bytes");
    return h2;
  }
  function encodeReply(h2, entries) {
    const o = new Out();
    writeHello(o, h2);
    writeEntries(o, entries);
    return o.done();
  }
  function decodeReply(bytes) {
    const r = new In(bytes);
    const hello = readHello(r);
    const entries = readEntries(r);
    if (!r.done) throw new WireError("trailing bytes");
    return { hello, entries };
  }

  // src/ledger.ts
  var STORAGE_KEY = "ouija-ledger-v1";
  var MAX_REPORTS = 20;
  var Ledger = class _Ledger {
    constructor(seed, name, now2) {
      this.seed = seed;
      this.name = name;
      this.now = now2;
      this.identity = createIdentity(seed);
    }
    identity;
    store = emptyStore();
    /** Names peers told us about. Not authenticated: the key is the identity. */
    peers = {};
    /** Newest first. Kept so evidence survives after the offending entries were refused. */
    reports = [];
    cache = boundedMemo(4096);
    listeners = /* @__PURE__ */ new Set();
    /** A new identity. `randomBytes` is injected (browser: crypto.getRandomValues). */
    static create(randomBytes3, name, now2) {
      const clean2 = name.trim();
      if (!clean2) throw new RangeError("a name is required");
      return new _Ledger(randomBytes3(32), clean2.slice(0, 24), now2);
    }
    onChange(cb) {
      this.listeners.add(cb);
      return () => this.listeners.delete(cb);
    }
    changed() {
      for (const cb of this.listeners) cb();
    }
    claims() {
      return deriveClaims(this.store);
    }
    balance() {
      return balance(this.claims(), this.identity.id);
    }
    label(key) {
      if (key === this.identity.id) return `${this.name} (you)`;
      return this.peers[key] ? `${this.peers[key]} (${key.slice(0, 6)})` : key.slice(0, 8);
    }
    /** Everything wrong with the log as it stands now. */
    check() {
      return findings(this.store, [], this.cache);
    }
    claim(amount, note, to = null) {
      this.store = addClaim(this.store, this.identity, { amount, note: note.trim(), to }, this.now()).store;
      this.changed();
    }
    ack(claimId) {
      this.store = addAck(this.store, this.identity, claimId, this.now()).store;
      this.changed();
    }
    dispute(claimId, reason) {
      this.store = addDispute(this.store, this.identity, claimId, reason.trim(), this.now()).store;
      this.changed();
    }
    /** Takes the result of a sync. */
    adopt(result) {
      this.store = result.store;
      this.peers[result.report.peer.key] = result.report.peer.name;
      this.reports = [result.report, ...this.reports].slice(0, MAX_REPORTS);
      this.changed();
    }
    save(kv2) {
      kv2.setItem(
        STORAGE_KEY,
        JSON.stringify({
          v: 1,
          seed: bytesToHex2(this.seed),
          name: this.name,
          entries: toBase64Url(encodeEntries([...this.store.entries.values()])),
          peers: this.peers,
          reports: this.reports
        })
      );
    }
    /**
     * Restores a saved ledger, or null when nothing is saved. Entries go back
     * through `merge`, so one edited on disk is refused and shows up as a
     * "this device" report instead of being used.
     */
    static load(kv2, now2) {
      const raw = kv2.getItem(STORAGE_KEY);
      if (!raw) return null;
      const j = JSON.parse(raw);
      if (j.v !== 1) throw new Error("unsupported saved ledger version");
      const l = new _Ledger(hexToBytes2(j.seed), j.name, now2);
      l.peers = j.peers ?? {};
      l.reports = j.reports ?? [];
      const got = accept(l.store, decodeEntries(fromBase64Url(j.entries)), l.cache);
      l.store = got.store;
      if (got.rejected.length > 0) {
        l.reports = [
          {
            peer: { key: l.identity.id, name: "this device" },
            added: 0,
            findings: got.rejected.map(classify),
            checkpoints: [],
            counterSigned: [],
            bytesSent: 0,
            bytesReceived: 0,
            at: now2()
          },
          ...l.reports
        ].slice(0, MAX_REPORTS);
      }
      return l;
    }
  };

  // src/sync.ts
  function owedTo(mine, known, me, theirs) {
    const out = new Map(delta(known, expandSummary(known, theirs)).map((e) => [e.id, e]));
    const ahead = theirs.find((c) => me.startsWith(c.author));
    const mineChain = chainOf(mine, me);
    const head = mineChain[mineChain.length - 1];
    if (ahead && head && ahead.seq > head.seq) {
      for (const e of mineChain) if (e.seq === head.seq) out.set(e.id, e);
    }
    return [...out.values()];
  }
  var helloOf = (p, store) => ({ me: p.identity.id, name: p.name, summary: compactSummary(store) });
  async function exchange(role, link2, me) {
    const own = accept(me.store, [], me.cache);
    let bytesSent = 0;
    let bytesReceived = 0;
    const send = async (blob, bytes) => {
      bytesSent += bytes.length;
      await link2.send(blob, bytes);
    };
    const hear = async (blob) => {
      const b = await link2.receive(blob);
      bytesReceived += b.length;
      return b;
    };
    if (role === "initiator") {
      await send(1, encodeHello(helloOf(me, own.store)));
      const { hello, entries } = decodeReply(await hear(2));
      const got2 = accept(own.store, entries, me.cache);
      const owed2 = owedTo(own.store, got2.store, me.identity.id, hello.summary);
      await send(3, encodeEntries(owed2));
      return { store: got2.store, peer: { key: hello.me, name: hello.name }, added: got2.added, rejected: [...own.rejected, ...got2.rejected], bytesSent, bytesReceived };
    }
    const theirs = decodeHello(await hear(1));
    const owed = owedTo(own.store, own.store, me.identity.id, theirs.summary);
    await send(2, encodeReply(helloOf(me, own.store), owed));
    const got = accept(own.store, decodeEntries(await hear(3)), me.cache);
    return { store: got.store, peer: { key: theirs.me, name: theirs.name }, added: got.added, rejected: [...own.rejected, ...got.rejected], bytesSent, bytesReceived };
  }
  async function seal(role, link2, me, ex) {
    const s = sealPeer(ex.store, me.identity, ex.peer.key, me.now());
    let store = s.store;
    let bytesSent = 0;
    let bytesReceived = 0;
    let theirs = [];
    const rejected = [];
    const take = async (blob) => {
      const b = await link2.receive(blob);
      bytesReceived += b.length;
      const entries = decodeEntries(b);
      const got = accept(store, entries, me.cache);
      store = got.store;
      rejected.push(...got.rejected);
      theirs = entries.filter((e) => store.entries.has(e.id));
    };
    const give = async (blob) => {
      const bytes = encodeEntries(s.entry ? [s.entry] : []);
      bytesSent += bytes.length;
      await link2.send(blob, bytes);
    };
    if (role === "initiator") {
      await give(4);
      await take(5);
    } else {
      await take(4);
      await give(5);
    }
    return { store, mine: s.entry, theirs, rejected, bytesSent, bytesReceived };
  }
  async function soundSync(role, link2, me) {
    const ex = await exchange(role, link2, me);
    const sealed = await seal(role, link2, me, ex);
    const found = findings(sealed.store, [...ex.rejected, ...sealed.rejected], me.cache);
    const report = {
      peer: ex.peer,
      added: ex.added + sealed.theirs.length,
      findings: found,
      checkpoints: sealed.mine ? [sealed.mine.id] : [],
      counterSigned: sealed.theirs.filter((e) => e.kind === "checkpoint" && e.author === ex.peer.key && me.identity.id in e.deps).map((e) => e.id),
      bytesSent: ex.bytesSent + sealed.bytesSent,
      bytesReceived: ex.bytesReceived + sealed.bytesReceived,
      at: me.now()
    };
    return { store: sealed.store, report };
  }

  // src/token.ts
  function withSender(me) {
    return { ...fullMessage(me.store), from: { key: me.identity.id, name: me.name } };
  }
  function offerToken(me) {
    return encodeToken(withSender(me));
  }
  function offerChunks(me, maxChars) {
    return tokenChunks(withSender(me), maxChars);
  }
  var TokenReader = class {
    chunks = new TokenChunkAssembler();
    add(text) {
      const t = text.trim();
      return t.startsWith("OUIJA-CHUNK") ? this.chunks.add(t) : decodeToken(t);
    }
  };
  function sender(msg) {
    const from = msg.from;
    if (!from || typeof from.key !== "string" || !HEX_ID.test(from.key) || typeof from.name !== "string") {
      throw new TokenError("this token does not come from the ledger app");
    }
    return { key: from.key, name: from.name.slice(0, 24) };
  }
  function importToken(me, msg, bytes = 0) {
    if (msg.type !== "full") throw new TokenError("expected a full-log token");
    const peer = sender(msg);
    if (peer.key === me.identity.id) throw new TokenError("that token is your own");
    const entries = Array.isArray(msg.entries) ? msg.entries : [];
    const got = accept(me.store, entries, me.cache);
    const sealed = sealPeer(got.store, me.identity, peer.key, me.now());
    const report = {
      peer,
      added: got.added,
      findings: findings(sealed.store, got.rejected, me.cache),
      checkpoints: sealed.entry ? [sealed.entry.id] : [],
      counterSigned: entries.filter((e) => e.kind === "checkpoint" && e.author === peer.key && me.identity.id in (e.deps ?? {}) && sealed.store.entries.has(e.id)).map((e) => e.id),
      bytesSent: 0,
      bytesReceived: bytes,
      at: me.now()
    };
    return { store: sealed.store, report };
  }

  // src/sim.ts
  var GAP_SEC = 0.15;

  // src/ui.ts
  var STATUS_LABEL = {
    pending: "Pending: waiting for the other person",
    agreed: "Agreed: both sides signed",
    disputed: "Disputed: the other person disagrees"
  };
  function claimRows(l) {
    const me = l.identity.id;
    return l.claims().map((c) => {
      const mine = c.author === me;
      const mayAnswer = !mine && (c.to === null || c.to === me);
      return {
        id: c.id,
        who: mine ? "You" : l.label(c.author),
        amount: c.amount,
        note: c.note,
        status: c.status,
        statusLabel: STATUS_LABEL[c.status],
        disputes: c.disputedBy.map((d) => d.reason),
        canAck: mayAnswer && !c.ackedBy.includes(me),
        canDispute: mayAnswer && !c.disputedBy.some((d) => d.author === me)
      };
    }).reverse();
  }
  function balanceLines(l) {
    const b = l.balance();
    const sign2 = (n) => n > 0 ? `+${n}` : String(n);
    return {
      total: `Balance ${sign2(b.net)} (agreed claims only)`,
      peers: Object.entries(b.byPeer).filter(([, n]) => n !== 0).map(([k, n]) => `${l.label(k)}: ${n > 0 ? "owes you" : "you owe"} ${Math.abs(n)}`)
    };
  }
  function estimateSeconds(bytes, payloadBytes = 96) {
    return Math.round(frame(new Uint8Array(bytes), payloadBytes, "d1").reduce((s, f) => s + acousticDuration(f) + GAP_SEC, 0));
  }
  function progressText(p) {
    switch (p.type) {
      case "send":
        return `Playing part ${p.frames} of ${p.total}${p.round > 0 ? " (again)" : ""}`;
      case "acked":
        return p.have === p.total ? "The other phone has everything" : `The other phone has ${p.have} of ${p.total} parts, sending the rest`;
      case "poll":
        return `No answer yet, asking again (${p.polls})`;
      case "receive":
        return `Heard ${p.have} of ${p.total} parts`;
      case "sent":
        return "Sent";
      case "received":
        return "Received";
    }
  }
  function reportView(r, l) {
    const label = (k) => l.label(k);
    const lines = r.findings.map((f) => describe(f, label));
    const summary = [
      `${r.added} new ${r.added === 1 ? "entry" : "entries"} from ${r.peer.name}`,
      r.checkpoints.length > 0 ? "You counter-signed their latest entry." : "Nothing new of theirs to counter-sign.",
      r.counterSigned.length > 0 ? "They counter-signed yours." : "They have not counter-signed your latest entry yet.",
      `${r.bytesSent} bytes sent, ${r.bytesReceived} received (about ${estimateSeconds(r.bytesSent)} s of sound out)`
    ];
    return {
      title: `Sync with ${r.peer.name}`,
      clean: r.findings.length === 0,
      lines: lines.length > 0 ? lines : ["No altered or conflicting entries found. This cannot show that someone rewrote their own log before you first saw it."],
      summary
    };
  }

  // src/app/main.ts
  var $ = byId;
  var kv = localStorage;
  var now = () => Date.now();
  var randomBytes2 = (n) => crypto.getRandomValues(new Uint8Array(n));
  var ledger = null;
  var audio = null;
  var link = null;
  var transport = null;
  var busy = false;
  function el(tag, text = "", cls = "") {
    const e = document.createElement(tag);
    if (text) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function render() {
    if (!ledger) return;
    const l = ledger;
    $("me-name").textContent = l.name;
    $("me-key").textContent = l.identity.id.slice(0, 8);
    const b = balanceLines(l);
    $("balance").textContent = b.total;
    const peers = $("peers");
    peers.replaceChildren(...b.peers.map((p) => el("li", p)));
    const list = $("claims");
    list.replaceChildren(
      ...claimRows(l).map((r) => {
        const li = el("li", "", `claim ${r.status}`);
        const top = el("div", "", "top");
        top.append(el("span", `${r.who}: ${r.amount}${r.note ? " \xB7 " + r.note : ""}`), el("span", r.statusLabel, "badge"));
        li.append(top);
        for (const d of r.disputes) li.append(el("p", `Reason given: ${d || "(none)"}`, "reason"));
        if (r.canAck || r.canDispute) {
          const acts = el("div", "", "acts");
          if (r.canAck) {
            const a = el("button", "Acknowledge");
            a.addEventListener("click", () => act(() => l.ack(r.id)));
            acts.append(a);
          }
          if (r.canDispute) {
            const d = el("button", "Dispute");
            d.addEventListener("click", () => {
              const reason = prompt("Why do you dispute this claim? (it stays on the list)") ?? null;
              if (reason !== null) act(() => l.dispute(r.id, reason));
            });
            acts.append(d);
          }
          li.append(acts);
        }
        return li;
      })
    );
    $("reports").replaceChildren(
      ...l.reports.map((r) => {
        const v = reportView(r, l);
        const li = el("li", "", `report ${v.clean ? "ok" : "bad"}`);
        li.append(el("b", v.title));
        const ul = el("ul");
        for (const s of v.summary) ul.append(el("li", s));
        li.append(ul);
        const found = el("ul");
        for (const s of v.lines) found.append(el("li", s, v.clean ? "" : "finding"));
        li.append(found);
        return li;
      })
    );
  }
  function act(f) {
    try {
      f();
      ledger.save(kv);
    } catch (e) {
      $("claim-error").textContent = e instanceof Error ? e.message : String(e);
    }
  }
  function show(tab) {
    $("view-ledger").hidden = tab !== "ledger";
    $("view-sync").hidden = tab !== "sync";
    $("tab-ledger").classList.toggle("on", tab === "ledger");
    $("tab-sync").classList.toggle("on", tab === "sync");
  }
  function start(l) {
    ledger = l;
    l.onChange(render);
    $("setup").hidden = true;
    $("app").hidden = false;
    render();
  }
  async function runSync(role) {
    if (busy || !ledger) return;
    const status = $("sync-status");
    try {
      audio ??= await openAudio();
      audio.setVolume(Number($("volume").value));
      if (!transport) {
        transport = new AcousticTransport(audio);
        const t = setInterval(() => {
          $("meter").style.width = `${Math.min(100, Math.round((audio?.level() ?? 0) * 140))}%`;
        }, 100);
      }
      link?.close();
      link = new SoundLink(transport, {
        onProgress: (p) => {
          status.textContent = progressText(p);
        }
      });
      link.reset();
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : String(e);
      return;
    }
    busy = true;
    $("cancel").hidden = false;
    status.textContent = role === "initiator" ? `Sending. Each message takes roughly ${estimateSeconds(120)} s or more of sound.` : "Listening for the other phone\u2026";
    try {
      const result = await soundSync(role, link, ledger);
      ledger.adopt(result);
      ledger.save(kv);
      status.textContent = result.report.findings.length === 0 ? "Synced. See the report below." : "Synced, but the report found problems. See below.";
    } catch (e) {
      status.textContent = `${e instanceof Error ? e.message : String(e)} Move the phones closer, raise the volume, or use copy and paste.`;
    } finally {
      busy = false;
      $("cancel").hidden = true;
    }
  }
  function cancelSync() {
    link?.close();
    link = null;
    busy = false;
    $("cancel").hidden = true;
    $("sync-status").textContent = "Stopped.";
  }
  function boot() {
    $("setup-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      const l = Ledger.create(randomBytes2, $("name").value, now);
      l.save(kv);
      start(l);
    });
    $("claim-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      $("claim-error").textContent = "";
      const amount = Number($("amount").value);
      const note = $("note").value;
      act(() => ledger.claim(amount, note));
      if (!$("claim-error").textContent) $("claim-form").reset();
    });
    $("tab-ledger").addEventListener("click", () => show("ledger"));
    $("tab-sync").addEventListener("click", () => show("sync"));
    $("send").addEventListener("click", () => void runSync("initiator"));
    $("listen").addEventListener("click", () => void runSync("responder"));
    $("cancel").addEventListener("click", cancelSync);
    $("volume").addEventListener("input", () => audio?.setVolume(Number($("volume").value)));
    $("make-token").addEventListener("click", async () => {
      if (!ledger) return;
      const whole = offerToken(ledger);
      const text = whole.length > 1800 ? offerChunks(ledger, 1500).join("\n") : whole;
      $("token-out").value = text;
      try {
        await navigator.clipboard.writeText(text);
        $("token-status").textContent = "Copied. Send it to the other phone.";
      } catch {
        $("token-status").textContent = "Select the text above and copy it.";
      }
    });
    $("use-token").addEventListener("click", () => {
      if (!ledger) return;
      try {
        const reader = new TokenReader();
        const text = $("token-in").value;
        let msg = null;
        for (const line of text.split(/\s+/).filter(Boolean)) msg = reader.add(line);
        if (!msg) throw new Error("That is only part of a token. Paste all the pieces.");
        ledger.adopt(importToken(ledger, msg, text.length));
        ledger.save(kv);
        $("token-status").textContent = "Merged. See the report below. Copy your token again so they get your checkpoint.";
        $("token-in").value = "";
      } catch (e) {
        $("token-status").textContent = e instanceof Error ? e.message : String(e);
      }
    });
    const saved = Ledger.load(kv, now);
    if (saved) start(saved);
    else $("setup").hidden = false;
    registerServiceWorker();
  }
  boot();
})();
/*! Bundled license information:

@noble/ed25519/index.js:
  (*! noble-ed25519 - MIT License (c) 2019 Paul Miller (paulmillr.com) *)

@noble/hashes/esm/utils.js:
  (*! noble-hashes - MIT License (c) 2022 Paul Miller (paulmillr.com) *)
*/
