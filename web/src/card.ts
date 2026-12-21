// WebAuthn calls for a roaming FIDO2 authenticator: an NFC card tapped on an
// Android phone, or a USB security key such as a YubiKey on a phone or desktop.
//
// Android only offers the NFC security-key path when nothing asks for user
// verification or a resident (discoverable) key, so both stay "discouraged".
// USB keys accept the same options: they sign after a touch.

export function b64urlEncode(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function webauthnAvailable(): boolean {
  return window.isSecureContext && typeof window.PublicKeyCredential === "function";
}

/** Registers a new card. Returns its credential ID and SPKI public key, base64url. */
export async function createCardCredential(rpId: string): Promise<{ credentialId: string; publicKeySpki: string }> {
  // The enrollment challenge is not verified (attestation "none"); the key is
  // bound on-chain by the admin's enroll transaction instead.
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userId = crypto.getRandomValues(new Uint8Array(16));
  const options: PublicKeyCredentialCreationOptions & { hints?: string[] } = {
    rp: { id: rpId, name: "Proof of Care (testnet)" },
    user: { id: userId, name: "patient-card", displayName: "Patient card" },
    challenge,
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    authenticatorSelection: {
      authenticatorAttachment: "cross-platform",
      residentKey: "discouraged",
      requireResidentKey: false,
      userVerification: "discouraged",
    },
    attestation: "none",
    timeout: 120_000,
    hints: ["security-key"],
  };
  const credential = (await navigator.credentials.create({ publicKey: options })) as PublicKeyCredential | null;
  if (!credential) throw new Error("No credential was created.");
  const response = credential.response as AuthenticatorAttestationResponse;
  if (response.getPublicKeyAlgorithm() !== -7) {
    throw new Error("The card did not create a P-256 (ES256) key.");
  }
  const spki = response.getPublicKey();
  if (!spki) throw new Error("The browser did not expose the public key.");
  return { credentialId: b64urlEncode(credential.rawId), publicKeySpki: b64urlEncode(spki) };
}

export interface CardAssertion {
  authenticatorData: string;
  clientDataJSON: string;
  signatureDer: string;
}

/** Asks the enrolled card to sign the contract's challenge. */
export async function signWithCard(opts: {
  rpId: string;
  challenge: string;
  credentialId: string;
}): Promise<CardAssertion> {
  const options: PublicKeyCredentialRequestOptions & { hints?: string[] } = {
    challenge: b64urlDecode(opts.challenge),
    rpId: opts.rpId,
    allowCredentials: [{ type: "public-key", id: b64urlDecode(opts.credentialId), transports: ["nfc", "usb"] }],
    userVerification: "discouraged",
    timeout: 120_000,
    hints: ["security-key"],
  };
  const credential = (await navigator.credentials.get({ publicKey: options })) as PublicKeyCredential | null;
  if (!credential) throw new Error("The card did not sign.");
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    authenticatorData: b64urlEncode(response.authenticatorData),
    clientDataJSON: b64urlEncode(response.clientDataJSON),
    signatureDer: b64urlEncode(response.signature),
  };
}
