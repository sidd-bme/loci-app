import assert from "node:assert/strict";
import { assertSupportedQaPlatform } from "../../scripts/packaged-qa-platform.mjs";

const runtimes = {
  darwin: {
    platform: "macos-arm64", picker: "Apple silicon", extension: "tar.gz", executable: "brainchop-mindgrab",
    bytes: 2_812_019,
    archiveSha256: "8eaa48ae5db22215dd26fd5a75ede993a5b5f678ee7fa48b07cbf48f3a79a69d",
    executableSha256: "e089402bc1559235d74df886ee62762ee0a41254fe00fcfbe92c7dc0bf9a163a",
  },
  win32: {
    platform: "windows-x86_64", picker: "Windows x64", extension: "zip", executable: "brainchop-mindgrab.exe",
    bytes: 12_351_657,
    archiveSha256: "34204c4a781068ab35c7ad4045817cf3f90e4c6aa4284131350ab793cdcab131",
    executableSha256: "07ffde595db377135cce94003b492d40a8aeabd45295cd227d688d9e503b728d",
  },
};

export function mindGrabQaRuntime(options) {
  const { platform, arch } = assertSupportedQaPlatform({ ...options, label: "MindGrab QA" });
  if (platform === "darwin") assert.equal(arch, "arm64", "MindGrab QA requires Apple silicon on macOS.");
  const runtime = runtimes[platform];
  const prefix = `brainchop-1.1.3-${runtime.platform}`;
  return {
    archiveName: `${prefix}.${runtime.extension}`,
    archiveTitle: `Choose the BrainChop Core 1.1.3 ${runtime.picker} archive`,
    downloadLabel: `Download BrainChop (${(runtime.bytes / 1_000_000).toFixed(1)} MB)`,
    archiveBytes: runtime.bytes,
    provenance: {
      archive_sha256: runtime.archiveSha256, executable_sha256: runtime.executableSha256,
      upstream: "neuroneural/brainchop-core", tag: "v1.1.3", member: `${prefix}/${runtime.executable}`,
      platform: runtime.platform, backend: "cpu", threads: 2, turbo: false, border_mm: 0,
    },
  };
}

export { modelQaEnvironment as mindGrabQaEnvironment } from "../../scripts/packaged-qa-platform.mjs";
