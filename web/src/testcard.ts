// A test card: a P-256 key this browser makes and keeps, for trying the program
// without a FIDO2 card or key. It signs the bytes a card would sign, so the
// contract checks it in the same way and the payment on testnet is real. It is
// no proof of presence: a click, not a tap, sets the "user present" flag.
import { api, ApiError, type EnrollResult } from "./api.ts";
import { b64urlEncode, signWithCard, type CardAssertion } from "./card.ts";

const STORE = "poc-test-cards";
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" };
const USER_PRESENT = 0x01;

/** Test cards of this browser by credential ID. */
type Cards = Record<string, { privateKey: JsonWebKey; counter: number }>;
let cards: Cards = {};

function load(): Cards {
  try {
    cards = { ...cards, ...(JSON.parse(localStorage.getItem(STORE) ?? "{}") as Cards) };
  } catch {
    // Storage is blocked: the cards last as long as the page.
  }
  return cards;
}

function save(credentialId: string, card: Cards[string]) {
  cards = { ...load(), [credentialId]: card };
  try {
    localStorage.setItem(STORE, JSON.stringify(cards));
  } catch {
    // As above.
  }
}

export function holdsTestCard(credentialId: string): boolean {
  return Object.hasOwn(load(), credentialId);
}

/** Makes a test card and enrolls it on testnet, as the patient's own card or as their caregiver's. */
export async function enrollTestCard(caregiver = false): Promise<EnrollResult> {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
  const credentialId = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const publicKeySpki = b64urlEncode(await crypto.subtle.exportKey("spki", pair.publicKey));
  save(credentialId, { privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey), counter: 0 });
  return api.enroll({ credentialId, publicKeySpki }, { caregiver, testCard: true });
}

/** WebCrypto returns r and s side by side; authenticators return them as DER. */
function toDer(raw: Uint8Array): Uint8Array {
  const integer = (bytes: Uint8Array) => {
    const start = bytes.findIndex((b) => b !== 0);
    const value = [...bytes.slice(start)];
    if (value[0]! >= 0x80) value.unshift(0);
    return [0x02, value.length, ...value];
  };
  const body = [...integer(raw.slice(0, 32)), ...integer(raw.slice(32))];
  return Uint8Array.from([0x30, body.length, ...body]);
}

async function signWithTestCard(rpId: string, challenge: string, credentialId: string): Promise<CardAssertion> {
  const card = load()[credentialId]!;
  const counter = card.counter + 1;
  save(credentialId, { ...card, counter });

  const text = new TextEncoder();
  const sha256 = async (data: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const authenticatorData = new Uint8Array(37);
  authenticatorData.set(await sha256(text.encode(rpId)));
  authenticatorData[32] = USER_PRESENT;
  new DataView(authenticatorData.buffer).setUint32(33, counter);
  const clientDataJSON = text.encode(
    JSON.stringify({ type: "webauthn.get", challenge, origin: location.origin, crossOrigin: false }),
  );

  const key = await crypto.subtle.importKey("jwk", card.privateKey, ALGORITHM, false, ["sign"]);
  const signed = new Uint8Array([...authenticatorData, ...(await sha256(clientDataJSON))]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, signed);
  return {
    authenticatorData: b64urlEncode(authenticatorData),
    clientDataJSON: b64urlEncode(clientDataJSON),
    signatureDer: b64urlEncode(toDer(new Uint8Array(signature))),
  };
}

/** Signs a visit or audit challenge: with this browser's test card if it is one, else with a real card or key. */
export async function tap(request: {
  rpId: string;
  challenge: string;
  credentialId: string;
  testCard: boolean;
}): Promise<CardAssertion> {
  if (holdsTestCard(request.credentialId)) {
    return signWithTestCard(request.rpId, request.challenge, request.credentialId);
  }
  if (request.testCard) throw new ApiError("TestCardElsewhere", "This test card is in another browser.");
  return signWithCard(request);
}
