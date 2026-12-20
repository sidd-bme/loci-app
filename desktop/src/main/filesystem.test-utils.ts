import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { expect } from "vitest";

/** Exercise a real reparse point on Windows accounts without symlink privileges. */
export async function linkTestFile(target: string, link: string) {
  try {
    await fs.symlink(target, link, "file");
  } catch (error) {
    if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    const directory = await fs.mkdtemp(path.join(path.dirname(target), "junction-target-"));
    await fs.symlink(directory, link, "junction");
  }
  expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
}

/** Node's Windows mode bits do not describe which accounts can access a path. */
export async function expectPrivatePath(target: string, kind: "file" | "directory") {
  const stat = await fs.lstat(target);
  expect(kind === "file" ? stat.isFile() : stat.isDirectory()).toBe(true);
  if (process.platform !== "win32") {
    expect(stat.mode & 0o777).toBe(kind === "file" ? 0o600 : 0o700);
    return;
  }
  const windowsPowerShell = path.join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0");
  execFileSync(path.join(windowsPowerShell, "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference = 'Stop'
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $acl = Get-Acl -LiteralPath $env:LOCI_TEST_PATH
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    $allowed = @($rules | Where-Object { $_.AccessControlType -eq 'Allow' } |
      ForEach-Object { $_.IdentityReference.Value })
    if ($user -notin $allowed) { throw 'Missing current user access' }
    foreach ($sid in $allowed) {
      if ($sid -notin @($user, 'S-1-5-18', 'S-1-5-32-544')) { throw 'Path grants another account access' }
    }
  `], {
    windowsHide: true,
    // A PowerShell 7 parent can otherwise shadow the inbox Get-Acl module.
    env: { ...process.env, PSModulePath: path.join(windowsPowerShell, "Modules"), LOCI_TEST_PATH: target },
  });
}
