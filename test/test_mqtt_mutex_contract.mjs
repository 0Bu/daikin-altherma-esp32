// Lock-ordering contract for main/mqtt_ha.cpp:
// esp-mqtt event callbacks (on_mqtt, including set_status()) acquire s_mtx blocking while esp-mqtt
// holds its internal client lock, and esp_mqtt_client_* APIs acquire that client lock blocking (or
// invoke on_mqtt synchronously). Holding s_mtx across any esp_mqtt_client_* call inverts that lock
// order and risks a deadlock.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mqttPath = path.join(root, "main/mqtt_ha.cpp");
const mqttSource = fs.readFileSync(mqttPath, "utf8");

function stripCommentsAndStrings(src) {
  let out = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") {
        out += " ";
        i++;
      }
      if (i < src.length) out += "\n";
    } else if (c === "/" && src[i + 1] === "*") {
      out += "  ";
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < src.length) {
        out += "  ";
        i++;
      }
    } else if (c === "R" && src[i + 1] === '"') {
      const paren = src.indexOf("(", i + 2);
      if (paren >= 0) {
        const delim = src.slice(i + 2, paren);
        const endMarker = `)${delim}"`;
        const endIdx = src.indexOf(endMarker, paren + 1);
        if (endIdx >= 0) {
          const stop = endIdx + endMarker.length;
          for (; i < stop; i++) out += src[i] === "\n" ? "\n" : " ";
          i--;
          continue;
        }
      }
      out += c;
    } else if (c === '"' || c === "'") {
      const quote = c;
      out += " ";
      i++;
      while (i < src.length) {
        if (src[i] === "\\") {
          out += "  ";
          i += 2;
          continue;
        }
        if (src[i] === quote) {
          out += " ";
          break;
        }
        out += src[i] === "\n" ? "\n" : " ";
        i++;
      }
    } else {
      out += c;
    }
  }
  return out;
}

function findMutexClientViolations(src) {
  const code = stripCommentsAndStrings(src);
  const lockRe = /\b(?:Lock|SemGuard)\s+[A-Za-z_]\w*\s*\(\s*s_mtx\s*\)\s*;/g;
  const callRe = /\besp_mqtt_client_[A-Za-z0-9_]+\s*\(/g;

  const lineStarts = [0];
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "\n") lineStarts.push(i + 1);
  }
  const lineAt = (pos) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid] <= pos) lo = mid + 1;
      else hi = mid - 1;
    }
    return hi + 1;
  };

  let depth = 0;
  const activeLockDepths = [];
  let lockScopes = 0;
  const violations = [];

  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "{") {
      depth++;
      continue;
    }
    if (c === "}") {
      while (activeLockDepths.length > 0 &&
             activeLockDepths[activeLockDepths.length - 1].depth === depth) {
        activeLockDepths.pop();
      }
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (c === "L" || c === "S") {
      lockRe.lastIndex = i;
      const m = lockRe.exec(code);
      if (m && m.index === i) {
        assert.ok(depth > 0, `Lock(s_mtx) at line ${lineAt(i)} must sit inside a brace scope`);
        lockScopes++;
        activeLockDepths.push({ depth, line: lineAt(i) });
        i += m[0].length - 1;
        continue;
      }
    }
    if (activeLockDepths.length > 0 && c === "e") {
      callRe.lastIndex = i;
      const m = callRe.exec(code);
      if (m && m.index === i) {
        const lockEntry = activeLockDepths[activeLockDepths.length - 1];
        violations.push({
          lockLine: lockEntry.line,
          callLine: lineAt(i),
          call: m[0].replace(/\s*\($/, ""),
        });
        i += m[0].length - 1;
      }
    }
  }
  assert.equal(depth, 0, "unbalanced braces while scanning source");
  return { lockScopes, violations };
}

// Self-test: verify the parser catches direct and nested violations while ignoring comments/strings.
const selfBad = `
void f() {
  Lock lk(s_mtx);
  if (true) {
    esp_mqtt_client_publish(c, t, p, 0, 0, 0);
  }
}
`;
const badResult = findMutexClientViolations(selfBad);
assert.equal(badResult.lockScopes, 1);
assert.equal(badResult.violations.length, 1);
assert.equal(badResult.violations[0].call, "esp_mqtt_client_publish");

const selfGood = `
void g() {
  {
    Lock lk(s_mtx);
    // esp_mqtt_client_publish(c, t, p, 0, 0, 0);
    const char* s = "esp_mqtt_client_subscribe(";
    (void)s;
  }
  esp_mqtt_client_publish(c, t, p, 0, 0, 0);
}
`;
const goodResult = findMutexClientViolations(selfGood);
assert.equal(goodResult.lockScopes, 1);
assert.equal(goodResult.violations.length, 0);

const prod = findMutexClientViolations(mqttSource);
assert.ok(prod.lockScopes >= 10, `expected >= 10 s_mtx lock scopes, found ${prod.lockScopes}`);
assert.equal(
  prod.violations.length,
  0,
  `s_mtx lock held across esp_mqtt_client_* call:\n${prod.violations
    .map((v) => `  line ${v.callLine}: ${v.call} (Lock(s_mtx) at line ${v.lockLine})`)
    .join("\n")}`
);

console.log(
  `mqtt mutex contract: ${prod.lockScopes} Lock(s_mtx) scopes scanned in main/mqtt_ha.cpp, 0 esp_mqtt_client_* calls inside lock`
);
