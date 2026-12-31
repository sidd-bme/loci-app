import { describe, expect, it } from "vitest";
import { decodeVolumeBytes, normalizeVolumeBytes, validateStrictBase64, volumeByteDigest } from "./volume-bytes";

describe("decoded volume bytes", () => {
  it("preserves every byte including zeros and uint32 label IDs", () => {
    expect([...decodeVolumeBytes("AAAAAP////8=", 8)]).toEqual([0, 0, 0, 0, 255, 255, 255, 255]);
  });
  it("rejects a short decoded payload even with the expected number of base64 characters", () => {
    expect(() => decodeVolumeBytes("AA==", 3)).toThrow(/byte length/);
  });
  it("rejects whitespace, URL-safe characters, misplaced padding, and non-canonical trailing bits (N-09)", () => {
    expect(() => validateStrictBase64("AAEC\nAw==", 4)).toThrow(/base64/);
    expect(() => validateStrictBase64(" AAECAw==", 4)).toThrow(/base64/);
    expect(() => validateStrictBase64("AAEC\r\n==", 4)).toThrow(/base64/);
    expect(() => validateStrictBase64("AA-_Aw==", 4)).toThrow(/base64/);
    expect(() => validateStrictBase64("AA=CAw==", 4)).toThrow(/byte length|base64/);
    // For 1 byte, 2nd char must have low 4 bits == 0 ('A'=0 ok, 'B'=1 non-canonical).
    expect(() => decodeVolumeBytes("AB==", 1)).toThrow(/base64/);
    expect([...decodeVolumeBytes("AA==", 1)]).toEqual([0]);
    // For 2 bytes, 3rd char must have low 2 bits == 0 ('A'=0 ok, 'B'=1 non-canonical).
    expect(() => decodeVolumeBytes("AAB=", 2)).toThrow(/base64/);
    expect([...decodeVolumeBytes("AAA=", 2)]).toEqual([0, 0]);
  });
  it("normalizes framed binary Uint8Array views including non-zero byteOffset without base64", () => {
    const backing = new Uint8Array([99, 1, 2, 3, 4, 88]);
    const view = backing.subarray(1, 5);
    const normalized = normalizeVolumeBytes({ data_bytes: view, byte_length: 4 });
    expect([...normalized]).toEqual([1, 2, 3, 4]);
    expect(normalized.byteOffset).toBe(0);
    expect(normalized.buffer.byteLength).toBe(4);
    expect(() => normalizeVolumeBytes({ data_bytes: view, byte_length: 5 })).toThrow(/byte length/);
  });
  it("hashes only the view passed to the verifier", async () => {
    const view = new Uint8Array([0, 97, 98, 99, 0]).subarray(1, 4);
    expect(await volumeByteDigest(view)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
