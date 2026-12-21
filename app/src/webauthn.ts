// WebAuthn byte handling shared by the server, the scripts and the tests.
//
// The contract verifies a raw P-256 signature over authData || sha256(clientDataJSON).
// Browsers hand back an ASN.1 DER signature and an SPKI public key, so this module
// converts both into the fixed-size forms the contract takes, and provides a
// software authenticator whose bytes have the same shape as a U2F key over NFC.
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign as nodeSign,
  type KeyObject,
} from "node:crypto";

/** Order of the P-256 group. */
export const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_HALF_N = P256_N >> 1n;

/** Flag bits in authenticatorData[32]. */
export const FLAG_UP = 0x01;
export const FLAG_UV = 0x04;

export function sha256(data: Uint8Array | string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(data).digest());
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

export function fromHex(hex: string): Uint8Array {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) {
    throw new Error("invalid hex");
  }
  return new Uint8Array(Buffer.from(hex, "hex"));
}

// ------------------------------------------------------------------ base64url

export function base64urlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

/** Strict unpadded base64url decoding: rejects padding, `+`, `/` and bad lengths. */
export function base64urlDecode(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) {
    throw new Error("invalid base64url");
  }
  const bytes = new Uint8Array(Buffer.from(text, "base64url"));
  if (base64urlEncode(bytes) !== text) {
    throw new Error("non-canonical base64url");
  }
  return bytes;
}

// ------------------------------------------------------------ DER signatures

function bytesToBigInt(bytes: Uint8Array): bigint {
  return bytes.length === 0 ? 0n : BigInt(`0x${toHex(bytes)}`);
}

function bigIntTo32(value: bigint): Uint8Array {
  return fromHex(value.toString(16).padStart(64, "0"));
}

function readDerInteger(der: Uint8Array, offset: number): { value: bigint; next: number } {
  if (der[offset] !== 0x02) {
    throw new Error("DER: expected INTEGER");
  }
  const length = der[offset + 1];
  if (length === undefined || length === 0 || length > 33) {
    throw new Error("DER: bad INTEGER length");
  }
  const start = offset + 2;
  const end = start + length;
  if (end > der.length) {
    throw new Error("DER: INTEGER overruns input");
  }
  // Read as an unsigned magnitude. Strict DER minimality is not enforced: the
  // value is range-checked by the caller and verified on-chain, and some
  // authenticators emit sloppy encodings.
  return { value: bytesToBigInt(der.subarray(start, end)), next: end };
}

/**
 * Converts an ASN.1 DER ECDSA signature (what WebAuthn returns) into the 64-byte
 * r || s form the contract takes, with s normalized to the low half of the group
 * order. The Soroban host rejects high-S signatures, so this is mandatory.
 */
export function derToCompactLowS(der: Uint8Array): Uint8Array {
  if (der[0] !== 0x30) {
    throw new Error("DER: expected SEQUENCE");
  }
  const seqLength = der[1];
  if (seqLength === undefined || seqLength > 0x7f || seqLength + 2 !== der.length) {
    throw new Error("DER: bad SEQUENCE length");
  }
  const r = readDerInteger(der, 2);
  const s = readDerInteger(der, r.next);
  if (s.next !== der.length) {
    throw new Error("DER: trailing bytes");
  }
  if (r.value <= 0n || r.value >= P256_N || s.value <= 0n || s.value >= P256_N) {
    throw new Error("DER: scalar out of range");
  }
  const lowS = s.value > P256_HALF_N ? P256_N - s.value : s.value;
  return concatBytes(bigIntTo32(r.value), bigIntTo32(lowS));
}

export function isLowS(compact: Uint8Array): boolean {
  return compact.length === 64 && bytesToBigInt(compact.subarray(32)) <= P256_HALF_N;
}

// ---------------------------------------------------------------- public keys

/** DER header of a P-256 SubjectPublicKeyInfo carrying an uncompressed point. */
const P256_SPKI_HEADER = fromHex("3059301306072a8648ce3d020106082a8648ce3d030107034200");

/**
 * Extracts the 65-byte SEC1 uncompressed point (0x04 || x || y) from the SPKI
 * that `AuthenticatorAttestationResponse.getPublicKey()` returns for alg -7.
 */
export function spkiToUncompressed(spki: Uint8Array): Uint8Array {
  if (spki.length !== P256_SPKI_HEADER.length + 65) {
    throw new Error("SPKI: not a P-256 uncompressed key");
  }
  const header = spki.subarray(0, P256_SPKI_HEADER.length);
  if (!header.every((b, i) => b === P256_SPKI_HEADER[i])) {
    throw new Error("SPKI: not a P-256 key");
  }
  const point = spki.slice(spki.length - 65);
  if (point[0] !== 0x04) {
    throw new Error("SPKI: point is not uncompressed");
  }
  return point;
}

// ----------------------------------------------------- authenticator payloads

/** authenticatorData without attested credential data or extensions: 37 bytes. */
export function buildAuthData(rpId: string, counter: number, flags = FLAG_UP): Uint8Array {
  if (!Number.isInteger(counter) || counter < 0 || counter > 0xffffffff) {
    throw new Error("counter must be a u32");
  }
  const tail = new Uint8Array(5);
  tail[0] = flags;
  new DataView(tail.buffer).setUint32(1, counter, false);
  return concatBytes(sha256(rpId), tail);
}

/** clientDataJSON with the key order browsers use, which the contract relies on. */
export function buildClientDataJSON(challenge: Uint8Array, origin: string): Uint8Array {
  const json = JSON.stringify({
    type: "webauthn.get",
    challenge: base64urlEncode(challenge),
    origin,
    crossOrigin: false,
  });
  return new TextEncoder().encode(json);
}

/** The message an authenticator signs: authData || sha256(clientDataJSON). */
export function signedMessage(authData: Uint8Array, clientDataJSON: Uint8Array): Uint8Array {
  return concatBytes(authData, sha256(clientDataJSON));
}

export interface Assertion {
  credentialId: Uint8Array;
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** ASN.1 DER, exactly as a browser returns it. */
  signatureDer: Uint8Array;
}

/**
 * A P-256 authenticator in software. Each assertion bumps a signature counter,
 * like the U2F applet on a FIDO2 NFC card.
 */
export class SoftwareAuthenticator {
  readonly credentialId: Uint8Array;
  readonly publicKeySpki: Uint8Array;
  private readonly privateKey: KeyObject;
  private counter: number;

  constructor(counter = 0) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    this.privateKey = privateKey;
    this.publicKeySpki = new Uint8Array(publicKey.export({ format: "der", type: "spki" }));
    this.credentialId = new Uint8Array(randomBytes(32));
    this.counter = counter;
  }

  get publicKey(): Uint8Array {
    return spkiToUncompressed(this.publicKeySpki);
  }

  get signCount(): number {
    return this.counter;
  }

  getAssertion(opts: { rpId: string; origin: string; challenge: Uint8Array }): Assertion {
    this.counter += 1;
    const authenticatorData = buildAuthData(opts.rpId, this.counter);
    const clientDataJSON = buildClientDataJSON(opts.challenge, opts.origin);
    const signatureDer = new Uint8Array(
      nodeSign("sha256", signedMessage(authenticatorData, clientDataJSON), this.privateKey),
    );
    return {
      credentialId: this.credentialId,
      authenticatorData,
      clientDataJSON,
      signatureDer,
    };
  }
}
