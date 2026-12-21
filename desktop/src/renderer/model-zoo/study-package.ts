/** Package names and versions are display data. Only a qualified, exact study copy can be selected. */
export function findReadyPackage(records: readonly Record<string, unknown>[], digest: string): string | null {
  if (!/^[a-f0-9]{64}$/.test(digest)) return null;
  for (const item of records) {
    const pkg = item.package as Record<string, unknown> | undefined;
    const availability = item.availability as Record<string, unknown> | undefined;
    const test = item.reference_qualification as Record<string, unknown> | undefined;
    const reference = test?.package as Record<string, unknown> | undefined;
    const runtime = test?.runtime as Record<string, unknown> | undefined;
    if (pkg?.package_sha256 === digest && availability?.state === "ready" && test?.compatible === true &&
        reference?.package_sha256 === digest && runtime?.package_sha256 === digest &&
        typeof item.model_id === "string" && item.model_id) return item.model_id;
  }
  return null;
}

/** A picker can be cancelled or finish after a list refresh. Never infer the
 * newly imported model from a row position, a display name or a timestamp. */
export function importedPackageId(outcome: unknown, records: readonly Record<string, unknown>[]) {
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) return null;
  const item = outcome as Record<string, unknown>;
  const digest = (item.package as Record<string, unknown> | undefined)?.package_sha256;
  if (typeof digest !== "string" || typeof item.model_id !== "string" || !/^[a-f0-9]{32}$/.test(item.model_id)) return null;
  return findReadyPackage([item], digest) === item.model_id && findReadyPackage(records, digest) === item.model_id
    ? item.model_id : null;
}
