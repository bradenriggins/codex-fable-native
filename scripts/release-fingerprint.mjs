import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isSafeRelativePath } from "./compatibility-manifest.mjs";

const [verifiedManifestPath, releaseRoot, ...extraPaths] = process.argv.slice(2);
if (!verifiedManifestPath || !releaseRoot) throw new Error("usage: release-fingerprint.mjs VERIFIED_MANIFEST RELEASE_ROOT [EXTRA_PATH ...]");
const manifest = JSON.parse(fs.readFileSync(verifiedManifestPath, "utf8"));
if (!Array.isArray(manifest.assets)) throw new Error("cached verified manifest has no assets");
const canonicalRoot = fs.realpathSync(releaseRoot);
const records = [];
for (const asset of manifest.assets) {
  if (!isSafeRelativePath(asset.path)) throw new Error(`unsafe cached asset path: ${asset.path}`);
  const candidate = path.join(canonicalRoot, ...asset.path.split("/"));
  const parent = fs.realpathSync(path.dirname(candidate));
  if (parent !== canonicalRoot && !parent.startsWith(`${canonicalRoot}${path.sep}`)) throw new Error(`cached asset escapes release root: ${asset.path}`);
  const stat = fs.lstatSync(candidate, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`cached asset is not a regular file: ${asset.path}`);
  records.push([asset.path, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs, stat.mode & 0o777n].join(":"));
}
for (const extra of extraPaths) {
  const stat = fs.statSync(extra, { bigint: true });
  records.push(["@extra", path.resolve(extra), stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs, stat.mode & 0o777n].join(":"));
}
process.stdout.write(`${crypto.createHash("sha256").update(`${records.join("\n")}\n`).digest("hex")}\n`);
