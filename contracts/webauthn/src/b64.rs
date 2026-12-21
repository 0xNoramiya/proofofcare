//! Minimal base64url (RFC 4648 section 5, no padding) encoder for 32-byte values.
//!
//! WebAuthn puts the challenge into `clientDataJSON` as unpadded base64url, so the
//! contract needs exactly one shape: 32 input bytes to 43 output characters.

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Length of the unpadded base64url encoding of 32 bytes.
pub const ENCODED_LEN: usize = 43;

pub fn encode_32(input: &[u8; 32]) -> [u8; ENCODED_LEN] {
    let mut out = [0u8; ENCODED_LEN];
    // 30 bytes form ten full 3-byte groups (40 chars).
    for group in 0..10 {
        let i = group * 3;
        let n =
            (u32::from(input[i]) << 16) | (u32::from(input[i + 1]) << 8) | u32::from(input[i + 2]);
        let o = group * 4;
        out[o] = ALPHABET[((n >> 18) & 63) as usize];
        out[o + 1] = ALPHABET[((n >> 12) & 63) as usize];
        out[o + 2] = ALPHABET[((n >> 6) & 63) as usize];
        out[o + 3] = ALPHABET[(n & 63) as usize];
    }
    // The last 2 bytes become 3 chars (no padding).
    let n = (u32::from(input[30]) << 16) | (u32::from(input[31]) << 8);
    out[40] = ALPHABET[((n >> 18) & 63) as usize];
    out[41] = ALPHABET[((n >> 12) & 63) as usize];
    out[42] = ALPHABET[((n >> 6) & 63) as usize];
    out
}

#[cfg(test)]
mod tests {
    use super::encode_32;

    fn hex32(s: &str) -> [u8; 32] {
        let mut out = [0u8; 32];
        for (i, b) in out.iter_mut().enumerate() {
            *b = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap();
        }
        out
    }

    // Vectors generated independently with Python's base64.urlsafe_b64encode.
    #[test]
    fn vectors() {
        let cases: [([u8; 32], &str); 5] = [
            ([0u8; 32], "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
            ([0xffu8; 32], "__________________________________________8"),
            (
                core::array::from_fn(|i| i as u8),
                "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
            ),
            (
                hex32("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
                "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0",
            ),
            (
                core::array::from_fn(|i| if i % 2 == 0 { 0xfb } else { 0xff }),
                "-__7__v_-__7__v_-__7__v_-__7__v_-__7__v_-_8",
            ),
        ];
        for (input, expected) in cases {
            assert_eq!(core::str::from_utf8(&encode_32(&input)).unwrap(), expected);
        }
    }
}
