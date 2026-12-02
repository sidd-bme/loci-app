import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import test from "node:test";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const adapter = require.resolve("./node-gyp-tar-compat");
const { extract } = require(adapter);
const { create } = createRequire(adapter)("tar-upstream");
const runNode = promisify(execFile);

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "loci-gyp-tar-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archiveRoot = `node-v${process.versions.node}`;
  const contents = new Map([
    ["include/node/node.h", "/* synthetic header */\n"],
    ["include/node/common.gypi", "{}\n"],
    ["include/node/ignored.txt", "not a build input\n"],
  ]);
  await mkdir(path.join(root, archiveRoot, "include", "node"), { recursive: true });
  for (const [name, value] of contents) await writeFile(path.join(root, archiveRoot, name), value);
  const archive = path.join(root, `${archiveRoot}-headers.tar.gz`);
  await create({ file: archive, cwd: root, gzip: true, portable: true }, [archiveRoot]);
  return { root, archive, archiveRoot, contents };
}

test("the adapter forwards source errors after tar reaches the archive terminator", async (t) => {
  const { root, archiveRoot } = await fixture(t);
  const tarPath = path.join(root, "ordinary.tar");
  await create({ file: tarPath, cwd: root, portable: true }, [archiveRoot]);
  const bytes = await readFile(tarPath);
  const cwd = path.join(root, "streamed");
  await mkdir(cwd);
  const lateError = new Error("source stream ended with an error");
  async function* download() {
    yield bytes;
    throw lateError;
  }
  await assert.rejects(pipeline(download(), extract({ cwd, strip: 1 })), (error) => error === lateError);
});

test("node-gyp installs local or streamed headers and rolls back a bad checksum", async (t) => {
  const { root, archive, archiveRoot, contents } = await fixture(t);
  const archiveName = path.basename(archive);
  const archiveBytes = await readFile(archive);
  const nodeLib = Buffer.from("synthetic import library");
  const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const libraries = ["x86", "x64", "arm64"].map((arch) => `win-${arch}/node.lib`);
  const libraryChecksums = libraries.map((file) => `${hash(nodeLib)}  ${file}\n`).join("");
  const server = createServer((request, response) => {
    const [, mode, version, ...parts] = request.url.split("/");
    const file = parts.join("/");
    if ((mode === "valid" || mode === "bad-checksum") && version === `v${process.versions.node}`) {
      if (file === archiveName) return response.end(archiveBytes);
      if (libraries.includes(file)) return response.end(nodeLib);
      if (file === "SHASUMS256.txt") {
        const sum = mode === "bad-checksum" ? "0".repeat(64) : hash(archiveBytes);
        return response.end(`${sum}  ${archiveName}\n${libraryChecksums}`);
      }
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const fromRebuild = createRequire(require.resolve("@electron/rebuild"));
  const nodeGypPackages = [fromRebuild.resolve("node-gyp/package.json")];
  let xmlPackage;
  try {
    xmlPackage = require.resolve("libxmljs2/package.json");
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
  }
  if (xmlPackage) nodeGypPackages.push(createRequire(xmlPackage).resolve("node-gyp/package.json"));
  else await t.test("node-gyp via optional libxmljs2", { skip: "optional libxmljs2 was not installed" }, () => {});

  for (const packageFile of nodeGypPackages) {
    const { version, bin } = require(packageFile);
    await t.test(`node-gyp ${version}`, async () => {
      assert.equal(createRequire(packageFile).resolve("tar"), adapter);
      const executable = path.resolve(path.dirname(packageFile), bin);
      const install = (devdir, endpoint, ...args) => runNode(process.execPath, [
        executable, "install", `--devdir=${devdir}`, `--dist-url=${origin}/${endpoint}`,
        "--noproxy=127.0.0.1", ...args,
      ], { cwd: root, timeout: 15_000 });

      for (const [mode, args] of [["local", [`--tarball=${archive}`]], ["network", []]]) {
        const devdir = path.join(root, version, mode);
        await install(devdir, "valid", ...args);
        const target = path.join(devdir, archiveRoot.slice("node-v".length));
        for (const [file, expected] of contents) {
          if (file.endsWith(".txt")) await assert.rejects(stat(path.join(target, file)), { code: "ENOENT" });
          else assert.equal(await readFile(path.join(target, file), "utf8"), expected);
        }
        if (process.platform === "win32") {
          assert.deepEqual(await readFile(path.join(target, process.arch, "node.lib")), nodeLib);
        }
      }

      const rejected = path.join(root, version, "rejected");
      await assert.rejects(install(rejected, "bad-checksum"), (error) =>
        /local checksum .* not match remote/.test(error.stderr));
      await assert.rejects(stat(path.join(rejected, process.versions.node)), { code: "ENOENT" });
    });
  }
});
