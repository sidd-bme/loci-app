/** Offline Windows Settings check. Uses the bundled worker and Windows OpenSSH.
 * Only ssh -G and ssh-keygen -F are needed. Never choose Inspect host.
 * Set LOCI_PACKAGED_APP, LOCI_QA_OUTPUT_ROOT (absent) and LOCI_QA_SOURCE_COMMIT.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { _electron as electron } from "playwright";
import { isPathInside, modelQaEnvironment, resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import { openSettings } from "./settings-qa-helpers.mjs";

assert.equal(process.platform, "win32");
const { LOCI_PACKAGED_APP: app, LOCI_QA_OUTPUT_ROOT: output, LOCI_QA_SOURCE_COMMIT: revision } = process.env;
assert.match(revision, /^[a-f0-9]{40}$/);
assert.ok(path.isAbsolute(app) && path.isAbsolute(output));
const layout = resolvePackagedAppLayout(await fs.realpath(app));
const build = JSON.parse(await fs.readFile(path.join(layout.resourcesDir, "loci-build-identity.json"), "utf8"));
assert.equal(build.sourceRevision, revision);
assert.equal(build.sourceDirty, false);
const root = path.join(await fs.realpath(path.dirname(output)), path.basename(output));
for (const base of [layout.appPath, path.resolve(import.meta.dirname, "../..")]) {
  assert.ok(!isPathInside(base, root));
}
await fs.mkdir(root);
const profile = path.join(root, "profile");
const { env, directories } = modelQaEnvironment(profile, process.platform);
for (const dir of directories) await fs.mkdir(dir, { recursive: true });
// Windows OpenSSH requires ProgramData even with an explicit test config.
// Point it at the disposable profile so the host configuration stays isolated.
env.ProgramData = env.LOCALAPPDATA;
const ssh = path.join(env.USERPROFILE, ".ssh");
assert.ok(isPathInside(root, ssh));
await fs.mkdir(ssh);
// Only the new, empty test directory is ours. A shared QA volume may grant
// read access to other accounts, which the real import correctly rejects.
const system = path.join(process.env.SystemRoot, "System32");
const user = execFileSync(path.join(system, "whoami.exe"), ["/user", "/fo", "csv", "/nh"],
  { encoding: "utf8", windowsHide: true });
const sid = /"(S-1-[0-9-]+)"\s*$/.exec(user)?.[1];
assert.ok(sid);
execFileSync(path.join(system, "icacls.exe"), [ssh, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)(F)`],
  { windowsHide: true, stdio: "pipe" });
const hosts = path.join(ssh, "known_hosts");
const alias = "loci-offline";
const server = "example.invalid";
const config = [
  "Host " + alias,
  "  HostName " + server,
  "  Port 2222",
  "  IdentityFile none",
  '  UserKnownHostsFile "' + hosts.replaceAll("\\", "/") + '"',
  "",
].join("\r\n");
await fs.writeFile(path.join(ssh, "config"), config, { flag: "wx" });
// Synthetic public key bytes only. Compute the wire-format fingerprint independently.
const key = Buffer.concat([Buffer.from("0000000B7373682D6564323535313900000020", "hex"), Buffer.alloc(32, 1)]);
const fingerprint = "SHA256:" + createHash("sha256").update(key).digest("base64").replace(/=+$/, "");
const line = `[${server}]:2222 ssh-ed25519 ${key.toString("base64")}\r\n`;
await fs.writeFile(hosts, line, { flag: "wx" });
const receipt = { revision, fingerprint, errors: [], checks: [] };
for (const revoked of [false, true]) {
  if (revoked) await fs.writeFile(hosts, "@revoked " + line);
  const session = await electron.launch({
    executablePath: layout.executable, env,
    args: ["--user-data-dir=" + profile, "--disable-background-networking"],
  });
  try {
    assert.equal(await session.evaluate(({ app }) => app.getPath("userData")), profile);
    const page = await session.firstWindow();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", () => receipt.errors.push("renderer error"));
    const { dialog } = await openSettings(session, page);
    const button = name => dialog.getByRole("button", { name, exact: true });
    await dialog.getByRole("tab", { name: "Compute", exact: true }).click();
    await button("Set up a new worker").click();
    await dialog.getByLabel("SSH alias", { exact: true }).fill(alias);
    await button("Import alias").click();
    if (revoked) {
      await dialog.getByText(/Check this alias in OpenSSH/).waitFor();
      assert.equal(await button("Inspect host").count(), 0);
      assert.equal(await dialog.getByText(fingerprint, { exact: true }).count(), 0);
    } else {
      await dialog.getByText(fingerprint, { exact: true }).waitFor();
      assert.ok(await button("Inspect host").isEnabled());
    }
    const view = await page.evaluate(() => window.lociResearch.computeTargets("list", {}));
    assert.deepEqual(view.targets, []);
    assert.deepEqual(view.setup_plans ?? [], []);
    assert.deepEqual(view.setup_grants ?? [], []);
    assert.ok(!JSON.stringify(view).includes(root));
    assert.ok(!(await dialog.innerText()).includes(server));
    const check = revoked ? "revoked-key-blocked" : "host-key-matched";
    await page.screenshot({ path: path.join(root, check + ".png"), scale: "css" });
    receipt.checks.push(check);
  } finally {
    await session.close();
  }
}
assert.deepEqual(receipt.errors, []);
await fs.writeFile(path.join(root, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
