import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";

function readZipEntry(zipPath, targetName) {
  const buf = readFileSync(zipPath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`Invalid VSIX zip (missing EOCD): ${zipPath}`);
  const total = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < total; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeader = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    if (name === targetName) {
      const localNameLen = buf.readUInt16LE(localHeader + 26);
      const localExtraLen = buf.readUInt16LE(localHeader + 28);
      const dataStart = localHeader + 30 + localNameLen + localExtraLen;
      const payload = buf.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return payload.toString("utf8");
      if (method === 8) return inflateRawSync(payload).toString("utf8");
      throw new Error(`Unsupported VSIX compression method ${method} for ${targetName}`);
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`Entry ${targetName} not found in ${zipPath}`);
}

const args = process.argv.slice(2);
const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
const isOfficial = pkg.name === "zcode-desktop-chat";
let expectPreRelease = false;
if (isOfficial) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(pkg.version || ""));
  if (!match) {
    console.error(`[package] Official identity requires a plain X.Y.Z version (got ${pkg.version}).`);
    process.exit(1);
  }
  expectPreRelease = Number(match[2]) % 2 === 1;
  const hasFlag = args.includes("--pre-release");
  if (expectPreRelease && !hasFlag) {
    console.error(`[package] Preview version ${pkg.version} (odd minor) must be packaged with --pre-release.`);
    process.exit(1);
  }
  if (!expectPreRelease && hasFlag) {
    console.error(`[package] Stable version ${pkg.version} (even minor) must NOT be packaged with --pre-release.`);
    process.exit(1);
  }
}

const require = createRequire(import.meta.url);
const vsceDir = dirname(require.resolve("@vscode/vsce/package.json"));
const env = { ...process.env };
if (isOfficial) env.ZCODE_RELEASE_CHECK = "1";
const result = spawnSync(process.execPath, [resolve(vsceDir, "vsce"), "package",
  "--no-dependencies", "--no-rewrite-relative-links", "--allow-missing-repository",
  ...args], { stdio: "inherit", env });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

if (isOfficial) {
  let outPath = "";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if ((arg === "--out" || arg === "-o") && args[i + 1]) {
      outPath = args[i + 1];
      break;
    }
    if (arg.startsWith("--out=")) {
      outPath = arg.slice("--out=".length);
      break;
    }
    if (arg.startsWith("-o=")) {
      outPath = arg.slice("-o=".length);
      break;
    }
  }
  const vsixPath = resolve(outPath || `${pkg.name}-${pkg.version}.vsix`);
  const manifest = readZipEntry(vsixPath, "extension.vsixmanifest");
  const hasPreRelease = /<Property\b[^>]*Id=["']Microsoft\.VisualStudio\.Code\.PreRelease["'][^>]*Value=["']true["']/i.test(manifest);
  if (hasPreRelease !== expectPreRelease) {
    console.error(`[package] extension.vsixmanifest PreRelease=${hasPreRelease} does not match expected ${expectPreRelease} for ${pkg.version}.`);
    process.exit(1);
  }
  console.log(`[package] Verified extension.vsixmanifest PreRelease=${hasPreRelease} for ${pkg.version}.`);
}
