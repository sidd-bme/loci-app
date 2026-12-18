import { expect, it } from "vitest";
import { mindGrabArchive, mindGrabDownload } from "./mindgrab";
import { checkedVolumePreview } from "./volume-model-preview";

const request = {
  project_id: "a".repeat(32), source_id: "b".repeat(32), source_sha256: "c".repeat(64),
  confirmed_structural_head_mri: true as const,
};
const job = {
  id: "d".repeat(32), state: "succeeded", operation: "mindgrab_preview", request_key: "preview",
  result_ids: [], request: { source_id: request.source_id, task_request: request },
};
const png = "data:image/png;base64,iVBORw0KGgo";

it.each(["win32", "darwin"])("selects the %s BrainChop release and rejects crossed runtime identities", platform => {
  const windows = platform === "win32";
  const archive = mindGrabArchive(platform);
  const other = mindGrabArchive(windows ? "darwin" : "win32");
  const download = mindGrabDownload(platform);
  expect(download.id).toBe(windows ? "brainchop-1.1.3-windows-x86_64.zip" : "brainchop-1.1.3-macos-arm64.tar.gz");
  expect(download.url).toBe("https://github.com/neuroneural/brainchop-core/releases/download/v1.1.3/" + download.id);
  expect(download.sizeBytes).toBe(windows ? 12_351_657 : 2_812_019);
  expect(download.sha256).toBe(windows
    ? "34204c4a781068ab35c7ad4045817cf3f90e4c6aa4284131350ab793cdcab131"
    : "8eaa48ae5db22215dd26fd5a75ede993a5b5f678ee7fa48b07cbf48f3a79a69d");
  const receipt = {
    model: "MindGrab", version: "1.1.3", platform: windows ? "windows-x86_64" : "macos-arm64",
    archive_sha256: download.sha256, executable_sha256: windows
      ? "07ffde595db377135cce94003b492d40a8aeabd45295cd227d688d9e503b728d"
      : "e089402bc1559235d74df886ee62762ee0a41254fe00fcfbe92c7dc0bf9a163a",
    shape_zyx: [17, 23, 21], mask_pixels_sha256: "f".repeat(64),
  };
  const read = (overrides = {}) => checkedVolumePreview("mindgrab", request, "preview", job.id, {
    job, request, receipt: { ...receipt, ...overrides }, raw: png, predicted: png, source_z: 8,
  }, platform);
  expect(archive.executableSha256).toBe(receipt.executable_sha256);
  expect(read()).toEqual({ raw: png, predicted: png, z: 8 });
  for (const change of [
    { platform: other.platform }, { archive_sha256: other.sha256 }, { executable_sha256: other.executableSha256 },
    { version: "1.1.2" }, { platform: other.platform, archive_sha256: other.sha256, executable_sha256: other.executableSha256 },
  ]) expect(() => read(change)).toThrow(/model or specimen/);
});
