import type { UpdateChannel, UpdateRelease, UpdateTarget } from "../shared/update-api";

type Platform = Exclude<UpdateTarget, "unsupported">;
const releasesURL = "https://github.com/sidd-bme/loci-app/releases";
const tagPattern = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(alpha|beta|rc|nightly)\.([1-9]\d*))?$/;

function invalid(): never {
  throw new Error("Invalid Loci update feed.");
}

function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) invalid();
  return value as Record<string, unknown>;
}

/** Infer the channel and platform from the release identity before trusting the declared slot. */
function checkedRelease(raw: Record<string, unknown>) {
  const { tag, build, file, bytes, sha256 } = raw;
  if (typeof tag !== "string" || tag.length > 64 || typeof file !== "string" ||
      typeof build !== "number" || !Number.isInteger(build) || build < 1 || build > 9999 ||
      typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 1 || bytes >= 2 ** 31 ||
      typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) invalid();

  const match = tagPattern.exec(tag);
  if (!match) invalid();
  const channel: UpdateChannel = !match[1] ? "stable" : match[1] === "nightly" ? "nightly" : "preview";
  if (channel === "nightly" && match[2] !== String(build)) invalid();
  const stem = `Loci-${tag.slice(1)}`;
  let platform: Platform;
  if (file === `${stem}-darwin-arm64.zip`) platform = "darwin-arm64";
  else if (file === `${stem}-win32-x64-Setup.exe` ||
           (channel !== "stable" && file === `${stem}-win32-x64-alpha-Setup.exe`)) platform = "win32-x64";
  else invalid();
  return { channel, platform, release: { tag, build, file, bytes, sha256 } };
}

/** Validate the entire feed. An absent slot never falls back to a different channel or platform. */
export function parseUpdateFeed(input: unknown, channel: UpdateChannel, platform: Platform): UpdateRelease | null {
  const { schema, releases } = record(input, ["schema", "releases"]);
  if (schema !== "loci.update-channels/v1" || !Array.isArray(releases) || releases.length > 6) invalid();
  const seen: ReturnType<typeof checkedRelease>[] = [];
  for (const entry of releases) {
    const raw = record(entry, ["channel", "platform", "tag", "build", "file", "bytes", "sha256"]);
    const current = checkedRelease(raw);
    if (current.channel !== raw.channel || current.platform !== raw.platform) invalid();
    for (const prior of seen) {
      if (prior.channel === current.channel && prior.platform === current.platform) invalid();
      // A single tagged build may ship distinct packages for both platforms.
      const sameTag = prior.release.tag === current.release.tag;
      const sameBuild = prior.release.build === current.release.build;
      if (sameTag !== sameBuild || prior.release.sha256 === current.release.sha256) invalid();
    }
    seen.push(current);
  }
  return seen.find(item => item.channel === channel && item.platform === platform)?.release ?? null;
}

export function releasePage(release: UpdateRelease): string {
  const { tag } = checkedRelease(release).release;
  return `${releasesURL}/tag/${tag}`;
}

export function downloadPage(release: UpdateRelease): string {
  const { tag, file } = checkedRelease(release).release;
  return `${releasesURL}/download/${tag}/${file}`;
}
