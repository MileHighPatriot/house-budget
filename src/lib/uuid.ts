// Record ids are UUIDs, so the same id works on every device and in the
// database. Two kinds:
//  - random, for new records;
//  - derived from a name, for records two devices must agree on without
//    talking (the note for one due date of one bill, the two built-in categories).
// Neither kind ever contains a run of 8 or more digits, so an id can never
// look like part of an account or card number.

const HEX = Array.from({ length: 16 }, (_, n) => n.toString(16)).join('');
const LONG_DIGITS = /\d{8}/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

function format(bytes: Uint8Array, version: number): string {
  const b = bytes.slice(0, 16);
  b[6] = (b[6] & 0x0f) | (version << 4);
  b[8] = (b[8] & 0x3f) | 0x80;
  let hex = '';
  for (const x of b) hex += HEX[x >> 4] + HEX[x & 15];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A new random id. */
export function randomUuid(): string {
  for (;;) {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    const id = format(bytes, 4);
    if (!LONG_DIGITS.test(id)) return id;
  }
}

const rotl = (x: number, n: number): number => (x << n) | (x >>> (32 - n));

/** SHA-1 of a string (as UTF-8). Small and synchronous; used only to derive ids. */
export function sha1(text: string): Uint8Array {
  const input = new TextEncoder().encode(text);
  const bits = input.length * 8;
  const padded = new Uint8Array((((input.length + 8) >> 6) + 1) << 6);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 2 ** 32));
  view.setUint32(padded.length - 4, bits >>> 0);

  const h = [(0x6745 << 16) | 0x2301, 0xefcdab89, 0x98badcfe, (0x1032 << 16) | 0x5476, 0xc3d2e1f0];
  const w = new Array<number>(80);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      const [f, k] =
        i < 20 ? [(b & c) | (~b & d), 0x5a827999]
        : i < 40 ? [b ^ c ^ d, 0x6ed9eba1]
        : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc]
        : [b ^ c ^ d, 0xca62c1d6];
      const t = (rotl(a, 5) + f + e + k + w[i]) | 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = t;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0; h[4] = (h[4] + e) | 0;
  }
  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  h.forEach((x, i) => outView.setUint32(i * 4, x >>> 0));
  return out;
}

const NAMESPACE = 'house-budget/b6f0c1de-7a54-4c1e-9a3f-5d2e8c7b1a90/';

/** The id for a name. The same name always gives the same id, on every device. */
export function namedUuid(name: string): string {
  for (let attempt = 0; ; attempt++) {
    const id = format(sha1(`${NAMESPACE}${name}${attempt ? `#${attempt}` : ''}`), 5);
    if (!LONG_DIGITS.test(id)) return id;
  }
}

/** Ids from before the database: kept if already a UUID, otherwise the id for that old name. */
export const toUuid = (id: string): string => (isUuid(id) ? id : namedUuid(id));
