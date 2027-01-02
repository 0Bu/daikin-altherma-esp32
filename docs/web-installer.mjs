// Web Serial installer: a verified firmware offer, serial-port ownership, a read-only check of the
// installed partition table and app before flashing, Flash and Clean flash side by side with only
// Clean flash left when the installed data cannot be kept, and a log that follows the firmware
// after connecting and installing.
//
// One connection opens the port once and closes it once. Rapid open/close cycles have locked an
// ESP32-S3's USB-Serial/JTAG link on macOS until a power cycle while the firmware kept running, so
// the check hands its open port to the live log, Reset only pulses the reset line, and an install
// borrows the port from the log and hands it back.
import {
  acquireSerialPortLease, forgetSerialPort, releaseFeedback, releaseSerialPortLease, serialPortIsOpen,
  serialPortLease, subscribeSerialOwnership, supportsSerialForget, updateSerialPortLease
} from "./serial-port-release.mjs";
import {
  DEFAULT_BAUD_RATE, DEFAULT_SERIAL_BUFFER_SIZE, EspSerialFlasher, WebSerialTransport,
  createFetchStubLoader
} from "./esp-serial-flasher.mjs";
import {
  IMPROV_ERROR, IMPROV_STATE, ImprovSerialClient, createImprovSerialStream, improvErrorMessage,
  improvStateLabel, sanitizeImprovUrl
} from "./improv-serial.mjs";

const ESPRESSIF_USB_VENDOR_ID = 0x303a;
const CDC_PRODUCT_IDS = new Set([0x0002, 0x0003, 0x1001, 0x1002, 0x1003]);
const MAX_MONITOR_CHARS = 100000;
// Within this many pixels of its end the log counts as scrolled to the end and follows new lines.
const LOG_END_SLACK_PX = 8;
const DEVICE_PROBE_TIMEOUT_MS = 10000;
const TRANSPORT_CLEANUP_TIMEOUT_MS = 2000;
const TRANSPORT_KEEP_OPEN_RELEASE_MS = 400;
const TRANSPORT_DISCONNECT_TIMEOUT_MS = 1100;
const DEVICE_FLASH_TIMEOUT_MS = 180000;
// Each installed-firmware read has a foreground deadline. AbortSignal cancels the flasher read,
// and the port owner still retains the lease until the transaction and cleanup have settled.
const FLASH_READ_STEP_TIMEOUT_MS = 2500;
const INSPECTION_TIMEOUT_MS = 4 * FLASH_READ_STEP_TIMEOUT_MS;
// A cancelled probe keeps its port until the flasher settles cleanup; unpairing waits that long.
const PORT_RELEASE_WAIT_MS = 15000;
// A port opens once per browser: right after a reload Chrome may still hold the previous page's
// handle, and another tab may hold it for good. A failed open never reaches the device, so the
// check of a paired port is retried.
const PAIRED_OPEN_ATTEMPTS = 3;
const PAIRED_OPEN_RETRY_MS = 500;
const DEFAULT_DEVICE_URL = "http://daikin-altherma-esp32.local/";
// Wait briefly after the monitor starts before probing Improv Serial so the firmware finishes
// bringing up its setup portal and console RX.
const IMPROV_PROBE_DELAY_MS = 1800;
const IMPROV_PROBE_TIMEOUT_MS = 1500;
const IMPROV_PROBE_RETRY_DELAY_MS = 2500;
const IMPROV_SCAN_TIMEOUT_MS = 12000;
const IMPROV_PROVISION_TIMEOUT_MS = 30000;
const MANUAL_SSID_VALUE = "__manual__";
const DEFAULT_WIFI_HELP = "Leave empty for an open network; otherwise use 8–63 UTF-8 bytes or a 64-hex PSK.";
const ANSI_CONTROL_SEQUENCE = /\x1B\[[0-?]*[ -/]*[@-~]/g;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ARTIFACT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.bin$/;
const MAX_BINARY_BYTES = 0x800000;
const FIRMWARE_DOWNLOAD_TIMEOUT_MS = 30000;
const FLASH_SECTOR_BYTES = 0x1000;
// Mirrors the official partitions.csv; the publisher derives its bounds from that file.
const APP_PART = "daikin-altherma-esp32.bin";
const OFFICIAL_FLASH_PARTS = Object.freeze([
  { path: "daikin-altherma-esp32-web-bootloader.bin", offset: 0, end: 0x8000 },
  { path: "daikin-altherma-esp32-web-partition-table.bin", offset: 0x8000, end: 0x9000 },
  { path: "daikin-altherma-esp32-web-ota_data_initial.bin", offset: 0xf000, end: 0x11000 },
  { path: APP_PART, offset: 0x20000, end: 0x210000 }
]);
const PRESERVED_FLASH_RANGES = Object.freeze([
  { name: "nvs", start: 0x9000, end: 0xf000 },
  { name: "coredump", start: 0x12000, end: 0x1e000 },
  { name: "history", start: 0x400000, end: 0x800000 }
]);
const verifiedOffers = new WeakMap();
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function errorWithName(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

function errorMessage(error) {
  return error && typeof error.message === "string" ? error.message : String(error);
}

function serialFailure(reason) {
  return reason || errorWithName("SerialOperationError", "The serial operation failed without an error message.");
}

const isOpenFailure = (error) => error?.name === "NetworkError" && /open/i.test(errorMessage(error));
const PORT_BUSY = Symbol("port busy");

export function stripSerialAnsi(text) {
  return String(text || "").replace(ANSI_CONTROL_SEQUENCE, "");
}

export function serialLogLevel(line) {
  const plain = stripSerialAnsi(line).trimStart();
  if (/^E\s+\(/.test(plain)) return "error";
  if (/^W\s+\(/.test(plain)) return "warning";
  return "info";
}

export function splitSerialChunk(pending, text, flush = false) {
  const combined = `${pending || ""}${text || ""}`;
  // A CR/LF pair may be split across two Web Serial reads. Hold a trailing CR until the next chunk
  // so it remains one line ending instead of becoming an empty line followed by LF.
  const holdTrailingCr = !flush && combined.endsWith("\r");
  const source = holdTrailingCr ? combined.slice(0, -1) : combined;
  const parts = source.replace(/\r\n?/g, "\n").split("\n");
  let nextPending = parts.pop() || "";
  if (holdTrailingCr) nextPending += "\r";

  const lines = parts.map((line) => ({ text: line, terminated: true }));
  if (flush && nextPending) {
    lines.push({ text: nextPending, terminated: false });
    nextPending = "";
  }
  return { lines, pending: nextPending };
}

async function withTimeout(operation, milliseconds, timeoutError) {
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(timeoutError), milliseconds);
  });
  try {
    return await Promise.race([Promise.resolve(operation), timeout]);
  } finally {
    clearTimeout(timeoutId);
  }
}

// `keepOpen` hands a port that is still open on to the next owner instead of resetting and closing
// it; when that release fails, the port is closed as usual.
async function settleTransport(port, transport, flasher, { reset, keepOpen = false } = {}) {
  let error;
  if (reset && flasher && flasher.chip && typeof flasher.after === "function") {
    try {
      await flasher.after(reset);
    } catch (failure) { error = serialFailure(failure); }
  }
  const hasStalledWrites = Number(transport?.activeWrites || 0) > 0;
  if (keepOpen && !hasStalledWrites && serialPortIsOpen(port) && typeof transport?.release === "function") {
    try {
      await transport.release({ timeoutMs: TRANSPORT_KEEP_OPEN_RELEASE_MS });
      return { released: true };
    } catch (failure) { error = serialFailure(failure); }
  }
  let closed = !transport && !serialPortIsOpen(port);
  if (transport && typeof transport.disconnect === "function") {
    const wasOpen = serialPortIsOpen(port);
    try {
      await transport.disconnect({ timeoutMs: TRANSPORT_DISCONNECT_TIMEOUT_MS });
    } catch (failure) {
      // Ignore an already-closed port. A rejected close on an open port remains a cleanup error
      // even when the streams disappeared before the rejection arrived.
      if (wasOpen || serialPortIsOpen(port)) error ||= serialFailure(failure);
    }
    closed = !serialPortIsOpen(port);
  }
  if (!closed && serialPortIsOpen(port) && typeof port.close === "function") {
    try { await port.close(); closed = !serialPortIsOpen(port); } catch (failure) { error ||= serialFailure(failure); }
  }
  if (!closed) error ||= new Error("Native serial-port closure could not be confirmed.");
  return { released: closed, error };
}

function cleanupFailure(error, limitation, port) {
  const primary = error || errorWithName("SerialCleanupError", "Serial cleanup failed.");
  const lease = serialPortLease(port);
  const reservation = lease
    ? lease.phase === "quarantined"
      ? "The port remains reserved because closure was not confirmed. Reconnect the device and reload this page."
      : "The port stays reserved until its native operation and cleanup settle."
    : "The serial port is closed; no reservation is held.";
  // DOMException.message is read-only, and a primary Error may be frozen. Compose without
  // changing it; the cause retains the original name, message and any earlier cause chain.
  const details = primary === limitation ? errorMessage(primary) : `${errorMessage(primary)} ${errorMessage(limitation)}`;
  const failure = new Error(`${details} ${reservation}`, { cause: primary });
  failure.name = primary.name || "SerialCleanupError";
  failure.cleanupError = limitation;
  return failure;
}

// A foreground deadline never means native open/main/changeBaudrate was cancelled. Keep the
// lease until the actual body AND captured cleanup settle, and quarantine an unconfirmed release
// (the port closed, or handed on open with unlocked streams).
function ownPortOperation(port, kind, body, cleanup, onOwnership = () => {}) {
  const lease = acquireSerialPortLease(port, kind);
  const abortController = new AbortController();
  let resolveSettled;
  let rejectCancellation;
  const state = {
    port, lease, kind, cancelled: false, foreground: true, bodyFinished: false,
    abortController,
    signal: abortController.signal,
    settled: new Promise((resolve) => { resolveSettled = resolve; }),
    cancellation: new Promise((_, reject) => { rejectCancellation = reject; }),
    cancel(reason = errorWithName("SerialOperationCancelledError", "The serial operation was cancelled.")) {
      if (this.cancelled) return;
      this.cancelled = true;
      this.reason = reason;
      this.abortController.abort(reason);
      rejectCancellation(reason);
      this.onCancel?.();
    },
    guard() { if (this.cancelled) throw this.reason; }
  };
  state.cancellation.catch(() => {});
  state.bodyOutcome = Promise.resolve().then(async () => {
    try { return { value: await body(state) }; }
    catch (error) { return { error: serialFailure(error) }; }
    finally { state.bodyFinished = true; }
  });
  state.bodyOutcome.then(async (outcome) => {
    updateSerialPortLease(lease, "cleanup");
    let result;
    try { result = await cleanup(state); }
    catch (error) { result = { released: false, error }; }
    if (!result.released) result.error ||= new Error("Native serial-port closure could not be confirmed.");
    if (result.released) releaseSerialPortLease(lease);
    else updateSerialPortLease(lease, "quarantined");
    state.cleanupSucceeded = result.released && !result.error;
    resolveSettled({ ...outcome, cleanupError: result.error });
  }).catch((error) => {
    updateSerialPortLease(lease, "quarantined");
    resolveSettled({ error, cleanupError: error });
  });
  onOwnership(state);
  return state;
}

async function awaitPortOperation(state, timeoutMs, timeoutError, cleanupTimeoutMs = TRANSPORT_CLEANUP_TIMEOUT_MS) {
  let outcome;
  try {
    try {
      outcome = await withTimeout(Promise.race([state.bodyOutcome, state.cancellation]), timeoutMs, timeoutError);
    } catch (error) {
      state.cancel(error);
      if (!state.bodyFinished) throw cleanupFailure(error, new Error("The native serial operation is still pending."), state.port);
      outcome = { error };
    }
    let completed;
    try {
      completed = await withTimeout(state.settled, cleanupTimeoutMs,
        errorWithName("SerialCleanupTimeoutError", "Serial cleanup timed out."));
    } catch (error) {
      state.cancel(error);
      throw cleanupFailure(outcome.error || error, new Error("Native serial cleanup is still pending."), state.port);
    }
    if (completed.cleanupError) throw cleanupFailure(outcome.error || completed.error, completed.cleanupError, state.port);
    if (outcome.error || completed.error) throw outcome.error || completed.error;
    state.guard();
    return outcome.value;
  } finally { state.foreground = false; }
}

export async function resetToUserFirmware(port, delay = sleep, guard = () => {}) {
  if (!port || typeof port.setSignals !== "function") {
    throw new Error("This serial adapter cannot reset the ESP automatically.");
  }

  // Keep IO0 high while EN is pulsed low, then release EN. This is the same
  // firmware-mode reset used by ESPConnect and avoids leaving the chip in the
  // flasher stub after the compatibility probe.
  guard();
  await port.setSignals({ dataTerminalReady: false, requestToSend: true });
  try {
    guard();
    await delay(100);
  } finally {
    // Once asserted, EN is always released: a cancelled pulse must not hold the chip in reset,
    // and an unplug racing cancellation must not replace the primary cancellation error.
    try {
      await port.setSignals({ dataTerminalReady: false, requestToSend: false });
    } catch (_error) {}
  }
  guard();
  await delay(250);
  guard();
}

export function detectedSerialType(info = {}) {
  return info.usbVendorId === ESPRESSIF_USB_VENDOR_ID &&
    CDC_PRODUCT_IDS.has(info.usbProductId) ? "cdc" : "uart";
}

export function describeSerialConnection(info = {}) {
  if (detectedSerialType(info) === "cdc") return "USB Serial/JTAG";
  if (info.usbVendorId !== undefined) return "USB UART";
  return "Web Serial";
}

export function selectManifestBuild(manifest, chipFamily, info = {}) {
  if (!manifest || !Array.isArray(manifest.builds)) return undefined;
  const serialType = detectedSerialType(info);
  return manifest.builds.find((build) =>
    build.chipFamily === chipFamily && build.serialType === serialType
  ) || manifest.builds.find((build) =>
    build.chipFamily === chipFamily && build.serialType === undefined
  );
}

export function combinedProgress(fileArray, fileIndex, written, total) {
  const totalBytes = fileArray.reduce((sum, file) => sum + file.data.length, 0);
  if (!totalBytes || !fileArray[fileIndex]) return 0;
  const completedBytes = fileArray
    .slice(0, fileIndex)
    .reduce((sum, file) => sum + file.data.length, 0);
  const currentBytes = total > 0
    ? Math.min(1, Math.max(0, written / total)) * fileArray[fileIndex].data.length
    : 0;
  return Math.min(100, Math.max(0, Math.floor(((completedBytes + currentBytes) / totalBytes) * 100)));
}

function integrityError(message) {
  return errorWithName("FirmwareIntegrityError", `${message} Reload this page to select the current firmware, then try again.`);
}

function parseMetadata(bytes, name) {
  // JSON.parse silently accepts repeated object keys. Reject them before interpreting metadata.
  try {
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    let cursor = 0;
    const whitespace = () => { while (/\s/.test(source[cursor] || "") && cursor < source.length) cursor++; };
    const string = () => {
      const start = cursor++;
      while (cursor < source.length) {
        const character = source[cursor++];
        if (character === "\\") cursor++;
        else if (character === '"') return JSON.parse(source.slice(start, cursor));
      }
      throw new Error("unterminated string");
    };
    const value = (depth = 0) => {
      if (depth > 16) throw new Error("metadata is too deeply nested");
      whitespace();
      const opener = source[cursor];
      if (opener === "{" || opener === "[") {
        cursor++;
        whitespace();
        const closer = opener === "{" ? "}" : "]";
        const keys = new Set();
        if (source[cursor] !== closer) {
          while (true) {
            if (opener === "{") {
              if (source[cursor] !== '"') throw new Error("invalid object key");
              const key = string();
              if (keys.has(key)) throw new Error(`duplicate metadata key ${key}`);
              keys.add(key);
              whitespace();
              if (source[cursor++] !== ":") throw new Error("missing object colon");
            }
            value(depth + 1);
            whitespace();
            if (source[cursor] !== ",") break;
            cursor++;
            whitespace();
          }
        }
        if (source[cursor++] !== closer) throw new Error("invalid container");
      } else if (opener === '"') {
        string();
      } else {
        const primitive = /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(source.slice(cursor));
        if (!primitive) throw new Error("invalid value");
        cursor += primitive[0].length;
      }
    };
    value();
    whitespace();
    if (cursor !== source.length) throw new Error("trailing metadata");
    return JSON.parse(source);
  } catch (error) {
    throw integrityError(`${name} is invalid: ${errorMessage(error)}.`);
  }
}

function freezeMetadata(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freezeMetadata);
    Object.freeze(value);
  }
  return value;
}

