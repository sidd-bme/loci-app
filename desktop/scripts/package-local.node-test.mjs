import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, readlink, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import {
  acquirePackageLock,
  assertSafePaths,
  packageLocalMac,
  packagingPaths,
  releasePackageLock,
} from "./package-local.mjs";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "loci-package-local-test-"));
  await mkdir(path.join(root, "desktop"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, paths: packagingPaths(root) };
}

test("derives and enforces repository-local canonical paths", async (t) => {
  const { root, paths } = await fixture(t);
  assert.equal(paths.staging, path.join(root, ".loci", "builds", "staging"));
  assert.equal(paths.currentApp, path.join(root, ".loci", "builds", "current", "Loci.app"));
  assert.doesNotThrow(() => assertSafePaths(paths));
  assert.throws(
    () => assertSafePaths({ ...paths, staging: path.dirname(paths.currentApp) }),
    /non-canonical packaging path/,
  );
});

test("refuses occupied staging without invoking Forge or changing current", async (t) => {
  const { root, paths } = await fixture(t);
  await mkdir(paths.staging, { recursive: true });
  await mkdir(path.dirname(paths.currentApp), { recursive: true });
  await writeFile(paths.currentApp, "current sentinel");
  let called = false;
  await assert.rejects(
    packageLocalMac({
      repositoryRoot: root,
      packageApi: async () => (called = true),
      platform: "darwin",
    }),
    /Staging is occupied/,
  );
  assert.equal(called, false);
  assert.equal(await readFile(paths.currentApp, "utf8"), "current sentinel");
});

test("passes the canonical arm64 request and ad-hoc signing mode to Forge", async (t) => {
  const { root, paths } = await fixture(t);
  const env = {};
  let request;
  const forgeResult = [{ platform: "darwin", arch: "arm64", packagedPath: path.join(paths.staging, "Loci-darwin-arm64") }];
  const result = await packageLocalMac({
    repositoryRoot: root,
    env,
    platform: "darwin",
    packageApi: async (value) => {
      request = value;
      assert.equal(env.LOCI_MAC_SIGN_MODE, "adhoc-local");
      assert.equal(env.LOCI_BUILD_CHANNEL, "development");
      await mkdir(value.outDir, { recursive: true });
      return forgeResult;
    },
  });
  assert.equal(result.result, forgeResult);
  assert.deepEqual(request, {
    dir: path.join(root, "desktop"),
    platform: "darwin",
    arch: "arm64",
    outDir: paths.staging,
  });
  assert.equal(env.LOCI_MAC_SIGN_MODE, undefined);
  assert.equal(env.LOCI_BUILD_CHANNEL, undefined);
});

const runNode = promisify(execFile);
const forgeConfigUrl = new URL("../forge.config.ts", import.meta.url).href;

async function inspectForgeConfig(code, signMode = "adhoc-local", extraEnv = {}) {
  return runNode(process.execPath, ["--input-type=module", "--eval", code], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: { ...process.env, LOCI_MAC_SIGN_MODE: signMode, LOCI_WINDOWS_PACKAGE_MODE: "", LOCI_BUILD_CHANNEL: "release", npm_lifecycle_event: "test:packaging", ...extraEnv },
  });
}

