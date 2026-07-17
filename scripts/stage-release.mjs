import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isSafeRelativePath, validateManifest, verifyAssets } from "./compatibility-manifest.mjs";

const [verifiedJson, sourceRoot, destination] = process.argv.slice(2);
if (!verifiedJson || !sourceRoot || !destination) throw new Error("usage: stage-release.mjs VERIFIED_JSON SOURCE_ROOT DESTINATION");
const manifest = validateManifest(JSON.parse(fs.readFileSync(verifiedJson, "utf8")));
verifyAssets(manifest, sourceRoot, { checkMode: false });
if (fs.existsSync(destination)) throw new Error("release staging destination already exists");
fs.mkdirSync(destination, { recursive: false, mode: 0o700 });
for (const asset of manifest.assets) {
  if (!isSafeRelativePath(asset.path)) throw new Error(`unsafe asset path: ${asset.path}`);
  const source = path.join(sourceRoot, ...asset.path.split("/"));
  const target = path.join(destination, ...asset.path.split("/"));
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(target, Number.parseInt(asset.mode, 8));
  const actual = crypto.createHash("sha256").update(fs.readFileSync(target)).digest("hex");
  if (actual !== asset.sha256) throw new Error(`staged checksum mismatch: ${asset.path}`);
}
process.stdout.write(`${manifest.release_serial}\n`);
