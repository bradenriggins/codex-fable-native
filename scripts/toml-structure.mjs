function fail(message, lineNumber) {
  const suffix = lineNumber === undefined ? "" : ` on line ${lineNumber}`;
  throw new Error(`Cannot safely edit TOML${suffix}: ${message}`);
}

function decodeBasicKey(source, lineNumber) {
  let value = "";
  for (let index = 1; index < source.length - 1; index += 1) {
    const character = source[index];
    if (character !== "\\") {
      value += character;
      continue;
    }
    index += 1;
    const escaped = source[index];
    const replacements = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };
    if (Object.hasOwn(replacements, escaped)) {
      value += replacements[escaped];
      continue;
    }
    const digits = escaped === "u" ? 4 : escaped === "U" ? 8 : 0;
    if (!digits) fail("unsupported escape in a quoted key", lineNumber);
    const hexadecimal = source.slice(index + 1, index + 1 + digits);
    if (!new RegExp(`^[0-9A-Fa-f]{${digits}}$`).test(hexadecimal)) {
      fail("invalid Unicode escape in a quoted key", lineNumber);
    }
    const codePoint = Number.parseInt(hexadecimal, 16);
    if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      fail("invalid Unicode scalar in a quoted key", lineNumber);
    }
    value += String.fromCodePoint(codePoint);
    index += digits;
  }
  return value;
}

function parseKeySegment(source, start, lineNumber) {
  if (source[start] === '"' || source[start] === "'") {
    const quote = source[start];
    let index = start + 1;
    while (index < source.length) {
      if (quote === '"' && source[index] === "\\") {
        index += 2;
        continue;
      }
      if (source[index] === quote) {
        const encoded = source.slice(start, index + 1);
        return {
          value: quote === '"' ? decodeBasicKey(encoded, lineNumber) : encoded.slice(1, -1),
          index: index + 1,
        };
      }
      index += 1;
    }
    fail("unterminated quoted key", lineNumber);
  }
  const match = source.slice(start).match(/^[A-Za-z0-9_-]+/);
  if (!match) return null;
  return { value: match[0], index: start + match[0].length };
}

function parseKeyPath(source, start, lineNumber) {
  const segments = [];
  let index = start;
  while (true) {
    while (/\s/.test(source[index] || "")) index += 1;
    const segment = parseKeySegment(source, index, lineNumber);
    if (!segment) return null;
    segments.push(segment.value);
    index = segment.index;
    while (/\s/.test(source[index] || "")) index += 1;
    if (source[index] !== ".") return { segments, index };
    index += 1;
  }
}

function parseHeader(line, lineNumber) {
  let index = line.search(/\S/);
  if (index < 0 || line[index] !== "[") return null;
  const array = line[index + 1] === "[";
  index += array ? 2 : 1;
  const key = parseKeyPath(line, index, lineNumber);
  if (!key) fail("invalid table header", lineNumber);
  index = key.index;
  const closing = array ? "]]" : "]";
  if (!line.startsWith(closing, index)) fail("invalid table header terminator", lineNumber);
  index += closing.length;
  while (/\s/.test(line[index] || "")) index += 1;
  if (index < line.length && line[index] !== "#") fail("unexpected content after a table header", lineNumber);
  return { path: key.segments, kind: array ? "array" : "table" };
}

function parseAssignment(line, lineNumber) {
  const start = line.search(/\S/);
  if (start < 0 || line[start] === "#") return null;
  const key = parseKeyPath(line, start, lineNumber);
  if (!key) return null;
  let index = key.index;
  while (/\s/.test(line[index] || "")) index += 1;
  if (line[index] !== "=") return null;
  return { path: key.segments, valueStart: index + 1 };
}

function baseline(state) {
  return state.string === null && state.squareDepth === 0 && state.curlyDepth === 0;
}

function scanFragment(fragment, state, lineNumber) {
  let index = 0;
  while (index < fragment.length) {
    if (state.string === "multiline-basic") {
      if (fragment.startsWith('"""', index)) {
        let slashes = 0;
        for (let cursor = index - 1; cursor >= 0 && fragment[cursor] === "\\"; cursor -= 1) slashes += 1;
        if (slashes % 2 === 0) {
          state.string = null;
          index += 3;
          continue;
        }
      }
      index += 1;
      continue;
    }
    if (state.string === "multiline-literal") {
      if (fragment.startsWith("'''", index)) {
        state.string = null;
        index += 3;
      } else {
        index += 1;
      }
      continue;
    }
    if (state.string === "basic") {
      if (fragment[index] === "\\") {
        index += 2;
      } else if (fragment[index] === '"') {
        state.string = null;
        index += 1;
      } else {
        index += 1;
      }
      continue;
    }
    if (state.string === "literal") {
      if (fragment[index] === "'") state.string = null;
      index += 1;
      continue;
    }

    if (fragment[index] === "#") break;
    if (fragment.startsWith('"""', index)) {
      state.string = "multiline-basic";
      index += 3;
      continue;
    }
    if (fragment.startsWith("'''", index)) {
      state.string = "multiline-literal";
      index += 3;
      continue;
    }
    if (fragment[index] === '"') {
      state.string = "basic";
      index += 1;
      continue;
    }
    if (fragment[index] === "'") {
      state.string = "literal";
      index += 1;
      continue;
    }
    if (fragment[index] === "[") state.squareDepth += 1;
    if (fragment[index] === "]") state.squareDepth -= 1;
    if (fragment[index] === "{") state.curlyDepth += 1;
    if (fragment[index] === "}") state.curlyDepth -= 1;
    if (state.squareDepth < 0 || state.curlyDepth < 0) fail("unbalanced container", lineNumber);
    index += 1;
  }
  if (state.string === "basic" || state.string === "literal") fail("unterminated single-line string", lineNumber);
}