function requireCrypto(cryptoImpl) {
  if (!cryptoImpl || !cryptoImpl.subtle || typeof cryptoImpl.subtle.digest !== "function") {
    throw errorWithName("FirmwareVerificationUnavailableError", "Firmware verification is unavailable in this browser. Use Chrome or Edge on a secure desktop page.");
  }
}

async function sha256(bytes, cryptoImpl) {
  const digest = new Uint8Array(await cryptoImpl.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function downloadBytes(url, fetchImpl, limit, siblingSignal) {
  const controller = new AbortController();
  let reader;
  let timeoutId;
  const timeoutError = () => integrityError("Firmware download exceeded its 30-second time limit.");
  const deadline = performance.now() + FIRMWARE_DOWNLOAD_TIMEOUT_MS;
  const abortFromSibling = () => controller.abort(siblingSignal.reason);
  const interruption = new Promise((_, reject) => {
    controller.signal.addEventListener("abort", () => {
      const reason = controller.signal.reason || integrityError("Firmware download was cancelled.");
      reject(reason);
      if (reader) {
        // Cancellation may itself stall in a broken source; abort and return without waiting for it.
        try { Promise.resolve(reader.cancel(reason)).catch(() => {}); } catch (_error) {}
      }
    }, { once: true });
    timeoutId = setTimeout(() => controller.abort(timeoutError()), FIRMWARE_DOWNLOAD_TIMEOUT_MS);
  });
  if (siblingSignal) {
    siblingSignal.addEventListener("abort", abortFromSibling, { once: true });
    if (siblingSignal.aborted) abortFromSibling();
  }
  const requireTime = () => {
    if (!controller.signal.aborted && performance.now() >= deadline) controller.abort(timeoutError());
    if (controller.signal.aborted) throw controller.signal.reason;
  };
  const consume = async () => {
    requireTime();
    const response = await fetchImpl(url, { cache: "no-store", redirect: "error", signal: controller.signal });
    if (!response.body || typeof response.body.getReader !== "function") {
      throw integrityError("The browser cannot stream firmware downloads safely.");
    }
    reader = response.body.getReader();
    // A fetch implementation may finish after its abort signal. Cancel that late body too.
    if (controller.signal.aborted) {
      try { Promise.resolve(reader.cancel(controller.signal.reason)).catch(() => {}); } catch (_error) {}
      try { reader.releaseLock(); } catch (_error) {}
    }
    requireTime();
    if (!response.ok || response.redirected || response.url !== url) {
      throw integrityError(`Firmware download changed location or failed with HTTP ${response.status}.`);
    }
    const declaredSize = response.headers?.get("content-length");
    if (declaredSize !== undefined && declaredSize !== null &&
        (!/^[0-9]+$/.test(declaredSize) || !Number.isSafeInteger(Number(declaredSize)) ||
         Number(declaredSize) > limit)) {
      throw integrityError("Firmware download declared an invalid size.");
    }
    const bytes = new Uint8Array(limit);
    let size = 0;
    while (true) {
      requireTime();
      const { value, done } = await reader.read();
      requireTime();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.byteLength > limit - size) {
        throw integrityError("Firmware download exceeded its byte limit.");
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    if (!size) throw integrityError("Firmware download has an invalid size.");
    return bytes.subarray(0, size);
  };
  try {
    return await Promise.race([consume(), interruption]);
  } catch (error) {
    const failure = error?.name === "FirmwareIntegrityError" ? error :
      integrityError(`Downloading firmware metadata or bytes failed: ${errorMessage(error)}.`);
    controller.abort(failure);
    throw failure;
  } finally {
    clearTimeout(timeoutId);
    if (siblingSignal) siblingSignal.removeEventListener("abort", abortFromSibling);
    if (reader) {
      try { reader.releaseLock(); } catch (_error) {}
    }
  }
}

function validateFlashBuild(build, entries, appSha256) {
  if (!build || build.chipFamily !== "ESP32-S3" ||
      (build.serialType !== undefined && !["cdc", "uart"].includes(build.serialType)) ||
      !Array.isArray(build.parts) || build.parts.length !== OFFICIAL_FLASH_PARTS.length) {
    throw integrityError("The firmware offer has an unsupported target or incomplete flash plan.");
  }
  const seen = new Set();
  const eraseRanges = [];
  for (const part of build.parts) {
    const expected = OFFICIAL_FLASH_PARTS.find((candidate) => candidate.path === part?.path);
    const entry = entries.get(part?.path);
    if (!expected || !entry || seen.has(part.path) || part.offset !== expected.offset) {
      throw integrityError("The firmware offer has a duplicate, unindexed or noncanonical flash part.");
    }
    seen.add(part.path);
    const start = Math.floor(part.offset / FLASH_SECTOR_BYTES) * FLASH_SECTOR_BYTES;
    const end = Math.ceil((part.offset + entry.size) / FLASH_SECTOR_BYTES) * FLASH_SECTOR_BYTES;
    for (const preserved of PRESERVED_FLASH_RANGES) {
      if (start < preserved.end && end > preserved.start) {
        throw integrityError(`The firmware part would erase preserved ${preserved.name} data.`);
      }
    }
    if (end > expected.end || eraseRanges.some((range) => start < range.end && end > range.start)) {
      throw integrityError("The firmware offer has overlapping or oversized flash parts.");
    }
    eraseRanges.push({ start, end });
    if (part.path === APP_PART && entry.sha256 !== appSha256) {
      throw integrityError("The selected application does not match the signed application provenance.");
    }
  }
}

export async function loadFirmwareOffer({ manifestUrl, fetchImpl = fetch, cryptoImpl = globalThis.crypto }) {
  requireCrypto(cryptoImpl);
  const url = new URL(manifestUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      !url.pathname.endsWith("/manifest.json")) {
    throw integrityError("Firmware metadata must come from its HTTPS feed directory.");
  }
  const rawManifest = await downloadBytes(url.href, fetchImpl, 1024);
  const manifest = parseMetadata(rawManifest, "manifest.json");
  const manifestSha256 = await sha256(rawManifest, cryptoImpl);
  const rawIndex = await downloadBytes(new URL("artifacts.json", url).href, fetchImpl, 65536);
  const index = parseMetadata(rawIndex, "artifacts.json");
  if (!manifest || manifest.name !== "daikin-altherma-esp32" ||
      typeof manifest.version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-dev\.[0-9]+)?$/.test(manifest.version) ||
      manifest.new_install_prompt_erase !== true || "artifacts" in manifest ||
      typeof manifest.provenance?.app_sha256 !== "string" ||
      !SHA256_PATTERN.test(manifest.provenance.app_sha256) ||
      !Array.isArray(manifest.builds) || !manifest.builds.length) {
    throw integrityError("The firmware manifest is incomplete or invalid.");
  }
  if (!index || Object.keys(index).sort().join(",") !== "artifacts,manifest_sha256,schema_version" ||
      index.schema_version !== 1 || index.manifest_sha256 !== manifestSha256 ||
      !Array.isArray(index.artifacts) || !index.artifacts.length) {
    throw integrityError("The artifact index does not match the displayed firmware manifest.");
  }
  const entries = new Map();
  for (const entry of index.artifacts) {
    if (!entry || Object.keys(entry).sort().join(",") !== "path,sha256,size" ||
        typeof entry.path !== "string" || !ARTIFACT_NAME_PATTERN.test(entry.path) || entries.has(entry.path) ||
        typeof entry.sha256 !== "string" || !SHA256_PATTERN.test(entry.sha256) || !Number.isSafeInteger(entry.size) ||
        entry.size <= 0 || entry.size > MAX_BINARY_BYTES) {
      throw integrityError("The artifact index has unsafe, duplicate or invalid metadata.");
    }
    entries.set(entry.path, entry);
  }
  const targets = new Set();
  for (const build of manifest.builds) {
    validateFlashBuild(build, entries, manifest.provenance.app_sha256);
    const target = `${build.chipFamily}:${build.serialType || "default"}`;
    if (targets.has(target)) throw integrityError("The firmware manifest repeats a build target.");
    targets.add(target);
  }
  const offer = freezeMetadata({ manifestUrl: url.href, manifestSha256, manifest, artifacts: index.artifacts });
  verifiedOffers.set(offer, { entries, cryptoImpl });
  return offer;
}

function requireOffer(offer) {
  const verification = offer && verifiedOffers.get(offer);
  if (!verification) throw integrityError("A verified firmware offer is required before installation.");
  return verification;
}

export async function fetchFirmwareParts(build, offer, fetchImpl = fetch, signal) {
  const { entries, cryptoImpl } = requireOffer(offer);
  if (!offer.manifest.builds.includes(build)) throw integrityError("The selected build is outside the verified firmware offer.");

  const downloads = new AbortController();
  const abortFromParent = () => downloads.abort(signal.reason);
  if (signal) {
    if (signal.aborted) abortFromParent();
    else signal.addEventListener("abort", abortFromParent, { once: true });
  }
  const pending = build.parts.map(async (part) => {
    try {
      const entry = entries.get(part.path);
      const url = new URL(part.path, offer.manifestUrl).href;
      const data = await downloadBytes(url, fetchImpl, entry.size, downloads.signal);
      if (data.length !== entry.size || await sha256(data, cryptoImpl) !== entry.sha256) {
        throw integrityError(`Downloaded ${part.path} no longer matches the displayed firmware offer.`);
      }
      if (downloads.signal.aborted) throw downloads.signal.reason;
      return { address: part.offset, data };
    } catch (error) {
      downloads.abort(error);
      throw error;
    }
  });
  try {
    return await Promise.all(pending);
  } catch (error) {
    downloads.abort(error);
    await Promise.allSettled(pending);
    throw error;
  } finally {
    signal?.removeEventListener("abort", abortFromParent);
  }
}

export async function fetchOfferPart(offer, path, fetchImpl = fetch) {
  const { entries, cryptoImpl } = requireOffer(offer);
  const entry = entries.get(path);
  if (!entry || !offer.manifest.builds.some((build) => build.parts.some((part) => part.path === path))) {
    throw integrityError(`${path} is not part of the displayed firmware offer.`);
  }
  const data = await downloadBytes(new URL(path, offer.manifestUrl).href, fetchImpl, entry.size);
  if (data.length !== entry.size || await sha256(data, cryptoImpl) !== entry.sha256) {
    throw integrityError(`Downloaded ${path} no longer matches the displayed firmware offer.`);
  }
  return data;
}

// Read-only look at what the device would boot, taken while the flasher stub runs. Formats follow
// ESP-IDF: partition table entries, esp_ota_select_entry_t and esp_app_desc_t.
const PARTITION_TABLE_PART = OFFICIAL_FLASH_PARTS[1].path;
const PARTITION_TABLE_OFFSET = 0x8000;
const PARTITION_ENTRY_MAGIC = 0x50aa;
const PARTITION_MD5_MAGIC = 0xebeb;
// Small reads: Chrome drains USB in pieces with short pauses, and a 3-KiB burst from the stub lost
// its middle when a pause outlasted the stub's send timeout. The first few hundred bytes always arrived.
const FLASH_READ_CHUNK_BYTES = 0x100;
const OTA_SELECT_SECTOR_BYTES = 0x1000;
const OTA_IMG_PENDING_VERIFY = 1;
const OTA_IMG_INVALID = 3;
const OTA_IMG_ABORTED = 4;
const APP_HEAD_BYTES = 0x70; // image and first segment headers (0x20), esp_app_desc_t through project_name
const APP_DESC_MAGIC = 0xabcd5432;
const MAC_PATTERN = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i;

async function readDeviceMac(flasher, expectedMac = "", signal) {
  let value;
  try {
    value = typeof flasher.readMac === "function"
      ? await flasher.readMac({ signal })
      : await flasher.chip?.readMac?.(flasher, { signal });
  } catch (error) {
    throw errorWithName("DeviceIdentityError", `Reading the ESP32 MAC failed: ${errorMessage(error)}. Check the connection and try again.`);
  }
  if (typeof value !== "string" || !MAC_PATTERN.test(value) || value === "00:00:00:00:00:00" ||
      (Number.parseInt(value.slice(0, 2), 16) & 1)) {
    throw errorWithName("DeviceIdentityError", "Could not identify the ESP32 by its MAC address. Check the connection and try again.");
  }
  const mac = value.toLowerCase();
  if (expectedMac && mac !== expectedMac.toLowerCase()) {
    throw errorWithName("DeviceChangedError", "A different ESP32 is now connected. Retry read before flashing.");
  }
  return mac;
}

function canKeepData(installed, project) {
  return installed?.nvsMatches === true && Boolean(installed.error || installed.firmware?.project === project);
}

function cString(bytes) {
  const end = bytes.indexOf(0);
  const text = String.fromCharCode(...bytes.subarray(0, end < 0 ? bytes.length : end));
  return /^[\x20-\x7e]*$/.test(text) ? text : "";
}

const littleEndian = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function parsePartitionTable(bytes) {
  const view = littleEndian(bytes);
  const partitions = [];
  for (let at = 0; at + 32 <= bytes.length && view.getUint16(at, true) === PARTITION_ENTRY_MAGIC; at += 32) {
    partitions.push({
      type: bytes[at + 2], subtype: bytes[at + 3],
      offset: view.getUint32(at + 4, true), size: view.getUint32(at + 8, true),
      label: cString(bytes.subarray(at + 12, at + 28))
    });
  }
  return partitions;
}

export function otaSequenceCrc(sequence) {
  // esp_rom_crc32_le(UINT32_MAX, &ota_seq, 4): the ROM inverts its seed, so the register starts at 0.
  let crc = 0;
  for (let shift = 0; shift < 32; shift += 8) {
    crc ^= (sequence >>> shift) & 0xff;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
}

// Mirrors the bootloader with CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y (bootloader_utility.c):
// the bootable otadata entry with the highest sequence selects ota[(seq - 1) % count]; without one
// it boots factory, else ota_0. A PENDING_VERIFY entry has already booted once without confirming
// itself valid, so the next reset aborts it and reverts to the previous valid slot.
export function selectBootPartition(partitions, otadataEntries = []) {
  const apps = partitions.filter((partition) => partition.type === 0);
  const ota = apps.filter((partition) => partition.subtype >= 0x10 && partition.subtype < 0x20)
    .sort((left, right) => left.subtype - right.subtype);
  let sequence;
  for (const entry of otadataEntries) {
    if (!entry || entry.length < 32) continue;
    const view = littleEndian(entry);
    const candidate = view.getUint32(0, true);
    const state = view.getUint32(24, true);
    if (candidate === 0 || candidate === 0xffffffff || state === OTA_IMG_PENDING_VERIFY ||
        state === OTA_IMG_INVALID || state === OTA_IMG_ABORTED ||
        view.getUint32(28, true) !== otaSequenceCrc(candidate)) continue;
    if (sequence === undefined || candidate > sequence) sequence = candidate;
  }
  if (sequence !== undefined && ota.length) return ota[((sequence - 1) >>> 0) % ota.length];
  return apps.find((partition) => partition.subtype === 0) || ota[0];
}

export function parseAppDescription(bytes) {
  if (!bytes || bytes.length < APP_HEAD_BYTES || bytes[0] !== 0xe9) return null;
  if (littleEndian(bytes).getUint32(0x20, true) !== APP_DESC_MAGIC) return null;
  return { version: cString(bytes.subarray(0x30, 0x50)), project: cString(bytes.subarray(0x50, 0x70)) };
}

// Bytes of a partition table up to and including its MD5 entry, or up to its end marker; undefined
// while the given bytes do not reach either. The bootloader ignores everything after that point.
export function partitionTableLength(bytes) {
  const view = littleEndian(bytes);
  for (let at = 0; at + 32 <= bytes.length; at += 32) {
    const magic = view.getUint16(at, true);
    if (magic === PARTITION_MD5_MAGIC) return at + 32;
    if (magic !== PARTITION_ENTRY_MAGIC) return at;
  }
  return undefined;
}

// Keeping data needs the settings where the new table expects them: the same NVS label, offset and
// size. The former 4 MB table differs elsewhere but keeps NVS there, so it can be updated in place.
const PARTITION_TYPE_DATA = 1;
const DATA_SUBTYPE_NVS = 2;
const nvsPartition = (partitions) => partitions.find((partition) =>
  partition.type === PARTITION_TYPE_DATA && partition.subtype === DATA_SUBTYPE_NVS && partition.label === "nvs");

export function sameNvsLayout(installed, offered) {
  const [have, want] = [nvsPartition(installed), nvsPartition(offered)];
  return Boolean(have && want && have.offset === want.offset && have.size === want.size);
}

export async function inspectInstalledFirmware(flasher, expectedTable, flashSize, guard = () => {}, onReadTimeout, signal) {
  const limit = Number.parseInt(flashSize, 10) * 0x100000;
  const read = async (offset, length) => {
    if (!(offset + length <= limit)) throw errorWithName("FlashReadError", "Read outside detected flash.");
    const stepAbort = new AbortController();
    const abortFromParent = () => stepAbort.abort(signal.reason);
    if (signal) {
      if (signal.aborted) abortFromParent();
      else signal.addEventListener("abort", abortFromParent, { once: true });
    }
    const timeout = errorWithName("FlashReadTimeoutError", `Reading flash at 0x${offset.toString(16)} timed out.`);
    const native = flasher.readFlash(offset, length, {
      blockSize: FLASH_READ_CHUNK_BYTES,
      maxInFlight: 1,
      timeoutMs: FLASH_READ_STEP_TIMEOUT_MS,
      signal: stepAbort.signal
    });
    let bytes;
    try {
      bytes = await withTimeout(native, FLASH_READ_STEP_TIMEOUT_MS, timeout);
    } catch (error) {
      const timedOut = error === timeout || error?.name === "SerialTimeoutError";
      stepAbort.abort(timedOut ? timeout : error);
      if (timedOut) {
        if (onReadTimeout) onReadTimeout(timeout);
        await Promise.resolve(native).catch(() => {});
        throw timeout;
      }
      throw error;
    } finally {
      signal?.removeEventListener("abort", abortFromParent);
    }
    guard();
    if (!(bytes instanceof Uint8Array) || bytes.length < length) {
      throw errorWithName("FlashReadError", `Incomplete flash read at 0x${offset.toString(16)}.`);
    }
    return bytes.subarray(0, length);
  };
  let table = new Uint8Array(0);
  while (partitionTableLength(table) === undefined && table.length < expectedTable.length) {
    const chunk = await read(PARTITION_TABLE_OFFSET + table.length,
      Math.min(FLASH_READ_CHUNK_BYTES, expectedTable.length - table.length));
    const joined = new Uint8Array(table.length + chunk.length);
    joined.set(table);
    joined.set(chunk, table.length);
    table = joined;
  }
  const used = partitionTableLength(table) ?? table.length;
  const expectedUsed = partitionTableLength(expectedTable) ?? expectedTable.length;
  const layoutMatches = used === expectedUsed && table.subarray(0, used).every((byte, index) => byte === expectedTable[index]);
  const partitions = parsePartitionTable(table);
  const nvsMatches = sameNvsLayout(partitions, parsePartitionTable(expectedTable));
  const otadata = partitions.find((partition) => partition.type === PARTITION_TYPE_DATA && partition.subtype === 0);
  // Once the table is read, its verdict stands: a later failed read leaves only the app unknown, so
  // NVS known to be elsewhere still rules out keeping data.
  try {
    const entries = [];
    if (otadata) {
      for (const sector of [0, OTA_SELECT_SECTOR_BYTES]) entries.push(await read(otadata.offset + sector, 32));
    }
    const app = selectBootPartition(partitions, entries);
    const firmware = app ? parseAppDescription(await read(app.offset, APP_HEAD_BYTES)) : null;
    return { layoutMatches, nvsMatches, firmware, slot: app?.label || "" };
  } catch (error) {
    if (signal?.aborted || error?.name === "SerialOperationCancelledError" || error?.name === "FlashReadTimeoutError" || error?.name === "AbortError") throw error;
    return { layoutMatches, nvsMatches, firmware: null, slot: "", error: errorMessage(error) };
  }
}

async function requireOfficialFlashCapacity(flasher, flashId, signal) {
  const flashSize = typeof flasher.detectFlashSize === "function"
    ? await flasher.detectFlashSize({ flashId, signal })
    : undefined;
  // Require an explicitly detected >=8 MB flash size.
  if (!["8MB", "16MB", "32MB", "64MB", "128MB", "256MB"].includes(flashSize)) {
    throw errorWithName("UnsupportedFlashSizeError", "This firmware needs an ESP32-S3 with at least 8 MB of detected flash. Flash capacity could not be confirmed or is too small.");
  }
  return flashSize;
}

// With `keepOpen`, a successful check leaves the port open and the chip in the flasher for the live
// log, which resets it into the firmware; otherwise the check resets the chip and closes the port.
export async function probeDevice({
  port, manifest, expectedPartitionTable,
  TransportCtor = WebSerialTransport, FlasherCtor = EspSerialFlasher, loadStub = null,
  onLog = () => {}, onStep = () => {}, onOpened = () => {}, onTrace = null,
  trace = false, keepOpen = false,
  timeoutMs = DEVICE_PROBE_TIMEOUT_MS + (expectedPartitionTable ? INSPECTION_TIMEOUT_MS : 0),
  cleanupTimeoutMs = TRANSPORT_CLEANUP_TIMEOUT_MS,
  onOwnership
}) {
  let transport;
  let flasher;
  let probed = false;
  const state = ownPortOperation(port, "probe", async (operation) => {
    operation.guard();
    transport = new TransportCtor(port, {
      bufferSize: DEFAULT_SERIAL_BUFFER_SIZE,
      onOpened: () => { if (!operation.cancelled && operation.foreground) onOpened(); },
      onTrace: trace && typeof onTrace === "function"
        ? (message) => { if (!operation.cancelled && operation.foreground) onTrace(message); }
        : null
    });
    flasher = new FlasherCtor({
      transport,
      baudRate: DEFAULT_BAUD_RATE,
      loadStub,
      onLog: (text) => { if (!operation.cancelled && operation.foreground) onLog(text); }
    });
    const connected = await flasher.connect({ signal: operation.signal, skipFlashId: true });
    operation.guard();
    const chipFamily = connected?.chipName || flasher.chip?.chipName;
    if (!chipFamily) throw errorWithName("ChipDetectionError", "The connected ESP chip could not be identified.");
    const build = selectManifestBuild(manifest, chipFamily, port.getInfo());
    if (!build) throw errorWithName("UnsupportedChipError", `${chipFamily} is not supported by this firmware.`);
    const mac = await readDeviceMac(flasher, "", operation.signal);
    operation.guard();
    // Always read the flash ID fresh between the two MAC reads rather than trusting any
    // pre-MAC value returned by connect().
    const flashId = typeof flasher.readFlashId === "function"
      ? await flasher.readFlashId({ signal: operation.signal })
      : undefined;
    operation.guard();
    const flashSize = await requireOfficialFlashCapacity(flasher, flashId, operation.signal);
    operation.guard();
    // Without the offer's partition table there is nothing to compare; only the chip is checked. A
    // failed read leaves the installed firmware unknown instead of failing the connection.
    let installed = null;
    if (expectedPartitionTable) {
      if (operation.foreground) onStep("Reading partition table and app header");
      try {
        installed = await inspectInstalledFirmware(flasher, expectedPartitionTable, flashSize,
          () => operation.guard(), (error) => operation.cancel(error), operation.signal);
      } catch (error) {
        operation.guard();
        installed = { error: errorMessage(error) };
      }
      operation.guard();
    }
    // The capacity also belongs to this MAC when no partition table was requested.
    await readDeviceMac(flasher, mac, operation.signal);
    operation.guard();
    probed = true;
    return { chipFamily, flashSize, build, mac, installed };
  }, (operation) => settleTransport(port, transport, flasher,
    probed && keepOpen && !operation.cancelled ? { keepOpen: true } : { reset: "hard_reset" }), onOwnership);
  return awaitPortOperation(state, timeoutMs, errorWithName(
    "DeviceProbeTimeoutError",
    "The serial device did not answer in flashing mode. Select an ESP32-S3 USB port; if it is an ESP32-S3, hold BOOT, tap RESET, then try again."
  ), cleanupTimeoutMs);
}

// With `keepOpen`, a successful install leaves the port open for the live log, which starts the new
// firmware; otherwise the install resets the chip itself and closes the port.
export async function flashDevice({
  port, offer, eraseFirst, expectedMac = "",
  TransportCtor = WebSerialTransport, FlasherCtor = EspSerialFlasher, loadStub = null,
  fetchImpl = fetch, trace = false, keepOpen = false,
  onState = () => {}, onLog = () => {}, onTrace = null, onOwnership
}) {
  requireOffer(offer);
  const manifest = offer.manifest;
  let transport;
  let flasher;
  let completed = false;
  const state = ownPortOperation(port, "flash", async (operation) => {
    operation.guard();
    transport = new TransportCtor(port, {
      bufferSize: DEFAULT_SERIAL_BUFFER_SIZE,
      onTrace: trace && typeof onTrace === "function"
        ? (message) => { if (!operation.cancelled && operation.foreground) onTrace(message); }
        : null
    });
    flasher = new FlasherCtor({
      transport,
      baudRate: DEFAULT_BAUD_RATE,
      loadStub,
      onLog: (text) => { if (!operation.cancelled && operation.foreground) onLog(text); }
    });
    const report = (value) => { operation.guard(); onState(value); };
    report({ stage: "connecting", percentage: 0, message: "Checking device" });
    const connected = await flasher.connect({ signal: operation.signal, skipFlashId: true });
    operation.guard();
    const chipFamily = connected?.chipName || flasher.chip?.chipName;
    const build = selectManifestBuild(manifest, chipFamily, port.getInfo());
    if (!build) throw errorWithName("UnsupportedChipError",
      chipFamily ? `${chipFamily} is not supported by this firmware.` : "The ESP chip could not be identified.");
    const initialMac = await readDeviceMac(flasher, expectedMac, operation.signal);
    operation.guard();
    // Always read the flash ID fresh after binding initialMac rather than reusing connect().flashId.
    const flashId = typeof flasher.readFlashId === "function"
      ? await flasher.readFlashId({ signal: operation.signal })
      : undefined;
    operation.guard();
    const flashSize = await requireOfficialFlashCapacity(flasher, flashId, operation.signal);
    operation.guard();
    report({ stage: "preparing", percentage: 0, message: "Loading firmware" });
    const fileArray = await fetchFirmwareParts(build, offer, fetchImpl, operation.signal).catch(async (error) => {
      // The write-path check below will not run. Only the same board may retry this download.
      operation.guard();
      await readDeviceMac(flasher, initialMac, operation.signal);
      operation.guard();
      operation.downloadFailed = true;
      throw error || integrityError("Firmware download failed without an error message.");
    });
    operation.guard();
    let installed;
    if (!eraseFirst) {
      const table = fileArray.find((part) => part.address === PARTITION_TABLE_OFFSET);
      if (!table) throw integrityError("The firmware offer is missing its partition table.");
      try {
        installed = await inspectInstalledFirmware(flasher, table.data, flashSize,
          () => operation.guard(), (error) => operation.cancel(error), operation.signal);
      } catch (error) {
        operation.guard();
        installed = { error: errorMessage(error) };
      }
      operation.guard();
    }
    // Both downloading and inspecting flash can take seconds on a persistent USB-UART adapter.
    // Bind the layout result and the first write or erase to the board that is still connected.
    const mac = await readDeviceMac(flasher, initialMac, operation.signal);
    operation.guard();
    if (!eraseFirst && !canKeepData(installed, manifest.name)) {
      const mismatch = installed.nvsMatches === undefined
        ? errorWithName("NvsVerifyError", `Pre-flash NVS layout check failed: ${installed.error}`)
        : errorWithName("NvsLayoutMismatchError", installed.nvsMatches
          ? "The connected ESP32 is not running this firmware. Clean flash required."
          : "The connected ESP32 has a different NVS partition layout. Clean flash required.");
      mismatch.recheck = { chipFamily, flashSize, mac, installed };
      throw mismatch;
    }
    if (eraseFirst) {
      report({ stage: "erasing", percentage: 0, message: "Erasing flash" });
      await flasher.eraseFlash({ signal: operation.signal });
      operation.guard();
      await readDeviceMac(flasher, mac, operation.signal);
      operation.guard();
    }
    report({ stage: "writing", percentage: 0, message: "Writing firmware" });
    await flasher.writeFlash({
      fileArray,
      eraseAll: false,
      compress: true,
      signal: operation.signal,
      reportProgress(fileIndex, written, total) {
        if (!operation.cancelled && operation.foreground) onState({
          stage: "writing", percentage: combinedProgress(fileArray, fileIndex, written, total), message: "Writing firmware"
        });
      }
    });
    operation.guard();
    report({ stage: "restarting", percentage: 100, message: "Starting firmware" });
    if (!keepOpen) await flasher.after("hard_reset", { signal: operation.signal });
    operation.guard();
    completed = true;
    return { chipFamily, flashSize, build, mac };
  }, (operation) => settleTransport(port, transport, flasher,
    !completed || (keepOpen && operation.cancelled) ? { reset: "hard_reset" } : { keepOpen }), onOwnership);
  return awaitPortOperation(state, DEVICE_FLASH_TIMEOUT_MS,
    errorWithName("DeviceFlashTimeoutError", "Firmware installation timed out."));
}

export function attachWebInstaller({
  root,
  serial,
  TransportCtor = WebSerialTransport,
  FlasherCtor = EspSerialFlasher,
  loadStub = null,
  stubPath = "",
  stubSha256 = "",
  fetchImpl = fetch,
  cryptoImpl = globalThis.crypto,
  manifestPath = "manifest.json",
  SerialPortCtor = globalThis.SerialPort,
  followLog = true, // open the live log after connecting and after installing
  trace = false, // also log serial flasher packet trace (diagnostics; the page enables it with ?trace)
  channel = "", // feed shown next to the version: "development" or "release"
  openUrlImpl = (url) => globalThis.window?.open?.(url, "_blank", "noopener,noreferrer"),
  improvProbeDelayMs = IMPROV_PROBE_DELAY_MS,
  improvProbeTimeoutMs = IMPROV_PROBE_TIMEOUT_MS,
  improvProbeRetryDelayMs = IMPROV_PROBE_RETRY_DELAY_MS
}) {
  if (!root) throw new Error("The installer root is missing.");

  const element = (id) => root.querySelector(`#${id}`);
  const connectButton = element("connect-button");
  const disconnectButton = element("disconnect-button");
  const resetButton = element("reset-button");
  const retryReadButton = element("retry-read-button");
  const flashButton = element("flash-button");
  const cleanFlashButton = element("clean-flash-button");
  const monitorOutput = element("serial-monitor-output");
  const monitorLive = element("serial-monitor-live");
  const versionValue = element("firmware-version-value");
  const channelLabel = element("release-channel");
  const logPanel = element("serial-log");
  const wifiModal = element("wifi-setup-modal");
  const wifiBackdrop = element("wifi-modal-backdrop");
  const wifiStatusPill = element("wifi-status-pill");
  const wifiForm = element("wifi-setup-form");
  const wifiSsidSelect = element("wifi-ssid-select");
  const wifiSsidInput = element("wifi-ssid-input");
  const wifiScanButton = element("wifi-scan-button");
  const wifiPasswordInput = element("wifi-password-input");
  const wifiPasswordToggle = element("wifi-password-toggle");
  const wifiFeedback = element("wifi-feedback");
  const wifiSkipButton = element("wifi-skip-button");
  const wifiConnectButton = element("wifi-connect-button");

  let generation = 0;
  let current = null;
  let foreground = null;
  let manifest = null;
  let offer = null;
  let expectedTable = null;
  let monitorPendingLine = "";
  let pendingInitialWifi = null;
  let wifiState = {
    detected: false,
    open: false,
    manualSsid: false,
    scanning: false,
    provisioning: false,
    deviceState: null,
    networks: [],
    redirectUrl: "",
    feedback: "",
    feedbackLevel: "info",
    probeTimer: null,
    client: null
  };
  // Connect pairs the chosen port (the chooser grants this page access); Disconnect unpairs it again.
  const canForget = supportsSerialForget(serial, SerialPortCtor);
  const serialSupported = Boolean(
    serial && typeof serial.requestPort === "function" && globalThis.isSecureContext
  );

  // With tracing, the transport reports every packet; the trace goes to the log, not the console.
  const traceStarted = Date.now();
  const stubLoader = loadStub || (
    stubPath
      ? createFetchStubLoader(new URL(stubPath, location.href).toString(), {
        fetchImpl,
        expectedSha256: stubSha256,
        cryptoImpl
      })
      : null
  );
  const reportTrace = trace
    ? (message) => appendWholeLines(`TRACE +${Date.now() - traceStarted} ms ${message}`, "info")
    : null;

  const appendRenderedMonitorLine = ({ text, terminated }, level = serialLogLevel(text)) => {
    const line = monitorOutput.ownerDocument.createElement("span");
    line.className = `installer-monitor-line installer-monitor-line-${level}`;
    line.textContent = `${stripSerialAnsi(text)}${terminated ? "\n" : ""}`;
    monitorOutput.append(line);
  };

  // Everything the page reports goes to the log; installer lines carry a time stamp and are rendered
  // whole, so a device line that is still incomplete cannot absorb them.
  function appendWholeLines(text, level) {
    // An unfinished device or esptool line, such as "Connecting....", is shown as it stands first.
    if (monitorPendingLine) {
      appendRenderedMonitorLine({ text: monitorPendingLine.replace(/\r$/, ""), terminated: true });
      monitorPendingLine = "";
    }
    for (const line of text.split("\n")) appendRenderedMonitorLine({ text: line, terminated: true }, level);
    settleMonitor();
  }
  // The log slides out while a device is linked and back in on Disconnect or unplug. A warning or
  // error slides it out as well, so neither is ever hidden; plain status lines may land in a closed log.
  const showLog = (open) => {
    root.dataset.log = open ? "open" : "closed";
    if (!logPanel) return;
    logPanel.setAttribute("aria-hidden", open ? "false" : "true");
    // A closed log keeps no keyboard focus, even where Chrome makes an overflowing scroller focusable.
    logPanel.inert = !open;
  };
  const appendStatusLine = (message, level = "status") => {
    const time = new Date().toLocaleTimeString([], { hour12: false });
    appendWholeLines(`[${time}] ${message}`, level);
    if (level === "warning" || level === "error") showLog(true);
  };

  const appendMonitor = (text, { flush = false } = {}) => {
    if (!text && !flush) return;
    const parsed = splitSerialChunk(monitorPendingLine, text, flush);
    monitorPendingLine = parsed.pending;
    // Log text is untrusted: it is rendered as plain text and never interpreted.
    for (const line of parsed.lines) appendRenderedMonitorLine(line);
    settleMonitor();
  };

  // The log follows new lines only while it is scrolled to its end. Scrolling up holds the view
  // until the user scrolls back down to the end.
  let logAtEnd = true;
  monitorOutput.addEventListener("scroll", () => {
    logAtEnd = monitorOutput.scrollHeight - monitorOutput.scrollTop - monitorOutput.clientHeight <= LOG_END_SLACK_PX;
  });
  function settleMonitor() {
    if (monitorOutput.textContent.length + monitorPendingLine.length > MAX_MONITOR_CHARS) {
      // Trim in batches so a busy UART does not force a full DOM rebuild on every following chunk.
      const keep = Math.floor(MAX_MONITOR_CHARS * 0.8);
      const retained = `${monitorOutput.textContent}${stripSerialAnsi(monitorPendingLine)}`.slice(-keep);
      const heightBefore = monitorOutput.scrollHeight;
      monitorOutput.replaceChildren();
      const reparsed = splitSerialChunk("", retained);
      monitorPendingLine = reparsed.pending;
      reparsed.lines.forEach((line) => appendRenderedMonitorLine(line));
      // A held view keeps showing the same lines although older ones above it were dropped.
      if (!logAtEnd) monitorOutput.scrollTop = Math.max(0, monitorOutput.scrollTop - (heightBefore - monitorOutput.scrollHeight));
    }
    if (logAtEnd) monitorOutput.scrollTop = monitorOutput.scrollHeight;
  }

  // Flash progress fills the button that started the installation; no other control shows it.
  const setProgress = (button, percentage) => {
    for (const control of [flashButton, cleanFlashButton]) {
      if (control === button) continue;
      delete control.dataset.progress;
      control.style.removeProperty("--progress");
    }
    if (!button) return;
    const value = Math.min(100, Math.max(0, Math.round(percentage || 0)));
    button.dataset.progress = String(value);
    button.style.setProperty("--progress", `${value}%`);
  };

  const isCurrent = (session) => Boolean(session && current === session && generation === session.id);
  const syncControls = () => {
    const connected = Boolean(current?.compatible);
    const lease = current && serialPortLease(current.port);
    const monitorSelected = Boolean(current?.monitor && lease === current.monitor.lease);
    const monitorOwns = Boolean(monitorSelected && lease.phase === "monitor" &&
      current.monitor.readyFinished && !current.monitor.cancelled);
    const nativePending = Boolean(lease && lease.phase !== "quarantined" && !monitorOwns);
    const busy = Boolean(foreground) || nativePending;
    // Device actions may take the port over from the live log, never from a pending or quarantined
    // native operation. Unavailable controls are greyed out; Connect and Disconnect share one place.
    const portReady = connected && !busy && !(lease && !monitorOwns);
    const linked = connected || foreground?.kind === "probe";
    connectButton.hidden = linked;
    connectButton.disabled = !offer || !expectedTable || !serialSupported || Boolean(foreground);
    disconnectButton.hidden = !linked;
    disconnectButton.disabled = foreground?.kind === "flash";
    resetButton.hidden = false;
    resetButton.disabled = !portReady;
    // Keep-data Flash requires confirmed NVS offset and size match. When the partition table could
    // not be read, offer Retry read beside Clean flash instead of risking an NVS-layout mismatch.
    const probeRequired = Boolean(connected && current.device?.probeRequired);
    const retryReadNeeded = probeRequired || Boolean(connected && current.device?.nvsReadFailed);
    const eraseRequired = Boolean(connected && !current.device?.updatable);
    if (retryReadButton) {
      retryReadButton.hidden = !retryReadNeeded;
      retryReadButton.disabled = !portReady || !retryReadNeeded;
    }
    flashButton.hidden = eraseRequired;
    flashButton.disabled = !portReady || eraseRequired;
    cleanFlashButton.hidden = false;
    cleanFlashButton.disabled = !portReady || probeRequired;
    root.dataset.busy = busy ? "true" : "false";
    root.dataset.ownership = lease?.phase || "idle";
    root.setAttribute?.("aria-busy", busy ? "true" : "false");
    for (const [button, kind] of [[connectButton, "probe"], [retryReadButton, "probe"], [flashButton, "flash"], [cleanFlashButton, "flash"], [resetButton, "monitor"]]) {
      if (!button) continue;
      button.setAttribute("aria-busy", foreground?.kind === kind || (nativePending && lease.kind === kind) ? "true" : "false");
    }
  };
  subscribeSerialOwnership(syncControls);
  const captureOwnership = (session) => (operation) => {
    session.operation = operation;
    operation.settled.then(() => {
      if (session.operation === operation) session.operation = null;
      syncControls();
    });
    syncControls();
  };
  const clearWifiPassword = () => {
    if (!wifiPasswordInput) return;
    wifiPasswordInput.value = "";
    wifiPasswordInput.type = "password";
    if (wifiPasswordToggle) {
      wifiPasswordToggle.textContent = "Show";
      wifiPasswordToggle.setAttribute("aria-label", "Show password");
    }
  };

  const updateWifiPasswordPlaceholder = () => {
    if (!wifiPasswordInput || !wifiSsidSelect) return;
    const selected = wifiState.networks.find((item) => item.ssid === wifiSsidSelect.value);
    wifiPasswordInput.placeholder = selected && !selected.secured
      ? "Open network (no password)"
      : "••••••••";
  };

  const renderWifiNetworkOptions = () => {
    if (!wifiSsidSelect) return;
    const previous = wifiSsidSelect.value;
    const doc = wifiSsidSelect.ownerDocument;
    wifiSsidSelect.replaceChildren();
    if (wifiState.networks.length === 0) {
      const manual = doc.createElement("option");
      manual.value = MANUAL_SSID_VALUE;
      manual.textContent = wifiState.scanning ? "Scanning for networks…" : "Enter network name manually";
      wifiSsidSelect.append(manual);
      wifiSsidSelect.value = MANUAL_SSID_VALUE;
    } else {
      for (const network of wifiState.networks) {
        const option = doc.createElement("option");
        option.value = network.ssid;
        const lock = network.secured ? "Secured" : "Open";
        option.textContent = `${network.ssid} (${network.rssi} dBm · ${lock})`;
        wifiSsidSelect.append(option);
      }
      const manual = doc.createElement("option");
      manual.value = MANUAL_SSID_VALUE;
      manual.textContent = "Enter network name manually…";
      wifiSsidSelect.append(manual);
      if (wifiState.manualSsid) {
        wifiSsidSelect.value = MANUAL_SSID_VALUE;
      } else if (previous && wifiState.networks.some((n) => n.ssid === previous)) {
        wifiSsidSelect.value = previous;
      } else {
        wifiSsidSelect.value = wifiState.networks[0].ssid;
      }
    }
    if (wifiSsidInput) {
      wifiSsidInput.hidden = wifiSsidSelect.value !== MANUAL_SSID_VALUE;
    }
    updateWifiPasswordPlaceholder();
  };

  const syncWifiModal = () => {
    if (!wifiModal) return;
    const wasHidden = wifiModal.hidden;
    const visible = Boolean(current?.compatible && wifiState.detected && wifiState.open);
    wifiModal.hidden = !visible;
    root.dataset.wifiModal = visible ? "true" : "false";
    const doc = wifiModal.ownerDocument;
    doc?.documentElement?.classList?.toggle?.("modal-open", visible);
    doc?.body?.classList?.toggle?.("modal-open", visible);
    const busy = wifiState.scanning || wifiState.provisioning;

    if (wifiStatusPill) {
      let pillState = "ready";
      let pillLabel = "USB · Improv";
      if (wifiState.provisioning) { pillState = "busy"; pillLabel = "Connecting…"; }
      else if (wifiState.scanning) { pillState = "busy"; pillLabel = "Scanning…"; }
      else if (wifiState.feedbackLevel === "error") { pillState = "error"; pillLabel = "Error"; }
      else if (wifiState.deviceState === IMPROV_STATE.AWAITING_AUTHORIZATION) {
        pillState = "busy"; pillLabel = improvStateLabel(wifiState.deviceState);
      }
      wifiStatusPill.dataset.state = pillState;
      wifiStatusPill.textContent = pillLabel;
    }

    if (wifiScanButton) {
      wifiScanButton.disabled = busy || !wifiState.client;
      wifiScanButton.textContent = wifiState.scanning ? "Scanning…" : "Rescan";
    }
    if (wifiSsidSelect) wifiSsidSelect.disabled = busy;
    if (wifiSsidInput) {
      wifiSsidInput.disabled = busy;
      wifiSsidInput.hidden = !wifiSsidSelect || wifiSsidSelect.value !== MANUAL_SSID_VALUE;
    }
    if (wifiPasswordInput) wifiPasswordInput.disabled = busy;
    if (wifiPasswordToggle) wifiPasswordToggle.disabled = busy;
    if (wifiSkipButton) wifiSkipButton.disabled = wifiState.provisioning;
    if (wifiConnectButton) {
      wifiConnectButton.disabled = busy || !wifiState.client || wifiState.deviceState === IMPROV_STATE.AWAITING_AUTHORIZATION;
      wifiConnectButton.textContent = wifiState.provisioning ? "Connecting…" : "Save & connect";
      wifiConnectButton.setAttribute("aria-busy", wifiState.provisioning ? "true" : "false");
    }
    if (wifiFeedback) {
      wifiFeedback.textContent = wifiState.feedback || DEFAULT_WIFI_HELP;
      wifiFeedback.dataset.level = wifiState.feedback ? wifiState.feedbackLevel : "info";
    }
    if (visible && wasHidden) {
      (wifiSsidSelect && !wifiSsidSelect.disabled ? wifiSsidSelect : wifiSkipButton)?.focus?.();
    }
  };

  const closeWifiModal = () => {
    if (wifiState.provisioning) return;
    pendingInitialWifi = null;
    wifiState.open = false;
    if (wifiSsidInput) wifiSsidInput.value = "";
    clearWifiPassword();
    syncWifiModal();
  };

  const resetWifiState = ({ clearPending = true } = {}) => {
    if (clearPending) pendingInitialWifi = null;
    if (wifiState.probeTimer) clearTimeout(wifiState.probeTimer);
    wifiState.client?.dispose();
    wifiState = {
      detected: false,
      open: false,
      manualSsid: false,
      scanning: false,
      provisioning: false,
      deviceState: null,
      networks: [],
      redirectUrl: "",
      feedback: "",
      feedbackLevel: "info",
      probeTimer: null,
      client: null
    };
    if (wifiSsidInput) wifiSsidInput.value = "";
    clearWifiPassword();
    renderWifiNetworkOptions();
    syncWifiModal();
  };

  const scanWifiNetworks = async () => {
    const client = wifiState.client;
    if (!client || wifiState.scanning || wifiState.provisioning) return [];
    wifiState.scanning = true;
    wifiState.feedback = "Scanning for nearby 2.4 GHz Wi-Fi networks…";
    wifiState.feedbackLevel = "info";
    renderWifiNetworkOptions();
    syncWifiModal();
    try {
      const networks = await client.scanNetworks({ timeoutMs: IMPROV_SCAN_TIMEOUT_MS });
      if (wifiState.client !== client) return [];
      wifiState.networks = networks;
      wifiState.scanning = false;
      wifiState.feedback = networks.length > 0 ? "" : "No networks returned by scan. Enter your Wi-Fi name manually.";
      wifiState.feedbackLevel = "info";
      renderWifiNetworkOptions();
      syncWifiModal();
      return networks;
    } catch (error) {
      if (wifiState.client !== client) return [];
      wifiState.scanning = false;
      wifiState.feedback = `${errorMessage(error)} Enter your Wi-Fi name manually.`;
      wifiState.feedbackLevel = "info";
      renderWifiNetworkOptions();
      syncWifiModal();
      return [];
    }
  };

  // Opens initial Wi-Fi setup strictly after a successful Clean flash when the board reports
  // READY (or AWAITING_AUTHORIZATION). Normal Flash, Connect, Retry read, and Reset never arm
  // pendingInitialWifi and never open this popup.
  const handleImprovDetected = (session, client, state) => {
    if (!isCurrent(session) || wifiState.client !== client) return;
    if (!pendingInitialWifi || pendingInitialWifi.session !== session) return;
    wifiState.deviceState = state;
    if (client.redirectUrl) wifiState.redirectUrl = client.redirectUrl;

    if (state === IMPROV_STATE.PROVISIONED) {
      if (!wifiState.open && !wifiState.provisioning) {
        pendingInitialWifi = null;
        return;
      }
      return;
    }

    if (state !== IMPROV_STATE.READY && state !== IMPROV_STATE.AWAITING_AUTHORIZATION) return;
    const firstOpen = !wifiState.open;
    wifiState.detected = true;
    wifiState.open = true;
    if (firstOpen) {
      if (state === IMPROV_STATE.READY) {
        appendStatusLine("No Wi-Fi configured; opening USB Wi-Fi setup");
      } else {
        appendStatusLine("Wi-Fi setup requires pressing the device button", "warning");
        wifiState.feedback = improvErrorMessage(IMPROV_ERROR.NOT_AUTHORIZED);
        wifiState.feedbackLevel = "info";
      }
      renderWifiNetworkOptions();
    }
    syncWifiModal();
    if (firstOpen && state === IMPROV_STATE.READY && wifiState.networks.length === 0) {
      scanWifiNetworks();
    }
  };

  const connectWifi = async ({ ssid, password = "" } = {}) => {
    const client = wifiState.client;
    const session = current;
    if (!client || !isCurrent(session) || wifiState.provisioning) return null;
    // Do not trim SSID: leading/trailing spaces are valid 802.11 SSID bytes (matching setup.html).
    const chosenSsid = typeof ssid === "string"
      ? ssid
      : (wifiSsidSelect && wifiSsidSelect.value !== MANUAL_SSID_VALUE
        ? wifiSsidSelect.value
        : (wifiSsidInput?.value || ""));
    const chosenPassword = typeof ssid === "string" ? password : (wifiPasswordInput?.value || "");
    if (!chosenSsid) {
      wifiState.feedback = "Enter or select a Wi-Fi network name.";
      wifiState.feedbackLevel = "error";
      syncWifiModal();
      wifiSsidInput?.focus?.();
      return null;
    }
    wifiState.provisioning = true;
    wifiState.feedback = `Connecting board to "${chosenSsid}"…`;
    wifiState.feedbackLevel = "info";
    syncWifiModal();
    appendStatusLine(`Sending Wi-Fi settings for "${chosenSsid}"`);
    try {
      const outcome = await client.provision({
        ssid: chosenSsid,
        password: chosenPassword,
        timeoutMs: IMPROV_PROVISION_TIMEOUT_MS
      });
      if (wifiState.client !== client || !isCurrent(session)) return null;
      const targetUrl = sanitizeImprovUrl(outcome?.redirectUrl || client.redirectUrl || "") || DEFAULT_DEVICE_URL;
      wifiState.provisioning = false;
      wifiState.deviceState = IMPROV_STATE.PROVISIONED;
      wifiState.redirectUrl = targetUrl;
      wifiState.open = false;
      wifiState.feedback = "";
      wifiState.feedbackLevel = "info";
      pendingInitialWifi = null;
      if (wifiSsidInput) wifiSsidInput.value = "";
      clearWifiPassword();
      syncWifiModal();
      // window.open with noopener,noreferrer always returns null per the HTML standard even when
      // the new tab opens cleanly; report the target URL neutrally in the log.
      openUrlImpl?.(targetUrl);
      appendStatusLine(`Wi-Fi connected to "${chosenSsid}" · opening ${targetUrl} (reload in a few seconds if the device is still restarting)`, "ok");
      return { ...outcome, redirectUrl: targetUrl };
    } catch (error) {
      if (wifiState.client !== client || !isCurrent(session)) return null;
      wifiState.provisioning = false;
      wifiState.feedback = errorMessage(error);
      wifiState.feedbackLevel = "error";
      appendStatusLine(`Wi-Fi setup failed: ${errorMessage(error)}`, "error");
      syncWifiModal();
      return null;
    }
  };

  const probeImprov = async ({ session = current, allowRetry = false } = {}) => {
    const client = wifiState.client;
    if (!client || !isCurrent(session)) return null;
    if (!pendingInitialWifi || pendingInitialWifi.session !== session) return null;
    if (wifiState.detected) return { state: wifiState.deviceState, deviceInfo: client.deviceInfo, redirectUrl: wifiState.redirectUrl };
    try {
      const result = await client.probe({ timeoutMs: improvProbeTimeoutMs });
      if (!isCurrent(session) || wifiState.client !== client) return null;
      if (result) {
        handleImprovDetected(session, client, result.state);
        return result;
      }
      if (allowRetry && !wifiState.detected && pendingInitialWifi?.session === session && improvProbeRetryDelayMs > 0) {
        wifiState.probeTimer = setTimeout(() => {
          wifiState.probeTimer = null;
          probeImprov({ session, allowRetry: false });
        }, improvProbeRetryDelayMs);
      }
      return null;
    } catch (_error) {
      return null;
    }
  };

  const setDisconnected = () => {
    resetWifiState();
    root.dataset.connected = "false";
    root.dataset.flashing = "false";
    root.dataset.finished = "false";
    monitorLive.textContent = "Stopped";
    monitorLive.dataset.state = "stopped";
    setProgress(null);
    syncControls();
  };
  // Stopping the log closes the port, unless an install takes it over (`keepOpen`).
  const stopMonitor = async ({ session = current, keepOpen = false } = {}) => {
    const operation = session?.monitor;
    if (!operation) return;
    if (isCurrent(session)) resetWifiState();
    operation.keepOpen = keepOpen;
    operation.cancel();
    if (isCurrent(session)) {
      monitorLive.textContent = "Closing";
      monitorLive.dataset.state = "closing";
      syncControls();
    }
    let outcome;
    try {
      outcome = await withTimeout(operation.settled, TRANSPORT_CLEANUP_TIMEOUT_MS,
        errorWithName("SerialCleanupTimeoutError", "Serial monitor cleanup timed out."));
    } catch (error) { throw cleanupFailure(error, new Error("Native monitor open, reset or cleanup is still pending."), operation.port); }
    if (outcome.cleanupError) throw cleanupFailure(outcome.error, outcome.cleanupError, operation.port);
    if (outcome.error && outcome.error.name !== "SerialOperationCancelledError") throw outcome.error;
    if (isCurrent(session)) {
      monitorLive.textContent = "Stopped";
      monitorLive.dataset.state = "stopped";
      syncControls();
    }
  };
  const disconnect = async () => {
    const session = current;
    const previousForeground = foreground;
    const disconnectGeneration = ++generation;
    current = null;
    foreground = null;
    monitorPendingLine = "";
    session?.operation?.cancel();
    previousForeground?.operation?.cancel();
    setDisconnected();
    showLog(false);
    if (!session) return;
    try {
      if (session.monitor) await stopMonitor({ session });
      else if (session.operation) {
        const outcome = await withTimeout(session.operation.settled, TRANSPORT_CLEANUP_TIMEOUT_MS,
          errorWithName("SerialCleanupTimeoutError", "Serial cleanup is still pending."));
        if (outcome.cleanupError) throw cleanupFailure(outcome.error, outcome.cleanupError, session.port);
      }
      // A port handed on by a check or install that the log never took: the chip may still run the
      // flasher, so start the firmware, then close the port.
      const port = session.port;
      if (serialPortIsOpen(port) && !serialPortLease(port)) {
        const lease = acquireSerialPortLease(port, "close");
        try {
          try { await resetToUserFirmware(port); } catch (_error) { /* a lost device cannot be reset */ }
          await port.close();
        } finally {
          if (serialPortIsOpen(port)) updateSerialPortLease(lease, "quarantined");
          else releaseSerialPortLease(lease);
        }
      }
    } catch (error) {
      if (!current && generation === disconnectGeneration) appendStatusLine(`Disconnect: ${errorMessage(error)}`, "error");
    }
  };
  const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((accept, fail) => { resolve = accept; reject = fail; });
    promise.catch(() => {});
    return { promise, resolve, reject };
  };
  const startMonitor = async () => {
    const session = current;
    if (!session?.compatible || foreground || session.monitor || serialPortLease(session.port)) return;
    const port = session.port;
    const token = { kind: "monitor", session };
    foreground = token;
    const readyMonitor = deferred();
    const stop = deferred();
    let reader;
    let readerAttached = false;
    let loop;
    let cancelReader;
    let loopError;
    let improvClient = null;
    let improvWriteChain = Promise.resolve();
    const cancelCapturedReader = () => {
      if (readerAttached && !cancelReader) {
        cancelReader = Promise.resolve().then(() => { if (readerAttached) return reader.cancel(); });
        cancelReader.catch(() => {});
      }
    };
    let operation;
    try {
      operation = ownPortOperation(port, "monitor", async (owned) => {
        owned.guard();
        // Usually the check or install hands the port over open; the log opens it only on its own.
        if (!serialPortIsOpen(port)) await port.open({ baudRate: DEFAULT_BAUD_RATE, bufferSize: DEFAULT_SERIAL_BUFFER_SIZE });
        owned.guard();
        if (!isCurrent(session)) throw errorWithName("SerialOperationCancelledError", "Monitor selection changed.");
        if (!port.readable) throw new Error("The serial input stream is unavailable.");
        reader = port.readable.getReader();
        readerAttached = true;
        const canWriteImprov = typeof port.writable?.getWriter === "function";
        const writeImprovBytes = (bytes) => {
          const run = async () => {
            if (owned.cancelled || !isCurrent(session) || !canWriteImprov || !port.writable) {
              throw errorWithName("SerialOperationCancelledError", "Monitor stopped.");
            }
            const writer = port.writable.getWriter();
            try {
              await writer.write(bytes);
            } finally {
              try { writer.releaseLock(); } catch (_error) { /* writer already released */ }
            }
          };
          const task = improvWriteChain.then(run, run);
          improvWriteChain = task.catch(() => {});
          return task;
        };
        if (canWriteImprov) {
          improvClient = new ImprovSerialClient({
            write: writeImprovBytes,
            onTrace: reportTrace ? (message) => { if (isCurrent(session)) reportTrace(message); } : null,
            onState: (state) => {
              if (owned.cancelled || !isCurrent(session) || wifiState.client !== improvClient) return;
              handleImprovDetected(session, improvClient, state);
            },
            onRedirectUrl: (url) => {
              if (owned.cancelled || !isCurrent(session) || wifiState.client !== improvClient) return;
              wifiState.redirectUrl = url;
              syncWifiModal();
            }
          });
        }
        const decoder = new TextDecoder();
        const improvStream = createImprovSerialStream({
          onLogBytes: (bytes) => {
            if (!owned.cancelled && isCurrent(session)) appendMonitor(decoder.decode(bytes, { stream: true }));
          },
          onPacket: (packet) => {
            if (!owned.cancelled && isCurrent(session)) improvClient?.feedPacket(packet);
          }
        });
        loop = (async () => {
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (owned.cancelled || !isCurrent(session)) break;
              if (done) break;
              if (typeof value === "string") appendMonitor(value);
              else improvStream.push(value);
            }
            if (!owned.cancelled && isCurrent(session)) {
              improvStream.flush();
              appendMonitor(decoder.decode(), { flush: true });
            }
          } catch (error) { loopError = serialFailure(error); }
          finally {
            try { reader.releaseLock(); readerAttached = false; } catch (error) { loopError ||= serialFailure(error); }
            stop.resolve();
          }
        })();
        appendStatusLine("Reset to firmware");
        await resetToUserFirmware(port, sleep, () => owned.guard());
        owned.guard();
        owned.readyFinished = true;
        readyMonitor.resolve();
        await stop.promise;
        if (loopError) throw loopError;
      }, async (owned) => {
        let error;
        improvClient?.dispose();
        cancelCapturedReader();
        if (cancelReader) { try { await cancelReader; } catch (failure) { error = serialFailure(failure); } }
        if (loop) { try { await loop; } catch (failure) { error ||= serialFailure(failure); } }
        try { await improvWriteChain; } catch (_failure) { /* cancelled write already settled */ }
        if (owned.keepOpen) return { released: !port.readable?.locked && !port.writable?.locked, error };
        if (serialPortIsOpen(port)) {
          try { await port.close(); } catch (failure) { return { released: false, error: error || serialFailure(failure) }; }
        }
        return { released: !serialPortIsOpen(port), error };
      }, captureOwnership(session));
      token.operation = operation;
      session.monitor = operation;
      operation.onCancel = () => { improvClient?.dispose(); stop.resolve(); cancelCapturedReader(); };
      operation.settled.then((outcome) => {
        readyMonitor.reject(outcome.error || outcome.cleanupError || new Error("The serial monitor stopped before it was ready."));
        if (!isCurrent(session) || session.monitor !== operation) return;
        resetWifiState();
        const error = outcome.cleanupError ? cleanupFailure(outcome.error, outcome.cleanupError, port) :
          outcome.error?.name !== "SerialOperationCancelledError" ? outcome.error : null;
        monitorLive.textContent = error ? "Error" : "Stopped";
        monitorLive.dataset.state = error ? "error" : "stopped";
        if (error) appendStatusLine(`Monitor stopped: ${errorMessage(error)}`, "error");
        if (!serialPortLease(port)) session.monitor = null;
        syncControls();
      });
      monitorLive.textContent = "Connecting";
      monitorLive.dataset.state = "connecting";
      syncControls();
      await withTimeout(Promise.race([readyMonitor.promise, operation.cancellation]), DEVICE_PROBE_TIMEOUT_MS,
        errorWithName("MonitorOpenTimeoutError", "Opening the serial monitor timed out."));
      if (!isCurrent(session) || operation.cancelled || session.monitor !== operation ||
          serialPortLease(port) !== operation.lease || operation.lease.phase !== "monitor") return;
      monitorLive.textContent = "Live";
      monitorLive.dataset.state = "live";
      appendStatusLine("Monitor 115200 baud");
      if (improvClient && isCurrent(session)) {
        wifiState.client = improvClient;
        if (pendingInitialWifi && pendingInitialWifi.session === session) {
          if (improvClient.detected && improvClient.state !== null) {
            handleImprovDetected(session, improvClient, improvClient.state);
          } else if (improvProbeDelayMs >= 0) {
            wifiState.probeTimer = setTimeout(() => {
              wifiState.probeTimer = null;
              probeImprov({ session, allowRetry: true });
            }, improvProbeDelayMs);
          }
        }
      }
    } catch (error) {
      operation?.cancel(error);
      const reported = operation && !operation.bodyFinished
        ? cleanupFailure(error, new Error("Native monitor open or reset is still pending."), port) : error;
      if (isCurrent(session)) {
        monitorLive.textContent = "Error";
        monitorLive.dataset.state = "error";
        appendStatusLine(`Monitor failed: ${errorMessage(reported)}`, "error");
      }
    } finally {
      if (operation) operation.foreground = false;
      if (foreground === token) foreground = null;
      syncControls();
    }
  };
  const requireNewProbe = (session) => {
    session.device = { ...session.device, firmware: null, updatable: false, probeRequired: true };
  };
  const applyProbeResult = (session, result) => {
    const { installed } = result;
    // Keep-data Flash requires a confirmed match on NVS offset and size. An unreadable partition
    // table leaves NVS unknown (neither true nor false), so Flash stays disabled and Retry read
    // is offered instead of risking overwriting settings stored at another offset.
    const nvsConfirmed = installed?.nvsMatches === true;
    const nvsReadFailed = Boolean(installed?.error) && installed?.nvsMatches !== true &&
      installed?.nvsMatches !== false;
    const unknown = Boolean(installed?.error) && nvsConfirmed;
    session.compatible = true;
    session.device = {
      chipFamily: result.chipFamily, flashSize: result.flashSize, mac: result.mac,
      firmware: installed?.firmware || null, unknown, nvsReadFailed,
      updatable: canKeepData(installed, manifest.name)
    };
    root.dataset.connected = "true";
    if (installed?.error) {
      const nvs = installed.nvsMatches === false ? "; NVS elsewhere"
        : nvsConfirmed ? "; NVS layout matches" : "; NVS layout unknown";
      appendStatusLine(`Installed firmware unknown: ${installed.error}${nvs}`, "warning");
    } else {
      const firmware = installed?.firmware?.project
        ? `${installed.firmware.project} ${installed.firmware.version} (${installed.slot})` : "none";
      const table = installed?.layoutMatches ? "matches" : nvsConfirmed ? "differs; NVS layout matches" : "differs";
      appendStatusLine(`Installed: ${firmware}; partition table ${table}`);
    }
    if (nvsReadFailed) appendStatusLine("Retry read to verify NVS layout, or use Clean flash", "warning");
    else if (!session.device.updatable) appendStatusLine("Clean flash required", "warning");
  };
  // Connect always asks with the browser's chooser; `paired` is a port the browser already lists as
  // paired, reconnected without asking (see reconnectPaired), which may leave a busy port unlogged.
  const connect = async ({ paired = null, quietBusy = false } = {}) => {
    if (!serialSupported || !offer || !expectedTable || foreground || current?.compatible) return;
    const token = { id: ++generation, kind: "probe", session: null };
    foreground = token;
    current = null;
    monitorPendingLine = "";
    setDisconnected();
    let session = null;
    let result;
    try {
      const port = paired || await serial.requestPort();
      if (foreground !== token || generation !== token.id) return;
      session = { id: token.id, port, compatible: false, device: null, monitor: null, operation: null };
      current = session;
      token.session = session;
      showLog(true);
      syncControls();
      result = await probeDevice({
        port, manifest, expectedPartitionTable: expectedTable,
        TransportCtor, FlasherCtor, loadStub: stubLoader, trace,
        keepOpen: followLog,
        onOpened: () => { if (isCurrent(session)) appendStatusLine(paired ? "Probe (paired port)" : "Probe"); },
        onOwnership: (operation) => { token.operation = operation; captureOwnership(session)(operation); },
        onLog: (text) => { if (isCurrent(session)) appendMonitor(text); },
        onTrace: reportTrace ? (message) => { if (isCurrent(session)) reportTrace(message); } : null,
        onStep: (message) => { if (isCurrent(session)) appendStatusLine(message); }
      });
      if (!isCurrent(session) || foreground !== token) return;
      applyProbeResult(session, result);
    } catch (error) {
      if (foreground !== token || generation !== token.id) return;
      setDisconnected();
      if (error?.name === "NotFoundError") appendStatusLine("No port selected");
      else if (isOpenFailure(error)) {
        if (!quietBusy) {
          appendStatusLine(paired ? "Paired port busy (open in another tab or program)" : "Probe failed: port busy (open in another tab or program)",
            paired ? "warning" : "error");
        }
        return PORT_BUSY;
      } else appendStatusLine(`Probe failed: ${errorMessage(error)}`, "error");
      return;
    } finally {
      if (foreground === token) foreground = null;
      syncControls();
    }
    if (followLog && isCurrent(session)) await startMonitor();
    return result;
  };
  const retryRead = async () => {
    const session = current;
    if (!session?.compatible || !offer || !expectedTable || foreground) return;
    const token = { kind: "probe", session };
    foreground = token;
    syncControls();
    let result;
    try {
      await stopMonitor({ session, keepOpen: true });
      if (!isCurrent(session) || foreground !== token) return;
      result = await probeDevice({
        port: session.port, manifest, expectedPartitionTable: expectedTable,
        TransportCtor, FlasherCtor, loadStub: stubLoader, trace,
        keepOpen: followLog,
        onOpened: () => { if (isCurrent(session)) appendStatusLine("Retry read"); },
        onOwnership: (operation) => { token.operation = operation; captureOwnership(session)(operation); },
        onLog: (text) => { if (isCurrent(session)) appendMonitor(text); },
        onTrace: reportTrace ? (message) => { if (isCurrent(session)) reportTrace(message); } : null,
        onStep: (message) => { if (isCurrent(session)) appendStatusLine(message); }
      });
      if (!isCurrent(session) || foreground !== token) return;
      applyProbeResult(session, result);
    } catch (error) {
      if (!isCurrent(session) || foreground !== token) return;
      requireNewProbe(session);
      appendStatusLine(`Retry read failed: ${errorMessage(error)}`, "error");
      return;
    } finally {
      if (foreground === token) foreground = null;
      syncControls();
    }
    if (followLog && isCurrent(session)) await startMonitor();
    return result;
  };
  // Restarts the firmware and follows its boot from the first line: the live log keeps its port and
  // only the reset line is pulsed; without a live log, starting one resets the firmware.
  const reset = async () => {
    const session = current;
    if (!session?.compatible || foreground) return;
    const monitor = session.monitor;
    const lease = serialPortLease(session.port);
    if (!monitor || lease !== monitor.lease || lease.phase !== "monitor" || !monitor.readyFinished || monitor.cancelled) {
      if (!monitor) await startMonitor();
      return;
    }
    const token = { kind: "monitor", session, operation: monitor };
    foreground = token;
    pendingInitialWifi = null;
    if (wifiState.open && !wifiState.provisioning) closeWifiModal();
    syncControls();
    try {
      appendStatusLine("Reset to firmware");
      await resetToUserFirmware(session.port, sleep, () => monitor.guard());
    } catch (error) {
      if (isCurrent(session) && !monitor.cancelled) appendStatusLine(`Reset failed: ${errorMessage(error)}`, "error");
    } finally {
      if (foreground === token) foreground = null;
      syncControls();
    }
  };
  const install = async ({ eraseFirst = false } = {}) => {
    const session = current;
    if (!session?.compatible || !offer || foreground) return;
    if (session.device?.probeRequired) {
      appendStatusLine("Flash refused: retry read to verify the connected ESP32 and its flash", "error");
      syncControls();
      return;
    }
    if (!eraseFirst && !session.device?.updatable) {
      appendStatusLine(session.device?.nvsReadFailed
        ? "Flash refused: NVS layout unverified; retry read or Clean flash"
        : "Flash refused: Clean flash required", "error");
      syncControls();
      return;
    }
    const selectedOffer = offer;
    const { name, version } = selectedOffer.manifest;
    const token = { kind: "flash", session };
    const progressButton = eraseFirst ? cleanFlashButton : flashButton;
    foreground = token;
    syncControls();
    let installed = false;
    try {
      await stopMonitor({ session, keepOpen: true });
      if (!isCurrent(session) || foreground !== token) return;
      root.dataset.flashing = "true";
      root.dataset.finished = "false";
      // The flasher, not the log, owns the port now; its lines still stream into the log.
      monitorLive.textContent = "Flashing";
      monitorLive.dataset.state = "flashing";
      setProgress(progressButton, 0);
      appendStatusLine(eraseFirst ? `Clean flash ${version}: erase all` : `Flash ${version}: NVS kept`);
      const flashed = await flashDevice({
        port: session.port, offer: selectedOffer, eraseFirst,
        expectedMac: session.device?.mac || "",
        TransportCtor, FlasherCtor, loadStub: stubLoader, fetchImpl, trace,
        keepOpen: followLog,
        onOwnership: (operation) => { token.operation = operation; captureOwnership(session)(operation); },
        onLog: (text) => { if (isCurrent(session)) appendMonitor(text); },
        onTrace: reportTrace ? (message) => { if (isCurrent(session)) reportTrace(message); } : null,
        onState: (state) => {
          if (isCurrent(session)) setProgress(progressButton, state.percentage);
        }
      });
      if (!isCurrent(session) || foreground !== token) return;
      root.dataset.flashing = "false";
      root.dataset.finished = "true";
      Object.assign(session.device, {
        chipFamily: flashed.chipFamily || session.device.chipFamily,
        flashSize: flashed.flashSize || session.device.flashSize,
        mac: flashed.mac || session.device.mac,
        firmware: { project: name, version }, unknown: false, nvsReadFailed: false, updatable: true
      });
      setProgress(null);
      appendStatusLine(`Installed ${version}`);
      installed = true;
    } catch (error) {
      if (!isCurrent(session) || foreground !== token) return;
      root.dataset.flashing = "false";
      root.dataset.finished = "false";
      setProgress(null);
      // Only the download can fail without invalidating the board check, and only after clean release.
      const operation = token.operation;
      const downloadOnly = operation?.downloadFailed && operation.cleanupSucceeded && !operation.cancelled;
      if (error?.recheck) {
        applyProbeResult(session, error.recheck);
      } else if (!downloadOnly) {
        requireNewProbe(session);
      }
      appendStatusLine(`Flash failed: ${errorMessage(error)}`, "error");
    } finally {
      if (isCurrent(session) && monitorLive.dataset.state === "flashing") {
        monitorLive.textContent = "Stopped";
        monitorLive.dataset.state = "stopped";
      }
      if (foreground === token) foreground = null;
      syncControls();
    }
    // Follow the new firmware's boot, which opens USB Wi-Fi setup only after a Clean flash.
    if (installed && followLog && isCurrent(session)) {
      if (eraseFirst) pendingInitialWifi = { session };
      await startMonitor();
    } else {
      pendingInitialWifi = null;
    }
  };
  // The Disconnect button also unpairs: after the port is closed, the browser forgets this page's
  // permission, so the next Connect asks again. Unplugging the device only disconnects.
  const portReleased = (port) => new Promise((resolve) => {
    if (!serialPortLease(port)) return resolve();
    let timer;
    const unsubscribe = subscribeSerialOwnership(() => {
      if (serialPortLease(port)) return;
      clearTimeout(timer);
      unsubscribe();
      resolve();
    });
    timer = setTimeout(() => { unsubscribe(); resolve(); }, PORT_RELEASE_WAIT_MS);
  });
  const disconnectAndUnpair = async () => {
    const port = current?.port;
    await disconnect();
    const disconnectGeneration = generation;
    if (!port || !canForget) return;
    await portReleased(port);
    if (current?.port === port) return;
    try {
      await forgetSerialPort(serial, port, { controller: { isReleaseBlocked: () => Boolean(foreground) } });
      if (!current && generation === disconnectGeneration) appendStatusLine("Port unpaired");
    } catch (error) {
      if (!current && generation === disconnectGeneration) {
        const feedback = releaseFeedback(error);
        appendStatusLine(feedback.kind === "error" ? `Unpair failed: ${feedback.message}` : `Unpair skipped: ${feedback.message}`,
          feedback.kind === "error" ? "error" : "status");
      }
    }
  };
  // Paired means connected: after a reload or a replug, the one port the browser still lists as
  // paired is reconnected, so the button shows the browser's state. Several paired ports stay for
  // the chooser.
  // connect() ignores this while connected or busy; after a failed check, a replug tries again.
  let reconnectingPaired = null;
  const reconnectPaired = () => {
    if (reconnectingPaired) return reconnectingPaired;
    reconnectingPaired = (async () => {
      let ports = [];
      try {
        ports = typeof serial.getPorts === "function" ? Array.from(await serial.getPorts()) : [];
      } catch (_error) {
        return;
      }
      if (ports.length !== 1) return;
      const [port] = ports;
      // The check itself is the only open; a busy port is retried quietly and gets one log line.
      for (let attempt = 1; attempt <= PAIRED_OPEN_ATTEMPTS; attempt++) {
        if (current?.compatible || foreground || serialPortLease(port)) return;
        if (await connect({ paired: port, quietBusy: attempt < PAIRED_OPEN_ATTEMPTS }) !== PORT_BUSY) return;
        if (attempt < PAIRED_OPEN_ATTEMPTS) await sleep(PAIRED_OPEN_RETRY_MS);
      }
    })().finally(() => { reconnectingPaired = null; });
    return reconnectingPaired;
  };
  connectButton.addEventListener("click", () => connect());
  disconnectButton.addEventListener("click", disconnectAndUnpair);
  resetButton.addEventListener("click", reset);
  retryReadButton?.addEventListener("click", () => retryRead());
  wifiSkipButton?.addEventListener("click", closeWifiModal);
  wifiBackdrop?.addEventListener("click", closeWifiModal);
  wifiModal?.ownerDocument?.addEventListener?.("keydown", (event) => {
    if (!wifiState.open) return;
    if (event.key === "Escape") {
      closeWifiModal();
      return;
    }
    if (event.key === "Tab") {
      const focusables = [wifiScanButton, wifiSsidSelect, wifiSsidInput, wifiPasswordInput,
        wifiPasswordToggle, wifiSkipButton, wifiConnectButton]
        .filter((el) => el && !el.hidden && !el.disabled);
      if (focusables.length === 0) return;
      const active = wifiModal.ownerDocument.activeElement;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && (active === first || !focusables.includes(active))) {
        event.preventDefault();
        last.focus?.();
      } else if (!event.shiftKey && (active === last || !focusables.includes(active))) {
        event.preventDefault();
        first.focus?.();
      }
    }
  });
  wifiScanButton?.addEventListener("click", () => scanWifiNetworks());
  wifiSsidSelect?.addEventListener("change", () => {
    const manual = wifiSsidSelect.value === MANUAL_SSID_VALUE;
    wifiState.manualSsid = manual;
    if (wifiSsidInput) {
      wifiSsidInput.hidden = !manual;
      if (manual) wifiSsidInput.focus();
    }
    updateWifiPasswordPlaceholder();
  });
  wifiPasswordToggle?.addEventListener("click", () => {
    if (!wifiPasswordInput) return;
    const showing = wifiPasswordInput.type === "text";
    wifiPasswordInput.type = showing ? "password" : "text";
    wifiPasswordToggle.textContent = showing ? "Show" : "Hide";
    wifiPasswordToggle.setAttribute("aria-label", showing ? "Show password" : "Hide password");
  });
  wifiForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    connectWifi();
  });
  flashButton.addEventListener("click", () => install());
  cleanFlashButton.addEventListener("click", () => install({ eraseFirst: true }));
  if (typeof serial?.addEventListener === "function") {
    serial.addEventListener("connect", () => reconnectPaired());
    serial.addEventListener("disconnect", (event) => {
      const port = event.port || event.target;
      if (port === current?.port) {
        appendStatusLine("USB disconnected");
        return disconnect();
      }
    });
  }
  setDisconnected();
  if (!serialSupported) appendStatusLine("Web Serial unavailable (Chrome or Edge required)", "error");

  const manifestUrl = new URL(manifestPath, location.href).toString();
  const ready = loadFirmwareOffer({ manifestUrl, fetchImpl, cryptoImpl })
    .then(async (loadedOffer) => {
      // The offered partition table tells whether an installed layout can be updated in place.
      const table = await fetchOfferPart(loadedOffer, PARTITION_TABLE_PART, fetchImpl);
      offer = loadedOffer;
      manifest = offer.manifest;
      expectedTable = table;
      if (typeof manifest.version === "string" && manifest.version) {
        versionValue.textContent = manifest.version;
        if (channelLabel && (channel === "development" || channel === "release")) {
          channelLabel.textContent = channel;
          channelLabel.dataset.kind = channel;
        }
      }
      syncControls();
    })
    .catch((error) => {
      appendStatusLine(`Manifest error: ${errorMessage(error)}`, "error");
    });

  return {
    connect, retryRead, reconnectPaired, disconnect, disconnectAndUnpair, reset, install, startMonitor, stopMonitor,
    probeImprov, scanWifiNetworks, connectWifi, ready,
    getSelectedPort: () => current?.port || null,
    isConnected: () => Boolean(current?.compatible)
  };
}
