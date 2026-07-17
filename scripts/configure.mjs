import fs from "node:fs";
import path from "node:path";
import { inlineTableHasDirectKey, scanToml } from "./toml-structure.mjs";

const requestedPath = process.argv[2];
if (!requestedPath) {
  console.error("usage: configure.mjs /path/to/config.toml");
  process.exit(64);
}

if (!fs.existsSync(requestedPath)) {
  console.log("Base Codex config is absent; no changes made");
  process.exit(0);
}

const metadata = fs.lstatSync(requestedPath);
const configPath = metadata.isSymbolicLink() ? fs.realpathSync(requestedPath) : requestedPath;
const text = fs.readFileSync(configPath, "utf8");
const structure = scanToml(text);

const targets = [
  {
    path: ["model_providers", "fable_subscription"],
    variants: [
      new Map([
        ["name", '"Fable subscription bridge"'],
        ["base_url", '"http://127.0.0.1:42117/v1"'],
        ["wire_api", '"responses"'],
        ["requires_openai_auth", "false"],
      ]),
      new Map([
        ["name", '"Fable subscription bridge"'],
        ["base_url", '"http://127.0.0.1:42117/v1"'],
        ["wire_api", '"responses"'],
        ["requires_openai_auth", "false"],
        ["env_http_headers", '{ "X-Codex-Fable-Native-Token" = "CODEX_FABLE_NATIVE_TOKEN" }'],
      ]),
    ],
  },
  {
    path: ["agents", "fable"],
    variants: [
      new Map([
        [
          "description",
          '"Fable 5 at max effort through the signed-in Claude Max binary; read-only and Codex-tool mediated."',
        ],
        ["config_file", '"./agents/fable.toml"'],
        ["nickname_candidates", '[ "Fable" ]'],
      ]),
    ],
  },
];

function startsWithPath(candidate, prefix) {
  return prefix.every((segment, index) => candidate[index] === segment);
}

function fullAssignments() {
  const assignments = structure.rootEntries.map((entry) => ({ entry, path: entry.path }));
  for (const section of structure.sections) {
    for (const entry of section.entries) {
      assignments.push({ entry, path: [...section.path, ...entry.path] });
    }
  }
  return assignments;
}

const relevantSections = structure.sections.filter((section) =>
  targets.some((target) => startsWithPath(section.path, target.path)),
);
const relevantAssignments = fullAssignments().filter(({ path: assignmentPath }) =>
  targets.some((target) => startsWithPath(assignmentPath, target.path)),
);
const inlineParentCollision = fullAssignments().some(({ entry, path: assignmentPath }) =>
  (assignmentPath.length === 1 && assignmentPath[0] === "agents" &&
    entry.oneLine && inlineTableHasDirectKey(entry.value, "fable")) ||
  (assignmentPath.length === 1 && assignmentPath[0] === "model_providers" &&
    entry.oneLine && inlineTableHasDirectKey(entry.value, "fable_subscription")),
);

if (relevantSections.length === 0 && relevantAssignments.length === 0 && !inlineParentCollision) {
  console.log("Base Codex config has no persistent Fable overlay; no changes made");
  process.exit(0);
}

function exactSection(target) {
  const sections = structure.sections.filter(
    (section) =>
      section.path.length === target.path.length && startsWithPath(section.path, target.path),
  );
  if (sections.length !== 1 || sections[0].kind !== "table") return null;
  const section = sections[0];
  for (const entries of target.variants) {
    if (section.entries.length !== entries.size) continue;
    const observed = new Set();
    let matches = true;
    for (const entry of section.entries) {
      if (
        entry.path.length !== 1 ||
        observed.has(entry.path[0]) ||
        !entry.oneLine ||
        entries.get(entry.path[0]) !== entry.value
      ) {
        matches = false;
        break;
      }
      observed.add(entry.path[0]);
    }
    if (matches) return { section, entryCount: entries.size };
  }
  return null;
}

const legacySections = targets.map(exactSection);
const exactAssignmentCount = legacySections.reduce(
  (count, result) => count + (result?.entryCount || 0),
  0,
);
if (
  legacySections.some((section) => section === null) ||
  inlineParentCollision ||
  relevantSections.length !== targets.length ||
  relevantAssignments.length !== exactAssignmentCount
) {
  throw new Error(
    "unrecognized Fable configuration collision; remove or rename it manually before installing",
  );
}

const removedLines = new Set();
for (const section of legacySections) {
  removedLines.add(section.section.start);
  for (const entry of section.section.entries) removedLines.add(entry.line);
}
const migrated = structure.lines
  .filter((_, index) => !removedLines.has(index))
  .join("\n") + "\n";
const mode = fs.statSync(configPath).mode & 0o777;
const temporary = path.join(path.dirname(configPath), `.${path.basename(configPath)}.${process.pid}.tmp`);
fs.writeFileSync(temporary, migrated, { mode });
fs.renameSync(temporary, configPath);
console.log("Migrated recognized legacy Fable sections; stock Codex settings were not changed");
