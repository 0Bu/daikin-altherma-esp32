// Host-side twin of main/www/inline_assets.cmake: splice the stylesheet and the script into their
// marker lines of a page shell exactly as the firmware build does. CMake's string(REPLACE) copies
// the asset bytes literally. String.prototype.replace(string, string) does not: its replacement
// argument expands $$, $&, $` and $', so a template literal such as `${a}$${b}` would reach
// a host-rendered page with one dollar sign fewer than the device serves. Every host assembler that
// claims to reproduce the shipped page goes through this one literal splice.

export const CSS_MARKER = "/*@@INLINE:style.css@@*/\n";
export const JS_MARKER = "//@@INLINE:app.js@@\n";

const ASSETS = [
  { key: "css", marker: CSS_MARKER, label: "CSS" },
  { key: "js", marker: JS_MARKER, label: "JavaScript" },
];

function fail(message) {
  throw new Error(`inline_page: ${message}`);
}

// Returns the page with both markers replaced by the literal asset text. Fails closed on the same
// conditions as inline_assets.cmake: a marker missing or repeated in the shell, or marker text
// inside either asset (which would make the result depend on splice order).
export function spliceInlineAssets(page, { css, js }) {
  const content = { css, js };
  for (const { key, label } of ASSETS) {
    if (typeof content[key] !== "string") fail(`${label} asset must be a string`);
  }
  for (const { key, label } of ASSETS) {
    for (const { marker } of ASSETS) {
      if (content[key].includes(marker.trimEnd())) {
        fail(`${label} asset contains reserved marker ${marker.trimEnd()}`);
      }
    }
  }
  let out = page;
  for (const { key, marker, label } of ASSETS) {
    const first = out.indexOf(marker);
    if (first < 0) fail(`${label} inline marker not found`);
    if (out.indexOf(marker, first + marker.length) !== -1) fail(`${label} inline marker appears more than once`);
    out = out.slice(0, first) + content[key] + out.slice(first + marker.length);
  }
  return out;
}

function isTagNameBoundary(ch) {
  return ch === ">" || ch === "/" || ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function matchesAsciiInsensitive(text, index, lowerNeedle) {
  if (index + lowerNeedle.length > text.length) return false;
  for (let i = 0; i < lowerNeedle.length; i++) {
    let code = text.charCodeAt(index + i);
    if (code >= 65 && code <= 90) code += 32;
    if (code !== lowerNeedle.charCodeAt(i)) return false;
  }
  return true;
}

function findTagOpenEnd(text, startIndex) {
  let quote = "";
  for (let i = startIndex; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function findClosingTag(text, fromIndex, lowerTag) {
  let pos = fromIndex;
  while (pos < text.length) {
    const closeStart = text.indexOf("</", pos);
    if (closeStart < 0) return null;
    const afterName = closeStart + 2 + lowerTag.length;
    if (
      afterName < text.length &&
      matchesAsciiInsensitive(text, closeStart + 2, lowerTag) &&
      isTagNameBoundary(text[afterName])
    ) {
      const closeEnd = text.indexOf(">", afterName);
      if (closeEnd < 0) return null;
      return { closeStart, closeEnd };
    }
    pos = closeStart + 2;
  }
  return null;
}

export function extractTagBlocks(html, tagName) {
  const text = String(html ?? "");
  const lowerTag = String(tagName).toLowerCase();
  if (!lowerTag) return [];
  const blocks = [];
  let pos = 0;
  while (pos < text.length) {
    const openStart = text.indexOf("<", pos);
    if (openStart < 0) break;
    const afterName = openStart + 1 + lowerTag.length;
    if (
      afterName < text.length &&
      matchesAsciiInsensitive(text, openStart + 1, lowerTag) &&
      isTagNameBoundary(text[afterName])
    ) {
      const openEnd = findTagOpenEnd(text, afterName);
      if (openEnd < 0) break;
      const closing = findClosingTag(text, openEnd + 1, lowerTag);
      if (!closing) break;
      blocks.push({
        content: text.slice(openEnd + 1, closing.closeStart),
        start: openStart,
        contentStart: openEnd + 1,
        end: closing.closeEnd + 1,
      });
      pos = closing.closeEnd + 1;
      continue;
    }
    pos = openStart + 1;
  }
  return blocks;
}

export function stripTagBlocks(html, tagNames) {
  const tags = (typeof tagNames === "string" ? [tagNames] : Array.from(tagNames))
    .map((name) => String(name).toLowerCase())
    .filter(Boolean);
  let text = String(html ?? "");
  if (!tags.length) return text;
  let changed;
  do {
    changed = false;
    let out = "";
    let pos = 0;
    while (pos < text.length) {
      const openStart = text.indexOf("<", pos);
      if (openStart < 0) {
        out += text.slice(pos);
        break;
      }
      let matchedTag = "";
      for (const lowerTag of tags) {
        const afterName = openStart + 1 + lowerTag.length;
        if (
          afterName < text.length &&
          matchesAsciiInsensitive(text, openStart + 1, lowerTag) &&
          isTagNameBoundary(text[afterName])
        ) {
          matchedTag = lowerTag;
          break;
        }
      }
      if (!matchedTag) {
        out += text.slice(pos, openStart + 1);
        pos = openStart + 1;
        continue;
      }
      changed = true;
      out += text.slice(pos, openStart);
      const openEnd = findTagOpenEnd(text, openStart + 1 + matchedTag.length);
      if (openEnd < 0) {
        pos = text.length;
        break;
      }
      const closing = findClosingTag(text, openEnd + 1, matchedTag);
      pos = closing ? closing.closeEnd + 1 : text.length;
    }
    text = out;
  } while (changed);
  return text;
}

export function stripHtmlTags(html) {
  const text = String(html ?? "");
  let out = "";
  let inTag = false;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!inTag) {
      if (ch === "<") {
        inTag = true;
      } else {
        out += ch;
      }
    } else if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      inTag = false;
    }
  }
  return out;
}
