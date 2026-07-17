const expectedRuntime = process.argv[2];
const bundledRuntime = process.argv[3];
if (!expectedRuntime || !bundledRuntime) {
  console.error("usage: ps -axo pid=,command= | check-process.mjs /exact/runtime /exact/bundled-runtime");
  process.exit(64);
}

let input = "";
for await (const chunk of process.stdin) input += chunk;

const processes = input
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => {
    const separator = line.indexOf(" ");
    if (separator < 0) return null;
    const pid = Number(line.slice(0, separator));
    const command = line.slice(separator + 1).trim();
    return { line, pid, command };
  })
  .filter(Boolean)
  .filter(({ pid }) => pid !== process.pid);

const hasAppServerArgument = (command) => /(?:^|\s)app-server(?:\s|$)/.test(command);
const usesExpectedRuntime = (command) => (
  command.startsWith(`${expectedRuntime} `) && hasAppServerArgument(command.slice(expectedRuntime.length + 1))
);
const customRuntimeDirectory = expectedRuntime.slice(0, expectedRuntime.lastIndexOf("/") + 1);
const usesConflictingDesktopRuntime = (command) => {
  if (!hasAppServerArgument(command)) return false;
  if (command.startsWith(`${bundledRuntime} `)) return true;
  return command.startsWith(`${customRuntimeDirectory}codex-fable-runtime-`) && !command.startsWith(`${expectedRuntime} `);
};
const expected = processes.filter(({ command }) => usesExpectedRuntime(command));
const unexpected = processes.filter(({ command }) => usesConflictingDesktopRuntime(command));

if (expected.length !== 1 || unexpected.length !== 0) {
  console.error(
    `Expected exactly one patched app-server process and no others; found ${expected.length} expected and ${unexpected.length} unexpected`,
  );
  for (const { line } of unexpected) console.error(`Unexpected app-server: ${line}`);
  process.exit(1);
}

console.log(`Desktop app-server: ${expected[0].line}`);
