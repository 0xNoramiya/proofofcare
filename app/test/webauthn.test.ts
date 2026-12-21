import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  P256_N,
  SoftwareAuthenticator,
  base64urlDecode,
  base64urlEncode,
  buildAuthData,
  buildClientDataJSON,
  concatBytes,
  derToCompactLowS,
  fromHex,
  isLowS,
  sha256,
  signedMessage,
  spkiToUncompressed,
  toHex,
} from "../src/webauthn.ts";

const HALF_N = P256_N >> 1n;

function scalar(bytes: Uint8Array): bigint {
  return BigInt(`0x${toHex(bytes)}`);
}

/** Verifies a compact r || s signature with node:crypto (IEEE P1363 encoding). */
function verifyCompact(spki: Uint8Array, message: Uint8Array, compact: Uint8Array): boolean {
  const key = createPublicKey({ key: Buffer.from(spki), format: "der", type: "spki" });
  return verify("sha256", message, { key, dsaEncoding: "ieee-p1363" }, compact);
}

/** Minimal DER encoder for test fixtures. */
function derInteger(value: bigint): Uint8Array {
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  let body = fromHex(hex);
  if (body[0]! & 0x80) body = concatBytes(new Uint8Array([0]), body);
  return concatBytes(new Uint8Array([0x02, body.length]), body);
}

/** Reads s out of a DER signature without the code under test. */
function derS(der: Uint8Array): bigint {
  const rLength = der[3]!;
  const sLength = der[4 + rLength + 1]!;
  const start = 4 + rLength + 2;
  return scalar(der.subarray(start, start + sLength));
}

function derSignature(r: bigint, s: bigint): Uint8Array {
  const body = concatBytes(derInteger(r), derInteger(s));
  return concatBytes(new Uint8Array([0x30, body.length]), body);
}

describe("base64url", () => {
  // Same vectors as the contract's encoder, generated with Python.
  const vectors: Array<[string, string]> = [
    ["00".repeat(32), "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
    ["ff".repeat(32), "__________________________________________8"],
    [
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0",
    ],
  ];

  it.each(vectors)("encodes %s", (hex, b64) => {
    expect(base64urlEncode(fromHex(hex))).toBe(b64);
    expect(toHex(base64urlDecode(b64))).toBe(hex);
  });

  it("round-trips every length up to 70", () => {
    for (let n = 0; n <= 70; n++) {
      const bytes = new Uint8Array(n).map((_, i) => (i * 37 + n) & 0xff);
      const text = base64urlEncode(bytes);
      expect(text).not.toMatch(/[=+/]/);
      expect(base64urlDecode(text)).toEqual(bytes);
    }
  });

  it("rejects padding, standard alphabet and impossible lengths", () => {
    expect(() => base64urlDecode("AA==")).toThrow();
    expect(() => base64urlDecode("ab+/")).toThrow();
    expect(() => base64urlDecode("A")).toThrow();
    expect(() => base64urlDecode("AB")).toThrow(); // non-canonical trailing bits
  });
});

describe("derToCompactLowS", () => {
  it("keeps a low-S signature as r || s", () => {
    const r = 0x1234n;
    const s = 0x5678n;
    const out = derToCompactLowS(derSignature(r, s));
    expect(out).toHaveLength(64);
    expect(scalar(out.subarray(0, 32))).toBe(r);
    expect(scalar(out.subarray(32))).toBe(s);
  });

  it("maps a high S to n - s", () => {
    const r = P256_N - 5n; // 33-byte DER integer with a leading zero
    const s = P256_N - 7n;
    const out = derToCompactLowS(derSignature(r, s));
    expect(scalar(out.subarray(0, 32))).toBe(r);
    expect(scalar(out.subarray(32))).toBe(7n);
    expect(isLowS(out)).toBe(true);
  });

  it("treats s = n/2 as low and n/2 + 1 as high", () => {
    expect(scalar(derToCompactLowS(derSignature(1n, HALF_N)).subarray(32))).toBe(HALF_N);
    expect(scalar(derToCompactLowS(derSignature(1n, HALF_N + 1n)).subarray(32))).toBe(
      P256_N - HALF_N - 1n,
    );
  });

  it("produces signatures node:crypto still verifies, always low-S", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spki = new Uint8Array(publicKey.export({ format: "der", type: "spki" }));
    let highInputs = 0;
    for (let i = 0; i < 200; i++) {
      const message = sha256(`message ${i}`);
      const der = new Uint8Array(sign("sha256", message, privateKey));
      if (derS(der) > HALF_N) highInputs++;
      const compact = derToCompactLowS(der);
      expect(isLowS(compact)).toBe(true);
      expect(verifyCompact(spki, message, compact)).toBe(true);
    }
    // About half of random signatures are high-S; both paths must be covered.
    expect(highInputs).toBeGreaterThan(0);
    expect(highInputs).toBeLessThan(200);
  });

  it("rejects malformed input", () => {
    const good = derSignature(1n, 2n);
    expect(() => derToCompactLowS(new Uint8Array([0x31, ...good.subarray(1)]))).toThrow();
    expect(() => derToCompactLowS(concatBytes(good, new Uint8Array([0])))).toThrow();
    expect(() => derToCompactLowS(good.subarray(0, good.length - 1))).toThrow();
    expect(() => derToCompactLowS(derSignature(0n, 1n))).toThrow();
    expect(() => derToCompactLowS(derSignature(1n, P256_N))).toThrow();
    expect(() => derToCompactLowS(new Uint8Array())).toThrow();
  });
});

