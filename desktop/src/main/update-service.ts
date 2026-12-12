import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { UpdateChannel, UpdateRelease, UpdateState, UpdateTarget } from "../shared/update-api";
import { downloadPage, parseUpdateFeed, releasePage } from "./update-feed";
import { verifyUpdateFile } from "./verify-update-file";

const feedUrl = "https://raw.githubusercontent.com/sidd-bme/loci-app/main/desktop/update-channels.json";
const day = 86_400_000;
const maximumBytes = 32 * 1024;
type Preferences = Pick<UpdateState, "channel" | "automatic">;
type Environment = Pick<UpdateState, "platform" | "installedVersion" | "installedBuild"> & {
  profile: string;
  windowsPackage?: boolean;
  notify: (state: UpdateState) => void;
  open: (address: string) => Promise<void>;
  choose: (release: UpdateRelease) => Promise<string | null>;
};

export function updateTarget(platform: string, arch: string): UpdateTarget {
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "win32" && arch === "x64") return "win32-x64";
  return "unsupported";
}

function settings(channel: unknown, automatic: unknown): Preferences {
  if ((channel !== "stable" && channel !== "preview" && channel !== "nightly") || typeof automatic !== "boolean")
    throw new Error("Invalid update preferences.");
  return { channel, automatic };
}

function loadPreferences(file: string): Preferences {
  try {
    const info = lstatSync(file);
    if (info.isFile() && info.size <= 512) {
      const value = JSON.parse(readFileSync(file, "utf8"));
      if (Object.keys(value).sort().join() === "automatic,channel") return settings(value.channel, value.automatic);
    }
  } catch { /* Missing or malformed settings grant no network permission. */ }
  return { channel: "stable", automatic: false };
}

function savePreferences(file: string, preferences: Preferences) {
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(preferences), { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* Keep filesystem details local. */ }
    throw new Error("Could not save update preferences.");
  }
}

// One static public file for all builds. Never send a channel, local version,
// installation identifier, token, referrer, study or image in this request.
export async function readUpdateFeed(signal: AbortSignal): Promise<unknown> {
  const response = await fetch(feedUrl, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
  });
  if (!response.body || response.status !== 200 || Number(response.headers.get("content-length")) > maximumBytes) {
    await response.body?.cancel();
    throw new Error("Update channel unavailable.");
  }
  const reader = response.body.getReader();
  const payload = new Uint8Array(maximumBytes);
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.byteLength > maximumBytes) throw new Error("Update feed too large.");
      payload.set(chunk.value, length);
      length += chunk.value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload.subarray(0, length)));
}

export class UpdateService {
  private readonly file: string;
  private state: UpdateState;
  private interval?: ReturnType<typeof setInterval>;
  private pending?: AbortController;
  private query?: Promise<UpdateState>;

  constructor(private readonly env: Environment) {
    const { platform, installedBuild, installedVersion, windowsPackage } = env;
    this.file = path.join(env.profile, "update-settings-v1.json");
    // A package must never inherit an EXE installation's network preference.
    const preferences = windowsPackage ? settings("stable", false) : loadPreferences(this.file);
    this.state = {
      ...preferences, platform, installedBuild, installedVersion,
      status: windowsPackage ? "managed" : platform === "unsupported" ? "unsupported" : "idle",
      checkedAt: null, release: null, verification: "idle", error: null,
    };
  }

  snapshot() { return this.state; }

  private publish(change: Partial<UpdateState>) {
    this.state = { ...this.state, ...change };
    this.env.notify(this.state);
    return this.state;
  }

  start() {
    clearInterval(this.interval);
    if (this.env.windowsPackage || !this.state.automatic || this.state.platform === "unsupported") return;
    void this.check();
    this.interval = setInterval(() => { void this.check(); }, day);
    this.interval.unref?.();
  }

  stop() {
    clearInterval(this.interval);
    this.pending?.abort();
    this.pending = undefined;
    this.query = undefined;
  }

  configure(channel: unknown, automatic: unknown) {
    if (this.env.windowsPackage) throw new Error("Windows manages updates for this package.");
    const next = settings(channel, automatic);
    if (next.channel === this.state.channel && next.automatic === this.state.automatic) return this.state;
    savePreferences(this.file, next);
    const reset = next.channel !== this.state.channel || this.state.status === "checking";
    this.stop();
    this.publish({
      ...next, verification: "idle",
      ...(reset ? { status: this.state.platform === "unsupported" ? "unsupported" : "idle",
        checkedAt: null, release: null, error: null } as const : {}),
    });
    this.start();
    return this.state;
  }

  check(): Promise<UpdateState> {
    if (this.query) return this.query;
    if (this.env.windowsPackage) {
      // Only the explicit menu or Settings action can reach this branch.
      // Launching the Store gives no information about installation or availability.
      this.query = Promise.resolve()
        .then(() => this.env.open("ms-windows-store://downloadsandupdates"))
        .then(() => this.publish({ error: null }),
          () => this.publish({ error: "Couldn’t open Microsoft Store. Check for updates in the Store or contact your administrator." }))
        .finally(() => { this.query = undefined; });
      return this.query;
    }
    const { platform, installedBuild, channel, verification } = this.state;
    if (platform === "unsupported" || verification === "verifying") return Promise.resolve(this.state);
    const task = this.pending = new AbortController();
    this.publish({ status: "checking", release: null, error: null, verification: "idle" });
    this.query = (async () => {
      try {
        const feed = await readUpdateFeed(task.signal);
        if (task.signal.aborted) return this.state;
        const release = parseUpdateFeed(feed, channel, platform);
        const status = !release ? "empty" : installedBuild === null ? "unknown"
          : release.build > installedBuild ? "available" : release.build === installedBuild ? "current" : "ahead";
        return this.publish({ release, status, checkedAt: new Date().toISOString() });
      } catch {
        if (task.signal.aborted) return this.state;
        return this.publish({ status: "error", error: "Could not check for updates. Check your connection and try again." });
      } finally {
        if (this.pending === task) this.query = this.pending = undefined;
      }
    })();
    return this.query;
  }

  private selected(tag: unknown, requireNewer: boolean) {
    const { release, status } = this.state;
    if (!release || tag !== release.tag || (requireNewer && status !== "available"))
      throw new Error("Check for updates again before continuing.");
    return release;
  }

  async open(tag: unknown, download: boolean) {
    const release = this.selected(tag, download);
    if (download) {
      if (this.pending) throw new Error("Finish verifying the selected file first.");
      this.publish({ verification: "idle", error: null });
    }
    try {
      await this.env.open(download ? downloadPage(release) : releasePage(release));
    } catch { throw new Error("Could not open the release in your browser."); }
  }

  async verify(tag: unknown): Promise<UpdateState> {
    const release = this.selected(tag, true);
    if (this.pending) return this.state;
    const task = this.pending = new AbortController();
    this.publish({ verification: "verifying", error: null });
    try {
      const file = await this.env.choose(release);
      if (task.signal.aborted) return this.state;
      if (!file) return this.publish({ verification: "idle" });
      const matched = await verifyUpdateFile(file, release, task.signal);
      if (task.signal.aborted) return this.state;
      return this.publish({ verification: matched ? "verified" : "mismatch" });
    } catch {
      if (task.signal.aborted) return this.state;
      return this.publish({ verification: "idle", error: "Could not verify this download. Select a readable file and try again." });
    } finally {
      if (this.pending === task) this.pending = undefined;
    }
  }
}
