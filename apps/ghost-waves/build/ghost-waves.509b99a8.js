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
      const H2 = D - B;
      const X3 = M(E * F);
      const Y3 = M(G2 * H2);
      const T3 = M(E * H2);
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
      const H2 = M(B - a * A);
      const X3 = M(E * F);
      const Y3 = M(G2 * H2);
      const T3 = M(E * H2);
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
    const h3 = isLE ? 4 : 0;
    const l = isLE ? 0 : 4;
    view.setUint32(byteOffset + h3, wh, isLE);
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
      const { h: h3, l } = fromBig(lst[i], le);
      [Ah[i], Al[i]] = [h3, l];
    }
    return [Ah, Al];
  }
  var shrSH = (h3, _l, s) => h3 >>> s;
  var shrSL = (h3, l, s) => h3 << 32 - s | l >>> s;
  var rotrSH = (h3, l, s) => h3 >>> s | l << 32 - s;
  var rotrSL = (h3, l, s) => h3 << 32 - s | l >>> s;
  var rotrBH = (h3, l, s) => h3 << 64 - s | l >>> s - 32;
  var rotrBL = (h3, l, s) => h3 >>> s - 32 | l << 64 - s;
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
      const { A, B, C: C2, D, E, F, G: G2, H: H2 } = this;
      return [A, B, C2, D, E, F, G2, H2];
    }
    // prettier-ignore
    set(A, B, C2, D, E, F, G2, H2) {
      this.A = A | 0;
      this.B = B | 0;
      this.C = C2 | 0;
      this.D = D | 0;
      this.E = E | 0;
      this.F = F | 0;
      this.G = G2 | 0;
      this.H = H2 | 0;
    }
    process(view, offset) {
      for (let i = 0; i < 16; i++, offset += 4)
        SHA256_W[i] = view.getUint32(offset, false);
      for (let i = 16; i < 64; i++) {
        const W15 = SHA256_W[i - 15];
        const W22 = SHA256_W[i - 2];
        const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
        const s1 = rotr(W22, 17) ^ rotr(W22, 19) ^ W22 >>> 10;
        SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;
      }
      let { A, B, C: C2, D, E, F, G: G2, H: H2 } = this;
      for (let i = 0; i < 64; i++) {
        const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
        const T1 = H2 + sigma1 + Chi(E, F, G2) + SHA256_K[i] + SHA256_W[i] | 0;
        const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
        const T2 = sigma0 + Maj(A, B, C2) | 0;
        H2 = G2;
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
      H2 = H2 + this.H | 0;
      this.set(A, B, C2, D, E, F, G2, H2);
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
  function headOf(store2, author) {
    let best;
    for (const e of store2.entries.values()) {
      if (e.author !== author) continue;
      if (!best || e.seq > best.seq || e.seq === best.seq && e.id < best.id) best = e;
    }
    return best;
  }
  function append(store2, identity, input) {
    const head = headOf(store2, identity.id);
    const deps = {};
    for (const [author, id2] of Object.entries(input.deps ?? {})) {
      const dep = store2.entries.get(id2);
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
    const entries = new Map(store2.entries);
    entries.set(id, entry);
    return { store: { entries }, entry };
  }
  var CHECKPOINT_KIND = "checkpoint";
  function checkpoint(store2, identity, theirHead, hlc2) {
    const head = store2.entries.get(theirHead);
    if (!head) throw new Error(`unknown head ${theirHead}`);
    if (head.author === identity.id) throw new Error("checkpoint must reference another author's head");
    return append(store2, identity, { kind: CHECKPOINT_KIND, body: new Uint8Array(0), hlc: hlc2, deps: { [head.author]: theirHead } });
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
  function evidenceKey(ev) {
    return ev.type === "equivocation" ? `equivocation|${ev.author}|${ev.seq}|${ev.ids.join(",")}` : ev.type === "contradicts-checkpoint" ? `contradicts-checkpoint|${ev.author}|${ev.checkpoint}|${ev.head}` : `${ev.type}|${ev.id}`;
  }
  function linkBroken(store2, e) {
    if (typeof e.author !== "string" || typeof e.seq !== "number" || typeof e.prev !== "string") return false;
    const p = store2.entries.get(e.prev);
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
  function chainIncludes(byId, from, target) {
    let cur = from;
    while (cur) {
      if (cur === target) return true;
      cur = byId.get(cur)?.prev;
    }
    return false;
  }
  function contradictsCheckpoint(valid) {
    const byId = new Map(valid.map((e) => [e.id, e]));
    const validStore = { entries: byId };
    const out = [];
    for (const e of valid) {
      if (e.kind !== CHECKPOINT_KIND) continue;
      const entries = Object.entries(e.deps);
      if (entries.length !== 1) continue;
      const [author, head] = entries[0];
      const currentHead = headOf(validStore, author);
      if (!currentHead) continue;
      if (!chainIncludes(byId, currentHead.id, head)) {
        out.push({ type: "contradicts-checkpoint", author, checkpoint: e.id, head: currentHead.id });
      }
    }
    return out;
  }
  function verifyStore(store2, cache) {
    const found = /* @__PURE__ */ new Map();
    const add2 = (ev) => found.set(evidenceKey(ev), ev);
    const valid = [];
    for (const [key, e] of store2.entries) {
      if (!e || key !== e.id) {
        add2({ type: "bad-id", id: key });
        continue;
      }
      const problems = verifyEntry(e, cache);
      for (const ev of problems) add2(ev);
      if (linkBroken(store2, e)) add2({ type: "broken-link", id: e.id });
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

  // ../../packages/sync/src/message.ts
  var PROTOCOL_VERSION = 1;
  function deltaMessage(entries) {
    return { v: PROTOCOL_VERSION, type: "delta", entries };
  }
  function fullMessage(store2) {
    return { v: PROTOCOL_VERSION, type: "full", entries: [...store2.entries.values()] };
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
  var freb = function(eb, start) {
    var b = new u16(31);
    for (var i = 0; i < 31; ++i) {
      b[i] = start += 1 << eb[i - 1];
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

  // ../../packages/transports/src/wire.ts
  var ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$%*+-./:";
  var BASE = ALPHABET.length;
  var INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));

  // ../../packages/transports/src/haunt.ts
  var HAUNT_MAGIC = "HAUNT1";
  var MAGIC_BYTES = new TextEncoder().encode(HAUNT_MAGIC);

  // ../../packages/transports/src/app-shell.ts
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

  // ../../packages/transports/src/byte-codec.ts
  var enc2 = new TextEncoder();
  var dec2 = new TextDecoder("utf-8", { fatal: true });

  // src/sim/inputs.ts
  var LEFT = 1;
  var RIGHT = 2;
  var FIRE = 4;
  var MASK_MAX = 7;
  var MAX_TICKS = 1800;
  var InputLogError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "InputLogError";
    }
  };
  function rleEncode(masks) {
    const out = [];
    for (const m of masks) {
      if (!Number.isInteger(m) || m < 0 || m > MASK_MAX) throw new InputLogError(`bad mask: ${m}`);
      const last = out[out.length - 1];
      if (last && last[1] === m) last[0]++;
      else out.push([1, m]);
    }
    return out;
  }
  function rleDecode(runs) {
    checkRuns(runs);
    const out = [];
    for (const [ticks, mask] of runs) for (let i = 0; i < ticks; i++) out.push(mask);
    return out;
  }
  function checkRuns(runs) {
    let total = 0;
    let prev = -1;
    for (const r of runs) {
      if (!Array.isArray(r) || r.length !== 2) throw new InputLogError("run must be [ticks, mask]");
      const [t, m] = r;
      if (!Number.isInteger(t) || t < 1) throw new InputLogError(`bad tick count: ${t}`);
      if (!Number.isInteger(m) || m < 0 || m > MASK_MAX) throw new InputLogError(`bad mask: ${m}`);
      if (m === prev) throw new InputLogError("adjacent runs share a mask");
      prev = m;
      total += t;
      if (total > MAX_TICKS) throw new InputLogError(`log longer than ${MAX_TICKS} ticks`);
    }
  }
  function parseRuns(x) {
    if (!Array.isArray(x)) throw new InputLogError("runs must be an array");
    const runs = x.map((r) => {
      if (!Array.isArray(r) || r.length !== 2) throw new InputLogError("run must be [ticks, mask]");
      return [r[0], r[1]];
    });
    checkRuns(runs);
    return runs;
  }

  // src/sim/prng.ts
  var INC = 1831565813;
  var TWO32 = 4294967296;
  function rngSeed(seed) {
    if (!Number.isInteger(seed)) throw new RangeError("seed must be an integer");
    return seed >>> 0;
  }
  function rngNext(state) {
    const next = state + INC >>> 0;
    let t = next;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return [(t ^ t >>> 14) >>> 0, next];
  }
  function rngInt(state, bound) {
    if (!Number.isInteger(bound) || bound < 1 || bound > TWO32) throw new RangeError("bound must be an integer in 1..2^32");
    const limit = TWO32 - TWO32 % bound;
    let s = state;
    for (; ; ) {
      const [v, n] = rngNext(s);
      if (v < limit) return [v % bound, n];
      s = n;
    }
  }

  // src/sim/sim.ts
  var W2 = 160;
  var H = 120;
  var COLS = 8;
  var ROWS = 4;
  var CELL_W = 16;
  var CELL_H = 12;
  var INV_W = 8;
  var INV_H = 6;
  var PLAYER_W = 8;
  var PLAYER_Y = 110;
  var PLAYER_H = 6;
  var PLAYER_SPEED = 2;
  var SHOT_SPEED = 4;
  var BOMB_SPEED = 2;
  var MAX_BOMBS = 3;
  var BOMB_ODDS = 40;
  var FORMATION_START_X = 20;
  var FORMATION_MAX_X = W2 - ((COLS - 1) * CELL_W + INV_W);
  var FORMATION_START_Y = 10;
  var FORMATION_STEP = 2;
  var FORMATION_DROP = 4;
  var START_LIVES = 3;
  var KILL_POINTS = 10;
  var LIFE_BONUS = 50;
  var PLAYING = 0;
  var CLEARED = 1;
  var DEAD = 2;
  var INVADED = 3;
  var TIMEOUT = 4;
  var SimError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "SimError";
    }
  };
  var ALL_ALIVE = 4294967295 >>> 0;
  function popcount(n) {
    let c = 0;
    for (let v = n >>> 0; v; v &= v - 1) c++;
    return c;
  }
  function initialState(seed) {
    return {
      tick: 0,
      phase: PLAYING,
      px: (W2 - PLAYER_W) / 2,
      lives: START_LIVES,
      score: 0,
      fx: FORMATION_START_X,
      fy: FORMATION_START_Y,
      dir: 0,
      alive: ALL_ALIVE,
      rng: rngSeed(seed),
      shot: [],
      bombs: []
    };
  }
  function formationPeriod(alive) {
    return 2 + Math.floor(popcount(alive) / 4);
  }
  function bitAt(alive, row, col) {
    return (alive >>> row * COLS + col & 1) === 1;
  }
  function lowestAliveRow(alive, col) {
    for (let row = ROWS - 1; row >= 0; row--) if (bitAt(alive, row, col)) return row;
    return -1;
  }
  function lowestRowOf(alive) {
    for (let row = ROWS - 1; row >= 0; row--) if (alive >>> row * COLS & 255) return row;
    return 0;
  }
  function step(s, mask) {
    if (s.phase !== PLAYING) throw new SimError("wave is over");
    if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new SimError(`bad mask: ${mask}`);
    const tick = s.tick + 1;
    let { px, lives, score, fx, fy, dir, alive, rng } = s;
    let shot = s.shot;
    let bombs = s.bombs;
    const left = (mask & LEFT) !== 0;
    const right = (mask & RIGHT) !== 0;
    if (left && !right) px = Math.max(0, px - PLAYER_SPEED);
    else if (right && !left) px = Math.min(W2 - PLAYER_W, px + PLAYER_SPEED);
    if (tick % formationPeriod(alive) === 0) {
      if (dir === 0) {
        if (fx + FORMATION_STEP > FORMATION_MAX_X) [fy, dir] = [fy + FORMATION_DROP, 1];
        else fx += FORMATION_STEP;
      } else if (fx < FORMATION_STEP) [fy, dir] = [fy + FORMATION_DROP, 0];
      else fx -= FORMATION_STEP;
    }
    if (shot.length === 2) {
      const sy = shot[1] - SHOT_SPEED;
      shot = sy < SHOT_SPEED ? [] : [shot[0], sy];
    }
    if (shot.length === 2) {
      const rx = shot[0] - fx;
      const ry = shot[1] - fy;
      if (rx >= 0 && ry >= 0) {
        const col = Math.floor(rx / CELL_W);
        const row = Math.floor(ry / CELL_H);
        if (col < COLS && row < ROWS && rx % CELL_W < INV_W && ry % CELL_H < INV_H && bitAt(alive, row, col)) {
          alive = (alive & ~(1 << row * COLS + col)) >>> 0;
          score += KILL_POINTS;
          shot = [];
        }
      }
    }
    if (shot.length === 0 && (mask & FIRE) !== 0) shot = [px + PLAYER_W / 2, PLAYER_Y - 2];
    if (bombs.length < MAX_BOMBS && alive !== 0) {
      let r;
      [r, rng] = rngInt(rng, BOMB_ODDS);
      if (r === 0) {
        const cols = [];
        for (let c = 0; c < COLS; c++) if (lowestAliveRow(alive, c) >= 0) cols.push(c);
        let pick;
        [pick, rng] = rngInt(rng, cols.length);
        const col = cols[pick];
        bombs = [...bombs, [fx + col * CELL_W + INV_W / 2, fy + lowestAliveRow(alive, col) * CELL_H + INV_H]];
      }
    }
    const nextBombs = [];
    let hit = false;
    for (const b of bombs) {
      const by = b[1] + BOMB_SPEED;
      if (by >= PLAYER_Y && by < PLAYER_Y + PLAYER_H && b[0] >= px && b[0] < px + PLAYER_W) hit = true;
      else if (by < H) nextBombs.push([b[0], by]);
    }
    bombs = hit ? [] : nextBombs;
    if (hit) lives -= 1;
    let phase = PLAYING;
    if (alive === 0) {
      phase = CLEARED;
      score += Math.floor((MAX_TICKS - tick) / 10) + LIFE_BONUS * lives;
    } else if (lives === 0) phase = DEAD;
    else if (fy + lowestRowOf(alive) * CELL_H + INV_H >= PLAYER_Y - 2) phase = INVADED;
    else if (tick >= MAX_TICKS) phase = TIMEOUT;
    return { tick, phase, px, lives, score, fx, fy, dir, alive, rng, shot, bombs };
  }
  function hashState(s) {
    return hashHex(encode(s));
  }
  function replay(seed, inputs) {
    checkRuns(inputs);
    let state = initialState(seed);
    for (const [ticks, mask] of inputs) {
      for (let i = 0; i < ticks; i++) {
        if (state.phase !== PLAYING) throw new SimError("input after the wave ended");
        state = step(state, mask);
      }
    }
    return { state, score: state.score, ticks: state.tick, phase: state.phase, stateHash: hashState(state) };
  }

  // src/match/entries.ts
  var GAME = "ghost-waves/1";
  var MATCH_KIND = "match";
  var RUN_KIND = "run";
  var MAX_ROUNDS = 16;
  var BodyError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "BodyError";
    }
  };
  function decodeMap(bytes, keys) {
    let v;
    try {
      v = decode(bytes);
    } catch (e) {
      throw new BodyError(`not canonical encoding: ${e.message}`);
    }
    if (v === null || typeof v !== "object" || Array.isArray(v) || v instanceof Uint8Array) throw new BodyError("body must be a map");
    const got = Object.keys(v).sort();
    if (got.length !== keys.length || got.some((k, i) => k !== [...keys].sort()[i])) throw new BodyError(`body keys must be exactly ${keys.join(", ")}`);
    return v;
  }
  function uint(v, name, max2 = Number.MAX_SAFE_INTEGER) {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > max2) throw new BodyError(`${name} must be an integer in 0..${max2}`);
    return v;
  }
  function hex64(v, name) {
    if (typeof v !== "string" || !HEX_ID.test(v)) throw new BodyError(`${name} must be 64 lowercase hex chars`);
    return v;
  }
  function encodeMatchBody(b) {
    return encode({ game: b.game, rounds: b.rounds });
  }
  function parseMatchBody(bytes) {
    const m = decodeMap(bytes, ["game", "rounds"]);
    if (m.game !== GAME) throw new BodyError(`unknown game: ${String(m.game)}`);
    const rounds = uint(m.rounds, "rounds", MAX_ROUNDS);
    if (rounds < 1) throw new BodyError("rounds must be at least 1");
    return { game: GAME, rounds };
  }
  function encodeRunBody(b) {
    return encode({ match: b.match, round: b.round, inputs: b.inputs, score: b.score, stateHash: b.stateHash });
  }
  function parseRunBody(bytes) {
    const m = decodeMap(bytes, ["match", "round", "inputs", "score", "stateHash"]);
    let inputs;
    try {
      inputs = parseRuns(m.inputs);
    } catch (e) {
      throw new BodyError(e.message);
    }
    return {
      match: hex64(m.match, "match"),
      round: uint(m.round, "round", MAX_ROUNDS - 1),
      inputs,
      score: uint(m.score, "score", 2 ** 31),
      stateHash: hex64(m.stateHash, "stateHash")
    };
  }
  function seedHash(match, round, prev) {
    if (!HEX_ID.test(match)) throw new RangeError("match must be 64 lowercase hex chars");
    if (!Number.isInteger(round) || round < 0 || round >= MAX_ROUNDS) throw new RangeError("round out of range");
    if (round === 0) {
      if (prev !== void 0) throw new RangeError("round 0 takes no previous runs");
      return hashHex(encode({ match, round }));
    }
    if (!prev || prev.length !== 2 || prev[0].author === prev[1].author) throw new RangeError("rounds after 0 need one run from each of two players");
    for (const p of prev) if (!HEX_ID.test(p.id) || !HEX_ID.test(p.author)) throw new RangeError("bad run reference");
    const ids = [...prev].sort((a, b) => a.author < b.author ? -1 : 1).map((p) => p.id);
    return hashHex(encode({ match, round, prev: ids }));
  }
  function seedFor(match, round, prev) {
    const b = hexToBytes2(seedHash(match, round, prev));
    return (b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]) >>> 0;
  }
  function appendMatch(store2, identity, rounds, hlc2) {
    return append(store2, identity, { kind: MATCH_KIND, body: encodeMatchBody({ game: GAME, rounds }), hlc: hlc2 });
  }
  function runBodyFor(match, round, seed, inputs) {
    const r = replay(seed, inputs);
    return { match, round, inputs, score: r.score, stateHash: r.stateHash };
  }
  function appendRun(store2, identity, body, hlc2, deps) {
    return append(store2, identity, { kind: RUN_KIND, body: encodeRunBody(body), hlc: hlc2, deps });
  }

  // src/match/derive.ts
  var MatchError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "MatchError";
    }
  };
  var cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  function judge(body, seed, rounds) {
    if (body.round >= rounds) return "round out of range";
    if (seed === null) return "round not open";
    try {
      const r = replay(seed, body.inputs);
      if (r.score !== body.score) return "score does not match replay";
      if (r.stateHash !== body.stateHash) return "state hash does not match replay";
    } catch (e) {
      if (e instanceof SimError) return e.message;
      throw e;
    }
    return void 0;
  }
  function deriveMatch(store2, matchId2, cache) {
    const evidence = verifyStore(store2, cache);
    const untrusted = /* @__PURE__ */ new Set();
    for (const ev of evidence) if (ev.type === "bad-id" || ev.type === "bad-signature") untrusted.add(ev.id);
    const entries = [...store2.entries.values()].filter((e) => !untrusted.has(e.id)).sort((a, b) => cmp(a.id, b.id));
    const matchEntry = entries.find((e) => e.id === matchId2 && e.kind === MATCH_KIND);
    if (!matchEntry) throw new MatchError("match entry not found");
    let rounds;
    try {
      rounds = parseMatchBody(matchEntry.body).rounds;
    } catch (e) {
      if (e instanceof BodyError) throw new MatchError(`bad match entry: ${e.message}`);
      throw e;
    }
    const host = matchEntry.author;
    const malformed = [];
    const parsed = [];
    for (const e of entries) {
      if (e.kind !== RUN_KIND) continue;
      try {
        const body = parseRunBody(e.body);
        if (body.match === matchId2) parsed.push({ id: e.id, author: e.author, seq: e.seq, body });
      } catch (err3) {
        if (!(err3 instanceof BodyError)) throw err3;
        malformed.push({ id: e.id, author: e.author, reason: err3.message });
      }
    }
    const others = [...new Set(parsed.map((p) => p.author).filter((a) => a !== host))].sort(cmp);
    const guest = others[0] ?? null;
    const players = guest ? [host, guest] : [host];
    const mine = parsed.filter((p) => players.includes(p.author));
    const counted = /* @__PURE__ */ new Map();
    for (const p of mine) {
      if (p.body.round >= rounds) continue;
      const key = `${p.author}|${p.body.round}`;
      const cur = counted.get(key);
      if (!cur || p.seq < cur.seq) counted.set(key, p);
    }
    const countedOf = (author, round) => counted.get(`${author}|${round}`);
    const seedOf = (round) => {
      if (round === 0) return seedFor(matchId2, 0);
      if (!guest) return null;
      const a = countedOf(host, round - 1);
      const b = countedOf(guest, round - 1);
      if (!a || !b) return null;
      const prev = [{ author: host, id: a.id }, { author: guest, id: b.id }];
      return seedFor(matchId2, round, prev);
    };
    const runs = mine.map((p) => {
      const isCounted = counted.get(`${p.author}|${p.body.round}`)?.id === p.id;
      if (p.body.round >= rounds) return { id: p.id, author: p.author, seq: p.seq, round: p.body.round, counted: false, flag: "illegal-run", reason: "round out of range", score: 0 };
      if (!isCounted) return { id: p.id, author: p.author, seq: p.seq, round: p.body.round, counted: false, flag: "retry", score: 0 };
      const reason = judge(p.body, seedOf(p.body.round), rounds);
      return reason ? { id: p.id, author: p.author, seq: p.seq, round: p.body.round, counted: true, flag: "illegal-run", reason, score: 0 } : { id: p.id, author: p.author, seq: p.seq, round: p.body.round, counted: true, flag: "ok", score: p.body.score };
    });
    runs.sort((a, b) => a.round - b.round || cmp(a.author, b.author) || a.seq - b.seq || cmp(a.id, b.id));
    const scores = [];
    const totals = [0, 0];
    let openRound = rounds;
    for (let r = 0; r < rounds; r++) {
      const row = [null, null];
      players.forEach((author, i) => {
        const c = countedOf(author, r);
        if (!c) return;
        const view = runs.find((v) => v.id === c.id);
        row[i] = view.score;
        totals[i] = (totals[i] ?? 0) + view.score;
      });
      scores.push(row);
      if ((row[0] === null || row[1] === null) && openRound === rounds) openRound = r;
    }
    const seals = [null, null];
    if (openRound === rounds && guest) {
      const byId = new Map(entries.map((e) => [e.id, e]));
      const chainIncludes2 = (from, target) => {
        for (let e = from; e && e.author === target.author && e.seq >= target.seq; e = e.prev ? byId.get(e.prev) : void 0) if (e.id === target.id) return true;
        return false;
      };
      players.forEach((author, i) => {
        const opponent = players[1 - i];
        const ownFinal = byId.get(countedOf(author, rounds - 1).id);
        const theirFinal = byId.get(countedOf(opponent, rounds - 1).id);
        const cps = entries.filter((e) => e.author === author && e.kind === CHECKPOINT_KIND && e.seq > ownFinal.seq).sort((a, b) => a.seq - b.seq || cmp(a.id, b.id));
        for (const cp of cps) {
          const deps = Object.entries(cp.deps);
          if (deps.length !== 1 || deps[0][0] !== opponent) continue;
          if (chainIncludes2(byId.get(deps[0][1]), theirFinal)) {
            seals[i] = { id: cp.id, seq: cp.seq, head: deps[0][1] };
            break;
          }
        }
      });
    }
    const winner = openRound < rounds ? null : totals[0] === totals[1] ? "tie" : totals[0] > totals[1] ? host : guest;
    const cheaters = [...new Set(evidence.flatMap((ev) => ev.type === "equivocation" ? [ev.author] : []))].sort(cmp);
    const seeds = Array.from({ length: rounds }, (_, r) => seedOf(r));
    return { matchId: matchId2, rounds, host, guest, extraPlayers: others.slice(1), runs, malformed, scores, totals, seeds, openRound, winner, seals, sealed: seals[0] !== null && seals[1] !== null, cheaters, evidence };
  }

  // src/match/seal.ts
  var SealError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "SealError";
    }
  };
  function sealMatch(store2, identity, matchId2, hlc2) {
    const view = deriveMatch(store2, matchId2);
    if (view.openRound < view.rounds || !view.guest) throw new SealError("the match is not finished");
    const i = identity.id === view.host ? 0 : identity.id === view.guest ? 1 : null;
    if (i === null) throw new SealError("only a player can seal the match");
    const existing = view.seals[i];
    if (existing) return { store: store2, entry: store2.entries.get(existing.id) };
    const opponent = i === 0 ? view.guest : view.host;
    const head = headOf(store2, opponent);
    if (!head) throw new SealError("opponent has no entries");
    return checkpoint(store2, identity, head.id, hlc2);
  }

  // src/exchange.ts
  var MAX_TOKEN_CHARS = 2e5;
  var MAX_TOKEN_ENTRIES = 2e3;
  var ExchangeError = class extends Error {
    constructor(message, options) {
      super(message, options);
      this.name = "ExchangeError";
    }
  };
  function ownEntries(store2, me2, alreadySent) {
    return [...store2.entries.values()].filter((e) => e.author === me2 && !alreadySent?.entries.has(e.id)).sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : 1));
  }
  function exportMessage(store2, me2, alreadySent) {
    return alreadySent ? deltaMessage(ownEntries(store2, me2, alreadySent)) : fullMessage(storeOf(ownEntries(store2, me2)));
  }
  function exportToken(store2, me2, alreadySent) {
    return encodeToken(exportMessage(store2, me2, alreadySent));
  }
  function importMessage(store2, msg, cache) {
    if (msg.type === "summary") throw new ExchangeError("a summary token carries no entries");
    try {
      if (!Array.isArray(msg.entries) || msg.entries.length > MAX_TOKEN_ENTRIES) throw new ExchangeError("token holds too many or no entries");
      const merged = merge(store2, storeOf(msg.entries), cache);
      const added = [...merged.store.entries.keys()].filter((id) => !store2.entries.has(id)).sort();
      return { store: merged.store, added, rejected: merged.rejected };
    } catch (e) {
      if (e instanceof ExchangeError) throw e;
      throw new ExchangeError("token holds malformed entries", { cause: e });
    }
  }
  function importToken(store2, text, cache) {
    const trimmed = text.trim();
    if (trimmed.length > MAX_TOKEN_CHARS) throw new ExchangeError("token is too long");
    let msg;
    try {
      msg = decodeToken(trimmed);
    } catch (e) {
      if (e instanceof TokenError) throw new ExchangeError(e.message, { cause: e });
      throw e;
    }
    return importMessage(store2, msg, cache);
  }
  var LINK_KEY = "t=";
  function tokenLink(base, token) {
    return `${base.split("#")[0]}#${LINK_KEY}${token}`;
  }
  function tokenFromHash(hash) {
    const h3 = hash.startsWith("#") ? hash.slice(1) : hash;
    return h3.startsWith(LINK_KEY) && h3.length > LINK_KEY.length ? h3.slice(LINK_KEY.length) : null;
  }

  // src/ui/input.ts
  var KEYS = {
    ArrowLeft: LEFT,
    KeyA: LEFT,
    ArrowRight: RIGHT,
    KeyD: RIGHT,
    Space: FIRE,
    ArrowUp: FIRE,
    KeyW: FIRE
  };
  function keyBit(code) {
    return Object.hasOwn(KEYS, code) ? KEYS[code] : 0;
  }
  var InputRecorder = class {
    #held = /* @__PURE__ */ new Set();
    #masks = [];
    keyDown(code) {
      const b = keyBit(code);
      if (b) this.#held.add(b);
    }
    keyUp(code) {
      const b = keyBit(code);
      if (b) this.#held.delete(b);
    }
    /** On-screen button: pass LEFT, RIGHT or FIRE. */
    press(bit, down) {
      if (bit !== LEFT && bit !== RIGHT && bit !== FIRE) return;
      if (down) this.#held.add(bit);
      else this.#held.delete(bit);
    }
    /** Window lost focus: release everything so a key can't stick. */
    releaseAll() {
      this.#held.clear();
    }
    /** Call once per sim tick. Records and returns the current mask. Stops recording at MAX_TICKS. */
    sample() {
      let m = 0;
      for (const b of this.#held) m |= b;
      if (this.#masks.length < MAX_TICKS) this.#masks.push(m);
      return m;
    }
    get ticks() {
      return this.#masks.length;
    }
    /** The recorded log, run-length encoded. */
    runs() {
      return rleEncode(this.#masks);
    }
  };

  // src/ui/render.ts
  var DRACULA = {
    bg: "#15101c",
    invader: "#bd93f9",
    player: "#50fa7b",
    shot: "#f8f8f2",
    bomb: "#ff5555",
    text: "#f8f8f2"
  };
  function rect(ctx, color, x, y, w, h3) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h3);
  }
  function drawActors(ctx, s, p = DRACULA) {
    for (let row = 0; row < ROWS; row++)
      for (let col = 0; col < COLS; col++)
        if ((s.alive >>> row * COLS + col & 1) === 1)
          rect(ctx, p.invader, s.fx + col * CELL_W, s.fy + row * CELL_H, INV_W, INV_H);
    rect(ctx, p.player, s.px, PLAYER_Y, PLAYER_W, PLAYER_H);
    if (s.shot.length === 2) rect(ctx, p.shot, s.shot[0], s.shot[1], 1, 4);
    for (const b of s.bombs) rect(ctx, p.bomb, b[0], b[1], 1, 4);
  }
  function drawFrame(ctx, s, p = DRACULA) {
    ctx.globalAlpha = 1;
    rect(ctx, p.bg, 0, 0, W2, H);
    drawActors(ctx, s, p);
    ctx.fillStyle = p.text;
    ctx.fillText(`${s.score}`, 2, 8);
    for (let i = 0; i < s.lives; i++) rect(ctx, p.player, W2 - 10 * (i + 1), 2, PLAYER_W, 3);
  }

  // src/ui/ghost.ts
  var GHOST_COLOR = "#8be9fd";
  var GHOST_ALPHA = 0.4;
  function ghostFrames(seed, inputs) {
    checkRuns(inputs);
    const frames = [initialState(seed)];
    for (const mask of rleDecode(inputs)) frames.push(step(frames[frames.length - 1], mask));
    return frames;
  }
  function ghostAt(frames, tick) {
    return frames[Math.min(Math.max(0, tick), frames.length - 1)];
  }
  function pickGhost(store2, view, me2, round) {
    const opponent = me2 === view.host ? view.guest : me2 === view.guest ? view.host : null;
    if (opponent === null) return null;
    for (const r of [round, round - 1]) {
      if (r < 0 || r >= view.rounds) continue;
      const seed = view.seeds[r];
      const run = view.runs.find((x) => x.author === opponent && x.round === r && x.counted && x.flag === "ok");
      const entry = run && store2.entries.get(run.id);
      if (seed == null || !entry) continue;
      return { round: r, author: opponent, frames: ghostFrames(seed, parseRunBody(entry.body).inputs) };
    }
    return null;
  }
  function drawGhost(ctx, s) {
    const before = ctx.globalAlpha;
    ctx.globalAlpha = GHOST_ALPHA;
    ctx.fillStyle = GHOST_COLOR;
    ctx.fillRect(s.px, PLAYER_Y, PLAYER_W, PLAYER_H);
    if (s.shot.length === 2) ctx.fillRect(s.shot[0], s.shot[1], 1, 4);
    ctx.globalAlpha = before;
  }

  // src/app/model.ts
  var short = (id) => id.slice(0, 8);
  function matchIds(store2) {
    const out = [];
    for (const e of store2.entries.values()) {
      if (e.kind !== MATCH_KIND) continue;
      try {
        parseMatchBody(e.body);
        out.push(e.id);
      } catch {
      }
    }
    return out.sort();
  }
  function nextAction(view, me2) {
    const i = me2 === view.host ? 0 : me2 === view.guest ? 1 : null;
    const isGuestCandidate = i === null && view.guest === null;
    if (i === null && !isGuestCandidate) return { kind: "spectate" };
    const slot = i ?? 1;
    if (view.openRound >= view.rounds) {
      if (i === null) return { kind: "spectate" };
      return view.seals[slot] ? { kind: "done" } : { kind: "seal" };
    }
    const r = view.openRound;
    const mine = view.scores[r][slot];
    return mine === null ? { kind: "play", round: r } : { kind: "wait", round: r };
  }
  function summarize2(e) {
    const base = { id: e.id, author: e.author, seq: e.seq, kind: e.kind };
    if (e.kind !== RUN_KIND) return base;
    try {
      const b = parseRunBody(e.body);
      return { ...base, round: b.round, score: b.score };
    } catch {
      return base;
    }
  }
  function describeEvidence(ev) {
    switch (ev.type) {
      case "equivocation":
        return { type: ev.type, text: `CHEATER: ${short(ev.author)} signed two different entries at seq ${ev.seq} (${short(ev.ids[0])}, ${short(ev.ids[1])}).` };
      case "broken-link":
        return { type: ev.type, text: `Broken link at ${short(ev.id)}: an earlier entry of this author is missing or was changed.` };
      case "bad-signature":
        return { type: ev.type, text: `Bad signature on ${short(ev.id)}. The entry is ignored.` };
      case "bad-id":
        return { type: ev.type, text: `Entry ${short(ev.id)} does not match its own id. It was edited. The entry is ignored.` };
      case "contradicts-checkpoint":
        return { type: ev.type, text: `${short(ev.author)} rewrote history: the log no longer matches checkpoint ${short(ev.checkpoint)}.` };
    }
  }
  function resultModel(store2, matchId2, me2) {
    const view = deriveMatch(store2, matchId2);
    const slot = me2 === view.host ? 0 : 1;
    const other = 1 - slot;
    const rows = view.scores.map((s, round) => ({
      round,
      mine: s[slot],
      theirs: s[other],
      flags: view.runs.filter((r) => r.round === round && r.flag !== "ok").map((r) => ({ who: r.author === me2 ? "me" : "them", flag: r.flag, ...r.reason ? { reason: r.reason } : {} }))
    }));
    const winner = view.winner === null ? null : view.winner === "tie" ? "tie" : view.winner === me2 ? "me" : "them";
    const cheaters = view.evidence.flatMap(
      (ev) => ev.type === "equivocation" ? [{ author: ev.author, seq: ev.seq, entries: ev.ids.map((id) => store2.entries.get(id)).filter((e) => !!e).map(summarize2) }] : []
    );
    return {
      matchId: matchId2,
      rounds: view.rounds,
      rows,
      totals: { mine: view.totals[slot], theirs: view.totals[other] },
      winner,
      sealed: { mine: view.seals[slot] !== null, theirs: view.seals[other] !== null },
      next: nextAction(view, me2),
      evidence: view.evidence.map(describeEvidence),
      cheaters
    };
  }
  function opponentHead(store2, view, me2) {
    const opp = me2 === view.host ? view.guest : view.host;
    const head = opp ? headOf(store2, opp) : void 0;
    return head && opp ? { [opp]: head.id } : void 0;
  }
  function describeArrival(before, after, matchId2, me2) {
    let b = null;
    try {
      b = deriveMatch(before, matchId2);
    } catch {
    }
    let a;
    try {
      a = deriveMatch(after, matchId2);
    } catch {
      return "Nothing new for this match.";
    }
    const parts = [];
    const slot = me2 === a.host ? 0 : 1;
    const other = 1 - slot;
    if (!b) parts.push("Match joined.");
    for (let r = 0; r < a.scores.length; r++) {
      const now = a.scores[r][other];
      if (now !== null && now !== void 0 && b?.scores[r]?.[other] == null) parts.push(`Opponent's round ${r + 1} run arrived: ${now} points.`);
    }
    if (b && a.seals[other] && !b.seals[other]) parts.push("Opponent sealed the match.");
    if (!parts.length) return "Nothing new for this match. You may already have this token.";
    const n = nextAction(a, me2);
    parts.push(
      n.kind === "play" ? `Your move: play round ${n.round + 1}.` : n.kind === "wait" ? `Round ${n.round + 1}: waiting for your opponent.` : n.kind === "seal" ? "Seal the match." : ""
    );
    return parts.filter(Boolean).join(" ");
  }

  // src/app/main.ts
  var SECRET_KEY = "ghost-waves/secret";
  var STORE_KEY = "ghost-waves/store";
  var SCALE = 4;
  var TICK_MS = 1e3 / 60;
  var toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  var fromHex = (s) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
  function loadIdentity() {
    let hex = localStorage.getItem(SECRET_KEY);
    if (!hex || !/^[0-9a-f]{64}$/.test(hex)) {
      hex = toHex(crypto.getRandomValues(new Uint8Array(32)));
      localStorage.setItem(SECRET_KEY, hex);
    }
    return createIdentity(fromHex(hex));
  }
  function loadStore() {
    const t = localStorage.getItem(STORE_KEY);
    if (!t) return emptyStore();
    try {
      return importToken(emptyStore(), t).store;
    } catch {
      return emptyStore();
    }
  }
  var me = loadIdentity();
  var store = loadStore();
  var screen = "home";
  var matchId = null;
  var notice = "";
  var play = null;
  var hlc = () => ({ wall: Date.now(), counter: 0 });
  function setStore(next) {
    store = next;
    localStorage.setItem(STORE_KEY, encodeToken(fullMessage(store)));
  }
  function h2(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    for (const k of kids) el.append(k);
    return el;
  }
  var button = (label, id, on, cls = "") => {
    const b = h2("button", { type: "button", "data-testid": id, ...cls ? { class: cls } : {} }, label);
    b.addEventListener("click", on);
    return b;
  };
  function go(s, msg = "") {
    screen = s;
    notice = msg;
    render();
  }
  function newMatch(rounds) {
    const out = appendMatch(store, me, rounds, hlc());
    setStore(out.store);
    matchId = out.entry.id;
    go("send", "Match created. Send this invite token to your opponent.");
  }
  function doImport(text) {
    try {
      const before = store;
      const r = importToken(store, text);
      setStore(r.store);
      const ids = matchIds(store);
      if (!matchId || !ids.includes(matchId)) matchId = ids.find((id) => !matchIds(before).includes(id)) ?? ids[0] ?? null;
      const bad = r.rejected.length ? ` ${r.rejected.length} entries were refused.` : "";
      const what = matchId && r.added.length ? describeArrival(before, store, matchId, me.id) : "Nothing new in that token.";
      go(matchId ? "result" : "home", `${what}${bad}`);
    } catch (e) {
      go(screen, e instanceof ExchangeError ? `Could not import: ${e.message}` : "Could not import that text.");
    }
  }
  function seal() {
    if (!matchId) return;
    try {
      setStore(sealMatch(store, me, matchId, hlc()).store);
      go("send", "Sealed. Send your token so your opponent sees your checkpoint.");
    } catch (e) {
      go("result", e.message);
    }
  }
  function startPlay(round) {
    if (!matchId) return;
    const view = deriveMatch(store, matchId);
    const seed = view.seeds[round];
    if (seed == null) return go("result", "That round is not open yet.");
    play = { round, seed, ghost: pickGhost(store, view, me.id, round), rec: new InputRecorder(), state: initialState(seed), raf: 0, last: 0, acc: 0 };
    go("play");
  }
  function finishRun() {
    const p = play;
    if (!p || !matchId || p.rec.ticks === 0) return;
    cancelAnimationFrame(p.raf);
    play = null;
    const view = deriveMatch(store, matchId);
    const body = runBodyFor(matchId, p.round, p.seed, p.rec.runs());
    setStore(appendRun(store, me, body, hlc(), opponentHead(store, view, me.id)).store);
    go("send", `Run saved: ${body.score} points. Send this token to your opponent.`);
  }
  function loop(ctx, p, now) {
    const draw = ctx;
    if (play !== p) return;
    p.acc += Math.min(now - (p.last || now), TICK_MS * 5);
    p.last = now;
    while (p.acc >= TICK_MS && p.state.phase === PLAYING) {
      p.acc -= TICK_MS;
      p.state = step(p.state, p.rec.sample());
    }
    drawFrame(draw, p.state);
    if (p.ghost) drawGhost(draw, ghostAt(p.ghost.frames, p.state.tick));
    const status = document.querySelector("[data-testid=play-status]");
    if (status) status.textContent = `Round ${p.round + 1} \xB7 tick ${p.state.tick} \xB7 score ${p.state.score}${p.ghost ? ` \xB7 ghost from round ${p.ghost.round + 1}` : ""}`;
    if (p.state.phase !== PLAYING) return finishRun();
    p.raf = requestAnimationFrame((t) => loop(ctx, p, t));
  }
  window.addEventListener("keydown", (e) => {
    if (!play || !keyBit(e.code)) return;
    e.preventDefault();
    play.rec.keyDown(e.code);
  });
  window.addEventListener("keyup", (e) => {
    if (play && keyBit(e.code)) play.rec.keyUp(e.code);
  });
  window.addEventListener("blur", () => play?.rec.releaseAll());
  function importBox() {
    const ta = h2("textarea", { "data-testid": "import-text", rows: "3", placeholder: "Paste a token here", spellcheck: "false" });
    return h2("div", { class: "box" }, h2("h3", {}, "Paste a token"), ta, button("Import", "import", () => doImport(ta.value)));
  }
  function homeScreen() {
    const rounds = h2("select", { "data-testid": "rounds" });
    for (const n of [1, 2, 3, 5]) rounds.append(h2("option", { value: String(n), ...n === 3 ? { selected: "" } : {} }, `${n} round${n > 1 ? "s" : ""}`));
    const list = h2("div", { class: "box" }, h2("h3", {}, "Your matches"));
    const ids = matchIds(store);
    if (!ids.length) list.append(h2("p", { class: "dim" }, "None yet."));
    for (const id of ids) list.append(button(`Match ${short(id)}`, `open-${short(id)}`, () => {
      matchId = id;
      go("result");
    }, "link"));
    return h2("div", {}, h2("div", { class: "box" }, h2("h3", {}, "New match"), rounds, button("Create match", "new-match", () => newMatch(Number(rounds.value)))), importBox(), list);
  }
  function table(m) {
    const t = h2("table", { "data-testid": "scores" }, h2("tr", {}, h2("th", {}, "Round"), h2("th", {}, "You"), h2("th", {}, "Them"), h2("th", {}, "Flags")));
    for (const r of m.rows) {
      const flags = r.flags.map((f) => `${f.who}: ${f.flag}${f.reason ? ` (${f.reason})` : ""}`).join("; ");
      t.append(h2("tr", {}, h2("td", {}, String(r.round + 1)), h2("td", {}, r.mine === null ? "\u2013" : String(r.mine)), h2("td", {}, r.theirs === null ? "\u2013" : String(r.theirs)), h2("td", {}, flags)));
    }
    t.append(h2("tr", { class: "total" }, h2("td", {}, "Total"), h2("td", {}, String(m.totals.mine)), h2("td", {}, String(m.totals.theirs)), h2("td", {})));
    return t;
  }
  function cheaterPanel(m) {
    const box = h2("section", { class: "cheater", "data-testid": "cheater" }, h2("h2", {}, "CHEATER"));
    for (const c of m.cheaters) {
      box.append(h2("p", {}, `${short(c.author)} signed two different entries at seq ${c.seq}. Both are valid signatures. An honest author never does this.`));
      for (const e of c.entries) {
        const detail = e.round !== void 0 ? ` \xB7 round ${e.round + 1} \xB7 score ${e.score}` : "";
        box.append(h2("pre", { "data-testid": "cheater-entry" }, `${e.kind}${detail}
id ${e.id}
author ${e.author}
seq ${e.seq}`));
      }
    }
    return box;
  }
  function resultScreen() {
    const root = h2("div", {});
    if (!matchId) return h2("p", {}, "No match yet.");
    let m;
    try {
      m = resultModel(store, matchId, me.id);
    } catch (e) {
      return h2("p", {}, e instanceof MatchError ? "That match is not in your store." : "Could not read the match.");
    }
    if (m.cheaters.length) root.append(cheaterPanel(m));
    const n = m.next;
    const status = n.kind === "play" ? `Round ${n.round + 1}: your move.` : n.kind === "wait" ? `Round ${n.round + 1}: waiting for your opponent's run.` : n.kind === "seal" ? "Match finished. Seal it with a counter-signed checkpoint." : n.kind === "done" ? "Match finished and sealed by you." : "You are watching this match.";
    root.append(h2("div", { class: "box" }, h2("h3", {}, `Match ${short(m.matchId)}`), h2("p", { "data-testid": "status" }, status), table(m)));
    if (m.winner) {
      const w = m.winner === "me" ? "You win" : m.winner === "them" ? "They win" : "Tie";
      root.append(h2("p", { class: "winner", "data-testid": "winner" }, `${w}. Seals: you ${m.sealed.mine ? "yes" : "no"}, them ${m.sealed.theirs ? "yes" : "no"}.`));
    }
    const actions = h2("div", { class: "row" });
    if (n.kind === "play") actions.append(button(`Play round ${n.round + 1}`, "play", () => startPlay(n.round)));
    if (n.kind === "seal") actions.append(button("Seal match", "seal", seal));
    root.append(actions);
    if (m.evidence.length) {
      const ev = h2("div", { class: "box", "data-testid": "evidence" }, h2("h3", {}, "Evidence"));
      for (const e of m.evidence) ev.append(h2("p", { class: "ev" }, e.text));
      root.append(ev);
    }
    return root;
  }
  function sendScreen() {
    const token = exportToken(store, me.id);
    const ta = h2("textarea", { "data-testid": "token", readonly: "", rows: "6", spellcheck: "false" });
    ta.value = token;
    const link = tokenLink(location.href, token);
    const copy = button("Copy", "copy", () => {
      ta.select();
      void navigator.clipboard?.writeText(token).catch(() => void 0);
    });
    const copyLink = button("Copy link", "copy-link", () => void navigator.clipboard?.writeText(link).catch(() => void 0));
    const row = h2("div", { class: "row" }, copy, copyLink);
    if (typeof navigator.share === "function") row.append(button("Share", "share", () => void navigator.share({ title: "Ghost Waves", url: link }).catch(() => void 0)));
    return h2("div", {}, h2("div", { class: "box" }, h2("h3", {}, "Your token"), h2("p", { class: "dim" }, `${token.length} characters. It holds every entry you have signed. Send the token or the link by any channel.`), ta, row), importBox());
  }
  function playScreen() {
    const p = play;
    const canvas = h2("canvas", { width: String(W2 * SCALE), height: String(H * SCALE), "data-testid": "canvas" });
    const ctx = canvas.getContext("2d");
    ctx.scale(SCALE, SCALE);
    ctx.font = "8px monospace";
    const hold = (label, bit) => {
      const b = h2("button", { type: "button", class: "pad", "data-testid": `pad-${label}` }, label);
      const set = (d) => () => p.rec.press(bit, d);
      b.addEventListener("pointerdown", set(true));
      for (const ev of ["pointerup", "pointercancel", "pointerleave"]) b.addEventListener(ev, set(false));
      return b;
    };
    requestAnimationFrame((t) => loop(ctx, p, t));
    return h2(
      "div",
      {},
      h2("p", { "data-testid": "play-status", class: "dim" }, ""),
      canvas,
      h2("div", { class: "row pads" }, hold("\u25C0", LEFT), hold("FIRE", FIRE), hold("\u25B6", RIGHT)),
      button("Finish run", "finish", finishRun)
    );
  }
  function render() {
    const app = document.getElementById("app");
    app.replaceChildren();
    const nav = h2("nav", {}, button("Home", "nav-home", () => go("home")));
    if (matchId && screen !== "play") nav.append(button("Match", "nav-result", () => go("result")), button("Send / receive", "nav-send", () => go("send")));
    app.append(nav);
    if (notice) app.append(h2("p", { class: "notice", "data-testid": "notice" }, notice));
    app.append(screen === "home" ? homeScreen() : screen === "result" ? resultScreen() : screen === "send" ? sendScreen() : playScreen());
  }
  var known = matchIds(store);
  if (known.length) {
    matchId = known[0];
    screen = "result";
  }
  render();
  var linked = tokenFromHash(location.hash);
  if (linked) {
    history.replaceState(null, "", location.pathname + location.search);
    doImport(linked);
  }
  registerServiceWorker();
})();
/*! Bundled license information:

@noble/ed25519/index.js:
  (*! noble-ed25519 - MIT License (c) 2019 Paul Miller (paulmillr.com) *)

@noble/hashes/esm/utils.js:
  (*! noble-hashes - MIT License (c) 2022 Paul Miller (paulmillr.com) *)
*/