test("development identity has a separate numeric build version and packaged marker; release is unchanged", async () => {
  const inspect = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    const expected = JSON.parse(fs.readFileSync(new URL(${JSON.stringify(new URL("../development-build.json", import.meta.url).href)}), 'utf8'));
    const {default: config} = await import(${JSON.stringify(forgeConfigUrl)});
    const source = {version: '0.2.0', name: 'Loci'};
    const packaged = config.packagerConfig.sanitizePackageJson[0](source);
    if (process.env.LOCI_BUILD_CHANNEL === 'development') {
      assert.equal(config.packagerConfig.buildVersion, expected.buildNumber + '.0.0');
      assert.equal(packaged.lociBuildIdentity, 'loci.development-build/v1');
    } else {
      assert.equal(config.packagerConfig.buildVersion, undefined);
      assert.deepEqual(packaged, source);
    }
    assert.equal(packaged.version, '0.2.0');
    assert.equal(config.packagerConfig.appVersion, undefined);
    assert.equal(source.lociBuildIdentity, undefined);
    assert.throws(() => config.packagerConfig.sanitizePackageJson[0]({...source, lociBuildIdentity: 'stale'}), /already has/);
  `;
  await inspectForgeConfig(inspect, "adhoc-local", { LOCI_BUILD_CHANNEL: "development" });
  await inspectForgeConfig(inspect, "", { LOCI_BUILD_CHANNEL: "release" });
  await assert.rejects(inspectForgeConfig(inspect, "", { LOCI_BUILD_CHANNEL: "development" }), /explicit local/);
  await assert.rejects(inspectForgeConfig(inspect, "adhoc-local", { LOCI_BUILD_CHANNEL: "beta" }), /Unsupported LOCI_BUILD_CHANNEL/);
});

test("captures real Git revision/tree/dirty state, excludes private metadata, and refuses missing Git or occupied identity", async (t) => {
  const { root } = await fixture(t);
  const { stdout } = await inspectForgeConfig(`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import {execFileSync} from 'node:child_process';
    import {captureDevelopmentBuildIdentity, selectBuildChannel, writeDevelopmentBuildIdentity} from ${JSON.stringify(new URL("../build-identity.ts", import.meta.url).href)};
    const root = ${JSON.stringify(root)};
    const config = {schema: 'loci.development-build-config/v1', channel: 'development', buildNumber: 1};
    assert.throws(() => captureDevelopmentBuildIdentity(root, config, '0.2.0'), /valid HEAD/);
    const git = (...args) => execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
    git('init'); git('config', 'user.email', 'build-test@example.invalid'); git('config', 'user.name', 'Build test');
    fs.writeFileSync(path.join(root, 'source.txt'), 'committed fixture');
    fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.txt\\n');
    git('add', 'source.txt', '.gitignore'); git('commit', '-m', 'Synthetic build fixture');
    const unpackedSource = path.join(root, 'unpacked-source');
    fs.mkdirSync(unpackedSource);
    assert.throws(() => captureDevelopmentBuildIdentity(unpackedSource, config, '0.2.0'), /checkout root/);
    const clean = captureDevelopmentBuildIdentity(root, config, '0.2.0');
    assert.equal(clean.sourceRevision, git('rev-parse', 'HEAD'));
    assert.equal(clean.sourceTree, git('rev-parse', 'HEAD^{tree}'));
    assert.equal(clean.sourceDirty, false);
    fs.writeFileSync(path.join(root, 'ignored.txt'), 'ignored output');
    assert.equal(captureDevelopmentBuildIdentity(root, config, '0.2.0').sourceDirty, false);
    fs.writeFileSync(path.join(root, 'untracked.txt'), 'untracked fixture');
    assert.equal(captureDevelopmentBuildIdentity(root, config, '0.2.0').sourceDirty, true);
    fs.unlinkSync(path.join(root, 'untracked.txt'));
    fs.writeFileSync(path.join(root, 'source.txt'), 'modified fixture');
    const modified = captureDevelopmentBuildIdentity(root, config, '0.2.0');
    assert.equal(modified.sourceDirty, true);
    assert.equal(modified.sourceTree, clean.sourceTree);
    assert.deepEqual(Object.keys(modified).sort(), ['schema', 'channel', 'buildNumber', 'bundleVersion', 'compatibilityVersion', 'sourceRevision', 'sourceTree', 'sourceDirty'].sort());
    const resources = path.join(root, 'resources'); fs.mkdirSync(resources);
    writeDevelopmentBuildIdentity(resources, modified);
    const file = path.join(resources, 'loci-build-identity.json'), bytes = fs.readFileSync(file, 'utf8');
    assert.deepEqual(JSON.parse(bytes), modified);
    assert.equal(bytes.includes(root), false);
    assert.throws(() => writeDevelopmentBuildIdentity(resources, clean), /EEXIST/);
    assert.equal(fs.readFileSync(file, 'utf8'), bytes);
    assert.throws(() => writeDevelopmentBuildIdentity(resources, {...clean, sourceRevision: 'unknown'}), /Malformed/);
    for (const [env, local, expected] of [[{}, false, 'release'], [{}, true, 'development'], [{LOCI_BUILD_CHANNEL:'release'}, true, 'release']]) {
      assert.equal(selectBuildChannel(env, local), expected);
    }
    console.log('Source-bound development identity verified');
  `);
  assert.match(stdout, /Source-bound development identity verified/);
});

test("the real resource hook writes development identity before signing and leaves release packages unmarked", async (t) => {
  const { root } = await fixture(t);
  const source = path.join(root, "loci-engine");
  await mkdir(source);
  // Structural AMD64 fixture only; no worker or application is executed.
  const pe = Buffer.alloc(128);
  pe.write("MZ"); pe.writeUInt32LE(64, 0x3c); pe.write("PE\0\0", 64); pe.writeUInt16LE(0x8664, 68);
  await writeFile(path.join(source, "loci-engine.exe"), pe);
  for (const channel of ["development", "release"]) {
    const buildPath = path.join(root, channel);
    const resources = path.join(buildPath, "resources");
    await mkdir(path.join(resources, "loci-engine"), { recursive: true });
    await writeFile(path.join(resources, "loci-engine", "loci-engine.exe"), pe);
    await writeFile(path.join(buildPath, "LICENSE"), "Synthetic Electron notice");
    await writeFile(path.join(buildPath, "LICENSES.chromium.html"), "Synthetic Chromium notice");
    await inspectForgeConfig(`
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import path from 'node:path';
      import {execFileSync} from 'node:child_process';
      process.argv.push('package', '--platform=win32');
      const {default: config} = await import(${JSON.stringify(forgeConfigUrl)});
      const icon = config.packagerConfig.icon;
      assert.equal(path.basename(icon), 'Loci.ico');
      const iconBytes = fs.readFileSync(icon);
      assert.equal(iconBytes.readUInt16LE(0), 0);
      assert.equal(iconBytes.readUInt16LE(2), 1);
      const sizes = Array.from({length: iconBytes.readUInt16LE(4)}, (_, i) => iconBytes[6 + 16 * i] || 256);
      assert.ok([16, 32, 48, 256].every(size => sizes.includes(size)));
      const installer = config.makers.find(maker => maker.name === 'squirrel');
      await installer.prepareConfig('x64');
      assert.equal(installer.config.setupIcon, icon);
      const build = JSON.parse(fs.readFileSync(new URL(${JSON.stringify(new URL("../development-build.json", import.meta.url).href)}), 'utf8'));
      assert.equal(installer.config.version, '0.2.' + build.buildNumber);
      const maker = Object.getPrototypeOf(Object.getPrototypeOf(installer));
      const originalMake = maker.make;
      const originalPackage = Object.freeze({ name: 'loci-desktop', version: '0.2.0' });
      try {
        maker.make = async options => options.packageJSON;
        const nuget = await installer.make({ packageJSON: originalPackage });
        assert.equal(nuget.version, installer.config.version);
        assert.equal(nuget.name, originalPackage.name);
        assert.equal(originalPackage.version, '0.2.0');
      } finally {
        maker.make = originalMake;
      }
      const buildPath = ${JSON.stringify(buildPath)};
      await config.packagerConfig.afterCopyExtraResources[0]({buildPath, platform: 'win32', arch: 'x64', electronVersion: '44.0.0'});
      const file = path.join(buildPath, 'resources', 'loci-build-identity.json');
      const marked = config.packagerConfig.sanitizePackageJson[0]({version: '0.2.0'});
      if (process.env.LOCI_BUILD_CHANNEL === 'development') {
        const expected = JSON.parse(fs.readFileSync(new URL(${JSON.stringify(new URL("../development-build.json", import.meta.url).href)}), 'utf8'));
        const identity = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.equal(identity.schema, marked.lociBuildIdentity);
        assert.equal(identity.buildNumber, expected.buildNumber);
        assert.equal(identity.bundleVersion, config.packagerConfig.buildVersion);
        assert.equal(identity.compatibilityVersion, marked.version);
        assert.equal(identity.sourceRevision, execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim());
        assert.equal(typeof identity.sourceDirty, 'boolean');
      } else {
        assert.equal(fs.existsSync(file), false);
        assert.equal(marked.lociBuildIdentity, undefined);
      }
    `, "", { LOCI_WINDOWS_PACKAGE_MODE: "unsigned-local", LOCI_BUILD_CHANNEL: channel, LOCI_ENGINE_RESOURCE: source });
  }
});

test("loads the ESM Forge config with fail-closed ad-hoc signing options", async () => {
  const { stdout } = await inspectForgeConfig(`
    import assert from 'node:assert/strict';
    const {default: config} = await import(${JSON.stringify(forgeConfigUrl)});
    const sign = config.packagerConfig.osxSign;
    assert.equal(sign.identity, '-');
    assert.equal(sign.continueOnError, false);
    assert.equal(sign.strictVerify, true);
    assert.equal(sign.preAutoEntitlements, false);
    const worker = sign.optionsForFile('/Loci.app/Contents/Resources/loci-engine/loci-engine');
    const desktop = sign.optionsForFile('/Loci.app/Contents/MacOS/Loci');
    assert.match(worker.entitlements, /assets[/\\\\]entitlements[/\\\\]empty\\.plist$/);
    assert.match(desktop.entitlements, /assets[/\\\\]entitlements[/\\\\]jit\\.plist$/);
    assert.equal(worker.hardenedRuntime, false);
    assert.equal(worker.timestamp, 'none');
    const {api} = await import('@electron-forge/core');
    assert.equal(typeof api.package, 'function');
    console.log('ESM config and packaging API verified');
  `);
  assert.match(stdout, /ESM config and packaging API verified/);
});

test("the Packager 20 resource hook rejects a missing worker through its object contract", async (t) => {
  const { root } = await fixture(t);
  const { stdout } = await inspectForgeConfig(`
    import assert from 'node:assert/strict';
    const {default: config} = await import(${JSON.stringify(forgeConfigUrl)});
    const hook = config.packagerConfig.afterCopyExtraResources[0];
    assert.throws(() => hook({ buildPath: ${JSON.stringify(root)}, electronVersion: '44.0.0', platform: 'darwin', arch: 'arm64' }),
      /bundled Loci engine is missing/);
    console.log('Missing worker rejected');
  `);
  assert.match(stdout, /Missing worker rejected/);
});

test("ESM config still rejects unsupported signing modes and unsigned macOS resources", async () => {
  await assert.rejects(inspectForgeConfig(`await import(${JSON.stringify(forgeConfigUrl)});`, "unsupported"),
    /Unsupported LOCI_MAC_SIGN_MODE/);
  const { stdout } = await inspectForgeConfig(`
    import assert from 'node:assert/strict';
    const {default: config} = await import(${JSON.stringify(forgeConfigUrl)});
    assert.throws(() => config.packagerConfig.afterCopyExtraResources[0]({ buildPath: '.', electronVersion: '44.0.0', platform: 'darwin', arch: 'arm64' }),
      /Unsigned macOS packages are disabled/);
    console.log('Unsigned resources rejected');
  `, "");
  assert.match(stdout, /Unsigned resources rejected/);
});

test("owns the canonical worker copy, preserves nested resources and rejects a repeated copy", async (t) => {
  const { root } = await fixture(t);
  const source = path.join(root, "worker-input");
  const resources = path.join(root, "package", "Loci.app", "Contents", "Resources");
  await mkdir(path.join(source, "_internal", "lib"), { recursive: true });
  await mkdir(path.join(source, "_internal", "empty"));
  await mkdir(path.join(source, "empty"));
  await mkdir(resources, { recursive: true });
  await writeFile(path.join(source, "loci-engine"), "worker fixture");
  await chmod(path.join(source, "loci-engine"), 0o755);
  const sourceLibrary = path.join(source, "_internal", "lib", "data.dylib");
  await writeFile(sourceLibrary, "library fixture");
  await symlink("lib/data.dylib", path.join(source, "_internal", "alias.dylib"));
  await symlink("lib", path.join(source, "_internal", "alias-dir"));
  const { stdout } = await inspectForgeConfig(`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    process.argv.push('package');
    const {copyEngineResource, default: config} = await import(${JSON.stringify(forgeConfigUrl)});
    assert.deepEqual(config.packagerConfig.extraResource, []);
    await config.packagerConfig.beforeCopyExtraResources[0]({ buildPath: ${JSON.stringify(path.join(root, "package"))}, platform: 'darwin', arch: 'arm64', electronVersion: '44.0.0' });
    const destination = path.join(${JSON.stringify(resources)}, 'loci-engine');
    const sentinel = path.join(destination, 'sentinel');
    fs.writeFileSync(sentinel, 'retained destination');
    assert.throws(() => copyEngineResource(${JSON.stringify(source)}, destination), /EEXIST/);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'retained destination');
    assert.equal(fs.readFileSync(path.join(destination, 'loci-engine'), 'utf8'), 'worker fixture');
    console.log('Worker copied by owned hook');
  `, "adhoc-local", { LOCI_ENGINE_RESOURCE: source });
  assert.match(stdout, /Worker copied by owned hook/);
  const copied = path.join(resources, "loci-engine");
  assert.equal(await readlink(path.join(copied, "_internal", "alias.dylib")), "lib/data.dylib");
  assert.equal(await readlink(path.join(copied, "_internal", "alias-dir")), "lib");
  assert.deepEqual(await readdir(path.join(copied, "empty")), []);
  assert.deepEqual(await readdir(path.join(copied, "_internal", "empty")), []);
  assert.equal(await readFile(path.join(copied, "_internal", "alias.dylib"), "utf8"), "library fixture");
  assert.equal(await readFile(path.join(copied, "_internal", "alias-dir", "data.dylib"), "utf8"), "library fixture");
  await writeFile(path.join(copied, "_internal", "lib", "data.dylib"), "independent copied bytes");
  assert.equal(await readFile(sourceLibrary, "utf8"), "library fixture");
  assert.equal(await readFile(path.join(source, "loci-engine"), "utf8"), "worker fixture");
  assert.equal(await readlink(path.join(source, "_internal", "alias.dylib")), "lib/data.dylib");
  assert.equal(await readlink(path.join(source, "_internal", "alias-dir")), "lib");
  assert.equal(await readFile(path.join(source, "_internal", "alias-dir", "data.dylib"), "utf8"), "library fixture");
  assert.equal(await readFile(path.join(copied, "_internal", "alias-dir", "data.dylib"), "utf8"), "independent copied bytes");
});

test("rejects absolute, escaping, dangling and cyclic source links before creating a destination", async (t) => {
  const { root } = await fixture(t);
  const { stdout } = await inspectForgeConfig(`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    const {copyEngineResource} = await import(${JSON.stringify(forgeConfigUrl)});
    const root = ${JSON.stringify(root)};
    fs.writeFileSync(path.join(root, 'outside'), 'external fixture');
    for (const fault of ['absolute', 'escape', 'dangling', 'cycle', 'directory-cycle']) {
      const source = path.join(root, fault), destination = path.join(root, fault + '-copy');
      fs.mkdirSync(source);
      if (fault === 'cycle') {
        fs.symlinkSync('b', path.join(source, 'a')); fs.symlinkSync('a', path.join(source, 'b'));
      } else if (fault === 'directory-cycle') {
        fs.mkdirSync(path.join(source, 'a')); fs.mkdirSync(path.join(source, 'b'));
        fs.symlinkSync('../b', path.join(source, 'a', 'other'));
        fs.symlinkSync('../a', path.join(source, 'b', 'other'));
      } else fs.symlinkSync(fault === 'absolute' ? path.join(root, 'outside') : fault === 'escape' ? '../outside' : 'missing', path.join(source, 'link'));
      assert.throws(() => copyEngineResource(source, destination), /relative|escapes|dangling|cyclic/);
      assert.equal(fs.existsSync(destination), false);
    }
    const sourceLink = path.join(root, 'source-link');
    fs.symlinkSync('dangling', sourceLink);
    assert.throws(() => copyEngineResource(sourceLink, path.join(root, 'source-link-copy')), /plain directory/);
    console.log('Unsafe source links rejected');
  `);
  assert.match(stdout, /Unsafe source links rejected/);
});

test("refuses occupied and symlinked copy destinations without changing existing data", async (t) => {
  const { root } = await fixture(t);
  const { stdout } = await inspectForgeConfig(`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    const {copyEngineResource, default: config} = await import(${JSON.stringify(forgeConfigUrl)});
    const root = ${JSON.stringify(root)}, source = path.join(root, 'source');
    fs.mkdirSync(source); fs.writeFileSync(path.join(source, 'data'), 'source fixture');
    const existing = path.join(root, 'existing'), file = path.join(root, 'file'), link = path.join(root, 'link');
    fs.mkdirSync(existing); fs.writeFileSync(path.join(existing, 'sentinel'), 'retained');
    fs.writeFileSync(file, 'retained'); fs.symlinkSync('missing', link);
    for (const destination of [existing, file, link]) assert.throws(() => copyEngineResource(source, destination), /EEXIST/);
    assert.equal(fs.readFileSync(path.join(existing, 'sentinel'), 'utf8'), 'retained');
    assert.equal(fs.readFileSync(file, 'utf8'), 'retained'); assert.equal(fs.readlinkSync(link), 'missing');
    const parent = path.join(root, 'parent-link'); fs.symlinkSync(existing, parent);
    assert.throws(() => copyEngineResource(source, path.join(parent, 'copy')), /parent must be a plain directory/);
    assert.deepEqual(fs.readdirSync(existing), ['sentinel']);
    const build = path.join(root, 'build'); fs.mkdirSync(path.join(build, 'Loci.app', 'Contents'), {recursive: true});
    fs.symlinkSync(existing, path.join(build, 'Loci.app', 'Contents', 'Resources'));
    assert.throws(() => config.packagerConfig.beforeCopyExtraResources[0]({ buildPath: build, platform: 'darwin', arch: 'arm64', electronVersion: '44.0.0' }), /destination escapes/);
    assert.deepEqual(fs.readdirSync(existing), ['sentinel']);
    console.log('Unsafe copy destinations rejected');
  `);
  assert.match(stdout, /Unsafe copy destinations rejected/);
});

test("retains failed staging and logs while releasing its own lock", async (t) => {
  const { root, paths } = await fixture(t);
  await assert.rejects(
    packageLocalMac({
      repositoryRoot: root,
      platform: "darwin",
      packageApi: async ({ outDir }) => {
        await mkdir(outDir, { recursive: true });
        await writeFile(path.join(outDir, "partial.txt"), "inspect me");
        throw new Error("mock packaging failure");
      },
    }),
    /mock packaging failure/,
  );
  assert.equal(await readFile(path.join(paths.staging, "partial.txt"), "utf8"), "inspect me");
  const logs = await readdir(paths.logs);
  assert.equal(logs.length, 1);
  assert.match(await readFile(path.join(paths.logs, logs[0]), "utf8"), /mock packaging failure/);
  await assert.rejects(readFile(path.join(paths.lock, "owner.json")), /ENOENT/);
});

test("does not remove a lock whose ownership token changed", async (t) => {
  const { paths } = await fixture(t);
  const owner = await acquirePackageLock(paths);
  await writeFile(path.join(paths.lock, "owner.json"), '{"token":"another-attempt"}\n');
  assert.equal(await releasePackageLock(paths, owner), false);
  assert.match(await readFile(path.join(paths.lock, "owner.json"), "utf8"), /another-attempt/);
});

test("refuses a concurrent packaging lock without stealing it", async (t) => {
  const { paths } = await fixture(t);
  const owner = await acquirePackageLock(paths, { purpose: "first test attempt" });
  await assert.rejects(acquirePackageLock(paths), /already locked.*first test attempt/s);
  assert.equal(JSON.parse(await readFile(path.join(paths.lock, "owner.json"), "utf8")).token, owner.token);
});

test("refuses symlinked .loci and builds ancestors before writing outside", async (t) => {
  for (const relativeLink of [".loci", path.join(".loci", "builds")]) {
    await t.test(relativeLink, async (child) => {
      const { root } = await fixture(child);
      const outside = await mkdtemp(path.join(os.tmpdir(), "loci-package-outside-test-"));
      child.after(() => rm(outside, { recursive: true, force: true }));
      const link = path.join(root, relativeLink);
      await mkdir(path.dirname(link), { recursive: true });
      await symlink(outside, link);
      let called = false;
      await assert.rejects(
        packageLocalMac({
          repositoryRoot: root,
          packageApi: async () => (called = true),
          platform: "darwin",
        }),
        /not a real directory/,
      );
      assert.equal(called, false);
      assert.deepEqual(await readdir(outside), []);
    });
  }
});

test("refuses a symlinked packaging lock without reading through it", async (t) => {
  const { paths } = await fixture(t);
  const outside = await mkdtemp(path.join(os.tmpdir(), "loci-package-lock-target-test-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(paths.builds, { recursive: true });
  await writeFile(path.join(outside, "owner.json"), '{"token":"outside"}\n');
  await symlink(outside, paths.lock);
  await assert.rejects(acquirePackageLock(paths), /symbolic link/);
  assert.match(await readFile(path.join(outside, "owner.json"), "utf8"), /outside/);
});
