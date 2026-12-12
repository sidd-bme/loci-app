/** Only release metadata crosses this bridge. All network and local paths stay in main. */
export type UpdateChannel = "stable" | "preview" | "nightly";
export type UpdateTarget = "darwin-arm64" | "win32-x64" | "unsupported";
export type UpdateRelease = {
  tag: string;
  build: number;
  file: string;
  bytes: number;
  sha256: string;
};
export type UpdateState = {
  channel: UpdateChannel;
  automatic: boolean;
  platform: UpdateTarget;
  installedBuild: number | null;
  installedVersion: string;
  status: "idle" | "checking" | "available" | "current" | "ahead" | "unknown" | "empty" | "unsupported" | "managed" | "error";
  checkedAt: string | null;
  release: UpdateRelease | null;
  verification: "idle" | "verifying" | "verified" | "mismatch";
  error: string | null;
};
export type UpdateApi = {
  getState(): Promise<UpdateState>;
  configure(channel: UpdateChannel, automatic: boolean): Promise<UpdateState>;
  check(): Promise<UpdateState>;
  openRelease(tag: string): Promise<void>;
  download(tag: string): Promise<void>;
  verify(tag: string): Promise<UpdateState>;
  onChange(callback: (state: UpdateState) => void): () => void;
  onRequested(callback: () => void): () => void;
};
declare global {
  interface Window { lociUpdates?: UpdateApi }
}
