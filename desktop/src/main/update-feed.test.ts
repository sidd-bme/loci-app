import { describe, expect, it } from "vitest";
import published from "../../update-channels.json";
import { downloadPage, parseUpdateFeed, releasePage } from "./update-feed";

const preview = {
  channel: "preview", platform: "darwin-arm64", tag: "v0.2.0-beta.4", build: 99,
  file: "Loci-0.2.0-beta.4-darwin-arm64.zip", bytes: 468417758,
  sha256: "66e4412c318e6b5c1c55997687eba78bb0a1e4421b733876f48149b4843cc08d",
};
const stable = {
  channel: "stable", platform: "win32-x64", tag: "v1.0.0", build: 125,
  file: "Loci-1.0.0-win32-x64-Setup.exe", bytes: 500001, sha256: "1".repeat(64),
};
const nightly = {
  channel: "nightly", platform: "darwin-arm64", tag: "v1.0.1-nightly.128", build: 128,
  file: "Loci-1.0.1-nightly.128-darwin-arm64.zip", bytes: 500002, sha256: "2".repeat(64),
};
const feed = (...releases: unknown[]) => ({ schema: "loci.update-channels/v1", releases });
const selectMac = (input: unknown) => parseUpdateFeed(input, "preview", "darwin-arm64");

describe("Loci update feed", () => {
  it("validates the checked-in feed and resolves its exact assets", () => {
    for (const platform of ["darwin-arm64", "win32-x64"] as const) {
      for (const channel of ["stable", "preview", "nightly"] as const) {
        const result = parseUpdateFeed(published, channel, platform);
        const slot = published.releases.find(entry => entry.channel === channel && entry.platform === platform);
        expect(result ? { ...result, channel, platform } : undefined).toEqual(slot);
      }
    }
  });

  it("selects a single slot regardless of order, without falling back to other builds", () => {
    const input = feed(nightly, preview, stable);
    expect(parseUpdateFeed(input, "stable", "win32-x64")?.build).toBe(125);
    expect(parseUpdateFeed(input, "nightly", "darwin-arm64")?.build).toBe(128);
    expect(parseUpdateFeed(input, "preview", "win32-x64")).toBeNull();
    expect(parseUpdateFeed(input, "stable", "darwin-arm64")).toBeNull();
    expect(selectMac(feed())).toBeNull();
    const release = selectMac(input)!;
    expect(release).toEqual({
      tag: preview.tag, build: preview.build, bytes: preview.bytes, file: preview.file, sha256: preview.sha256,
    });
    expect(releasePage(release)).toBe("https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.4");
    expect(downloadPage(release)).toBe(
      "https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/Loci-0.2.0-beta.4-darwin-arm64.zip");
  });

  it("allows the same tagged build on two platforms and prerelease-only Windows alpha installers", () => {
    for (const suffix of ["alpha.1", "beta.4", "rc.1"]) {
      const tag = `v0.2.0-${suffix}`;
      const mac = { ...preview, tag, file: `Loci-0.2.0-${suffix}-darwin-arm64.zip` };
      const win = {
        ...mac, platform: "win32-x64", sha256: "3".repeat(64),
        file: `Loci-0.2.0-${suffix}-win32-x64-alpha-Setup.exe`,
      };
      const selected = parseUpdateFeed(feed(win, mac), "preview", "win32-x64")!;
      expect(downloadPage(selected)).toBe(`https://github.com/sidd-bme/loci-app/releases/download/${tag}/${win.file}`);
      expect(() => selectMac(feed(mac, { ...win, build: 100 }))).toThrow();
    }
    expect(() => selectMac(feed({ ...stable, file: "Loci-1.0.0-win32-x64-alpha-Setup.exe" }))).toThrow();
  });

  it("rejects malformed envelopes, extra keys and incomplete or conflicting rows before selection", () => {
    const beta5 = { ...preview, tag: "v0.2.0-beta.5", file: "Loci-0.2.0-beta.5-darwin-arm64.zip",
      build: 100, sha256: "4".repeat(64) };
    for (const input of [
      null, [], {}, { ...feed(preview), schema: "loci.update-channels/v2" },
      { ...feed(preview), url: "https://example.org/" }, { ...feed(), releases: {} },
      feed(null), feed([]), feed({}), feed({ ...preview, url: "https://example.org/" }),
      feed(preview, preview), feed(preview, beta5), feed(preview, { ...stable, build: preview.build }),
      feed(preview, { ...stable, sha256: preview.sha256 }), feed(preview, { ...nightly, build: 129 }),
      feed(preview, { ...nightly, platform: "linux-x64" }), feed(preview, { ...nightly, channel: "stable" }),
      feed(...Array(7).fill(preview)),
    ]) expect(() => selectMac(input)).toThrow("Invalid Loci update feed.");
  });

  it("accepts only canonical tags and exact versioned filenames, including when building external links", () => {
    const invalidTags = ["1.2.3", "v01.2.3", "v1.2.03", "v1.2.3-beta.01", "v1.2.3-beta.0",
      "v1.2.3-rc", "v1.2.3-edge.2", "v1.2.3-beta.1/..", "v1.2.3-beta.4\n", "v1.2.3+latest"];
    for (const tag of invalidTags) {
      const release = { ...preview, tag, file: `Loci-${tag.slice(1)}-darwin-arm64.zip` };
      expect(() => selectMac(feed(release))).toThrow();
      expect(() => releasePage(release)).toThrow();
    }
    expect(() => selectMac(feed({ ...preview, file: "Loci-0.2.0-beta.4-win32-x64-Setup.exe" }))).toThrow();
    for (const file of ["../" + preview.file, "//example.org", preview.file + "?redirect=1", preview.file + "#",
      preview.file + "\\payload", preview.file + "%2F..", preview.file + "\0", "Loci-0.2.0-beta.3-darwin-arm64.zip",
      "Loci-0.2.0-beta.4-darwin-x64.zip"]) {
      expect(() => selectMac(feed({ ...preview, file }))).toThrow();
      expect(() => downloadPage({ ...preview, file })).toThrow();
    }
  });

  it("requires integral bounded sizes and build numbers, and a lower-case SHA-256 digest", () => {
    for (const field of ["bytes", "build"]) {
      for (const value of [undefined, "1", -1, 0, 0.5, NaN, Infinity, field === "bytes" ? 2 ** 31 : 10000]) {
        expect(() => selectMac(feed({ ...preview, [field]: value }))).toThrow();
      }
    }
    for (const sha256 of [null, 7, "", "f".repeat(63), "A".repeat(64), "g".repeat(64), preview.sha256 + "\n"]) {
      expect(() => selectMac(feed({ ...preview, sha256 }))).toThrow();
    }
  });
});