describe("spkiToUncompressed", () => {
  it("returns 0x04 || x || y matching the JWK coordinates", () => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spki = new Uint8Array(publicKey.export({ format: "der", type: "spki" }));
    const point = spkiToUncompressed(spki);
    const jwk = publicKey.export({ format: "jwk" });
    expect(point).toHaveLength(65);
    expect(point[0]).toBe(0x04);
    expect(base64urlEncode(point.subarray(1, 33))).toBe(jwk.x);
    expect(base64urlEncode(point.subarray(33))).toBe(jwk.y);
  });

  it("rejects other curves and key types", () => {
    const ed = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" });
    expect(() => spkiToUncompressed(new Uint8Array(ed))).toThrow();
    const k1 = generateKeyPairSync("ec", { namedCurve: "secp256k1" }).publicKey.export({
      format: "der",
      type: "spki",
    });
    expect(() => spkiToUncompressed(new Uint8Array(k1))).toThrow();
  });
});

describe("authenticator payloads", () => {
  it("builds 37-byte authData: rpIdHash || flags || counter (big-endian)", () => {
    const authData = buildAuthData("localhost", 0x01020304);
    expect(authData).toHaveLength(37);
    expect(toHex(authData.subarray(0, 32))).toBe(
      "49960de5880e8c687434170f6476605b8fe4aeb9a28632c7995cf3ba831d9763",
    );
    expect(authData[32]).toBe(0x01);
    expect([...authData.subarray(33)]).toEqual([1, 2, 3, 4]);
  });

  it("builds clientDataJSON in the browser's key order", () => {
    const json = new TextDecoder().decode(buildClientDataJSON(new Uint8Array(32), "http://localhost:8787"));
    expect(json).toBe(
      '{"type":"webauthn.get","challenge":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","origin":"http://localhost:8787","crossOrigin":false}',
    );
  });

  it("software authenticator signs what WebAuthn signs and bumps its counter", () => {
    const card = new SoftwareAuthenticator();
    const challenge = sha256("visit");
    const a1 = card.getAssertion({ rpId: "localhost", origin: "http://localhost:8787", challenge });
    const a2 = card.getAssertion({ rpId: "localhost", origin: "http://localhost:8787", challenge });

    expect(a1.authenticatorData[32]).toBe(0x01);
    expect(new DataView(a1.authenticatorData.buffer).getUint32(33)).toBe(1);
    expect(new DataView(a2.authenticatorData.buffer).getUint32(33)).toBe(2);
    expect(card.signCount).toBe(2);
    expect(card.publicKey[0]).toBe(0x04);

    const message = signedMessage(a1.authenticatorData, a1.clientDataJSON);
    const compact = derToCompactLowS(a1.signatureDer);
    expect(verifyCompact(card.publicKeySpki, message, compact)).toBe(true);
    const cd = JSON.parse(new TextDecoder().decode(a1.clientDataJSON));
    expect(base64urlDecode(cd.challenge)).toEqual(challenge);
  });
});