function oneLineValue(fragment, lineNumber) {
  const state = { string: null, squareDepth: 0, curlyDepth: 0 };
  let comment = fragment.length;
  let index = 0;
  while (index < fragment.length) {
    if (state.string === "basic") {
      if (fragment[index] === "\\") index += 2;
      else if (fragment[index] === '"') { state.string = null; index += 1; }
      else index += 1;
      continue;
    }
    if (state.string === "literal") {
      if (fragment[index] === "'") state.string = null;
      index += 1;
      continue;
    }
    if (fragment[index] === "#") { comment = index; break; }
    if (fragment.startsWith('"""', index) || fragment.startsWith("'''", index)) return null;
    if (fragment[index] === '"') state.string = "basic";
    else if (fragment[index] === "'") state.string = "literal";
    index += 1;
  }
  if (state.string !== null) fail("unterminated value string", lineNumber);
  return fragment.slice(0, comment).trim();
}

function pathIdentity(path) {
  return JSON.stringify(path);
}

export function expectedPath(name) {
  return name.split(".");
}

export function pathsEqual(left, right) {
  return pathIdentity(left) === pathIdentity(right);
}

export function displayPath(path) {
  return path.join(".");
}

export function scanToml(source) {
  const lines = source.replace(/\n$/, "").split("\n");
  if (lines.length === 1 && lines[0] === "") lines.length = 0;
  const state = { string: null, squareDepth: 0, curlyDepth: 0 };
  const sections = [];
  const rootEntries = [];
  let current = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNumber = index + 1;
    if (baseline(state)) {
      const header = parseHeader(line, lineNumber);
      if (header) {
        if (current) current.end = index;
        current = { ...header, start: index, end: lines.length, entries: [] };
        sections.push(current);
        continue;
      }
      const assignment = parseAssignment(line, lineNumber);
      if (assignment) {
        const valueState = { string: null, squareDepth: 0, curlyDepth: 0 };
        const fragment = line.slice(assignment.valueStart);
        scanFragment(fragment, valueState, lineNumber);
        const entry = {
          path: assignment.path,
          line: index,
          oneLine: baseline(valueState),
          value: baseline(valueState) ? oneLineValue(fragment, lineNumber) : null,
        };
        if (current) current.entries.push(entry);
        else rootEntries.push(entry);
        state.string = valueState.string;
        state.squareDepth = valueState.squareDepth;
        state.curlyDepth = valueState.curlyDepth;
        continue;
      }
      if (!/^\s*(?:#.*)?$/.test(line)) fail("unrecognized top-level statement", lineNumber);
    }
    scanFragment(line, state, lineNumber);
  }
  if (!baseline(state)) fail("file ends inside a multiline value");
  if (current) current.end = lines.length;
  return { lines, rootEntries, sections };
}

export function findSections(structure, name) {
  const path = expectedPath(name);
  return structure.sections.filter((section) => pathsEqual(section.path, path));
}

export function findEntries(section, name) {
  return section.entries.filter((entry) => pathsEqual(entry.path, [name]));
}

export function inlineTableHasDirectKey(value, expectedKey) {
  if (typeof value !== "string" || !value.trimStart().startsWith("{")) return false;
  const source = value.trim();
  let index = 1;
  while (index < source.length) {
    while (/\s/.test(source[index] || "")) index += 1;
    if (source[index] === "}") return false;
    const key = parseKeyPath(source, index);
    if (!key) return false;
    if (key.segments[0] === expectedKey) return true;
    index = key.index;
    while (/\s/.test(source[index] || "")) index += 1;
    if (source[index] !== "=") return false;
    index += 1;

    let string = null;
    let curlyDepth = 1;
    let squareDepth = 0;
    while (index < source.length) {
      const character = source[index];
      if (string === '"') {
        if (character === "\\") index += 2;
        else { if (character === '"') string = null; index += 1; }
        continue;
      }
      if (string === "'") {
        if (character === "'") string = null;
        index += 1;
        continue;
      }
      if (character === '"' || character === "'") { string = character; index += 1; continue; }
      if (character === "{") curlyDepth += 1;
      else if (character === "}") {
        if (curlyDepth === 1 && squareDepth === 0) return false;
        curlyDepth -= 1;
      } else if (character === "[") squareDepth += 1;
      else if (character === "]") squareDepth -= 1;
      else if (character === "," && curlyDepth === 1 && squareDepth === 0) {
        index += 1;
        break;
      }
      index += 1;
    }
  }
  return false;
}
