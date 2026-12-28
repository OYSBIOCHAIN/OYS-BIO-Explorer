// The testnet faucet's proof of work (28 December 2026): scrypt, which needs memory (8 MB a try), so a fast machine gains
// little over a phone. A Web Worker without imports; faucet.oys.bio serves the same file (website/devsite/assets).
// The work: scrypt("oysbio-faucet:<chainId>:<address lowercase>:<ts>:<nonce>", "oysbio-faucet-v2", N, r, p, 32 bytes) must
// start with `bits` zero bits. No third party, no tracking.
(() => {
  const K = new Uint32Array(64);
  const H0 = new Uint32Array(8);
  {
    let n = 0;
    const frac = (x) => ((x - Math.floor(x)) * 4294967296) >>> 0;
    for (let c = 2; n < 64; c++) {
      let prime = true;
      for (let d = 2; d * d <= c; d++) if (c % d === 0) { prime = false; break; }
      if (!prime) continue;
      if (n < 8) H0[n] = frac(Math.sqrt(c));
      K[n++] = frac(Math.cbrt(c));
    }
  }
  const S = new Uint32Array(64);
  const ror = (x, n) => (x >>> n) | (x << (32 - n));
  function sha256(m) {
    const len = m.length;
    const b = new Uint8Array(((len + 72) >> 6) << 6);
    b.set(m);
    b[len] = 0x80;
    const v = new DataView(b.buffer);
    v.setUint32(b.length - 8, Math.floor(len / 536870912));
    v.setUint32(b.length - 4, (len << 3) >>> 0);
    const h = H0.slice();
    for (let o = 0; o < b.length; o += 64) {
      for (let i = 0; i < 16; i++) S[i] = v.getUint32(o + i * 4);
      for (let i = 16; i < 64; i++) {
        const x = S[i - 15], y = S[i - 2];
        S[i] = (S[i - 16] + (ror(x, 7) ^ ror(x, 18) ^ (x >>> 3)) + S[i - 7] + (ror(y, 17) ^ ror(y, 19) ^ (y >>> 10))) | 0;
      }
      let [a, c, d, e, f, g, j, k] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (k + (ror(f, 6) ^ ror(f, 11) ^ ror(f, 25)) + ((f & g) ^ (~f & j)) + K[i] + S[i]) | 0;
        const t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & c) ^ (a & d) ^ (c & d))) | 0;
        k = j; j = g; g = f; f = (e + t1) | 0; e = d; d = c; c = a; a = (t1 + t2) | 0;
      }
      h[0] += a; h[1] += c; h[2] += d; h[3] += e; h[4] += f; h[5] += g; h[6] += j; h[7] += k;
    }
    const out = new Uint8Array(32);
    const w = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) w.setUint32(i * 4, h[i]);
    return out;
  }
  const join = (x, y) => { const o = new Uint8Array(x.length + y.length); o.set(x); o.set(y, x.length); return o; };
  // PBKDF2-HMAC-SHA256 with one round, as scrypt uses it
  function pbkdf2(pass, salt, size) {
    const key = new Uint8Array(64);
    key.set(pass.length > 64 ? sha256(pass) : pass);
    const inner = join(key.map((x) => x ^ 0x36), salt);
    const outer = key.map((x) => x ^ 0x5c);
    const out = new Uint8Array(size);
    for (let i = 1, o = 0; o < size; i++, o += 32) {
      const t = sha256(join(outer, sha256(join(inner, new Uint8Array([i >>> 24, i >>> 16, i >>> 8, i])))));
      out.set(o + 32 > size ? t.subarray(0, size - o) : t, o);
    }
    return out;
  }
  const rl = (x, n) => (x << n) | (x >>> (32 - n));
  // out[o..] = salsa20/8(prev[p..] ^ in[i..])
  function xorSalsa(prev, p, inp, i, out, o) {
    const y = xorSalsa.y;
    for (let n = 0; n < 16; n++) y[n] = prev[p + n] ^ inp[i + n];
    let a = y[0], b = y[1], c = y[2], d = y[3], e = y[4], f = y[5], g = y[6], h = y[7];
    let q = y[8], r = y[9], s = y[10], t = y[11], u = y[12], v = y[13], w = y[14], x = y[15];
    for (let n = 0; n < 4; n++) {
      e ^= rl((a + u) | 0, 7); q ^= rl((e + a) | 0, 9); u ^= rl((q + e) | 0, 13); a ^= rl((u + q) | 0, 18);
      r ^= rl((f + b) | 0, 7); v ^= rl((r + f) | 0, 9); b ^= rl((v + r) | 0, 13); f ^= rl((b + v) | 0, 18);
      w ^= rl((s + g) | 0, 7); c ^= rl((w + s) | 0, 9); g ^= rl((c + w) | 0, 13); s ^= rl((g + c) | 0, 18);
      d ^= rl((x + t) | 0, 7); h ^= rl((d + x) | 0, 9); t ^= rl((h + d) | 0, 13); x ^= rl((t + h) | 0, 18);
      b ^= rl((a + d) | 0, 7); c ^= rl((b + a) | 0, 9); d ^= rl((c + b) | 0, 13); a ^= rl((d + c) | 0, 18);
      g ^= rl((f + e) | 0, 7); h ^= rl((g + f) | 0, 9); e ^= rl((h + g) | 0, 13); f ^= rl((e + h) | 0, 18);
      t ^= rl((s + r) | 0, 7); q ^= rl((t + s) | 0, 9); r ^= rl((q + t) | 0, 13); s ^= rl((r + q) | 0, 18);
      u ^= rl((x + w) | 0, 7); v ^= rl((u + x) | 0, 9); w ^= rl((v + u) | 0, 13); x ^= rl((w + v) | 0, 18);
    }
    out[o] = a + y[0]; out[o + 1] = b + y[1]; out[o + 2] = c + y[2]; out[o + 3] = d + y[3];
    out[o + 4] = e + y[4]; out[o + 5] = f + y[5]; out[o + 6] = g + y[6]; out[o + 7] = h + y[7];
    out[o + 8] = q + y[8]; out[o + 9] = r + y[9]; out[o + 10] = s + y[10]; out[o + 11] = t + y[11];
    out[o + 12] = u + y[12]; out[o + 13] = v + y[13]; out[o + 14] = w + y[14]; out[o + 15] = x + y[15];
  }
  xorSalsa.y = new Int32Array(16);
  function blockMix(inp, ip, out, op, r) {
    let head = op, tail = op + 16 * r;
    xorSalsa(inp, ip + (2 * r - 1) * 16, inp, ip, out, head);
    xorSalsa(out, head, inp, ip + 16, out, tail);
    for (let i = 1; i < r; i++) {
      xorSalsa(out, tail, inp, ip + 32 * i, out, head + 16);
      head += 16;
      xorSalsa(out, head, inp, ip + 32 * i + 16, out, tail + 16);
      tail += 16;
    }
  }
  let V = null;
  function scrypt(pass, salt, N, r, p) {
    const words = 32 * r;
    if (!V || V.length !== words * N) V = new Int32Array(words * N);
    const B = pbkdf2(pass, salt, 128 * r * p);
    const dv = new DataView(B.buffer);
    const tmp = new Int32Array(words);
    const cur = new Int32Array(words);
    for (let q = 0; q < p; q++) {
      const base = q * words * 4;
      for (let i = 0; i < words; i++) V[i] = dv.getInt32(base + i * 4, true);
      for (let i = 1; i < N; i++) blockMix(V, (i - 1) * words, V, i * words, r);
      blockMix(V, (N - 1) * words, cur, 0, r);
      for (let i = 0; i < N; i++) {
        const j = (cur[words - 16] & (N - 1)) * words;
        for (let k = 0; k < words; k++) tmp[k] = cur[k] ^ V[j + k];
        blockMix(tmp, 0, cur, 0, r);
      }
      for (let i = 0; i < words; i++) dv.setInt32(base + i * 4, cur[i], true);
    }
    return pbkdf2(pass, B, 32);
  }
  const zeroBits = (b) => { let n = 0; for (const x of b) { if (x === 0) { n += 8; continue; } return n + Math.clz32(x) - 24; } return n; };
  const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  self.oysFaucetPow = { scrypt, zeroBits, ascii };
  self.onmessage = ({ data }) => {
    const { head, salt, N, r, p, bits, start, step } = data;
    const s = ascii(salt);
    for (let n = start; ; n += step) {
      if (zeroBits(scrypt(ascii(head + n), s, N, r, p)) >= bits) { self.postMessage({ nonce: String(n) }); return; }
      self.postMessage({ tries: 1 });
    }
  };
})();
