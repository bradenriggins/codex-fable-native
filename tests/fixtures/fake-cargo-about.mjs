#!/usr/bin/env node

import fs from "node:fs";

if (process.argv[2] === "--version") {
  process.stdout.write(`${process.env.FABLE_FAKE_CARGO_ABOUT_VERSION ?? "cargo-about 0.9.1"}\n`);
  process.exit(0);
}

if (process.argv[2] !== "generate") {
  process.stderr.write("unexpected fake cargo-about command\n");
  process.exit(64);
}

const args = process.argv.slice(3);
for (const required of ["--config", "--manifest-path", "--target", "--locked", "--offline", "--fail", "--format", "--output-file"]) {
  if (!args.includes(required)) {
    process.stderr.write(`missing cargo-about argument: ${required}\n`);
    process.exit(64);
  }
}
const outputIndex = args.indexOf("--output-file");
const report = process.env.FABLE_FAKE_CARGO_ABOUT_REPORT;
if (!report || outputIndex === -1 || !args[outputIndex + 1]) {
  process.stderr.write("fake cargo-about report or output is missing\n");
  process.exit(64);
}
if (process.env.FABLE_FAKE_CARGO_ABOUT_KIT_ROOT) {
  const config = args[args.indexOf("--config") + 1];
  const template = args.at(-1);
  const expectedConfig = `${process.env.FABLE_FAKE_CARGO_ABOUT_KIT_ROOT}/release/cargo-about-0.9.1.toml`;
  const expectedTemplate = `${process.env.FABLE_FAKE_CARGO_ABOUT_KIT_ROOT}/release/cargo-about-0.9.1.hbs`;
  if (config !== expectedConfig || template !== expectedTemplate) {
    process.stderr.write(`cargo-about inputs escaped the selected kit root: ${config} ${template}\n`);
    process.exit(64);
  }
}
fs.copyFileSync(report, args[outputIndex + 1]);
