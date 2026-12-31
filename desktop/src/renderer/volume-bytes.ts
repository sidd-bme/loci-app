// The packaged Chromium runtime can decode directly into a byte array.
// Older test and development runtimes expose the string-based decoder.
const byteArrays = Uint8Array as Uint8ArrayConstructor & {
  fromBase64?: (encoded: string) => Uint8Array<ArrayBuffer>;
};

// Precomputed strict RFC 4648 base64 alphabet table (rejects whitespace, URL-safe, non-ASCII).
const STRICT_BASE64_VALUES = new Uint8Array(128).fill(0xff);
for (let i = 0; i < 26; i++) {
  STRICT_BASE64_VALUES[65 + i] = i; // A-Z
  STRICT_BASE64_VALUES[97 + i] = 26 + i; // a-z
}
for (let i = 0; i < 10; i++) STRICT_BASE64_VALUES[48 + i] = 52 + i; // 0-9
STRICT_BASE64_VALUES[43] = 62; // '+'
STRICT_BASE64_VALUES[47] = 63; // '/'

/**
 * Validate strict canonical RFC 4648 base64 without regex backtracking.
 * Native Uint8Array.fromBase64 ignores ASCII whitespace, so we verify exact length,
 * strict [A-Za-z0-9+/] alphabet, exact trailing '=' padding, and zero unused pad bits.
 */
export function validateStrictBase64(encoded: string, expectedBytes: number): void {
  if (typeof encoded !== "string") {
    throw new Error("Raw-volume data identity or base64 encoding is invalid.");
  }
  const expectedLength = 4 * Math.ceil(expectedBytes / 3);
  if (encoded.length !== expectedLength) {
    throw new Error("Raw-volume base64 length disagrees with its declared bytes.");
  }
  if (expectedBytes === 0) return;
  const expectedPad = (3 - (expectedBytes % 3)) % 3;
  const dataEnd = expectedLength - expectedPad;
  for (let i = 0; i < dataEnd; i++) {
    const code = encoded.charCodeAt(i);
    if (code === 61) {
      throw new Error("Decoded volume byte length disagrees with base64 padding.");
    }
    if (code >= 128 || STRICT_BASE64_VALUES[code] === 0xff) {
      throw new Error("Raw-volume data identity or base64 encoding is invalid.");
    }
  }
  for (let i = dataEnd; i < expectedLength; i++) {
    if (encoded.charCodeAt(i) !== 61) { // '='
      throw new Error("Raw-volume data identity or base64 encoding is invalid.");
    }
  }
  // Reject non-canonical non-zero unused trailing bits before padding.
  if (expectedPad === 1) {
    const lastVal = STRICT_BASE64_VALUES[encoded.charCodeAt(dataEnd - 1)];
    if ((lastVal & 0x03) !== 0) {
      throw new Error("Raw-volume data identity or base64 encoding is invalid.");
    }
  } else if (expectedPad === 2) {
    const lastVal = STRICT_BASE64_VALUES[encoded.charCodeAt(dataEnd - 1)];
    if ((lastVal & 0x0f) !== 0) {
      throw new Error("Raw-volume data identity or base64 encoding is invalid.");
    }
  }
}

export function decodeVolumeBytes(encoded: string, expectedBytes: number): Uint8Array<ArrayBuffer> {
  validateStrictBase64(encoded, expectedBytes);
  let bytes: Uint8Array<ArrayBuffer>;
  if (byteArrays.fromBase64) {
    bytes = byteArrays.fromBase64(encoded);
  } else {
    const binary = atob(encoded);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  }
  if (bytes.byteLength !== expectedBytes) throw new Error("Decoded volume byte length differs from its grid.");
  return bytes;
}

export function normalizeVolumeBytes(
  payload: { data_bytes?: Uint8Array; data_base64?: string; byte_length: number },
): Uint8Array<ArrayBuffer> {
  if (payload.data_bytes !== undefined) {
    if (!(payload.data_bytes instanceof Uint8Array)) {
      throw new Error("Raw-volume binary payload is not a Uint8Array.");
    }
    if (payload.data_bytes.byteLength !== payload.byte_length) {
      throw new Error("Decoded volume byte length differs from its grid.");
    }
    if (
      payload.data_bytes.buffer instanceof ArrayBuffer &&
      payload.data_bytes.byteOffset === 0 &&
      payload.data_bytes.byteLength === payload.data_bytes.buffer.byteLength
    ) {
      return payload.data_bytes as Uint8Array<ArrayBuffer>;
    }
    const copy = new Uint8Array(payload.byte_length);
    copy.set(payload.data_bytes);
    return copy;
  }
  if (typeof payload.data_base64 !== "string") {
    throw new Error("Raw-volume payload lacks scalar byte data.");
  }
  return decodeVolumeBytes(payload.data_base64, payload.byte_length);
}

export async function volumeByteDigest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}


export const VOLUME_SCALAR_ENCODINGS = {
  uint8: [1, (buffer: ArrayBuffer) => new Uint8Array(buffer)],
  int8: [1, (buffer: ArrayBuffer) => new Int8Array(buffer)],
  uint16: [2, (buffer: ArrayBuffer) => new Uint16Array(buffer)],
  int16: [2, (buffer: ArrayBuffer) => new Int16Array(buffer)],
  uint32: [4, (buffer: ArrayBuffer) => new Uint32Array(buffer)],
  int32: [4, (buffer: ArrayBuffer) => new Int32Array(buffer)],
  float32: [4, (buffer: ArrayBuffer) => new Float32Array(buffer)],
} as const;
