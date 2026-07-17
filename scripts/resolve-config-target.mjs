import fs from "node:fs";
import path from "node:path";

const input = process.argv[2];
if (!input || !path.isAbsolute(input)) {
  throw new Error("usage: resolve-config-target.mjs /absolute/path/to/config.toml");
}

let metadata;
try {
  metadata = fs.lstatSync(input);
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
  if (!fs.statSync(path.dirname(input)).isDirectory()) throw error;
  process.stdout.write(`${input}\n`);
  process.exit(0);
}
if (!metadata.isSymbolicLink()) {
  process.stdout.write(`${input}\n`);
  process.exit(0);
}

const target = fs.realpathSync.native ? fs.realpathSync.native(input) : fs.realpathSync(input);
if (!fs.statSync(target).isFile()) throw new Error("config.toml symlink must resolve to a regular file");
process.stdout.write(`${target}\n`);
