/** Annotation bytes need more room than ordinary task settings, while remaining
 * below the durable project's 16 MiB JSON record bound. */
export function assertResearchRequestBound(operation: string, request: object): void {
  const reportJson = (request as { report_json?: unknown }).report_json;
  if (operation === "intensity_save" && reportJson !== undefined &&
      (typeof reportJson !== "string" || Buffer.byteLength(reportJson, "utf8") > 8 * 1024 ** 2))
    throw new Error("Intensity report snapshot exceeds its 8 MiB byte limit.");
  // The engine separately enforces an 8 MiB decoded PNG and a 256 KiB receipt.
  // Allow the PNG's base64 expansion in this JSON transport envelope.
  const maximum = operation === "volume_view_request_complete" ? 12 * 1024 ** 2 :
    operation === "roi_import" ? 12 * 1024 ** 2 :
    // Clearing or restoring 10,000 exact revision bindings takes about 1.35 MiB.
    operation === "workspace-visibility" ? 2 * 1024 ** 2 :
    operation === "intensity_save" ? (reportJson === undefined ? 8 : 16) * 1024 ** 2 + 1024 :
    operation === "sample_sheet_preview" || operation === "sample_sheet_apply" || operation === "training_freeze" ? 4 * 1024 ** 2 : 1024 ** 2;
  if (Buffer.byteLength(JSON.stringify(request), "utf8") > maximum)
    throw new Error(`Research request exceeds the ${maximum / 1024 ** 2} MiB byte limit.`);
}
