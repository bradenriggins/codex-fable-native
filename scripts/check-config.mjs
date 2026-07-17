import fs from "node:fs";
import path from "node:path";
import { inlineTableHasDirectKey, scanToml } from "./toml-structure.mjs";

const configPath = process.argv[2];
if (!configPath) {
  console.error("usage: check-config.mjs /path/to/config.toml");
  process.exit(64);
}

const codexHome = path.dirname(path.resolve(configPath));
const rolePath = path.join(codexHome, "agents/fable.toml");
const catalogPath = path.join(codexHome, "agents/fable-model-catalog.json");

const text = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
const structure = scanToml(text);
const forbidden = [
  ["model_providers", "fable_subscription"],
  ["agents", "fable"],
];

function startsWithPath(candidate, prefix) {
  return prefix.every((segment, index) => candidate[index] === segment);
}

const persistentSection = structure.sections.find((section) =>
  forbidden.some((prefix) => startsWithPath(section.path, prefix)),
);
const assignments = structure.rootEntries.map((entry) => ({ entry, path: entry.path }));
for (const section of structure.sections) {
  for (const entry of section.entries) assignments.push({ entry, path: [...section.path, ...entry.path] });
}
const persistentAssignment = assignments.find(({ entry, path: assignmentPath }) =>
  forbidden.some((prefix) => startsWithPath(assignmentPath, prefix)) ||
  (assignmentPath.length === 1 && assignmentPath[0] === "agents" &&
    entry.oneLine && inlineTableHasDirectKey(entry.value, "fable")) ||
  (assignmentPath.length === 1 && assignmentPath[0] === "model_providers" &&
    entry.oneLine && inlineTableHasDirectKey(entry.value, "fable_subscription")),
);
if (persistentSection || persistentAssignment) {
  throw new Error(
    "base config must not persist model_providers.fable_subscription or agents.fable; the runtime guard injects them only for the attested patched runtime",
  );
}

const roleText = fs.readFileSync(rolePath, "utf8");
const requiredRoleLines = [
  'model = "fable-native"',
  'model_provider = "fable_subscription"',
  'model_reasoning_effort = "high"',
  'model_catalog_json = "./fable-model-catalog.json"',
  'approval_policy = "never"',
  "allow_login_shell = false",
  'default_permissions = "fable_review"',
  '[shell_environment_policy]',
  'inherit = "core"',
  'ignore_default_excludes = false',
  "set = {}",
  "include_only = []",
  "experimental_use_profile = false",
  '[permissions.fable_review.filesystem]',
  '":minimal" = "read"',
  '":workspace_roots" = "read"',
  '[permissions.fable_review.network]',
  "enabled = false",
];
for (const line of requiredRoleLines) {
  if (!roleText.split("\n").includes(line)) throw new Error(`Fable role missing exact line: ${line}`);
}
if (/^\s*sandbox_mode\s*=/m.test(roleText)) {
  throw new Error("Fable role must use the project-scoped permission profile, not legacy sandbox_mode");
}
for (const pattern of ["CODEX_FABLE_NATIVE_*", "ANTHROPIC_*", "CLAUDE_CODE_*", "*API_KEY*"]) {
  if (!roleText.includes(`"${pattern}"`)) throw new Error(`Fable shell policy does not exclude ${pattern}`);
}

const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
if (!Array.isArray(catalog.models) || catalog.models.length !== 1) {
  throw new Error("Fable model catalog must contain exactly one model");
}
const [model] = catalog.models;
if (model.slug !== "fable-native" || model.shell_type !== "unified_exec" || model.tool_mode !== "direct") {
  throw new Error("Fable model catalog must pin fable-native with unified_exec/direct tool semantics");
}
if (model.supports_parallel_tool_calls !== false || model.supports_search_tool !== false) {
  throw new Error("Fable model catalog unexpectedly broadens its tool surface");
}

console.log("Base Codex config is stock-owned; installed Fable assets are attested separately");
