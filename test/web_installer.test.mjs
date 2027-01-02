// Installer module tests: offer integrity, serial-port ownership, probe/flash/monitor lifecycles,
// the device check and the page.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createHash, webcrypto } from "node:crypto";
import {
  acquireSerialPortLease, forgetSerialPort, releaseSerialPortLease, serialPortLease
} from "../docs/serial-port-release.mjs";

import {
  attachWebInstaller,
  combinedProgress,
  describeSerialConnection,
  detectedSerialType,
  fetchFirmwareParts,
  fetchOfferPart,
  flashDevice,
  inspectInstalledFirmware,
  loadFirmwareOffer,
  otaSequenceCrc,
  parseAppDescription,
  parsePartitionTable,
  partitionTableLength,
  probeDevice,
  resetToUserFirmware,
  sameNvsLayout,
  selectBootPartition,
  serialLogLevel,
  selectManifestBuild,
  splitSerialChunk,
  stripSerialAnsi
} from "../docs/web-installer.mjs";
import {
  ESP_GET_SECURITY_INFO,
  ESP_READ_REG,
  ESP_SYNC,
  ESP_WRITE_REG,
  EspSerialFlasher,
  SlipDecoder,
  WebSerialTransport,
  slipEncode
} from "../docs/esp-serial-flasher.mjs";
import {
  IMPROV_ERROR, IMPROV_PACKET_TYPE, IMPROV_RPC, IMPROV_STATE,
  decodeImprovRpcResult, encodeImprovPacket, encodeImprovRpcResult
} from "../docs/improv-serial.mjs";

const APP_NAME = "daikin-altherma-esp32.bin";
const OFFICIAL_PARTS = [
  { path: "daikin-altherma-esp32-web-bootloader.bin", offset: 0, size: 0x6000 },
  { path: "daikin-altherma-esp32-web-partition-table.bin", offset: 0x8000, size: 0xc00 },
  { path: "daikin-altherma-esp32-web-ota_data_initial.bin", offset: 0xf000, size: 0x2000 },
  { path: APP_NAME, offset: 0x20000, size: 0x21000 }
];
const digest = (data) => createHash("sha256").update(data).digest("hex");

// partitions.csv in the ESP-IDF entry format; the entries match gen_esp32part.py output byte for byte
// (checked against the published daikin-altherma-esp32-web-partition-table.bin), padded like that file.
const PARTITION_TYPES = { app: 0, data: 1 };
const PARTITION_SUBTYPES = { nvs: 0x02, ota: 0x00, phy: 0x01, coredump: 0x03, undefined: 0x06, ota_0: 0x10, ota_1: 0x11 };
function partitionRows() {
  return fs.readFileSync(new URL("../partitions.csv", import.meta.url), "utf8").split("\n")
    .map((raw) => raw.trim()).filter((line) => line && !line.startsWith("#"))
    .map((line) => line.split(",").map((field) => field.trim()));
}
function partitionTableBytes(rows = partitionRows()) {
  const table = Buffer.alloc(0xc00, 0xff);
  rows.forEach(([name, type, subtype, offset, size], index) => {
    const at = index * 32;
    table.writeUInt16LE(0x50aa, at);
    table[at + 2] = PARTITION_TYPES[type];
    table[at + 3] = PARTITION_SUBTYPES[subtype];
    table.writeUInt32LE(Number(offset), at + 4);
    table.writeUInt32LE(Number(size), at + 8);
    table.fill(0, at + 12, at + 32);
    table.write(name, at + 12, 16, "latin1");
  });
  return table;
}
const PARTITION_TABLE = partitionTableBytes();
// The former 4 MB table (partitions.csv before commit 798f74c5): another layout, NVS in the same place.
const FORMER_4MB_ROWS = [
  ["nvs", "data", "nvs", "0x9000", "0x6000"],
  ["otadata", "data", "ota", "0xf000", "0x2000"],
  ["phy_init", "data", "phy", "0x11000", "0x1000"],
  ["coredump", "data", "coredump", "0x12000", "0xc000"],
  ["history", "data", "undefined", "0x1e000", "0x2000"],
  ["ota_0", "app", "ota_0", "0x20000", "0x1f0000"],
  ["ota_1", "app", "ota_1", "0x210000", "0x1f0000"]
];

// esp_image_header_t and the first segment header, then esp_app_desc_t (magic, version, project_name).
function appHead(project = "daikin-altherma-esp32", version = "1.2.3") {
  const head = Buffer.alloc(0x100, 0);
  head[0] = 0xe9;
  head.writeUInt32LE(0xabcd5432, 0x20);
  head.write(version, 0x30, 32, "latin1");
  head.write(project, 0x50, 32, "latin1");
  return head;
}

// esp_ota_select_entry_t; state 2 is ESP_OTA_IMG_VALID.
function otadataEntry(sequence, state = 2, crc = otaSequenceCrc(sequence)) {
  const entry = Buffer.alloc(32, 0xff);
  entry.writeUInt32LE(sequence, 0);
  entry.writeUInt32LE(state, 24);
  entry.writeUInt32LE(crc, 28);
  return entry;
}

// Sparse flash contents for readFlash; anything not listed reads as erased.
function flashImage(regions = { 0x8000: PARTITION_TABLE, 0x20000: appHead() }) {
  return (offset, length) => {
    const bytes = new Uint8Array(length).fill(0xff);
    for (const [start, data] of Object.entries(regions)) {
      for (let index = 0; index < data.length; index++) {
        const at = Number(start) + index - offset;
        if (at >= 0 && at < length) bytes[at] = data[index];
      }
    }
    return bytes;
  };
}
const INSTALLED_FLASH = flashImage();

function firmwareFixture(version = "1.2.3", byte = 0xa5) {
  const payloads = new Map(OFFICIAL_PARTS.map((part, index) =>
    [part.path, part.offset === 0x8000 ? Buffer.from(PARTITION_TABLE) : Buffer.alloc(part.size, (byte + index) & 0xff)]
  ));
  const document = {
    name: "daikin-altherma-esp32",
    version,
    provenance: { app_sha256: digest(payloads.get(APP_NAME)) },
    new_install_prompt_erase: true,
    builds: [{ chipFamily: "ESP32-S3", parts: OFFICIAL_PARTS.map(({ path, offset }) => ({ path, offset })) }]
  };
  const index = {
    schema_version: 1,
    manifest_sha256: "",
    artifacts: Array.from(payloads, ([path, data]) => ({ path, size: data.length, sha256: digest(data) }))
  };
  const fixture = {
    document, index, payloads, seen: [],
    refresh() {
      this.rawManifest = Buffer.from(JSON.stringify(document));
      index.manifest_sha256 = digest(this.rawManifest);
      this.rawIndex = Buffer.from(JSON.stringify(index));
      return this;
    },
    async fetch(url, options) {
      fixture.seen.push({ url, options });
      const name = new URL(url).pathname.split("/").at(-1);
      const data = name === "manifest.json" ? fixture.rawManifest :
        name === "artifacts.json" ? fixture.rawIndex : payloads.get(name);
      return {
        ok: Boolean(data), status: data ? 200 : 404, url, redirected: false,
        body: new ReadableStream({
          start(controller) {
            if (data) controller.enqueue(Uint8Array.from(data));
            controller.close();
          }
        }),
        async arrayBuffer() { throw new Error("bulk body consumption must never be used"); }
      };
    },
    load(manifestUrl = "https://example.test/dev/manifest.json") {
      return loadFirmwareOffer({ manifestUrl, fetchImpl: fixture.fetch, cryptoImpl: webcrypto });
    }
  };
  return fixture.refresh();
}

const manifest = {
  version: "1.2.3",
  builds: [
    { chipFamily: "ESP32-S3", serialType: "cdc", parts: [{ path: "cdc.bin", offset: 0x1000 }] },
    { chipFamily: "ESP32-S3", serialType: "uart", parts: [{ path: "uart.bin", offset: 0x1000 }] },
    { chipFamily: "ESP32-C3", parts: [{ path: "fallback.bin", offset: 0 }] }
  ]
};

test("native Espressif USB ports select the CDC build and UART bridges select UART", () => {
  const cdcInfo = { usbVendorId: 0x303a, usbProductId: 0x1001 };
  const uartInfo = { usbVendorId: 0x1a86, usbProductId: 0x55d3 };

  assert.equal(detectedSerialType(cdcInfo), "cdc");
  assert.equal(detectedSerialType(uartInfo), "uart");
  assert.equal(describeSerialConnection(cdcInfo), "USB Serial/JTAG");
  assert.equal(describeSerialConnection(uartInfo), "USB UART");
  assert.equal(selectManifestBuild(manifest, "ESP32-S3", cdcInfo).serialType, "cdc");
  assert.equal(selectManifestBuild(manifest, "ESP32-S3", uartInfo).serialType, "uart");
  assert.equal(selectManifestBuild(manifest, "ESP32-C3", cdcInfo).parts[0].path, "fallback.bin");
  assert.equal(selectManifestBuild(manifest, "ESP32", cdcInfo), undefined);
});

test("multi-part progress is weighted by each uncompressed image size", () => {
  const files = [
    { data: new Uint8Array(4), address: 0 },
    { data: new Uint8Array(6), address: 4 }
  ];
  assert.equal(combinedProgress(files, 0, 2, 4), 20);
  assert.equal(combinedProgress(files, 1, 0, 6), 40);
  assert.equal(combinedProgress(files, 1, 3, 6), 70);
  assert.equal(combinedProgress(files, 1, 6, 6), 100);
});

test("verified firmware parts stay in their feed directory and preserve canonical offsets", async () => {
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  const parts = await fetchFirmwareParts(offer.manifest.builds[0], offer, fixture.fetch);

  assert.deepEqual(parts.map((part) => part.address), OFFICIAL_PARTS.map((part) => part.offset));
  assert.deepEqual(parts.map((part) => digest(part.data)), offer.artifacts.map((entry) => entry.sha256));
  assert.equal(fixture.seen.length, 6);
  for (const request of fixture.seen) {
    assert.ok(request.url.startsWith("https://example.test/dev/"));
    assert.equal(request.options.cache, "no-store");
    assert.equal(request.options.redirect, "error");
    assert.ok(request.options.signal instanceof AbortSignal);
  }
  assert.equal(Object.isFrozen(offer), true);
  assert.equal(Object.isFrozen(offer.manifest.builds[0].parts[0]), true);
  assert.equal(Object.isFrozen(offer.artifacts[0]), true);
  assert.throws(() => { offer.manifest.version = "9.9.9"; }, TypeError);
});

test("official offers reject invalid target, geometry and artifact bindings", async (t) => {
  const cases = [
    ["wrong target", (f) => { f.document.builds[0].chipFamily = "ESP32-C3"; }],
    ["wrong offset", (f) => { f.document.builds[0].parts[3].offset = 0x400000; }],
    ["substituted bootloader", (f) => {
      f.document.builds[0].parts[0].path = "replacement.bin";
      f.index.artifacts.push({ ...f.index.artifacts[0], path: "replacement.bin" });
    }],
    ["missing application", (f) => { f.document.builds[0].parts.pop(); }],
    ["duplicate flash part", (f) => { f.document.builds[0].parts[3] = { ...f.document.builds[0].parts[0] }; }],
    ["unindexed part", (f) => { f.index.artifacts.shift(); }],
    ["duplicate artifact", (f) => { f.index.artifacts.push({ ...f.index.artifacts[0] }); }],
    ["duplicate build", (f) => { f.document.builds.push(structuredClone(f.document.builds[0])); }],
    ["erase sector overlap", (f) => {
      f.index.artifacts[0].size = 0x8001;
      const parts = f.document.builds[0].parts;
      [parts[0], parts[1]] = [parts[1], parts[0]];
    }],
    ["NVS boundary", (f) => { f.index.artifacts[1].size = 0x1001; }],
    ["PHY data boundary", (f) => { f.index.artifacts[2].size = 0x2001; }],
    ["application slot boundary", (f) => { f.index.artifacts[3].size = 0x380001; }],
    ["application provenance", (f) => { f.document.provenance.app_sha256 = "0".repeat(64); }],
    ["unsafe root path", (f) => { f.index.artifacts[0].path = "/bootloader.bin"; }],
    ["unsafe parent path", (f) => { f.index.artifacts[0].path = "../bootloader.bin"; }],
    ["foreign URL", (f) => { f.document.builds[0].parts[0].path = "https://foreign.test/bootloader.bin"; }],
    ["invalid size", (f) => { f.index.artifacts[0].size = true; }],
    ["invalid hash", (f) => { f.index.artifacts[0].sha256 = "X".repeat(64); }]
  ];
  for (const [name, mutate] of cases) {
    await t.test(name, async () => {
      const fixture = firmwareFixture();
      mutate(fixture);
      fixture.refresh();
      await assert.rejects(fixture.load(), { name: "FirmwareIntegrityError" });
      assert.equal(fixture.seen.length, 2, "invalid metadata must fail before binary downloads");
    });
  }
});

test("offer loading rejects stale indexes, duplicate JSON keys, redirects and missing WebCrypto", async () => {
  const fixture = firmwareFixture();
  fixture.rawIndex = Buffer.from(JSON.stringify({ ...fixture.index, manifest_sha256: "0".repeat(64) }));
  await assert.rejects(fixture.load(), /does not match the displayed firmware manifest/);
  fixture.refresh();
  fixture.rawManifest = Buffer.from(fixture.rawManifest.toString().replace('"version":"1.2.3"', '"version":"1.2.3","version":"9.9.9"'));
  await assert.rejects(fixture.load(), /duplicate metadata key version/);
  fixture.refresh();
  fixture.rawIndex = Buffer.from(fixture.rawIndex.toString().replace('"schema_version":1', '"schema_version":1,"schema_version":1'));
  await assert.rejects(fixture.load(), /duplicate metadata key schema_version/);

  for (const redirected of [true, false]) {
    const clean = firmwareFixture();
    await assert.rejects(loadFirmwareOffer({
      manifestUrl: "https://example.test/dev/manifest.json", cryptoImpl: webcrypto,
      fetchImpl: async (url, options) => ({
        ...await clean.fetch(url, options),
        redirected,
        url: redirected ? url : "https://example.test/manifest.json"
      })
    }), /changed location/);
  }
  await assert.rejects(loadFirmwareOffer({ manifestUrl: "https://example.test/manifest.json", cryptoImpl: {} }),
    { name: "FirmwareVerificationUnavailableError" });
  await assert.rejects(firmwareFixture().load("http://example.test/manifest.json"), /HTTPS feed directory/);
  // Only the HTTPS Pages feeds publish signed firmware; there is no local installer server to trust.
  for (const host of ["localhost:8765", "127.0.0.1:8765", "[::1]:8765", "localhost.example.test"]) {
    await assert.rejects(firmwareFixture().load(`http://${host}/manifest.json`), /HTTPS feed directory/, host);
  }
  assert.equal((await firmwareFixture("1.0.12-dev.8").load()).manifest.version, "1.0.12-dev.8");
  for (const version of ["0.2.10 setup", "1.0.12-setup", "1.0.12-rc.1"]) {
    await assert.rejects(firmwareFixture(version).load(), { name: "FirmwareIntegrityError" }, version);
  }
});

test("all byte drift fails before explicit erase or sparse write, including a stale displayed version", async (t) => {
  const cases = [
    ["version A offer and version B bytes", (f) => {
      const newer = firmwareFixture("1.2.4", 0xb5);
      for (const [name, data] of newer.payloads) f.payloads.set(name, data);
    }],
    ["bootloader corruption", (f) => { f.payloads.get(OFFICIAL_PARTS[0].path)[0] ^= 1; }],
    ["application corruption", (f) => { f.payloads.get(APP_NAME)[0] ^= 1; }],
    ["truncated partition", (f) => { f.payloads.set(OFFICIAL_PARTS[1].path, f.payloads.get(OFFICIAL_PARTS[1].path).subarray(0, -1)); }],
    ["root/dev substitution", (_f, response) => { response.url = response.url.replace("/dev/", "/"); }],
    ["foreign redirect", (_f, response) => { response.redirected = true; response.url = "https://foreign.test/app.bin"; }]
  ];
  for (const [name, mutate] of cases) {
    for (const eraseFirst of [false, true]) {
      await t.test(`${name}; erase=${eraseFirst}`, async () => {
        const fixture = firmwareFixture();
        const offer = await fixture.load();
        if (mutate.length === 1) mutate(fixture);
        const fake = fakeEsptool();
        await assert.rejects(flashDevice({
          port: { getInfo() { return {}; } }, offer, eraseFirst,
          TransportCtor: fake.Transport, FlasherCtor: fake.Loader,
          fetchImpl: async (url, options) => {
            const response = await fixture.fetch(url, options);
            if (mutate.length === 2) mutate(fixture, response);
            return response;
          }
        }), (error) => error.name === "FirmwareIntegrityError" && /Reload this page/.test(error.message));
        assert.equal(offer.manifest.version, "1.2.3", "the displayed selection must never silently advance");
        assert.equal(fake.calls.includes("erase"), false);
        assert.equal(fake.calls.includes("write"), false);
      });
    }
  }
});

test("a raw manifest or forged offer cannot bypass verification", async () => {
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  for (const candidate of [undefined, structuredClone(offer)]) {
    const fake = fakeEsptool();
    await assert.rejects(flashDevice({
      port: { getInfo() { return {}; } }, manifest: fixture.document, offer: candidate,
      TransportCtor: fake.Transport, FlasherCtor: fake.Loader, fetchImpl: fixture.fetch
    }), /verified firmware offer is required/);
    assert.deepEqual(fake.calls, []);
  }
});

function controlledBody({ chunks = [], hang = false, cancelHangs = false } = {}) {
  let started;
  const record = { cancellations: [], pulls: 0, started: new Promise((resolve) => { started = resolve; }) };
  let chunkIndex = 0;
  record.body = new ReadableStream({
    pull(controller) {
      record.pulls++;
      started();
      if (chunkIndex < chunks.length) controller.enqueue(Uint8Array.from(chunks[chunkIndex++]));
      else if (hang) return new Promise(() => {});
      else controller.close();
    },
    cancel(reason) {
      record.cancellations.push(reason);
      if (cancelHangs) return new Promise(() => {});
    }
  }, { highWaterMark: 0 });
  return record;
}

function streamedResponse(url, record) {
  return {
    ok: true, status: 200, url, redirected: false, body: record.body,
    async arrayBuffer() { throw new Error("bulk body consumption must never be used"); }
  };
}

test("metadata streaming cancels and aborts a body that exceeds its cap by one byte", async () => {
  const fixture = firmwareFixture();
  const oversized = Buffer.concat([fixture.rawManifest, Buffer.alloc(1025 - fixture.rawManifest.length, 32)]);
  const source = controlledBody({ chunks: [oversized.subarray(0, 1024), oversized.subarray(1024)], cancelHangs: true });
  let signal;
  await assert.rejects(loadFirmwareOffer({
    manifestUrl: "https://example.test/dev/manifest.json", cryptoImpl: webcrypto,
    fetchImpl: async (url, options) => { signal = options.signal; return streamedResponse(url, source); }
  }), /exceeded its byte limit/);
  assert.equal(signal.aborted, true);
  assert.equal(source.cancellations.length, 1);
  assert.equal(source.pulls, 2, "no chunk beyond the first excess byte may be requested");
  assert.equal(source.body.locked, false);
});

test("a part exceeding its indexed size by one byte never erases or writes and closes the transport", async () => {
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  const fake = fakeEsptool();
  const source = controlledBody({ chunks: [fixture.payloads.get(OFFICIAL_PARTS[0].path), Uint8Array.of(1)] });
  let signal;
  await assert.rejects(flashDevice({
    port: { getInfo() { return {}; } }, offer, eraseFirst: true,
    TransportCtor: fake.Transport, FlasherCtor: fake.Loader,
    fetchImpl: async (url, options) => {
      if (!url.endsWith(OFFICIAL_PARTS[0].path)) return fixture.fetch(url, options);
      signal = options.signal;
      return streamedResponse(url, source);
    }
  }), /exceeded its byte limit/);
  assert.equal(signal.aborted, true);
  assert.equal(source.cancellations.length, 1);
  assert.equal(source.body.locked, false);
  assert.equal(fake.calls.includes("erase"), false);
  assert.equal(fake.calls.includes("write"), false);
  assert.deepEqual(fake.calls.slice(-2), ["reset:hard_reset", "disconnect"]);
});

test("one absolute deadline covers fetch and a hung metadata body", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const source = controlledBody({ hang: true, cancelHangs: true });
  let signal;
  let releaseFetch;
  let startedFetch;
  const fetched = new Promise((resolve) => { releaseFetch = resolve; });
  const fetchStarted = new Promise((resolve) => { startedFetch = resolve; });
  const loading = loadFirmwareOffer({
    manifestUrl: "https://example.test/dev/manifest.json", cryptoImpl: webcrypto,
    fetchImpl: async (_url, options) => { signal = options.signal; startedFetch(); return fetched; }
  });
  const rejection = assert.rejects(loading, /30-second time limit/);
  await fetchStarted;
  t.mock.timers.tick(20000);
  releaseFetch(streamedResponse("https://example.test/dev/manifest.json", source));
  await source.started;
  t.mock.timers.tick(9999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await rejection;
  assert.equal(signal.aborted, true);
  assert.equal(source.cancellations.length, 1);
  assert.equal(source.body.locked, false);
});

test("a fetch that ignores abort returns at the deadline and its late response body is still cancelled", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const source = controlledBody({ hang: true, cancelHangs: true });
  let signal;
  let releaseFetch;
  let startedFetch;
  const fetched = new Promise((resolve) => { releaseFetch = resolve; });
  const fetchStarted = new Promise((resolve) => { startedFetch = resolve; });
  const loading = loadFirmwareOffer({
    manifestUrl: "https://example.test/dev/manifest.json", cryptoImpl: webcrypto,
    fetchImpl: (_url, options) => { signal = options.signal; startedFetch(); return fetched; }
  });
  const rejection = assert.rejects(loading, /30-second time limit/);
  await fetchStarted;
  t.mock.timers.tick(30000);
  await rejection;
  assert.equal(signal.aborted, true);
  releaseFetch(streamedResponse("https://example.test/dev/manifest.json", source));
  await new Promise(queueMicrotask);
  assert.equal(source.cancellations.length, 1);
  assert.equal(source.pulls, 0, "an aborted late body must be cancelled without reading");
  assert.equal(source.body.locked, false);
});

test("a hung part body returns at the fixed deadline despite stalled cancellation and cleans up transport", async (t) => {
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fake = fakeEsptool();
  const source = controlledBody({ hang: true, cancelHangs: true });
  let signal;
  const flashing = flashDevice({
    port: { getInfo() { return {}; } }, offer, eraseFirst: true,
    TransportCtor: fake.Transport, FlasherCtor: fake.Loader,
    fetchImpl: async (url, options) => {
      if (!url.endsWith(OFFICIAL_PARTS[0].path)) return fixture.fetch(url, options);
      signal = options.signal;
      return streamedResponse(url, source);
    }
  });
  const rejection = assert.rejects(flashing, /30-second time limit/);
  await source.started;
  t.mock.timers.tick(30000);
  await rejection;
  assert.equal(signal.aborted, true);
  assert.equal(source.cancellations.length, 1);
  assert.equal(source.body.locked, false);
  assert.equal(fake.calls.includes("erase"), false);
  assert.equal(fake.calls.includes("write"), false);
  assert.deepEqual(fake.calls.slice(-2), ["reset:hard_reset", "disconnect"]);
});

test("the first corrupt part aborts and cancels all three pending sibling streams before transport cleanup", async () => {
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  const fake = fakeEsptool();
  const corrupt = Uint8Array.from(fixture.payloads.get(OFFICIAL_PARTS[0].path));
  corrupt[0] ^= 1;
  const sources = OFFICIAL_PARTS.map((_part, index) => index === 0 ?
    controlledBody({ chunks: [corrupt] }) : controlledBody({ hang: true, cancelHangs: true }));
  const signals = [];
  await assert.rejects(flashDevice({
    port: { getInfo() { return {}; } }, offer, eraseFirst: true,
    TransportCtor: fake.Transport, FlasherCtor: fake.Loader,
    fetchImpl: async (url, options) => {
      const index = OFFICIAL_PARTS.findIndex((part) => url.endsWith(part.path));
      assert.notEqual(index, -1);
      signals[index] = options.signal;
      return streamedResponse(url, sources[index]);
    }
  }), /no longer matches the displayed firmware offer/);
  for (let index = 1; index < sources.length; index++) {
    assert.equal(signals[index].aborted, true);
    assert.equal(sources[index].cancellations.length, 1);
    assert.ok(sources[index].pulls > 0, "the sibling must actually be pending in a stream read");
    assert.equal(sources[index].body.locked, false);
  }
  assert.equal(fake.calls.includes("erase"), false);
  assert.equal(fake.calls.includes("write"), false);
  assert.deepEqual(fake.calls.slice(-2), ["reset:hard_reset", "disconnect"]);
});

test("serial log parsing preserves line endings across chunks and classifies IDF levels", () => {
  const first = splitSerialChunk("", "\x1b[0;33mW (7700) uart: pin busy\r");
  assert.deepEqual(first.lines, []);
  assert.equal(first.pending, "\x1b[0;33mW (7700) uart: pin busy\r");

  const second = splitSerialChunk(
    first.pending,
    "\nE (8340) uart: failed\nI (9000) diag: continuing"
  );
  assert.deepEqual(second.lines, [
    { text: "\x1b[0;33mW (7700) uart: pin busy", terminated: true },
    { text: "E (8340) uart: failed", terminated: true }
  ]);
  assert.equal(second.pending, "I (9000) diag: continuing");
  assert.equal(serialLogLevel(second.lines[0].text), "warning");
  assert.equal(serialLogLevel(second.lines[1].text), "error");
  assert.equal(serialLogLevel(second.pending), "info");
  assert.equal(stripSerialAnsi(second.lines[0].text), "W (7700) uart: pin busy");

  assert.deepEqual(splitSerialChunk(second.pending, "", true), {
    lines: [{ text: "I (9000) diag: continuing", terminated: false }],
    pending: ""
  });
});

function fakeEsptool(chipFamily = "ESP32-S3", flashSize = "8MB") {
  const calls = [];
  const loaderOptions = [];
  const transportOptions = [];
  const writes = [];
  class Transport {
    constructor(port, options = {}) {
      this.port = port;
      this.options = options;
      transportOptions.push(options);
      calls.push("transport");
    }
    async disconnect() { calls.push("disconnect"); }
  }
  class Loader {
    constructor(options) {
      this.options = options;
      this.chip = { chipName: chipFamily, readMac: async () => "aa:bb:cc:dd:ee:01" };
      calls.push("loader");
      loaderOptions.push(options);
    }
    async connect() { calls.push("main"); return { chipName: this.chip.chipName, flashId: undefined }; }
    async readFlashId() { calls.push("flashId"); return 0; }
    async detectFlashSize() { calls.push("detectFlashSize"); return flashSize; }
    async eraseFlash() { calls.push("erase"); }
    async readFlash(offset, length) { return INSTALLED_FLASH(offset, length); }
    async writeFlash(options) {
      calls.push("write");
      writes.push(options);
      options.reportProgress(0, options.fileArray[0].data.length, options.fileArray[0].data.length);
    }
    async after(mode) {
      calls.push(`reset:${mode}`);
      if (mode !== "hard_reset") {
        throw new Error("Soft resetting is currently only supported on ESP8266");
      }
    }
  }
  return { calls, writes, loaderOptions, transportOptions, Transport, Loader };
}

test("diag console strips caller line endings without changing ring or syslog bytes", () => {
  const source = fs.readFileSync(new URL("../main/diag_log.cpp", import.meta.url), "utf8");
  assert.match(source, /syslog_send\(line, total\);/);
  assert.match(source, /while \(console_total > 0[\s\S]*?line\[console_total - 1\] == '\\n'[\s\S]*?line\[console_total - 1\] == '\\r'/);
  assert.match(source, /ESP_LOGI\("diag", "%\.\*s", console_total, line\);/);
  assert.doesNotMatch(source, /ESP_LOGI\("diag", "%\.\*s", total, line\);/);
});

test("device probing validates the manifest and always resets and closes the port", async () => {
  const fake = fakeEsptool();
  const port = { getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x1001 }; } };
  const result = await probeDevice({
    port,
    manifest,
    TransportCtor: fake.Transport,
    FlasherCtor: fake.Loader
  });

  assert.equal(result.chipFamily, "ESP32-S3");
  assert.equal(result.flashSize, "8MB");
  assert.deepEqual(fake.calls, ["transport", "loader", "main", "flashId", "detectFlashSize", "reset:hard_reset", "disconnect"]);
});

test("the reported flash capacity and selected board must come from the same ESP32", async (t) => {
  for (const action of ["probe", "probe with table", "keep-data flash", "clean flash"]) {
    await t.test(action, async () => {
      const fixture = firmwareFixture(), offer = await fixture.load(), fake = fakeEsptool();
      const original = { mac: "aa:bb:cc:dd:ee:01", size: "8MB" };
      const replacement = { mac: "aa:bb:cc:dd:ee:02", size: "4MB" };
      let board = original, swap = true;
      fake.Loader.prototype.connect = async function () {
        this.chip.readMac = async () => board.mac;
        return { chipName: this.chip.chipName, flashId: undefined };
      };
      fake.Loader.prototype.detectFlashSize = async () => {
        const capacity = board.size;
        if (swap) { board = replacement; swap = false; }
        return capacity;
      };
      const device = { port: { getInfo() { return {}; } }, TransportCtor: fake.Transport, FlasherCtor: fake.Loader };
      const run = () => action.startsWith("probe")
        ? probeDevice({ ...device, manifest: offer.manifest,
          expectedPartitionTable: action === "probe with table" ? PARTITION_TABLE : undefined })
        : flashDevice({ ...device, offer, eraseFirst: action === "clean flash", fetchImpl: fixture.fetch });

      await assert.rejects(run(), { name: "DeviceChangedError" });
      await assert.rejects(run(), { name: "UnsupportedFlashSizeError" }, "the replacement really has only 4 MB");
      assert.equal(fake.calls.includes("erase"), false);
      assert.equal(fake.calls.includes("write"), false);
      board = original;
      const stable = await run();
      assert.deepEqual([stable.mac, stable.flashSize], [original.mac, original.size]);
      assert.equal(fake.calls.includes("erase"), action === "clean flash");
      assert.equal(fake.calls.includes("write"), !action.startsWith("probe"));
    });
  }
});

test("probe and install require known flash capacity of at least 8 MB before downloading or writing", async (t) => {
  for (const capacity of ["4MB", undefined, "unknown", "12MB", "missing method", "8MB", "16MB"]) {
    await t.test(String(capacity), async () => {
      const fixture = firmwareFixture();
      const offer = await fixture.load();
      const fake = fakeEsptool();
      if (capacity === "missing method") delete fake.Loader.prototype.detectFlashSize;
      else fake.Loader.prototype.detectFlashSize = async () => capacity;
      const accepted = capacity === "8MB" || capacity === "16MB";
      const port = { getInfo() { return {}; } };
      const probing = probeDevice({ port, manifest: offer.manifest, TransportCtor: fake.Transport, FlasherCtor: fake.Loader });
      if (accepted) assert.equal((await probing).flashSize, capacity);
      else await assert.rejects(probing, { name: "UnsupportedFlashSizeError" });
      const flashing = flashDevice({
        port, offer, eraseFirst: true, TransportCtor: fake.Transport, FlasherCtor: fake.Loader,
        fetchImpl: fixture.fetch
      });
      if (accepted) await flashing;
      else await assert.rejects(flashing, { name: "UnsupportedFlashSizeError" });
      assert.equal(fake.calls.includes("erase"), accepted);
      assert.equal(fake.calls.includes("write"), accepted);
      assert.equal(fixture.seen.length, accepted ? 6 : 2);
      if (accepted) {
        assert.equal(fake.writes[0].compress, true);
        assert.equal(fake.writes[0].eraseAll, false);
      }
    });
  }
});

function installerDom() {
  const elements = new Map();
  const docListeners = new Map();
  const makeClassList = () => {
    const set = new Set();
    return {
      add(name) { set.add(name); },
      remove(name) { set.delete(name); },
      contains(name) { return set.has(name); },
      toggle(name, force) {
        if (force === undefined) { if (set.has(name)) { set.delete(name); return false; } set.add(name); return true; }
        if (force) set.add(name); else set.delete(name);
        return Boolean(force);
      }
    };
  };
  const ownerDocument = {
    activeElement: null,
    documentElement: { classList: makeClassList() },
    body: { classList: makeClassList() },
    listeners: docListeners,
    addEventListener(name, callback) { docListeners.set(name, callback); },
    createElement: () => makeElement()
  };
  const makeElement = () => ({
    dataset: {}, textContent: "", className: "", hidden: true, disabled: false,
    value: "", type: "text", placeholder: "",
    // Scrolling stands in for layout: one pixel per character of text.
    scrollTop: 0, clientHeight: 0, get scrollHeight() { return this.textContent.length; },
    style: { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } },
    attributes: new Map(), listeners: new Map(), children: [],
    addEventListener(name, callback) { this.listeners.set(name, callback); },
    setAttribute(name, value) { this.attributes.set(name, value); },
    focus() { ownerDocument.activeElement = this; },
    append(child) { this.children.push(child); this.textContent += child.textContent; },
    replaceChildren() { this.children = []; this.textContent = ""; },
    ownerDocument
  });
  const root = {
    dataset: {}, attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, value); },
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, makeElement());
      return elements.get(selector);
    },
    querySelectorAll() { return []; }
  };
  return { root, doc: ownerDocument, element: (id) => root.querySelector(`#${id}`) };
}

// The log's rendered lines with the level from their class (status, info, warning, error).
function logLines(dom, level) {
  return dom.element("serial-monitor-output").children
    .map((line) => ({ text: line.textContent.trimEnd(), level: line.className.replace(/^.*installer-monitor-line-/, "") }))
    .filter((line) => !level || line.level === level)
    .map((line) => line.text);
}

test("the attached installer freezes the displayed offer and reports drift without changing the version", async (t) => {
  const priorLocation = globalThis.location;
  const priorSecureContext = globalThis.isSecureContext;
  globalThis.location = { href: "https://example.test/dev/index.html" };
  globalThis.isSecureContext = true;
  t.after(() => { globalThis.location = priorLocation; globalThis.isSecureContext = priorSecureContext; });
  const fixture = firmwareFixture();
  const fake = fakeEsptool();
  const dom = installerDom();
  const controller = attachWebInstaller({
    root: dom.root,
    serial: { async requestPort() { return { getInfo() { return {}; } }; }, addEventListener() {} },
    TransportCtor: fake.Transport, FlasherCtor: fake.Loader, fetchImpl: fixture.fetch, cryptoImpl: webcrypto,
    followLog: false
  });
  await controller.ready;
  assert.equal(dom.element("firmware-version-value").textContent, "1.2.3");
  await controller.connect();
  assert.equal(dom.element("flash-button").disabled, false);
  fixture.payloads.get(APP_NAME)[0] ^= 1;
  await controller.install();
  assert.match(logLines(dom, "error").join("\n"), /Flash failed:.*Reload this page/);
  assert.equal(dom.element("firmware-version-value").textContent, "1.2.3");
  assert.equal(dom.root.dataset.finished, "false");
  assert.equal(fake.calls.includes("erase"), false);
  assert.equal(fake.calls.includes("write"), false);
});

test("the attached installer disables installation when WebCrypto verification is unavailable", async (t) => {
  const priorLocation = globalThis.location;
  const priorSecureContext = globalThis.isSecureContext;
  globalThis.location = { href: "https://example.test/index.html" };
  globalThis.isSecureContext = true;
  t.after(() => { globalThis.location = priorLocation; globalThis.isSecureContext = priorSecureContext; });
  const dom = installerDom();
  const fixture = firmwareFixture();
  const fake = fakeEsptool();
  const controller = attachWebInstaller({
    root: dom.root, serial: { async requestPort() { throw new Error("must stay disabled"); } },
    TransportCtor: fake.Transport, FlasherCtor: fake.Loader, fetchImpl: fixture.fetch, cryptoImpl: {}
  });
  await controller.ready;
  assert.match(logLines(dom, "error").join("\n"), /Firmware verification is unavailable/);
  assert.equal(dom.element("connect-button").disabled, true);
  assert.equal(dom.element("flash-button").disabled, true);
  assert.equal(dom.element("clean-flash-button").disabled, true);
  assert.equal(dom.element("reset-button").disabled, true);
  assert.deepEqual(["connect-button", "reset-button", "flash-button", "clean-flash-button"].map((id) => dom.element(id).hidden),
    [false, false, false, false], "unavailable controls are greyed out, not hidden");
  assert.equal(dom.element("disconnect-button").hidden, true, "Disconnect shares Connect's place");
  assert.equal(fixture.seen.length, 0);
});

test("device probing resets when loader startup fails after the flasher stub starts", async () => {
  const calls = [];
  const startupError = new Error("Flash ID validation failed after stub startup");
  class Transport {
    constructor() { calls.push("transport"); }
    async disconnect() { calls.push("disconnect"); }
  }
  class Loader {
    constructor() { calls.push("loader"); }
    async connect() {
      calls.push("main:stub-running");
      this.chip = { chipName: "ESP32-S3" };
      throw startupError;
    }
    async after(mode) { calls.push(`reset:${mode}`); }
  }

  await assert.rejects(probeDevice({
    port: { getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x1001 }; } },
    manifest,
    TransportCtor: Transport,
    FlasherCtor: Loader
  }), (error) => error === startupError);

  assert.deepEqual(calls, [
    "transport",
    "loader",
    "main:stub-running",
    "reset:hard_reset",
    "disconnect"
  ]);
});

test("device probing times out without closing or releasing a still-running native startup", async () => {
  const calls = [];
  class Transport {
    constructor() { calls.push("transport"); }
    async disconnect() { calls.push("disconnect"); }
  }
  class Loader {
    constructor() { calls.push("loader"); }
    async connect() {
      calls.push("main");
      return new Promise(() => {});
    }
    async after() { calls.push("reset"); }
  }

  await assert.rejects(
    probeDevice({
      port: { getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x1001 }; } },
      manifest,
      TransportCtor: Transport,
      FlasherCtor: Loader,
      timeoutMs: 10,
      cleanupTimeoutMs: 10
    }),
    (error) => error.name === "DeviceProbeTimeoutError" && /did not answer in flashing mode/.test(error.message)
  );

  assert.deepEqual(calls, ["transport", "loader", "main"]);
});

test("a stuck transport cleanup cannot leave the compatibility page busy forever", async () => {
  const calls = [];
  class Transport {
    async disconnect() {
      calls.push("disconnect");
      return new Promise(() => {});
    }
  }
  class Loader {
    async connect() { this.chip = { chipName: "ESP32-S3", readMac: async () => "aa:bb:cc:dd:ee:01" }; }
    async detectFlashSize() { return "8MB"; }
  }

  const startedAt = Date.now();
  await assert.rejects(probeDevice({
    port: { getInfo() { return {}; } },
    manifest,
    TransportCtor: Transport,
    FlasherCtor: Loader,
    timeoutMs: 10,
    cleanupTimeoutMs: 10
  }), { name: "SerialCleanupTimeoutError" });

  assert.deepEqual(calls, ["disconnect"]);
  assert.ok(Date.now() - startedAt < 250, "probe and cleanup deadlines must release the UI promptly");
});

test("flash writes the sparse manifest parts and only erases when explicitly selected", async () => {
  for (const eraseFirst of [false, true]) {
    const fixture = firmwareFixture();
    const offer = await fixture.load();
    const fake = fakeEsptool();
    const states = [];
    const result = await flashDevice({
      port: { getInfo() { return {}; } }, offer, eraseFirst,
      TransportCtor: fake.Transport, FlasherCtor: fake.Loader, fetchImpl: fixture.fetch,
      onState(state) {
        states.push(state);
        if (["erasing", "writing"].includes(state.stage)) assert.equal(fixture.seen.length, 6);
      }
    });

    assert.equal(result.chipFamily, "ESP32-S3");
    assert.equal(fake.calls.includes("erase"), eraseFirst);
    assert.deepEqual(fake.calls.slice(-3), ["write", "reset:hard_reset", "disconnect"]);
    if (eraseFirst) assert.ok(fake.calls.indexOf("erase") < fake.calls.indexOf("write"));
    assert.equal(fake.writes.length, 1);
    assert.equal(fake.writes[0].eraseAll, false);
    assert.deepEqual(fake.writes[0].fileArray.map((part) => part.address), OFFICIAL_PARTS.map((part) => part.offset));
    assert.deepEqual(fake.writes[0].fileArray.map((part) => digest(part.data)), offer.artifacts.map((entry) => entry.sha256));
    assert.equal(states.at(-1).percentage, 100);
    assert.equal(states.at(-1).message, "Starting firmware");
  }
});

test("a flash write failure is preserved after hard-reset cleanup closes the port", async () => {
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  const fake = fakeEsptool();
  const writeError = new Error("write failed");
  fake.Loader.prototype.writeFlash = async function writeFlash() {
    fake.calls.push("write");
    throw writeError;
  };

  await assert.rejects(flashDevice({
    port: { getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x1001 }; } },
    offer,
    eraseFirst: false,
    TransportCtor: fake.Transport,
    FlasherCtor: fake.Loader,
    fetchImpl: fixture.fetch
  }), (error) => error === writeError);

  assert.deepEqual(fake.calls.slice(-3), ["write", "reset:hard_reset", "disconnect"]);
});

test("a post-write reset failure is preserved while cleanup still disconnects", async () => {
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  const fake = fakeEsptool();
  const resetError = new Error("reset failed");
  const port = { getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x1001 }; } };
  fake.Loader.prototype.after = async function after(mode) {
    fake.calls.push(`reset:${mode}`);
    throw resetError;
  };

  await assert.rejects(flashDevice({
    port,
    offer,
    eraseFirst: false,
    TransportCtor: fake.Transport,
    FlasherCtor: fake.Loader,
    fetchImpl: fixture.fetch
  }), (error) => {
    assert.notEqual(error, resetError);
    assert.equal(error.cause, resetError);
    assert.equal(error.cleanupError, resetError);
    assert.match(error.message, /reset failed.*serial port is closed/);
    assert.doesNotMatch(error.message, /stays reserved|remains reserved/);
    return true;
  });
  assert.equal(resetError.message, "reset failed");
  assert.equal(serialPortLease(port), undefined);

  assert.deepEqual(fake.calls.slice(-4), [
    "write",
    "reset:hard_reset",
    "reset:hard_reset",
    "disconnect"
  ]);
});

test("cleanup composition preserves DOMException and frozen primary errors without masking them", async (t) => {
  const underlying = new Error("original lower-level cause");
  for (const primary of [
    new DOMException("native write denied", "OperationError"),
    Object.freeze(new Error("frozen native write failed", { cause: underlying }))
  ]) {
    await t.test(primary.name, async () => {
      const fixture = firmwareFixture();
      const offer = await fixture.load();
      const fake = fakeEsptool();
      const originalMessage = primary.message;
      const originalCause = primary.cause;
      const closing = new DOMException("native close denied", "NetworkError");
      fake.Loader.prototype.writeFlash = async () => { throw primary; };
      fake.Transport.prototype.disconnect = async () => { throw closing; };
      // The write failed on an open port, so the failed close leaves it open and reserved.
      const port = { readable: {}, writable: {}, getInfo() { return {}; } };
      await assert.rejects(flashDevice({
        port, offer, eraseFirst: false, TransportCtor: fake.Transport, FlasherCtor: fake.Loader,
        fetchImpl: fixture.fetch
      }), (error) => {
        assert.notEqual(error, primary);
        assert.equal(error.name, primary.name);
        assert.equal(error.cause, primary);
        assert.equal(error.cleanupError, closing);
        assert.ok(error.message.includes(originalMessage));
        assert.match(error.message, /native close denied.*remains reserved/);
        return true;
      });
      assert.equal(primary.message, originalMessage);
      assert.equal(primary.cause, originalCause);
      assert.equal(primary.cleanupError, undefined);
      assert.equal(serialPortLease(port).phase, "quarantined");
    });
  }
});

test("serial monitor resets into user firmware with IO0 high before reading logs", async () => {
  const calls = [];
  const port = {
    async setSignals(signals) { calls.push(signals); }
  };

  await resetToUserFirmware(port, async (milliseconds) => {
    calls.push(`wait:${milliseconds}`);
  });

  assert.deepEqual(calls, [
    { dataTerminalReady: false, requestToSend: true },
    "wait:100",
    { dataTerminalReady: false, requestToSend: false },
    "wait:250"
  ]);
});

test("the published page checks the device first and keeps one log below the card", () => {
  const html = fs.readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");
  for (const id of ["connect-button", "disconnect-button", "reset-button", "retry-read-button",
    "flash-button", "clean-flash-button", "serial-monitor-output", "serial-monitor-live",
    "firmware-version-value", "release-channel"]) {
    assert.equal((html.match(new RegExp(`id="${id}"`, "g")) || []).length, 1, id);
  }
  // Device controls come first. Until the page has checked its offer and a device, controls are greyed
  // out; Disconnect and Retry read start hidden.
  assert.match(html, /id="connect-button"[\s\S]*id="disconnect-button"[\s\S]*id="reset-button"[\s\S]*id="retry-read-button"[\s\S]*id="flash-button"[\s\S]*id="clean-flash-button"/);
  assert.doesNotMatch(html, /unpair|Remove browser permission|release-serial-port/i,
    "Disconnect unpairs; there is no separate permission control");
  for (const id of ["connect-button", "reset-button", "flash-button", "clean-flash-button"]) {
    const tag = new RegExp(`<button[^>]*id="${id}"[^>]*>`).exec(html)[0];
    assert.match(tag, / disabled>$/, id);
    assert.doesNotMatch(tag, /\shidden\b/, id);
  }
  assert.match(html, /<button[^>]*id="disconnect-button"[^>]*hidden disabled>/);
  assert.match(html, /<button[^>]*id="retry-read-button"[^>]*hidden disabled>/);
  assert.match(html, /\.installer-button:disabled \{ cursor:default; opacity:\.5;/);
  // Flash and Clean flash sit side by side; Retry read replaces Flash only when the partition table
  // could not be read, so Clean flash takes primary look only when both others are hidden.
  assert.match(html, /<div class="installer-group" aria-label="Firmware">\s*<button[^>]*id="retry-read-button"[^>]*>Retry read<\/button>\s*<button[^>]*id="flash-button"[^>]*>Flash<\/button>\s*<button[^>]*id="clean-flash-button"[^>]*>Clean flash<\/button>\s*<\/div>/);
  assert.match(html, /#retry-read-button\[hidden\] \+ #flash-button\[hidden\] \+ #clean-flash-button/);
  assert.match(html, /id="flash-button"\s+title="Keeps WiFi, MQTT and X10A settings"/);
  assert.match(html, /id="clean-flash-button"\s+title="Erases all flash first"/);
  assert.doesNotMatch(html, /aria-haspopup|role="menu"|type="checkbox"|type="radio"|role="switch"|install-mode/);
  assert.match(html, /<img class="installer-logo" src="\.\/heat-pump-icon\.png" alt="" aria-hidden="true">/);
  // Only the offered version and its channel sit under the product name; both arrive with the manifest.
  assert.match(html, /<h1 id="installer-title">daikin-altherma-esp32<\/h1>\s*<p class="installer-version" id="firmware-version"><span class="installer-version-value" id="firmware-version-value"><\/span><span class="installer-channel" id="release-channel"><\/span><\/p>/);
  assert.match(html, /\.installer-version \{ min-height:1\.5em;/);
  assert.ok(html.includes('channel: /\\/dev\\/(index\\.html)?$/.test(location.pathname) ? "development" : "release"'),
    "the channel comes from the page path");
  assert.ok(html.includes('trace: new URLSearchParams(location.search).has("trace")'), "?trace enables the packet trace");
  // All messages go to the log: no status line, device tiles, step rail or unsupported-browser note.
  assert.doesNotMatch(html, /id="(page-status|serial-unsupported|connection-label|device-value|compatibility-value)"|installer-step|installer-rail/);
  // A port the browser still lists as paired is reconnected once the offer is verified.
  assert.match(html, /controller\.ready\.then\(\(\) => controller\.reconnectPaired\(\)\);/);
  // No separate progress bar: the flash button that was clicked fills up, and all buttons share one width.
  assert.doesNotMatch(html, /installer-progress|role="progressbar"/);
  assert.match(html, /\.installer-button\[data-progress\] \{[^}]*opacity:1;[^}]*linear-gradient\(to right, var\(--progress-fill\) var\(--progress, 0%\)/s);
  assert.match(html, /\.installer-button \{\s*width:8\.5rem;/);
  // Button colours set background-color only, so they never wipe the progress fill.
  assert.doesNotMatch(html, /(installer-button[^{]*|#clean-flash-button) \{[^}]*\bbackground:/);
  assert.match(html, /\.installer-group > \.installer-button \{ flex:1 1 0; width:auto; min-width:0; \}/);
  // The log hangs below the card as a tongue at a height that depends only on the window. It starts in,
  // and only the controller's data-log slides it out (no toggle of its own); long lines stay unwrapped.
  assert.match(html, /<main class="installer" id="web-installer"[^>]* data-log="closed">/);
  assert.match(html, /<\/section>\s*<section class="installer-log" id="serial-log" aria-label="Log" aria-hidden="true" inert>/);
  assert.match(html, /\.installer \{ --log-height:clamp\(180px, 41\.25vh, 360px\); \}/);
  assert.match(html, /\.installer-log \{[^}]*max-height:0; margin:0 18px;[^}]*border:0 solid var\(--line\); border-radius:0 0 14px 14px;[^}]*opacity:0; transform:translateY\(-24px\); pointer-events:none;/s);
  assert.match(html, /\.installer\[data-log="open"\] \.installer-log \{[^}]*max-height:calc\(var\(--log-height\) \+ 40px\); border-width:0 1px 1px; opacity:1; transform:translateY\(0\);/s);
  assert.match(html, /\.installer-monitor-output \{[^}]*height:var\(--log-height\);/s);
  assert.doesNotMatch(html, /\.installer-monitor-output \{[^}]*(min-height|max-height)/s);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{ \.installer-log \{ transition:none !important; \} \}/);
  assert.doesNotMatch(html, /serial-monitor-button|aria-controls="serial-monitor|data-monitor/);
  assert.match(html, /\.installer-monitor-output \{[^}]*overflow:auto;[^}]*white-space:pre;[^}]*overflow-wrap:normal;/s);
  assert.match(html, /\.installer-monitor-output::-webkit-scrollbar \{ width:8px; height:0; \}/,
    "long lines scroll without a visible horizontal bar");
  assert.doesNotMatch(html, /\.installer-monitor-output \{[^}]*scrollbar-(width|color)/s,
    "standard scrollbar properties would make Chromium ignore the pseudo-elements");
  assert.match(html, /\.installer-live\[data-state="flashing"\]/);
  // After flashing is its own card below the log and keeps the setup network, address and breaker-off wiring.
  assert.match(html, /<section class="installer-log"[\s\S]*<section class="installer-card installer-after"/);
  assert.match(html, /daikin-altherma-esp32-setup[\s\S]*http:\/\/daikin-altherma-esp32\.local[\s\S]*breaker off/);
  // The standalone flasher loads its pinned flat stub JSON from the page's own directory, never a CDN.
  assert.match(html, /stubPath:\s*"\.\/esp-flasher-stub-[0-9]+\.[0-9]+\.[0-9]+-esp32s3\.json"/);
  assert.doesNotMatch(html, /esptool-js|https:\/\/cdn\.|jsdelivr|unpkg|esp-web-install-button/);
});

// Reviewed ESP32-S3 stubs by version: a bump vendors new bytes after verifying the npm tarball SRI.
const VENDORED_STUB_SHA256 = {
  "2.2.0": {
    stub: "02363c2674ee9d8df3d2087ae3e68a3090b6cba14fa85c7c75c78c5d11e97ede",
    apache: "3caf7db4e38f3b3a5e6eb3d7004473188e03f2e18129a0da6289a02c012d7277",
    mit: "de9c9e7b2f939f909b27eea39630893885604c8cde7de4a822b53cb37d0036a0"
  }
};

test("the vendored esp-flasher-stub triple is pinned, dual-licensed, and published flat", () => {
  const html = fs.readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");
  const version = /stubPath:\s*"\.\/esp-flasher-stub-([0-9]+\.[0-9]+\.[0-9]+)-esp32s3\.json"/.exec(html)?.[1];
  assert.ok(version, "the page pins a vendored esp-flasher-stub JSON");
  const expected = VENDORED_STUB_SHA256[version];
  assert.ok(expected, `esp-flasher-stub ${version} is not a reviewed stub`);
  const vendor = new URL("../docs/vendor/", import.meta.url);
  assert.deepEqual(
    fs.readdirSync(vendor).sort(),
    [
      `esp-flasher-stub-${version}-esp32s3.json`,
      `esp-flasher-stub-${version}.LICENSE-APACHE`,
      `esp-flasher-stub-${version}.LICENSE-MIT`
    ],
    "exactly the pinned stub triple is vendored"
  );
  assert.equal(digest(fs.readFileSync(new URL(`esp-flasher-stub-${version}-esp32s3.json`, vendor))), expected.stub);
  assert.equal(digest(fs.readFileSync(new URL(`esp-flasher-stub-${version}.LICENSE-APACHE`, vendor))), expected.apache);
  assert.equal(digest(fs.readFileSync(new URL(`esp-flasher-stub-${version}.LICENSE-MIT`, vendor))), expected.mit);
  assert.ok(html.includes(`stubSha256: "${expected.stub}"`), "the page pins the reviewed stub SHA-256");
  const flasherSource = fs.readFileSync(new URL("../docs/esp-serial-flasher.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(flasherSource, /\.\/vendor\/|esptool-js/, "flasher stays layout-agnostic");
  assert.ok(html.includes(`href="./esp-flasher-stub-${version}.LICENSE-APACHE"`));
  assert.ok(html.includes(`href="./esp-flasher-stub-${version}.LICENSE-MIT"`));
  // Pages publishes all modules and vendored stub files flat next to the page, and readback requires them.
  const pages = fs.readFileSync(new URL("../scripts/build-pages.sh", import.meta.url), "utf8");
  assert.ok(pages.includes('cp docs/index.html docs/serial-port-release.mjs docs/esp-serial-flasher.mjs docs/improv-serial.mjs docs/web-installer.mjs "$OUT/"'));
  assert.ok(pages.includes(`cp docs/vendor/esp-flasher-stub-${version}-esp32s3.json docs/vendor/esp-flasher-stub-${version}.LICENSE-APACHE docs/vendor/esp-flasher-stub-${version}.LICENSE-MIT "$OUT/"`));
  const readback = fs.readFileSync(new URL("../scripts/verify-published-artifacts.py", import.meta.url), "utf8");
  for (const name of [
    "esp-serial-flasher.mjs",
    "improv-serial.mjs",
    `esp-flasher-stub-${version}-esp32s3.json`,
    `esp-flasher-stub-${version}.LICENSE-APACHE`,
    `esp-flasher-stub-${version}.LICENSE-MIT`
  ]) {
    assert.ok(readback.includes(`"${name}"`), `readback requires ${name}`);
  }
  const notices = fs.readFileSync(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url), "utf8");
  assert.ok(notices.includes(`[\`esp-flasher-stub\`](https://github.com/espressif/esp-flasher-stub) ${version}`));
});

test("the offered version arrives with its channel; an unknown channel shows none", async (t) => {
  for (const [channel, shown] of [["development", "development"], ["release", "release"], ["preview", ""]]) {
    await t.test(channel, async (st) => {
      const { dom } = await attachedLifecycle(st, [lifecyclePort("A")], { channel });
      assert.equal(dom.element("firmware-version-value").textContent, "1.2.3");
      assert.equal(dom.element("release-channel").textContent, shown);
      assert.equal(dom.element("release-channel").dataset.kind, shown || undefined);
    });
  }
});

test("the log head says Flashing while the flasher owns the port, then follows the new firmware", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const { controller, dom } = await attachedLifecycle(t, [a], { followLog: true });
  await completeLogStart(t, a, controller.connect());
  a.writeEntered = pendingNative();
  a.writeWait = pendingNative();
  const install = dom.element("flash-button").listeners.get("click")();
  await a.writeEntered.promise;
  assert.deepEqual([dom.element("serial-monitor-live").textContent, dom.element("serial-monitor-live").dataset.state],
    ["Flashing", "flashing"]);
  a.writeWait.resolve();
  await completeLogStart(t, a, install);
  assert.equal(dom.element("serial-monitor-live").textContent, "Live");
  a.writeWait = pendingNative();
  a.writeEntered = pendingNative();
  a.writeError = new Error("write failed");
  const failed = dom.element("flash-button").listeners.get("click")();
  await a.writeEntered.promise;
  a.writeWait.resolve();
  await finishSignalReset(t, failed);
  assert.equal(dom.element("serial-monitor-live").textContent, "Stopped", "a failed install leaves no Flashing state");
  assert.match(logLines(dom, "error").at(-1), /\] Flash failed: write failed$/);
});

function pendingNative() {
  let resolve;
  let reject;
  const promise = new Promise((accept, fail) => { resolve = accept; reject = fail; });
  promise.catch(() => {});
  return { promise, resolve, reject };
}

async function drainNativeTasks() {
  for (let turn = 0; turn < 60; turn++) await Promise.resolve();
}

function lifecyclePort(name) {
  const port = {
    name, writable: null, opens: 0, closes: 0, signals: [], forgets: 0,
    reads: 0, resets: 0, flashIds: 0, writes: 0, isOpen: false, stream: null,
    getInfo() { return {}; },
    // Like Web Serial: while the port is open, a cancelled input stream is replaced by a new one.
    get readable() {
      if (!this.isOpen) return null;
      this.stream ||= this.readerSource || new ReadableStream({
        start: (controller) => { this.readController = controller; },
        cancel: () => { this.stream = null; }
      });
      return this.stream;
    },
    async open(options) {
      this.opens++;
      this.openOptions = options;
      if (this.isOpen) throw new DOMException("The port is already open.", "InvalidStateError");
      if (this.openFailures > 0) {
        this.openFailures--;
        throw new DOMException("Failed to open serial port.", "NetworkError");
      }
      if (this.openWait) await this.openWait.promise;
      this.isOpen = true;
      this.writable = this.heldWriter || {};
    },
    async close() {
      this.closes++;
      if (this.closeWait) await this.closeWait.promise;
      if (this.closeError) throw this.closeError;
      if (this.readable?.locked) throw new Error("native readable stream is still locked");
      this.isOpen = false;
      this.stream = null;
      this.writable = null;
    },
    async setSignals(value) {
      this.signals.push(value);
      this.signalEntered?.resolve();
      if (this.signalWait) await this.signalWait.promise;
    },
    async forget() { this.forgets++; this.onForget?.(); }
  };
  return port;
}

// Fake matching WebSerialTransport / EspSerialFlasher lifecycle hooks: opens closed ports with
// the configured buffer size, adopts open ports, releases streams on handover, and closes on disconnect.
function lifecycleEsptool() {
  class Transport {
    constructor(port, options = {}) {
      this.port = port;
      this.device = port;
      this.options = options;
      this.onOpened = options.onOpened;
      this.onTrace = options.onTrace;
    }
    trace(message) { this.onTrace?.(message); }
    async connect(baudRate, options = {}) {
      if (!this.port.isOpen) await this.port.open({ baudRate, bufferSize: options.bufferSize ?? this.options.bufferSize });
      this.onOpened?.();
    }
    async release({ timeoutMs = 2000 } = {}) {
      const deadline = Date.now() + timeoutMs;
      if (this.port?.readable?.locked && this.reader) await this.reader.cancel();
      while (this.port?.readable?.locked || this.port?.writable?.locked) {
        if (Date.now() >= deadline) throw new Error("The flasher did not release the serial port.");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      this.reader = undefined;
    }
    async disconnect({ timeoutMs = 2000 } = {}) {
      await this.release({ timeoutMs });
      if (this.port.isOpen) await this.port.close();
    }
  }
  class Loader {
    constructor(options) { this.options = options; this.port = options.transport.port; }
    async connect() {
      await this.options.transport.connect(this.options.baudRate, { bufferSize: this.options.transport.options?.bufferSize });
      if (this.port.mainError) throw this.port.mainError;
      if (this.options.transport.onTrace) {
        this.options.onLog(`native ${this.port.name}`);
        this.options.transport.trace(`main packet ${this.port.name}`);
      }
      this.port.mainEntered?.resolve();
      if (this.port.mainWait) await this.port.mainWait.promise;
      this.chip = { chipName: "ESP32-S3", readMac: async () => "aa:bb:cc:dd:ee:01" };
      this.options.onLog(`native ${this.port.name}\n`);
      return { chipName: this.chip.chipName, flashId: undefined };
    }
    async readFlashId() { this.port.flashIds++; return 0; }
    async detectFlashSize() { return "8MB"; }
    async readFlash(offset, length) { return (this.port.flash || INSTALLED_FLASH)(offset, length); }
    async eraseFlash() { this.port.erases = (this.port.erases || 0) + 1; }
    async writeFlash(options) {
      this.port.writes++;
      this.port.writeEntered?.resolve();
      if (this.port.writeWait) await this.port.writeWait.promise;
      options.reportProgress(0, 1, 1);
      this.options.onLog(`late write ${this.port.name}\n`);
      if (this.port.writeError) throw this.port.writeError;
    }
    async after() {
      this.port.resets++;
      if (this.port.afterWait) await this.port.afterWait.promise;
    }
  }
  return { Transport, Loader };
}

// The ownership tests drive the live log themselves; followLog is exercised separately. `forget`
// stands in for a browser whose SerialPort can forget its permission.
async function attachedLifecycle(t, ports, {
  followLog = false, forget = false, trace = false, channel,
  openUrlImpl = () => {}, improvProbeDelayMs = 0, improvProbeTimeoutMs = 200, improvProbeRetryDelayMs = 0
} = {}) {
  const priorLocation = globalThis.location;
  const priorSecureContext = globalThis.isSecureContext;
  globalThis.location = { href: "https://example.test/dev/index.html" };
  globalThis.isSecureContext = true;
  t.after(() => { globalThis.location = priorLocation; globalThis.isSecureContext = priorSecureContext; });
  const fixture = firmwareFixture();
  const dom = installerDom();
  const fake = lifecycleEsptool();
  const serial = {
    choice: ports[0], grants: [...ports], chooserCalls: 0, listeners: new Map(),
    async requestPort() { this.chooserCalls++; return this.choice; },
    async getPorts() { return [...this.grants]; },
    addEventListener(name, callback) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(callback);
    }
  };
  for (const port of ports) port.onForget = () => { serial.grants = serial.grants.filter((granted) => granted !== port); };
  const controller = attachWebInstaller({
    root: dom.root, serial, TransportCtor: fake.Transport, FlasherCtor: fake.Loader,
    fetchImpl: fixture.fetch, cryptoImpl: webcrypto, followLog, trace, channel,
    openUrlImpl, improvProbeDelayMs, improvProbeTimeoutMs, improvProbeRetryDelayMs,
    SerialPortCtor: forget ? { prototype: { forget() {} } } : undefined
  });
  await controller.ready;
  return { controller, serial, dom, fixture, fake };
}

// WebCrypto and serial callbacks use real time while the device's reset delays are mocked.
const nativeSetTimeout = globalThis.setTimeout;
async function until(predicate) {
  const deadline = performance.now() + 5000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, "the awaited native step was not reached");
    await new Promise((resolve) => nativeSetTimeout(resolve, 1));
  }
}

// Drives resetToUserFirmware's two mocked delays once the live log has really reached them, also
// when downloads and WebCrypto digests run first. Pass a function when the operation may signal
// before its first await (Reset on a live log), so the count starts before it.
async function completeLogStart(t, port, operation) {
  const start = port.signals.length;
  if (typeof operation === "function") operation = operation();
  await until(() => port.signals.length === start + 1);
  t.mock.timers.tick(100);
  await until(() => port.signals.length === start + 2);
  t.mock.timers.tick(250);
  await operation;
}

async function finishSignalReset(t, operation) {
  await drainNativeTasks();
  t.mock.timers.tick(100);
  await drainNativeTasks();
  t.mock.timers.tick(250);
  await drainNativeTasks();
  await operation;
}

function lifecycleUi(dom) {
  return JSON.stringify({
    dataset: dom.root.dataset,
    monitor: dom.element("serial-monitor-live").textContent,
    output: dom.element("serial-monitor-output").textContent
  });
}

test("attached monitor cancellation captures A's delayed open and cannot close or reset connected B", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const b = lifecyclePort("B");
  const { controller, serial, dom } = await attachedLifecycle(t, [a, b]);
  await controller.connect();
  a.openWait = pendingNative();
  const starting = controller.startMonitor();
  await drainNativeTasks();
  assert.equal(dom.root.attributes.get("aria-busy"), "true");
  assert.equal(dom.element("reset-button").attributes.get("aria-busy"), "true");
  const disconnecting = controller.disconnect();
  await drainNativeTasks();
  t.mock.timers.tick(2000);
  await disconnecting;
  await starting;
  assert.ok(serialPortLease(a), "the delayed native open must retain A's lease");
  serial.choice = b;
  await controller.connect();
  const before = lifecycleUi(dom);
  a.openWait.resolve();
  await drainNativeTasks();
  assert.equal(a.signals.length, 0, "cancelled monitor opening must never reset A");
  assert.equal(a.readable, null);
  assert.equal(serialPortLease(a), undefined);
  assert.equal(controller.getSelectedPort(), b);
  assert.equal(b.closes, 1, "only B's own compatibility probe may close B");
  assert.equal(lifecycleUi(dom), before);
});

test("attached timed-out probe retains its lease until late native open and cleanup actually settle", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const b = lifecyclePort("B");
  a.openWait = pendingNative();
  const { controller, serial, dom } = await attachedLifecycle(t, [a, b]);
  const probing = controller.connect();
  await drainNativeTasks();
  t.mock.timers.tick(19999);
  await drainNativeTasks();
  assert.equal(dom.root.dataset.connected, "false");
  assert.doesNotMatch(dom.element("serial-monitor-output").textContent, /still pending/, "the chip probe and the firmware check share 20 s");
  t.mock.timers.tick(1);
  await probing;
  assert.match(logLines(dom, "error").join("\n"), /native serial operation is still pending/);
  assert.equal(a.closes, 0, "cleanup must not race an unresolved native startup");
  assert.ok(serialPortLease(a));
  assert.equal(dom.root.dataset.busy, "true", "native cleanup stays visibly busy after the foreground deadline");
  assert.equal(dom.element("connect-button").attributes.get("aria-busy"), "true");
  serial.choice = b;
  await controller.connect();
  const before = lifecycleUi(dom);
  a.openWait.resolve();
  await drainNativeTasks();
  assert.equal(a.readable, null);
  assert.equal(a.flashIds, 0, "no later probe stages may run after timeout");
  assert.equal(serialPortLease(a), undefined);
  assert.equal(controller.getSelectedPort(), b);
  assert.equal(lifecycleUi(dom), before);
});

test("attached pending probe cleanup reports failure and prevents reuse until actual closure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  a.closeWait = pendingNative();
  const { controller, dom } = await attachedLifecycle(t, [a]);
  const probing = controller.connect();
  await drainNativeTasks();
  t.mock.timers.tick(2000);
  await probing;
  assert.match(logLines(dom, "error").join("\n"), /cleanup timed out/);
  assert.equal(dom.root.dataset.connected, "false");
  assert.equal(dom.element("flash-button").disabled, true);
  assert.ok(serialPortLease(a));
  await controller.connect();
  assert.match(logLines(dom, "error").at(-1), /\] Probe failed: Port busy: a previous operation is still closing\.$/);
  a.closeWait.resolve();
  await drainNativeTasks();
  assert.equal(serialPortLease(a), undefined);
  assert.equal(dom.root.dataset.connected, "false", "late cleanup must not retroactively certify compatibility");
  a.closeWait = null;
  await controller.connect();
  assert.equal(dom.root.dataset.connected, "true");
});

test("attached rejected flash cleanup retains the original failure and never claims installation success", async (t) => {
  const a = lifecyclePort("A");
  const { controller, dom } = await attachedLifecycle(t, [a]);
  await controller.connect();
  a.writeError = new Error("original native write failure");
  a.closeError = new Error("native close rejected");
  await controller.install();
  assert.match(logLines(dom, "error").join("\n"), /original native write failure.*native close rejected/);
  assert.equal(dom.root.dataset.finished, "false");
  assert.equal(serialPortLease(a).phase, "quarantined");
  assert.equal(dom.element("flash-button").disabled, true);
  assert.equal(dom.element("clean-flash-button").disabled, true);
  assert.equal(a.forgets, 0);
});

test("attached disconnect cannot report a clean stop when native close resolves without closing the port", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const { controller, dom } = await attachedLifecycle(t, [a]);
  await controller.connect();
  await finishSignalReset(t, controller.startMonitor());
  a.close = async () => { a.closes++; };
  await controller.disconnect();
  assert.match(logLines(dom, "error").at(-1), /Disconnect:.*closure could not be confirmed/);
  assert.equal(serialPortLease(a).phase, "quarantined");
});

test("Reset on a live log only pulses the reset line: no close, no reopen", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const { controller, dom } = await attachedLifecycle(t, [a]);
  await controller.connect();
  await finishSignalReset(t, controller.startMonitor());
  const [opens, closes, signals] = [a.opens, a.closes, a.signals.length];
  await finishSignalReset(t, controller.reset());
  assert.deepEqual([a.opens - opens, a.closes - closes, a.signals.length - signals], [0, 0, 2]);
  assert.deepEqual(a.signals.slice(-2), [
    { dataTerminalReady: false, requestToSend: true }, { dataTerminalReady: false, requestToSend: false }
  ], "EN pulsed with IO0 high");
  assert.equal(dom.element("serial-monitor-live").textContent, "Live");
  assert.ok(logLines(dom, "status").some((line) => /\] Reset to firmware$/.test(line)));
  assert.deepEqual(logLines(dom, "error"), []);
});

test("attached failed firmware reset reports failure with confirmed closure and no reservation", async (t) => {
  const a = lifecyclePort("A");
  const { controller, dom, fake } = await attachedLifecycle(t, [a]);
  await controller.connect();
  const primary = new DOMException("firmware reset was rejected", "NotSupportedError");
  fake.Loader.prototype.after = async () => { throw primary; };
  await controller.install();
  assert.equal(a.writes, 1);
  assert.equal(a.readable, null);
  assert.equal(serialPortLease(a), undefined);
  assert.equal(primary.message, "firmware reset was rejected");
  const failure = logLines(dom, "error").join("\n");
  assert.match(failure, /Flash failed:.*firmware reset was rejected.*serial port is closed/);
  assert.doesNotMatch(failure, /stays reserved|remains reserved|TypeError/);
  assert.equal(dom.root.dataset.finished, "false");
});

test("attached natural monitor EOF releases its real reader and closes without a spurious cancellation error", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const { controller, dom } = await attachedLifecycle(t, [a]);
  await controller.connect();
  await finishSignalReset(t, controller.startMonitor());
  const nativeStream = a.readable;
  a.readController.enqueue(new TextEncoder().encode("normal completed log"));
  a.readController.close();
  await drainNativeTasks();
  assert.equal(nativeStream.locked, false);
  assert.equal(a.readable, null);
  assert.equal(serialPortLease(a), undefined);
  assert.equal(a.closes, 2);
  assert.equal(dom.element("serial-monitor-live").textContent, "Stopped");
  assert.deepEqual(logLines(dom, "error"), []);
  assert.match(dom.element("serial-monitor-output").textContent, /normal completed log/);
});

test("attached natural monitor read error keeps the native error and still confirms closure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const { controller, dom } = await attachedLifecycle(t, [a]);
  await controller.connect();
  await finishSignalReset(t, controller.startMonitor());
  const nativeStream = a.readable;
  const primary = new DOMException("native serial read lost", "NetworkError");
  a.readController.error(primary);
  await drainNativeTasks();
  assert.equal(nativeStream.locked, false);
  assert.equal(a.readable, null);
  assert.equal(serialPortLease(a), undefined);
  assert.equal(primary.message, "native serial read lost");
  assert.equal(dom.element("serial-monitor-live").textContent, "Error");
  const [stopped] = logLines(dom, "error");
  assert.match(stopped, /Monitor stopped: native serial read lost/);
  assert.doesNotMatch(stopped, /TypeError|stays reserved|remains reserved/);
});

test("attached repeated monitor stop is bounded while native reader cancellation remains owned", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const { controller, dom } = await attachedLifecycle(t, [a]);
  await controller.connect();
  const reading = pendingNative();
  const cancelling = pendingNative();
  let cancels = 0;
  a.readerSource = {
    locked: false,
    getReader() {
      this.locked = true;
      return {
        read: () => reading.promise,
        cancel() {
          cancels++;
          reading.resolve({ done: true });
          return cancelling.promise;
        },
        releaseLock: () => { a.readerSource.locked = false; }
      };
    }
  };
  await finishSignalReset(t, controller.startMonitor());
  const first = assert.rejects(controller.stopMonitor(), { name: "SerialCleanupTimeoutError" });
  const second = assert.rejects(controller.stopMonitor(), { name: "SerialCleanupTimeoutError" });
  await drainNativeTasks();
  t.mock.timers.tick(2000);
  await first;
  await second;
  assert.equal(cancels, 1, "repeated stop must reuse the captured cancellation promise");
  assert.equal(serialPortLease(a).phase, "cleanup");
  assert.equal(dom.root.attributes.get("aria-busy"), "true");
  assert.equal(dom.element("reset-button").disabled, true);
  assert.equal(a.closes, 1, "only the earlier successful probe has closed A yet");
  cancelling.resolve();
  await drainNativeTasks();
  assert.equal(a.readable, null);
  assert.equal(serialPortLease(a), undefined);
  assert.equal(dom.element("serial-monitor-live").textContent, "Stopped");
});

test("attached late probe error and cleanup for A cannot change B's completed connection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const b = lifecyclePort("B");
  a.mainWait = pendingNative();
  a.mainEntered = pendingNative();
  const { controller, serial, dom } = await attachedLifecycle(t, [a, b]);
  const probing = controller.connect();
  await a.mainEntered.promise;
  const disconnecting = controller.disconnect();
  await drainNativeTasks();
  t.mock.timers.tick(2000);
  await disconnecting;
  await probing;
  serial.choice = b;
  await controller.connect();
  const before = lifecycleUi(dom);
  a.mainWait.reject(new Error("obsolete A probe failure"));
  await drainNativeTasks();
  assert.equal(a.readable, null);
  assert.equal(controller.getSelectedPort(), b);
  assert.equal(lifecycleUi(dom), before);
});

test("attached late flash progress, terminal text and success for A cannot alter B or release B mid-flash", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const b = lifecyclePort("B");
  const { controller, serial, dom } = await attachedLifecycle(t, [a, b]);
  await controller.connect();
  a.writeWait = pendingNative();
  a.writeEntered = pendingNative();
  const flashing = controller.install();
  await a.writeEntered.promise;
  serial.choice = b;
  const disconnecting = controller.disconnect();
  await drainNativeTasks();
  t.mock.timers.tick(2000);
  await disconnecting;
  await flashing;
  await controller.connect();
  const before = lifecycleUi(dom);
  a.writeWait.resolve();
  await drainNativeTasks();
  assert.equal(a.readable, null);
  assert.equal(controller.getSelectedPort(), b);
  assert.equal(lifecycleUi(dom), before);
  assert.equal(dom.root.dataset.finished, "false");
});

test("attached delayed reset of A cannot signal B or publish a stale success", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const b = lifecyclePort("B");
  const { controller, serial, dom } = await attachedLifecycle(t, [a, b]);
  await controller.connect();
  a.signalWait = pendingNative();
  a.signalEntered = pendingNative();
  const resetting = controller.reset();
  await a.signalEntered.promise;
  const disconnecting = controller.disconnect();
  await drainNativeTasks();
  t.mock.timers.tick(2000);
  await disconnecting;
  await resetting;
  serial.choice = b;
  await controller.connect();
  const before = lifecycleUi(dom);
  a.signalWait.resolve();
  await drainNativeTasks();
  assert.deepEqual(a.signals, [
    { dataTerminalReady: false, requestToSend: true },
    { dataTerminalReady: false, requestToSend: false }
  ], "cancellation releases asserted EN on A without further reset steps");
  assert.equal(b.signals.length, 0);
  assert.equal(a.readable, null);
  assert.equal(lifecycleUi(dom), before);
});

test("attached stale monitor reader A cannot append into B's monitor output", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const b = lifecyclePort("B");
  const { controller, serial, dom } = await attachedLifecycle(t, [a, b]);
  await controller.connect();
  const reading = pendingNative();
  a.readerSource = {
    locked: false,
    getReader() {
      this.locked = true;
      return {
        read: () => reading.promise,
        async cancel() {},
        releaseLock: () => { a.readerSource.locked = false; }
      };
    }
  };
  await finishSignalReset(t, controller.startMonitor());
  const disconnecting = controller.disconnect();
  await drainNativeTasks();
  t.mock.timers.tick(2000);
  await disconnecting;
  assert.ok(serialPortLease(a));
  serial.choice = b;
  await controller.connect();
  const before = lifecycleUi(dom);
  reading.resolve({ value: new TextEncoder().encode("obsolete A output\n"), done: false });
  await drainNativeTasks();
  assert.equal(a.readable, null);
  assert.equal(lifecycleUi(dom), before);
});

test("connect follows the firmware log, reset restarts it and an update hands it back to the log", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const { controller, dom } = await attachedLifecycle(t, [a], { followLog: true });
  await completeLogStart(t, a, controller.connect());
  assert.equal(dom.element("serial-monitor-live").textContent, "Live");
  const portUse = () => ({ opens: a.opens, closes: a.closes, hardResets: a.resets });
  assert.deepEqual(portUse(), { opens: 1, closes: 0, hardResets: 0 },
    "the check hands its open port to the log, which resets the chip itself");
  assert.equal(a.openOptions.bufferSize, 0x10000, "the one open uses the large serial buffer");
  assert.deepEqual(logLines(dom, "warning"), []);
  assert.equal(dom.element("connect-button").hidden, true);
  assert.equal(dom.element("disconnect-button").hidden, false);
  assert.equal(dom.element("flash-button").disabled, false, "the live log yields the port to flashing");
  assert.deepEqual(["reset-button", "flash-button", "clean-flash-button"].map((id) => dom.element(id).disabled),
    [false, false, false]);
  assert.deepEqual(["flash-button", "clean-flash-button"].map((id) => dom.element(id).hidden), [false, false]);
  assert.match(dom.element("serial-monitor-output").textContent, /\] Installed: daikin-altherma-esp32 1\.2\.3 \(ota_0\); partition table matches$/m);
  await completeLogStart(t, a, () => controller.reset());
  assert.equal(dom.element("serial-monitor-live").textContent, "Live");
  assert.equal(a.signals.length, 4, "reset pulses EN with IO0 high again");
  assert.deepEqual(portUse(), { opens: 1, closes: 0, hardResets: 0 }, "Reset keeps the log's port");
  await completeLogStart(t, a, dom.element("flash-button").listeners.get("click")());
  assert.equal(dom.root.dataset.finished, "true");
  assert.equal(a.writes, 1);
  assert.equal(a.erases, undefined, "Flash keeps WiFi, MQTT and X10A settings");
  assert.equal(dom.element("serial-monitor-live").textContent, "Live", "the log follows the new firmware");
  assert.ok(serialPortLease(a), "the live log owns the port again");
  assert.deepEqual(portUse(), { opens: 1, closes: 0, hardResets: 0 },
    "the install borrows the open port and the log starts the new firmware");
  await completeLogStart(t, a, dom.element("clean-flash-button").listeners.get("click")());
  assert.deepEqual([a.erases, a.writes], [1, 2], "Clean flash erases before writing");
  assert.equal(dom.element("serial-monitor-live").textContent, "Live");
  await controller.disconnect();
  assert.equal(serialPortLease(a), undefined);
  assert.equal(a.readable, null);
  assert.deepEqual(portUse(), { opens: 1, closes: 1, hardResets: 0 }, "Disconnect is the only close");
  assert.equal(dom.element("connect-button").hidden, false);
  assert.match(logLines(dom, "status").join("\n"), /\] Installed 1\.2\.3$/m);
});

test("the log follows new lines only while it is scrolled to its end", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const { controller, dom } = await attachedLifecycle(t, [a], { followLog: true });
  await completeLogStart(t, a, controller.connect());
  const log = dom.element("serial-monitor-output");
  log.clientHeight = 50;
  const scrollTo = (top) => { log.scrollTop = top; log.listeners.get("scroll")(); };
  const write = async (text) => { a.readController.enqueue(new TextEncoder().encode(text)); await drainNativeTasks(); };
  await write("first line\n");
  assert.equal(log.scrollTop, log.scrollHeight, "at the end the log follows");
  scrollTo(10);
  await write("second line\n");
  assert.equal(log.scrollTop, 10, "scrolled up, the view holds");
  scrollTo(log.scrollHeight - log.clientHeight - 8);
  await write("third line\n");
  assert.equal(log.scrollTop, log.scrollHeight, "back at the end it follows again");
  // Older lines are dropped above a held view; it keeps showing the same lines.
  await write(`${"x".repeat(59)}\n`.repeat(800));
  scrollTo(45000);
  const total = log.textContent.length + 60 * 1100;
  await write(`${"y".repeat(59)}\n`.repeat(1100));
  assert.ok(log.textContent.length < total, "the log was trimmed");
  assert.equal(log.scrollTop, 45000 - (total - log.textContent.length));
});

test("other firmware, NVS elsewhere or an erased chip offer only Clean flash", async (t) => {
  const movedNvs = partitionTableBytes(partitionRows().map((row) => row[0] === "nvs" ? [...row.slice(0, 3), "0xa000", "0x5000"] : row));
  const renamedNvs = partitionTableBytes(partitionRows().map((row) => row[0] === "nvs" ? ["config", ...row.slice(1)] : row));
  for (const [name, flash, installed] of [
    ["other firmware", flashImage({ 0x8000: PARTITION_TABLE, 0x20000: appHead("micropython", "v1.24.1") }), "micropython v1.24.1"],
    ["NVS moved", flashImage({ 0x8000: movedNvs, 0x20000: appHead() }), "daikin-altherma-esp32 1.2.3"],
    ["NVS renamed", flashImage({ 0x8000: renamedNvs, 0x20000: appHead() }), "daikin-altherma-esp32 1.2.3"],
    ["erased chip", flashImage({}), "none"]
  ]) {
    await t.test(name, async (st) => {
      const a = lifecyclePort("A");
      a.flash = flash;
      const { controller, dom } = await attachedLifecycle(st, [a]);
      await controller.connect();
      assert.match(logLines(dom, "status").join("\n"), new RegExp(`\\] Installed: ${installed}[ ;]`));
      assert.match(logLines(dom, "warning").at(-1), /\] Clean flash required$/);
      assert.deepEqual([dom.element("flash-button").hidden, dom.element("flash-button").disabled], [true, true],
        "only Clean flash is offered");
      assert.deepEqual([dom.element("clean-flash-button").hidden, dom.element("clean-flash-button").disabled], [false, false]);
      await controller.install();
      assert.match(logLines(dom, "error").at(-1), /\] Flash refused: Clean flash required$/);
      assert.equal(a.writes, 0, "the API refuses a keep-data install as well");
      await dom.element("clean-flash-button").listeners.get("click")();
      assert.equal(a.erases, 1);
      assert.equal(a.writes, 1);
      assert.deepEqual([dom.element("flash-button").hidden, dom.element("flash-button").disabled], [false, false],
        "after installing, updates keep data again");
    });
  }
});

test("the former 4 MB layout keeps NVS in place, so Flash updates it without erasing", async (t) => {
  const a = lifecyclePort("A");
  a.flash = flashImage({ 0x8000: partitionTableBytes(FORMER_4MB_ROWS), 0x20000: appHead("daikin-altherma-esp32", "1.0.9") });
  const { controller, dom } = await attachedLifecycle(t, [a]);
  await controller.connect();
  assert.match(logLines(dom, "status").join("\n"),
    /\] Installed: daikin-altherma-esp32 1\.0\.9 \(ota_0\); partition table differs; NVS layout matches$/m);
  assert.deepEqual(logLines(dom, "warning"), []);
  assert.deepEqual([dom.element("flash-button").hidden, dom.element("flash-button").disabled], [false, false]);
  await dom.element("flash-button").listeners.get("click")();
  assert.deepEqual([a.erases, a.writes], [undefined, 1], "Flash writes the new table around NVS without erasing");
});

test("a stuck partition read ends the foreground probe but holds the port until the native read settles", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A"), read = pendingNative();
  const offsets = [];
  a.flash = (offset) => { offsets.push(offset); return read.promise; };
  const { controller, dom } = await attachedLifecycle(t, [a]);
  const connecting = controller.connect();
  await until(() => offsets.length === 1);
  const lease = serialPortLease(a);
  t.mock.timers.tick(2499);
  await drainNativeTasks();
  assert.equal(dom.root.dataset.connected, "false");
  t.mock.timers.tick(1);
  await connecting;
  assert.match(logLines(dom, "error").at(-1), /Reading flash at 0x8000 timed out.*port stays reserved/i);
  assert.deepEqual(offsets, [0x8000]);
  assert.equal(dom.root.dataset.connected, "false");
  assert.equal(dom.element("flash-button").disabled, true);
  assert.equal(dom.element("clean-flash-button").disabled, true);
  t.mock.timers.tick(180000);
  await controller.connect();
  assert.equal(serialPortLease(a), lease, "a caller or later deadline cannot take over an outstanding read");
  assert.deepEqual([a.opens, a.closes, a.resets, a.writes], [1, 0, 0, 0]);

  read.resolve(new Uint8Array(256));
  await until(() => !serialPortLease(a));
  assert.deepEqual([a.closes, a.resets], [1, 1]);
  a.flash = INSTALLED_FLASH;
  await controller.connect();
  assert.equal(dom.element("flash-button").disabled, false);
});

test("a permanently pending read leaves another board usable", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A"), b = lifecyclePort("B");
  const entered = pendingNative();
  a.flash = () => { entered.resolve(); return new Promise(() => {}); };
  const { controller, serial, dom } = await attachedLifecycle(t, [a, b]);
  const first = controller.connect();
  await entered.promise;
  t.mock.timers.tick(2500);
  await first;
  serial.choice = b;
  await controller.connect();
  assert.equal(controller.getSelectedPort(), b);
  assert.equal(dom.element("flash-button").disabled, false);
  assert.ok(serialPortLease(a));
  assert.deepEqual([a.resets, a.closes], [0, 0]);
});

test("a keep-data timeout never overlaps a native app-header read with another command", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const port = lifecyclePort("A"), read = pendingNative();
  const { controller, dom, fake } = await attachedLifecycle(t, [port]);
  await controller.connect();
  let macReads = 0;
  const origConnect = fake.Loader.prototype.connect;
  fake.Loader.prototype.connect = async function () {
    await origConnect.call(this);
    this.chip.readMac = async () => { macReads++; return "aa:bb:cc:dd:ee:01"; };
    return { chipName: this.chip.chipName, flashId: undefined };
  };
  let headerPending = false;
  port.flash = (offset, length) => {
    if (offset !== 0x20000) return INSTALLED_FLASH(offset, length);
    headerPending = true;
    return read.promise;
  };
  const installing = controller.install();
  await until(() => headerPending);
  const lease = serialPortLease(port), resets = port.resets, closes = port.closes;
  t.mock.timers.tick(2500);
  await installing;
  assert.match(logLines(dom, "error").at(-1), /Reading flash at 0x20000 timed out/);
  await controller.install({ eraseFirst: true });
  assert.equal(serialPortLease(port), lease);
  assert.deepEqual([macReads, port.resets, port.closes, port.writes], [1, resets, closes, 0]);
  read.reject(new Error("late serial read failure"));
  await until(() => !serialPortLease(port));
  assert.deepEqual([macReads, port.resets, port.closes, port.writes], [1, resets + 1, closes + 1, 0]);
  assert.equal(dom.element("clean-flash-button").disabled, true);
  assert.equal(dom.element("retry-read-button").disabled, false);
  port.flash = INSTALLED_FLASH;
  await controller.retryRead();
  assert.equal(dom.element("flash-button").disabled, false);
});

test("a failed app read after the table keeps the table's NVS verdict", async (t) => {
  const movedNvs = partitionTableBytes(partitionRows().map((row) => row[0] === "nvs" ? [...row.slice(0, 3), "0xa000", "0x5000"] : row));
  for (const [name, table, offered, warning] of [
    ["NVS elsewhere", movedNvs, false, /\] Installed firmware unknown: header read failed; NVS elsewhere$/],
    ["NVS in place", PARTITION_TABLE, true, /\] Installed firmware unknown: header read failed; NVS layout matches$/]
  ]) {
    await t.test(name, async (st) => {
      const a = lifecyclePort("A");
      const reads = [];
      const image = flashImage({ 0x8000: table, 0x20000: appHead() });
      a.flash = (offset, length) => {
        reads.push(offset);
        if (offset === 0x20000) throw new Error("header read failed");
        return image(offset, length);
      };
      const { controller, dom } = await attachedLifecycle(st, [a]);
      await controller.connect();
      assert.deepEqual(reads, [0x8000, 0xf000, 0x10000, 0x20000], "the table and otadata were read before the header read failed");
      assert.match(logLines(dom, "warning")[0], warning);
      assert.deepEqual([dom.element("flash-button").hidden, dom.element("flash-button").disabled], [!offered, !offered]);
      assert.equal(logLines(dom, "warning").some((line) => /Clean flash required$/.test(line)), !offered);
      a.flash = null;
      await controller.install();
      assert.equal(a.writes, offered ? 1 : 0, offered ? "an unread app with NVS in place may keep data" : "NVS elsewhere refuses keep-data");
    });
  }
});

test("the Disconnect button also unpairs exactly the connected port", async (t) => {
  const [a, b] = ["A", "B"].map((name) => lifecyclePort(name));
  const { controller, serial, dom } = await attachedLifecycle(t, [a, b], { forget: true });
  serial.choice = b;
  await controller.connect();
  const chooserCalls = serial.chooserCalls;
  await dom.element("disconnect-button").listeners.get("click")();
  assert.deepEqual([a.forgets, b.forgets], [0, 1], "only the connected port is released");
  assert.equal(serial.chooserCalls, chooserCalls, "without asking which port");
  assert.deepEqual(serial.grants, [a]);
  assert.equal(b.readable, null);
  assert.equal(controller.getSelectedPort(), null);
  assert.equal(dom.element("connect-button").hidden, false);
  assert.match(dom.element("serial-monitor-output").textContent, /\] Port unpaired$/m);
  assert.deepEqual(logLines(dom, "error"), []);
  await dom.element("disconnect-button").listeners.get("click")();
  assert.deepEqual([a.forgets, b.forgets], [0, 1], "nothing connected: nothing to unpair");
});

test("the log slides out on connecting and for warnings, and back in on Disconnect or unplug", async (t) => {
  const a = lifecyclePort("A");
  const { controller, serial, dom } = await attachedLifecycle(t, [a], { forget: true });
  const log = () => [dom.root.dataset.log, dom.element("serial-log").attributes.get("aria-hidden"), dom.element("serial-log").inert];
  const chooser = serial.requestPort;
  serial.requestPort = async () => { throw new DOMException("No port selected.", "NotFoundError"); };
  await controller.connect();
  assert.notDeepEqual(log(), ["open", "false", false], "a cancelled port dialog leaves the log in");
  serial.requestPort = chooser;
  await controller.connect();
  assert.deepEqual(log(), ["open", "false", false], "connecting slides the log out");
  await dom.element("disconnect-button").listeners.get("click")();
  assert.deepEqual(log(), ["closed", "true", true], "Disconnect slides it back in");
  a.mainError = new Error("no sync");
  await controller.connect();
  assert.match(logLines(dom, "error").at(-1), /\] Probe failed: no sync$/);
  assert.deepEqual(log(), ["open", "false", false], "a failed check stays readable without a connection");
  delete a.mainError;
  await controller.disconnect();
  await controller.connect();
  assert.deepEqual(log(), ["open", "false", false]);
  await serial.listeners.get("disconnect")[0]({ port: a });
  assert.deepEqual(log(), ["closed", "true", true], "unplugging slides it in");
});

test("an error slides the log out even when nothing was ever connected", async (t) => {
  const priorLocation = globalThis.location;
  const priorSecureContext = globalThis.isSecureContext;
  globalThis.location = { href: "https://example.test/dev/index.html" };
  globalThis.isSecureContext = true;
  t.after(() => { globalThis.location = priorLocation; globalThis.isSecureContext = priorSecureContext; });
  const dom = installerDom();
  const fake = lifecycleEsptool();
  const fixture = firmwareFixture();
  const controller = attachWebInstaller({ root: dom.root, serial: undefined, TransportCtor: fake.Transport,
    FlasherCtor: fake.Loader, fetchImpl: fixture.fetch, cryptoImpl: webcrypto });
  await controller.ready;
  assert.match(logLines(dom, "error").at(-1), /\] Web Serial unavailable \(Chrome or Edge required\)$/);
  assert.deepEqual([dom.root.dataset.log, dom.element("serial-log").attributes.get("aria-hidden"), dom.element("serial-log").inert],
    ["open", "false", false]);
});

test("Disconnect during a check waits for the port before unpairing it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  a.mainWait = pendingNative();
  a.mainEntered = pendingNative();
  const { controller, dom } = await attachedLifecycle(t, [a], { forget: true });
  const probing = controller.connect();
  await a.mainEntered.promise;
  const disconnecting = dom.element("disconnect-button").listeners.get("click")();
  await drainNativeTasks();
  t.mock.timers.tick(2000);
  await drainNativeTasks();
  assert.equal(controller.getSelectedPort(), null);
  assert.ok(serialPortLease(a), "the flasher is still trying to connect");
  assert.equal(a.forgets, 0, "not while the cancelled probe owns the port");
  a.mainWait.resolve();
  await probing;
  await disconnecting;
  assert.equal(serialPortLease(a), undefined);
  assert.equal(a.forgets, 1, "unpaired once the port is free");
  assert.match(logLines(dom, "status").at(-1), /\] Port unpaired$/);
});

test("Disconnect stops a live log before unpairing; unplugging and older browsers only disconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = lifecyclePort("A");
  const { controller, serial, dom } = await attachedLifecycle(t, [a], { forget: true });
  await controller.connect();
  await finishSignalReset(t, controller.startMonitor());
  assert.equal(dom.element("serial-monitor-live").textContent, "Live");
  await dom.element("disconnect-button").listeners.get("click")();
  assert.equal(a.forgets, 1);
  assert.equal(a.readable, null, "the log was stopped and the port closed before forgetting");
  assert.equal(serialPortLease(a), undefined);
  assert.equal(dom.element("serial-monitor-live").textContent, "Stopped");

  serial.grants = [a];
  await controller.connect();
  await serial.listeners.get("disconnect")[0]({ port: a });
  assert.equal(controller.getSelectedPort(), null, "unplugging disconnects");
  assert.equal(a.forgets, 1, "but keeps the pairing");

  const b = lifecyclePort("B");
  const plain = await attachedLifecycle(t, [b]);
  await plain.controller.connect();
  await plain.dom.element("disconnect-button").listeners.get("click")();
  assert.equal(b.forgets, 0, "without SerialPort.forget nothing is unpaired");
  assert.equal(plain.controller.getSelectedPort(), null);
  assert.deepEqual(logLines(plain.dom, "error"), []);
});

test("?trace adds serial flasher packet trace to the log as whole lines, and only then", async (t) => {
  const a = lifecyclePort("A");
  const traced = await attachedLifecycle(t, [a], { trace: true });
  await traced.controller.connect();
  assert.ok(logLines(traced.dom).some((line) => /^TRACE \+\d+ ms main packet A$/.test(line)));
  assert.ok(logLines(traced.dom).some((line) => line === "native A"), "flasher log stays apart from the trace");
  const b = lifecyclePort("B");
  const plain = await attachedLifecycle(t, [b]);
  await plain.controller.connect();
  assert.doesNotMatch(plain.dom.element("serial-monitor-output").textContent, /TRACE/);
});

test("a single paired port reconnects without the chooser after a reload or a replug", async (t) => {
  const [a, b] = ["A", "B"].map((name) => lifecyclePort(name));
  const { controller, serial, dom } = await attachedLifecycle(t, [a, b], { forget: true });
  await controller.reconnectPaired();
  assert.deepEqual([controller.getSelectedPort(), serial.chooserCalls], [null, 0], "two paired ports are left to the chooser");
  serial.grants = [];
  await controller.reconnectPaired();
  assert.equal(controller.getSelectedPort(), null, "nothing paired: nothing to reconnect");
  serial.grants = [b];
  await controller.reconnectPaired();
  assert.deepEqual([controller.getSelectedPort(), serial.chooserCalls], [b, 0], "the paired port is used without asking");
  assert.deepEqual([dom.element("connect-button").hidden, dom.element("disconnect-button").hidden], [true, false]);
  assert.match(logLines(dom, "status").join("\n"), /\] Probe \(paired port\)$/m);
  assert.equal(b.opens, 1, "the check is the only open");
  await controller.reconnectPaired();
  assert.equal(b.opens, 1, "an existing connection is kept");

  await dom.element("disconnect-button").listeners.get("click")();
  await serial.listeners.get("connect")[0]();
  assert.equal(controller.getSelectedPort(), null, "Disconnect unpaired B, so plugging it in again does nothing");
  serial.grants = [a];
  await serial.listeners.get("connect")[0]();
  assert.equal(controller.getSelectedPort(), a, "plugging in a paired device reconnects it");

  await controller.disconnect();
  const chooserCalls = serial.chooserCalls;
  await dom.element("connect-button").listeners.get("click")();
  assert.equal(serial.chooserCalls, chooserCalls + 1, "a manual Connect asks even with one paired port");

  await controller.disconnect();
  a.mainError = new Error("no answer from the bootloader");
  await controller.reconnectPaired();
  assert.equal(controller.getSelectedPort(), a);
  assert.match(logLines(dom, "error").at(-1), /Probe failed: no answer from the bootloader/);
  a.mainError = null;
  await serial.listeners.get("connect")[0]();
  assert.equal(controller.isConnected(), true, "after a failed check, plugging the device in again retries");
});

test("a busy paired port is retried quietly by the check itself and gets one line", async (t) => {
  const a = lifecyclePort("A");
  // Like Chrome: a port that failed to open reports "already closed" on close.
  const close = a.close.bind(a);
  a.close = async () => {
    if (!a.readable) throw new DOMException("The port is already closed.", "InvalidStateError");
    return close();
  };
  const { controller, serial, dom } = await attachedLifecycle(t, [a], { forget: true });
  const probes = () => logLines(dom, "status").filter((line) => line.endsWith("Probe (paired port)")).length;

  a.openFailures = 1; // still closing after a reload
  await controller.reconnectPaired();
  assert.equal(controller.isConnected(), true);
  assert.deepEqual([a.opens, probes(), logLines(dom, "error"), logLines(dom, "warning")], [2, 1, [], []],
    "one failed open, then the check; no noise in the log");

  await controller.disconnect();
  a.opens = 0;
  a.openFailures = 3; // held by another tab
  await controller.reconnectPaired();
  assert.deepEqual([controller.isConnected(), a.opens, probes()], [false, 3, 1], "three opens at most, no further probe line");
  assert.match(logLines(dom, "warning").at(-1), /\] Paired port busy \(open in another tab or program\)$/);

  a.opens = 0;
  a.openFailures = 1;
  await dom.element("connect-button").listeners.get("click")();
  assert.match(logLines(dom, "error").at(-1), /\] Probe failed: port busy \(open in another tab or program\)$/);
  assert.equal(serialPortLease(a), undefined, "a port that never opened is not held as reserved");
  assert.equal(serial.chooserCalls, 1);

  a.mainError = new Error("no answer from the bootloader");
  a.opens = 0;
  await controller.reconnectPaired();
  assert.deepEqual([controller.isConnected(), a.opens], [false, 1], "a device that does not answer is not retried");
});

test("the clicked flash button shows the progress and is cleared afterwards", async (t) => {
  const a = lifecyclePort("A");
  const { controller, dom } = await attachedLifecycle(t, [a]);
  await controller.connect();
  const [flash, clean] = ["flash-button", "clean-flash-button"].map((id) => dom.element(id));
  for (const [button, other] of [[clean, flash], [flash, clean]]) {
    a.writeWait = pendingNative();
    a.writeEntered = pendingNative();
    const installing = button.listeners.get("click")();
    await a.writeEntered.promise;
    assert.equal(button.dataset.progress, "0");
    assert.equal(button.style["--progress"], "0%");
    assert.equal(other.dataset.progress, undefined, "only the clicked button fills");
    a.writeWait.resolve();
    await installing;
    assert.deepEqual([button.dataset.progress, button.style["--progress"]], [undefined, undefined], "cleared after installing");
  }
  a.writeError = new Error("write failed");
  a.writeWait = null;
  await flash.listeners.get("click")();
  assert.equal(flash.dataset.progress, undefined, "cleared after a failure too");
});

test("a port is forgotten only while paired, closed, unowned and not blocked, under its own lease", async () => {
  const port = { readable: null, writable: null, forgotten: 0, leaseDuringForget: null };
  port.forget = async () => { port.forgotten++; port.leaseDuringForget = serialPortLease(port)?.kind; };
  const serial = { grants: [port], async getPorts() { return [...this.grants]; } };
  const blocked = { isReleaseBlocked: () => true };

  serial.grants = [];
  await assert.rejects(forgetSerialPort(serial, port), { name: "NotFoundError" });
  serial.grants = [port];
  port.readable = {};
  await assert.rejects(forgetSerialPort(serial, port), { name: "InvalidStateError", message: /still open/ });
  port.readable = null;
  const probe = acquireSerialPortLease(port, "probe");
  await assert.rejects(forgetSerialPort(serial, port), { name: "InvalidStateError", message: /^Port busy/ });
  releaseSerialPortLease(probe);
  await assert.rejects(forgetSerialPort(serial, port, { controller: blocked }), { name: "InvalidStateError" });
  assert.equal(port.forgotten, 0, "no refused request reached the browser");

  assert.equal(await forgetSerialPort(serial, port), port);
  assert.deepEqual([port.forgotten, port.leaseDuringForget], [1, "release"], "forgotten under the release lease");
  assert.equal(serialPortLease(port), undefined, "and the lease is returned afterwards");
});

test("installed firmware inspection follows the ESP-IDF partition, otadata and app formats", async () => {
  // Vectors from binascii.crc32(struct.pack("<I", seq), 0xFFFFFFFF), the formula of ESP-IDF otatool.py.
  assert.equal(otaSequenceCrc(1), 0x4743989a);
  assert.equal(otaSequenceCrc(2), 0x55f63774);
  assert.equal(otaSequenceCrc(0x12345678), 0x71d6a731);
  const partitions = parsePartitionTable(PARTITION_TABLE);
  assert.deepEqual(partitions.map(({ label, offset }) => [label, offset]),
    partitionRows().map(([name, , , offset]) => [name, Number(offset)]));
  const boot = (entries) => selectBootPartition(partitions, entries).label;
  assert.equal(boot([]), "ota_0", "no valid otadata boots ota_0");
  assert.equal(boot([otadataEntry(1), otadataEntry(2)]), "ota_1");
  assert.equal(boot([otadataEntry(3), otadataEntry(2)]), "ota_0");
  assert.equal(boot([otadataEntry(1), otadataEntry(2, 2, 0)]), "ota_0", "wrong CRC");
  assert.equal(boot([otadataEntry(1), otadataEntry(2, 0)]), "ota_1", "ESP_OTA_IMG_NEW");
  assert.equal(boot([otadataEntry(1), otadataEntry(2, 1)]), "ota_0", "ESP_OTA_IMG_PENDING_VERIFY rolls back on next boot");
  assert.equal(boot([otadataEntry(1), otadataEntry(2, 3)]), "ota_0", "ESP_OTA_IMG_INVALID");
  assert.equal(boot([otadataEntry(1), otadataEntry(2, 4)]), "ota_0", "ESP_OTA_IMG_ABORTED");
  assert.deepEqual(parseAppDescription(appHead("daikin-altherma-esp32", "1.0.12-dev.8")),
    { version: "1.0.12-dev.8", project: "daikin-altherma-esp32" });
  const withoutMagic = appHead();
  withoutMagic.writeUInt32LE(0, 0x20);
  assert.equal(parseAppDescription(withoutMagic), null);
  assert.equal(parseAppDescription(appHead("\u00ffbad")).project, "", "non-printable names are dropped");

  const reads = [];
  const flash = flashImage({ 0x8000: PARTITION_TABLE, 0xf000: otadataEntry(1), 0x10000: otadataEntry(2),
    0x210000: appHead("daikin-altherma-esp32", "1.0.12-dev.8") });
  const loader = { async readFlash(offset, length) { reads.push([offset, length]); return flash(offset, length); } };
  assert.deepEqual(await inspectInstalledFirmware(loader, PARTITION_TABLE, "8MB"), {
    layoutMatches: true, nvsMatches: true, firmware: { version: "1.0.12-dev.8", project: "daikin-altherma-esp32" }, slot: "ota_1"
  });
  assert.deepEqual(reads, [[0x8000, 0x100], [0xf000, 32], [0x10000, 32], [0x210000, 0x70]],
    "the table is read in small steps up to its end, then otadata and the app head");
  for (const shortOffset of [0xf000, 0x10000, 0x210000]) {
    const short = { async readFlash(offset, length) {
      return flash(offset, offset === shortOffset ? length - 1 : length);
    } };
    const result = await inspectInstalledFirmware(short, PARTITION_TABLE, "8MB");
    assert.match(result.error, /Incomplete flash read/);
    assert.deepEqual([result.layoutMatches, result.nvsMatches, result.firmware, result.slot], [true, true, null, ""]);
  }
  const longer = partitionTableBytes([...partitionRows(), ...Array.from({ length: 3 }, (_, index) =>
    [`spare${index}`, "data", "undefined", `0x${(0x800000 + index * 0x1000).toString(16)}`, "0x1000"])]);
  const longReads = [];
  const longLoader = { async readFlash(offset, length) { longReads.push([offset, length]); return flashImage({ 0x8000: longer })(offset, length); } };
  await inspectInstalledFirmware(longLoader, longer, "16MB");
  assert.deepEqual(longReads.slice(0, 2), [[0x8000, 0x100], [0x8100, 0x100]], "a longer table takes another small step");
  // gen_esp32part.py ends the table with an MD5 entry; nothing after it is compared or read.
  const withMd5 = Buffer.from(PARTITION_TABLE);
  withMd5.fill(0xff, 224, 256);
  withMd5.writeUInt16LE(0xebeb, 224);
  assert.equal(partitionTableLength(withMd5), 256);
  assert.equal(partitionTableLength(PARTITION_TABLE), 224);
  assert.equal(partitionTableLength(PARTITION_TABLE.subarray(0, 0xc0)), undefined, "the end is not reached yet");
  assert.equal(partitionTableLength(new Uint8Array(32).fill(0xff)), 0);
  const md5Reads = [];
  const md5Flash = flashImage({ 0x8000: withMd5, 0x20000: appHead() });
  const md5Loader = { async readFlash(offset, length) { md5Reads.push([offset, length]); return md5Flash(offset, length); } };
  assert.equal((await inspectInstalledFirmware(md5Loader, withMd5, "8MB")).layoutMatches, true);
  assert.equal((await inspectInstalledFirmware(md5Loader, PARTITION_TABLE, "8MB")).layoutMatches, false, "a different end differs");
  const erasedReads = [];
  const erased = { async readFlash(offset, length) { erasedReads.push(offset); return new Uint8Array(length).fill(0xff); } };
  assert.deepEqual(await inspectInstalledFirmware(erased, PARTITION_TABLE, "8MB"),
    { layoutMatches: false, nvsMatches: false, firmware: null, slot: "" });
  assert.deepEqual(erasedReads, [0x8000], "an erased table ends in its first step");
  const former = partitionTableBytes(FORMER_4MB_ROWS);
  const formerResult = await inspectInstalledFirmware({ async readFlash(offset, length) {
    return flashImage({ 0x8000: former, 0x20000: appHead() })(offset, length);
  } }, PARTITION_TABLE, "8MB");
  assert.deepEqual([formerResult.layoutMatches, formerResult.nvsMatches, formerResult.slot], [false, true, "ota_0"]);
  const short = { async readFlash() { return new Uint8Array(4); } };
  await assert.rejects(inspectInstalledFirmware(short, PARTITION_TABLE, "8MB"), { name: "FlashReadError" });
});

test("the probe compares the installed layout only with the verified offer's partition table", async () => {
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  const table = await fetchOfferPart(offer, OFFICIAL_PARTS[1].path, fixture.fetch);
  assert.ok(Buffer.from(table).equals(PARTITION_TABLE));
  await assert.rejects(fetchOfferPart(offer, "elsewhere.bin", fixture.fetch), /not part of the displayed firmware offer/);
  fixture.payloads.get(OFFICIAL_PARTS[1].path)[0] ^= 1;
  await assert.rejects(fetchOfferPart(offer, OFFICIAL_PARTS[1].path, fixture.fetch), /no longer matches/);
  const fake = fakeEsptool();
  const result = await probeDevice({ port: { getInfo() { return {}; } }, manifest: offer.manifest,
    expectedPartitionTable: PARTITION_TABLE, TransportCtor: fake.Transport, FlasherCtor: fake.Loader });
  assert.deepEqual(result.installed,
    { layoutMatches: true, nvsMatches: true, firmware: { version: "1.2.3", project: "daikin-altherma-esp32" }, slot: "ota_0" });
  assert.equal(result.mac, "aa:bb:cc:dd:ee:01");
  assert.equal(fake.calls.at(-2), "reset:hard_reset", "the probe still leaves the stub with a hard reset");
});

test("WebSerialTransport receives a buffer far above a 4-KiB flash read block", async () => {
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  const fake = fakeEsptool();
  const port = { getInfo() { return {}; } };
  await probeDevice({ port, manifest: offer.manifest, expectedPartitionTable: PARTITION_TABLE,
    TransportCtor: fake.Transport, FlasherCtor: fake.Loader });
  await flashDevice({ port, offer, eraseFirst: false, TransportCtor: fake.Transport, FlasherCtor: fake.Loader,
    fetchImpl: fixture.fetch });
  // Web Serial's default is 255 bytes; with it, Chrome received 830 of 3072 bytes from the stub.
  assert.deepEqual(fake.transportOptions.map((options) => options.bufferSize), [0x10000, 0x10000]);
});

test("Disconnect during the check's hand-over still closes the port it handed on", async (t) => {
  const a = lifecyclePort("A");
  // The flasher still holds a writer, so the hand-over waits for it.
  a.heldWriter = { locked: true };
  const { controller, dom } = await attachedLifecycle(t, [a], { followLog: true });
  const connecting = controller.connect();
  await until(() => a.resets === 0 && a.flashIds === 1 && serialPortLease(a)?.phase === "cleanup");
  const disconnecting = controller.disconnect();
  a.heldWriter.locked = false;
  await connecting;
  await disconnecting;
  assert.deepEqual([a.isOpen, a.opens, a.closes, a.resets], [false, 1, 1, 0],
    "handed on during the Disconnect, then closed by it; no log was started");
  assert.deepEqual(a.signals, [
    { dataTerminalReady: false, requestToSend: true }, { dataTerminalReady: false, requestToSend: false }
  ], "the chip left in the flasher is reset into the firmware before the close");
  assert.equal(serialPortLease(a), undefined);
  assert.deepEqual(logLines(dom, "error"), []);
});

test("Disconnect during the check with the live log resets the chip into the firmware and closes", async (t) => {
  const a = lifecyclePort("A");
  a.mainWait = pendingNative();
  a.mainEntered = pendingNative();
  const { controller } = await attachedLifecycle(t, [a], { followLog: true });
  const probing = controller.connect();
  await a.mainEntered.promise;
  const disconnecting = controller.disconnect();
  a.mainWait.resolve();
  await probing;
  await disconnecting;
  assert.deepEqual([a.isOpen, a.closes, a.resets, a.signals.length], [false, 1, 1, 0],
    "a cancelled check never hands its port on: the flasher resets the chip and closes");
});

test("Disconnect during the last read of the check still resets the chip through the flasher", async (t) => {
  const a = lifecyclePort("A");
  // The app header is the last read; the check treats a failed read as unknown and finishes.
  const lastRead = pendingNative();
  a.flash = (offset, length) => offset === 0x20000 ? lastRead.promise.then(() => INSTALLED_FLASH(offset, length)) : INSTALLED_FLASH(offset, length);
  const { controller } = await attachedLifecycle(t, [a], { followLog: true });
  const probing = controller.connect();
  await until(() => a.isOpen && serialPortLease(a)?.phase === "probe" && a.flashIds === 1);
  await drainNativeTasks();
  const disconnecting = controller.disconnect();
  lastRead.resolve();
  await probing;
  await disconnecting;
  assert.deepEqual([a.isOpen, a.closes, a.resets, a.signals.length], [false, 1, 1, 0],
    "cancelled while reading: not handed on, reset by the flasher and closed");
});

test("a check or install with keepOpen hands the open port on without a hard reset or a close", async () => {
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  const fake = lifecycleEsptool();
  const port = lifecyclePort("A");
  const use = () => [port.opens, port.closes, port.resets, port.isOpen, Boolean(serialPortLease(port))];
  await probeDevice({ port, manifest: offer.manifest, expectedPartitionTable: PARTITION_TABLE,
    TransportCtor: fake.Transport, FlasherCtor: fake.Loader, keepOpen: true });
  assert.deepEqual(use(), [1, 0, 0, true, false], "the check leaves the port open and unowned");
  await flashDevice({ port, offer, eraseFirst: false, TransportCtor: fake.Transport, FlasherCtor: fake.Loader,
    fetchImpl: fixture.fetch, keepOpen: true });
  assert.deepEqual(use(), [1, 0, 0, true, false], "the install reuses it and leaves it open");
  assert.equal(port.writes, 1);
  await probeDevice({ port, manifest: offer.manifest, expectedPartitionTable: PARTITION_TABLE,
    TransportCtor: fake.Transport, FlasherCtor: fake.Loader });
  assert.deepEqual(use(), [1, 1, 1, false, false], "without keepOpen the check resets the chip and closes");
  port.mainError = new Error("no answer");
  await assert.rejects(probeDevice({ port, manifest: offer.manifest, TransportCtor: fake.Transport,
    FlasherCtor: fake.Loader, keepOpen: true }), /no answer/);
  assert.deepEqual(use(), [2, 2, 1, false, false], "a failed check never hands a port on");
});

test("WebSerialTransport adopts an open port and ends its read loop without closing", async () => {
  const port = lifecyclePort("A");
  const opened = [];
  const transport = new WebSerialTransport(port, { onOpened: () => opened.push("open") });
  await transport.connect(115200, { bufferSize: 0x10000 });
  await transport.connect(115200, { bufferSize: 0x10000 });
  assert.deepEqual([port.opens, opened.length, transport.baudRate], [1, 2, 115200], "an open port is not opened again");
  await transport.release();
  assert.deepEqual([port.isOpen, port.closes, port.readable.locked, transport.reader], [true, 0, false, null]);
});

test("the installer's flash plan constants mirror partitions.csv", () => {
  const rows = new Map();
  for (const raw of fs.readFileSync(new URL("../partitions.csv", import.meta.url), "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [name, , , offset, size] = line.split(",").map((field) => field.trim());
    rows.set(name, { start: Number(offset), end: Number(offset) + Number(size) });
  }
  const source = fs.readFileSync(new URL("../docs/web-installer.mjs", import.meta.url), "utf8");
  const preserved = new Map(Array.from(
    source.matchAll(/\{ name: "([a-z_]+)", start: (0x[0-9a-f]+), end: (0x[0-9a-f]+) \}/g),
    ([, name, start, end]) => [name, { start: Number(start), end: Number(end) }]
  ));
  assert.deepEqual([...preserved.keys()], ["nvs", "coredump", "history"]);
  for (const [name, range] of preserved) assert.deepEqual(range, rows.get(name), name);
  const parts = Array.from(source.matchAll(/\{ path: [^,]+, offset: (0x[0-9a-f]+|0), end: (0x[0-9a-f]+) \}/g),
    ([, offset, end]) => ({ start: Number(offset), end: Number(end) }));
  assert.deepEqual(parts, [
    { start: 0, end: 0x8000 },
    { start: 0x8000, end: rows.get("nvs").start },
    rows.get("otadata"),
    rows.get("ota_0")
  ]);
});

test("keeping data needs the offered NVS label, offset and size", () => {
  const offered = parsePartitionTable(PARTITION_TABLE);
  const rows = partitionRows();
  const variant = (change) => parsePartitionTable(partitionTableBytes(rows.map((row) => row[0] === "nvs" ? change(row) : row)));
  assert.equal(sameNvsLayout(offered, offered), true);
  assert.equal(sameNvsLayout(parsePartitionTable(partitionTableBytes(FORMER_4MB_ROWS)), offered), true, "former 4 MB table");
  assert.equal(sameNvsLayout(variant((row) => [...row.slice(0, 3), "0xa000", row[4]]), offered), false, "offset");
  assert.equal(sameNvsLayout(variant((row) => [...row.slice(0, 4), "0x5000"]), offered), false, "size");
  assert.equal(sameNvsLayout(variant((row) => ["config", ...row.slice(1)]), offered), false, "label");
  assert.equal(sameNvsLayout(variant((row) => [row[0], row[1], "coredump", row[3], row[4]]), offered), false, "subtype");
  assert.equal(sameNvsLayout([], offered), false, "an erased table has no NVS");
});

test("WebSerialTransport stops its native read loop without re-locking or closing the port", async () => {
  let readerCalls = 0;
  let cancelRead;
  const loopingPort = {
    getInfo() { return {}; },
    writable: { locked: false },
    readable: {
      locked: false,
      getReader() {
        readerCalls++;
        this.locked = true;
        return {
          read: () => new Promise((resolve) => { cancelRead = () => resolve({ value: undefined, done: true }); }),
          cancel: async () => { cancelRead?.(); },
          releaseLock: () => { this.locked = false; }
        };
      }
    }
  };
  const looping = new WebSerialTransport(loopingPort);
  await looping.connect(115200);
  assert.equal(readerCalls, 1);
  assert.equal(loopingPort.readable.locked, true);
  await looping.release();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual([readerCalls, loopingPort.readable.locked, looping.reading, looping.readLoopPromise, looping.reader],
    [1, false, false, null, null], "release stops the read loop without re-locking the port");
});

test("an unidentified ESP32 cannot be probed or flashed", async (t) => {
  const syntheticMac = (first, rest) => [first, ...Array(5).fill(rest)].join(":");
  for (const [name, readMac] of [
    ["missing reader", undefined], ["read failure", async () => { throw new Error("read failed"); }],
    ["malformed", async () => ""], ["unprogrammed", async () => syntheticMac("00", "00")],
    ["broadcast", async () => syntheticMac("ff", "ff")], ["multicast", async () => syntheticMac("03", "00")]
  ]) {
    await t.test(name, async () => {
      const fixture = firmwareFixture(), offer = await fixture.load(), fake = fakeEsptool();
      fake.Loader.prototype.connect = async function () { this.chip.readMac = readMac; return { chipName: this.chip.chipName, flashId: undefined }; };
      const device = { port: { getInfo() { return {}; } }, TransportCtor: fake.Transport, FlasherCtor: fake.Loader };
      await assert.rejects(probeDevice({ ...device, manifest: offer.manifest }), { name: "DeviceIdentityError" });
      for (const eraseFirst of [true, false]) {
        await assert.rejects(flashDevice({ ...device, offer, eraseFirst, fetchImpl: fixture.fetch }), { name: "DeviceIdentityError" });
      }
      assert.equal(fake.calls.includes("erase"), false);
      assert.equal(fake.calls.includes("write"), false);
    });
  }
});

test("flash checks the probed board after downloads, layout reads and a clean erase", async (t) => {
  for (const [eraseFirst, swapDuring] of [[true, "download"], [false, "download"], [false, "layout read"], [true, "erase"]]) {
    await t.test(`${eraseFirst ? "clean" : "keep"} flash, swap during ${swapDuring}`, async () => {
      const fixture = firmwareFixture(), offer = await fixture.load(), fake = fakeEsptool();
      let mac = "aa:bb:cc:dd:ee:01";
      const connect = fake.Loader.prototype.connect;
      fake.Loader.prototype.connect = async function () {
        await connect.call(this);
        this.chip.readMac = async () => mac;
        return { chipName: this.chip.chipName, flashId: undefined };
      };
      fake.Loader.prototype.readFlash = async (offset, length) => {
        if (swapDuring === "layout read") mac = "aa:bb:cc:dd:ee:02";
        return INSTALLED_FLASH(offset, length);
      };
      const erase = fake.Loader.prototype.eraseFlash;
      fake.Loader.prototype.eraseFlash = async function () {
        await erase.call(this);
        if (swapDuring === "erase") mac = "aa:bb:cc:dd:ee:02";
      };
      const install = flashDevice({
        port: { getInfo() { return {}; } }, offer, eraseFirst,
        TransportCtor: fake.Transport, FlasherCtor: fake.Loader,
        fetchImpl: (...args) => {
          if (swapDuring === "download") mac = "aa:bb:cc:dd:ee:02";
          return fixture.fetch(...args);
        }
      });
      await assert.rejects(install, { name: "DeviceChangedError" });
      assert.equal(fake.calls.includes("erase"), swapDuring === "erase", "only the originally bound board may be erased");
      assert.equal(fake.calls.includes("write"), false);
    });
  }
});

test("swapping boards on a persistent USB-UART adapter before Flash is refused before erasing or writing", async (t) => {
  const nvsAtAppTable = partitionTableBytes([
    ["nvs", "data", "nvs", "0x20000", "0x6000"],
    ["otadata", "data", "ota", "0x26000", "0x2000"],
    ["ota_0", "app", "ota_0", "0x30000", "0x100000"]
  ]);
  const boardBFlash = (offset, length) => offset >= 0x8000 && offset < 0x8000 + nvsAtAppTable.length
    ? nvsAtAppTable.subarray(offset - 0x8000, offset - 0x8000 + length)
    : new Uint8Array(length).fill(0xff);

  // Case 1: MAC changes between probe (Board A) and Flash or Clean flash (Board B).
  for (const eraseFirst of [false, true]) {
    const adapter = lifecyclePort("UART");
    let currentMac = "aa:bb:cc:dd:ee:01";
    const { controller, dom, fake } = await attachedLifecycle(t, [adapter], { followLog: false });
    const origConnect = fake.Loader.prototype.connect;
    fake.Loader.prototype.connect = async function connect() {
      await origConnect.call(this);
      this.chip.readMac = async () => currentMac;
      return { chipName: this.chip.chipName, flashId: undefined };
    };
    await controller.connect();
    assert.equal(dom.element("flash-button").disabled, false);

    // Swap Board A -> Board B on the same plugged-in USB-UART adapter.
    currentMac = "aa:bb:cc:dd:ee:02";
    adapter.flash = boardBFlash;
    await controller.install({ eraseFirst });
    assert.equal(adapter.writes, 0, "swapped board must never be written");
    assert.equal(adapter.erases || 0, 0, "swapped board must never be erased");
    assert.equal(dom.element("flash-button").disabled, true, "Flash must lock after MAC mismatch");
    assert.equal(dom.element("retry-read-button").hidden, false, "Retry read must be offered");
    assert.match(logLines(dom, "error").at(-1), /different ESP32 is now connected/);
    assert.equal(dom.element("clean-flash-button").disabled, true);
    for (const erase of [false, true]) await controller.install({ eraseFirst: erase });
    assert.equal(adapter.writes, 0);
    assert.equal(adapter.erases || 0, 0);
    currentMac = "";
    await controller.retryRead();
    assert.equal(dom.element("clean-flash-button").disabled, true, "an unreadable identity cannot clear the lock");
    await controller.install({ eraseFirst: true });
    assert.equal(adapter.erases || 0, 0);
    currentMac = "aa:bb:cc:dd:ee:02";
    await controller.retryRead();
    assert.equal(dom.element("flash-button").disabled, true, "replacement board has a different NVS layout");
    assert.equal(dom.element("clean-flash-button").disabled, false);
    await controller.install({ eraseFirst: true });
    assert.deepEqual([adapter.erases, adapter.writes], [1, 1]);
  }

  // Case 2: A changed layout on the same board is still caught by the pre-write NVS check.
  {
    const adapter = lifecyclePort("UART-layout-change");
    const { controller, dom } = await attachedLifecycle(t, [adapter], { followLog: false });
    await controller.connect();
    assert.equal(dom.element("flash-button").disabled, false);

    adapter.flash = boardBFlash;
    await controller.install({ eraseFirst: false });
    assert.equal(adapter.writes, 0, "Board B with NVS at 0x20000 must never be written");
    assert.equal(dom.element("flash-button").disabled, true, "Flash must lock after NVS mismatch");
    assert.match(logLines(dom, "error").at(-1), /different NVS partition layout/);
  }

  // Case 3: Standalone flashDevice({ eraseFirst: false }) without expectedPartitionTable still checks NVS.
  {
    const fixture = firmwareFixture();
    const offer = await fixture.load();
    const fake = fakeEsptool();
    fake.Loader.prototype.readFlash = async (offset, length) => boardBFlash(offset, length);
    await assert.rejects(flashDevice({
      port: { getInfo() { return {}; } }, offer, eraseFirst: false,
      TransportCtor: fake.Transport, FlasherCtor: fake.Loader, fetchImpl: fixture.fetch
    }), /different NVS partition layout/);
    assert.equal(fake.calls.includes("write"), false, "standalone keep-data flash must refuse mismatched NVS");
  }
});

test("a failed identity read during retryRead locks Clean flash until a valid probe succeeds", async (t) => {
  const adapter = lifecyclePort("UART-retry-identity");
  let currentMac = "aa:bb:cc:dd:ee:01";
  let allowFlashRead = false;
  adapter.flash = (offset, length) => {
    if (!allowFlashRead) throw new Error("read failed");
    return INSTALLED_FLASH(offset, length);
  };
  const { controller, dom, fake } = await attachedLifecycle(t, [adapter], { followLog: false });
  const origConnect = fake.Loader.prototype.connect;
  fake.Loader.prototype.connect = async function connect() {
    await origConnect.call(this);
    this.chip.readMac = async () => currentMac;
    return { chipName: this.chip.chipName, flashId: undefined };
  };
  await controller.connect();
  assert.equal(dom.element("flash-button").hidden, true);
  assert.equal(dom.element("retry-read-button").hidden, false);
  assert.equal(dom.element("retry-read-button").disabled, false);
  assert.equal(dom.element("clean-flash-button").disabled, false);

  currentMac = "";
  await controller.retryRead();
  assert.equal(dom.element("flash-button").disabled, true);
  assert.equal(dom.element("clean-flash-button").disabled, true,
    "unreadable chip identity during retryRead must lock Clean flash");
  assert.equal(dom.element("retry-read-button").hidden, false);
  assert.equal(dom.element("retry-read-button").disabled, false);
  await controller.install({ eraseFirst: true });
  assert.equal(adapter.erases || 0, 0);
  assert.equal(adapter.writes, 0);

  currentMac = "aa:bb:cc:dd:ee:01";
  allowFlashRead = true;
  await controller.retryRead();
  assert.equal(dom.element("flash-button").disabled, false);
  assert.equal(dom.element("clean-flash-button").disabled, false);
});

test("probe and Retry read discard firmware evidence when the chip changes during inspection", async (t) => {
  const port = lifecyclePort("A");
  const { controller, dom, fake } = await attachedLifecycle(t, [port]);
  let mac = "aa:bb:cc:dd:ee:01";
  const origConnect = fake.Loader.prototype.connect;
  fake.Loader.prototype.connect = async function () {
    await origConnect.call(this);
    this.chip.readMac = async () => mac;
    return { chipName: this.chip.chipName, flashId: undefined };
  };
  port.flash = (offset, length) => {
    mac = "aa:bb:cc:dd:ee:02";
    return INSTALLED_FLASH(offset, length);
  };
  assert.equal(await controller.connect(), undefined);
  assert.match(logLines(dom, "error").at(-1), /different ESP32/);
  assert.equal(controller.isConnected(), false);
  assert.doesNotMatch(dom.element("serial-monitor-output").textContent, /Installed: /);

  await controller.connect();
  assert.equal(dom.element("flash-button").disabled, false);
  port.flash = () => { mac = "aa:bb:cc:dd:ee:03"; throw new Error("unreadable table"); };
  await controller.retryRead();
  assert.match(logLines(dom, "error").at(-1), /different ESP32/);
  assert.equal(dom.element("clean-flash-button").disabled, true);
  await controller.install({ eraseFirst: true });
  assert.deepEqual([port.erases || 0, port.writes], [0, 0]);
  port.flash = INSTALLED_FLASH;
  await controller.retryRead();
  assert.equal(dom.element("flash-button").disabled, false);
});

test("Retry read cannot authorize a replacement using the previous board's capacity", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const port = lifecyclePort("UART");
  port.flash = () => { throw new Error("unreadable table"); };
  const { controller, dom, fake } = await attachedLifecycle(t, [port], { followLog: true });
  await completeLogStart(t, port, () => controller.connect());
  assert.equal(dom.element("retry-read-button").disabled, false);
  assert.equal(dom.element("clean-flash-button").disabled, false);

  port.flash = INSTALLED_FLASH;
  const origConnect = fake.Loader.prototype.connect;
  let mac = "aa:bb:cc:dd:ee:01";
  fake.Loader.prototype.connect = async function () {
    await origConnect.call(this);
    this.chip.readMac = async () => mac;
    return { chipName: this.chip.chipName, flashId: undefined };
  };
  fake.Loader.prototype.detectFlashSize = async () => { mac = "aa:bb:cc:dd:ee:02"; return "8MB"; };
  const signals = port.signals.length;
  const checking = controller.retryRead();
  // Only an accepted result would restart the live log.
  await until(() => logLines(dom, "error").length || port.signals.length > signals);
  assert.match(logLines(dom, "error").at(-1) || "", /different ESP32/);
  await checking;
  await assertFlashNeedsProbe(controller, dom, port);
  fake.Loader.prototype.detectFlashSize = async () => "4MB";
  await controller.retryRead();
  assert.match(logLines(dom, "error").at(-1), /at least 8 MB/);
  await assertFlashNeedsProbe(controller, dom, port);
});

test("an overall timeout during the final MAC read requires a fresh probe after cleanup", async (t) => {
  for (const action of ["Retry read", "Flash"]) {
    await t.test(action, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const port = lifecyclePort("UART");
      const { controller, dom, fake } = await attachedLifecycle(t, [port]);
      const retry = action === "Retry read";
      if (retry) port.flash = () => { throw new Error("unreadable table"); };
      await controller.connect();
      assert.equal(dom.element("clean-flash-button").disabled, false);
      assert.equal(dom.element(retry ? "retry-read-button" : "flash-button").disabled, false);

      port.flash = INSTALLED_FLASH;
      const entered = pendingNative(), lateMac = pendingNative();
      const origConnect = fake.Loader.prototype.connect;
      let delayFinalRead = true, mac = "aa:bb:cc:dd:ee:01";
      fake.Loader.prototype.connect = async function () {
        await origConnect.call(this);
        let reads = 0;
        this.chip.readMac = async () => {
          if (++reads === 2 && delayFinalRead) {
            entered.resolve();
            return lateMac.promise;
          }
          return mac;
        };
        return { chipName: this.chip.chipName, flashId: undefined };
      };
      const pending = retry ? controller.retryRead() : controller.install();
      await entered.promise;
      const lease = serialPortLease(port), closes = port.closes, resets = port.resets;
      t.mock.timers.tick(retry ? 20000 : 180000);
      await pending;
      assert.match(logLines(dom, "error").at(-1), retry ? /device did not answer/i : /installation timed out/i);
      assert.equal(serialPortLease(port), lease);
      assert.deepEqual([port.closes, port.resets], [closes, resets]);

      delayFinalRead = false;
      mac = "aa:bb:cc:dd:ee:02";
      if (retry) lateMac.resolve(mac);
      else lateMac.reject(new Error("MAC read interrupted"));
      await until(() => !serialPortLease(port));
      assert.deepEqual([port.closes, port.resets], [closes + 1, resets + 1]);
      assert.equal(dom.element("flash-button").disabled, true);
      assert.equal(dom.element("clean-flash-button").disabled, true);
      assert.equal(dom.element("retry-read-button").hidden, false);
      assert.equal(dom.element("retry-read-button").disabled, false);
      const opens = port.opens;
      await controller.install();
      await controller.install({ eraseFirst: true });
      assert.deepEqual([port.opens, port.erases || 0, port.writes], [opens, 0, 0]);

      await controller.retryRead();
      assert.equal(dom.element("flash-button").disabled, false);
      assert.equal(dom.element("clean-flash-button").disabled, false);
      await controller.install();
      assert.equal(port.writes, 1);
    });
  }
});

async function assertFlashNeedsProbe(controller, dom, port) {
  assert.equal(dom.element("flash-button").disabled, true);
  assert.equal(dom.element("clean-flash-button").disabled, true);
  assert.equal(dom.element("retry-read-button").hidden, false);
  assert.equal(dom.element("retry-read-button").disabled, false);
  const checks = port.flashIds;
  await controller.install();
  await controller.install({ eraseFirst: true });
  assert.deepEqual([port.flashIds, port.erases || 0, port.writes], [checks, 0, 0]);
}

test("a timed-out transport handoff after Retry read discards the previous board's permissions", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const port = lifecyclePort("UART"), cancelling = pendingNative(), release = pendingNative();
  port.flash = () => { throw new Error("unreadable table"); };
  const { controller, dom, fake } = await attachedLifecycle(t, [port], { followLog: true });
  await completeLogStart(t, port, () => controller.connect());
  assert.equal(dom.element("clean-flash-button").disabled, false);
  port.flash = INSTALLED_FLASH;
  const origConnect = fake.Loader.prototype.connect;
  let macReads = 0;
  fake.Loader.prototype.connect = async function () {
    await origConnect.call(this);
    this.chip.readMac = async () => {
      if (++macReads === 2) {
        // The second board was fully inspected. Its reader is still draining at handoff.
        port.stream = new ReadableStream({ cancel() { cancelling.resolve(); return release.promise; } });
        const reader = port.stream.getReader();
        this.options.transport.reader = { async cancel() {
          try { await reader.cancel(); } finally { reader.releaseLock(); port.stream = null; }
        } };
      }
      return "aa:bb:cc:dd:ee:02";
    };
    return { chipName: this.chip.chipName, flashId: undefined };
  };
  const retrying = controller.retryRead();
  await cancelling.promise;
  await drainNativeTasks();
  t.mock.timers.tick(2000);
  await retrying;
  assert.match(logLines(dom, "error").at(-1), /cleanup timed out/i);
  assert.equal(serialPortLease(port).phase, "cleanup");
  assert.equal(dom.element("clean-flash-button").disabled, true);
  release.resolve();
  await until(() => !serialPortLease(port));
  await assertFlashNeedsProbe(controller, dom, port);
  await completeLogStart(t, port, () => controller.retryRead());
  assert.equal(dom.element("flash-button").disabled, false);
  await completeLogStart(t, port, () => controller.install());
  assert.equal(port.writes, 1);
});

test("rejected hardware on the same adapter requires a successful probe", async (t) => {
  for (const [action, failure] of [
    ["Retry read", "4MB"], ["Flash", "4MB"], ["Clean flash", "chip"], ["Retry read", "driver"], ["Flash", "driver"],
    ["Flash", "no rejection reason"]
  ]) {
    await t.test(`${action} / ${failure}`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const port = lifecyclePort("UART");
      const retry = action === "Retry read";
      if (retry) port.flash = () => { throw new Error("unreadable table"); };
      const { controller, dom, fake } = await attachedLifecycle(t, [port], { followLog: true });
      await completeLogStart(t, port, () => controller.connect());
      const origConnect = fake.Loader.prototype.connect;
      let rejected = true;
      fake.Loader.prototype.connect = async function () {
        await origConnect.call(this);
        if (rejected && failure === "chip") this.chip.chipName = "ESP32-C3";
        // Keep the bound MAC on a flash attempt so it reaches the injected capacity/driver failure.
        this.chip.readMac = async () => rejected && !retry ? "aa:bb:cc:dd:ee:01" : "aa:bb:cc:dd:ee:02";
        return { chipName: this.chip.chipName, flashId: undefined };
      };
      fake.Loader.prototype.detectFlashSize = async () => {
        if (rejected && failure === "driver") throw new Error("flash ID read failed");
        if (rejected && failure === "no rejection reason") return Promise.reject();
        return rejected && failure === "4MB" ? "4MB" : "8MB";
      };
      if (retry) await controller.retryRead();
      else await controller.install({ eraseFirst: action === "Clean flash" });
      assert.match(logLines(dom, "error").at(-1), /8 MB|not supported|flash ID read failed|without an error message/);
      await assertFlashNeedsProbe(controller, dom, port);
      rejected = false;
      await completeLogStart(t, port, () => controller.retryRead());
      assert.equal(dom.element("clean-flash-button").disabled, false);
      assert.equal(dom.element("flash-button").disabled, retry, "an unreadable table still allows only Clean flash");
      await completeLogStart(t, port, () => controller.install({ eraseFirst: retry }));
      assert.equal(port.writes, 1);
    });
  }
});

test("a monitor reader that rejects cancellation without a reason cannot hand off to a flash", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const port = lifecyclePort("UART");
  port.readerSource = new ReadableStream({ cancel() { return Promise.reject(); } });
  const { controller, dom } = await attachedLifecycle(t, [port], { followLog: true });
  await completeLogStart(t, port, () => controller.connect());
  const flashIds = port.flashIds;
  const installing = controller.install();
  await until(() => logLines(dom, "error").length || port.writes);
  assert.deepEqual([port.flashIds, port.writes], [flashIds, 0]);
  await installing;
  assert.match(logLines(dom, "error").at(-1), /without an error message/);
  await assertFlashNeedsProbe(controller, dom, port);
  port.readerSource = null;
  port.stream = null;
  await completeLogStart(t, port, () => controller.retryRead());
  assert.equal(dom.element("flash-button").disabled, false);
});

test("a failed firmware download preserves permissions only after successful serial cleanup", async (t) => {
  for (const cleanup of ["clean release", "reset failed", "reset rejected without a reason", "late reset",
    "disconnect rejected after closing"]) {
    await t.test(cleanup, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const port = lifecyclePort("UART");
      const { controller, dom, fixture, fake } = await attachedLifecycle(t, [port], { followLog: true });
      await completeLogStart(t, port, () => controller.connect());
      const app = fixture.payloads.get(APP_NAME);
      fixture.payloads.set(APP_NAME, new Uint8Array(app.length));
      const after = fake.Loader.prototype.after;
      const disconnect = fake.Transport.prototype.disconnect;
      const entered = pendingNative(), release = pendingNative();
      if (cleanup === "reset failed") fake.Loader.prototype.after = async () => { throw new Error("reset interrupted"); };
      if (cleanup === "reset rejected without a reason") fake.Loader.prototype.after = () => Promise.reject();
      if (cleanup === "late reset") fake.Loader.prototype.after = async () => { entered.resolve(); await release.promise; };
      if (cleanup === "disconnect rejected after closing") fake.Transport.prototype.disconnect = async function () {
        await disconnect.call(this);
        throw new Error("USB disconnect failed");
      };
      const installing = controller.install();
      if (cleanup === "late reset") {
        await entered.promise;
        await drainNativeTasks();
        t.mock.timers.tick(2000);
      }
      await installing;
      assert.match(logLines(dom, "error").at(-1), /no longer matches/);
      assert.deepEqual([port.erases || 0, port.writes], [0, 0]);
      fixture.payloads.set(APP_NAME, app);
      if (cleanup !== "clean release") {
        assert.match(logLines(dom, "error").at(-1), /reset interrupted|without an error message|cleanup is still pending|USB disconnect failed/);
        if (cleanup === "late reset") {
          assert.equal(serialPortLease(port).phase, "cleanup");
          release.resolve();
          await until(() => !serialPortLease(port));
        }
        await assertFlashNeedsProbe(controller, dom, port);
        fake.Loader.prototype.after = after;
        fake.Transport.prototype.disconnect = disconnect;
        await completeLogStart(t, port, () => controller.retryRead());
      }
      assert.equal(dom.element("flash-button").disabled, false);
      assert.equal(dom.element("clean-flash-button").disabled, false);
      assert.equal(dom.element("retry-read-button").hidden, true);
      await completeLogStart(t, port, () => controller.install());
      assert.equal(port.writes, 1);
    });
  }
});

test("a failed download cannot retain flash permissions after the board changes during the capacity check", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const port = lifecyclePort("UART");
  const { controller, dom, fixture, fake } = await attachedLifecycle(t, [port], { followLog: true });
  await completeLogStart(t, port, () => controller.connect());
  const origConnect = fake.Loader.prototype.connect;
  let mac = "aa:bb:cc:dd:ee:01";
  fake.Loader.prototype.connect = async function () {
    await origConnect.call(this);
    this.chip.readMac = async () => mac;
    return { chipName: this.chip.chipName, flashId: undefined };
  };
  fake.Loader.prototype.detectFlashSize = async () => { mac = "aa:bb:cc:dd:ee:02"; return "8MB"; };
  fixture.payloads.delete(APP_NAME);
  await controller.install();
  assert.match(logLines(dom, "error").at(-1), /different ESP32/);
  await assertFlashNeedsProbe(controller, dom, port);
});

test("an erase or write failure requires a fresh probe before either flash action", async (t) => {
  for (const stage of ["erase", "write after erase", "keep-data write"]) {
    await t.test(stage, async (t) => {
      const port = lifecyclePort("A");
      const { controller, dom, fake } = await attachedLifecycle(t, [port]);
      await controller.connect();
      fake.Loader.prototype.eraseFlash = async () => {
        port.erases = (port.erases || 0) + 1;
        port.flash = () => new Uint8Array(256).fill(0xff);
        if (stage === "erase") throw new Error("erase interrupted");
      };
      port.writeError = new Error("write interrupted");
      await controller.install({ eraseFirst: stage !== "keep-data write" });
      assert.match(logLines(dom, "error").at(-1), /interrupted/);
      assert.equal(dom.element("flash-button").disabled, true);
      assert.equal(dom.element("clean-flash-button").disabled, true);
      assert.equal(dom.element("retry-read-button").disabled, false);
      const operations = [port.erases, port.writes];
      await controller.install();
      await controller.install({ eraseFirst: true });
      assert.deepEqual([port.erases, port.writes], operations);
      await controller.retryRead();
      assert.equal(dom.element("clean-flash-button").disabled, false);
      assert.equal(dom.element("flash-button").disabled, stage !== "keep-data write");
    });
  }
});

test("real EspSerialFlasher integration catches post-connect board swap and stubPath without SHA-256 fails closed", async (t) => {
  // Build a real SLIP-speaking fake serial port simulating a USB-UART adapter where Board A (8 MB)
  // is swapped for Board B (4 MB) immediately after EspSerialFlasher.connect() finishes syncing.
  const u32le = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  const makeResp = (op, value = 0, data = new Uint8Array([0, 0])) => {
    const out = new Uint8Array(8 + data.length);
    out[0] = 0x01;
    out[1] = op;
    out[2] = data.length & 0xff;
    out[3] = (data.length >>> 8) & 0xff;
    out.set(u32le(value), 4);
    out.set(data, 8);
    return out;
  };
  let macReads = 0;
  let boardSwapped = false;
  let isOpen = false;
  let rxController = null;
  let readableStream = null;
  let writableLocked = false;
  const decoder = new SlipDecoder();
  const makeReadable = () => new ReadableStream({
    start(ctrl) { rxController = ctrl; },
    cancel() { readableStream = null; }
  });
  const push = (frame) => queueMicrotask(() => {
    if (!isOpen) return;
    if (!readableStream) readableStream = makeReadable();
    rxController.enqueue(slipEncode(frame));
  });
  const uartPort = {
    getInfo() { return { usbVendorId: 0x10c4, usbProductId: 0xea60 }; },
    get readable() { return isOpen ? readableStream : null; },
    get writable() {
      return isOpen ? {
        get locked() { return writableLocked; },
        getWriter() {
          writableLocked = true;
          return {
            async write(bytes) {
              for (const frame of decoder.push(bytes, { allowNoise: false })) {
                if (frame.length < 8 || frame[0] !== 0x00) continue;
                const op = frame[1];
                const data = frame.subarray(8, 8 + (frame[2] | (frame[3] << 8)));
                if (op === ESP_SYNC) {
                  for (let i = 0; i < 8; i++) push(makeResp(ESP_SYNC, 0)); // stub already running
                } else if (op === ESP_GET_SECURITY_INFO) {
                  const sec = new Uint8Array(22);
                  sec.set(u32le(9), 12);
                  sec.set(u32le(1), 16);
                  push(makeResp(op, 0, sec));
                } else if (op === ESP_READ_REG) {
                  const addr = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);
                  if (addr === 0x60007044) {
                    macReads++;
                    // Swap from Board A (8 MB) to Board B (4 MB) right after connect()'s initial MAC read.
                    if (macReads === 2) boardSwapped = true;
                    push(makeResp(op, boardSwapped ? 0xccddee02 : 0xccddee01));
                  } else if (addr === 0x60007048) {
                    push(makeResp(op, 0x0000aabb));
                  } else if (addr === 0x60002058) {
                    push(makeResp(op, boardSwapped ? 0x001640ef : 0x001740ef)); // 4 MB after swap
                  } else {
                    push(makeResp(op, 0));
                  }
                } else if (op === ESP_WRITE_REG) {
                  push(makeResp(op, 0));
                }
              }
            },
            releaseLock() { writableLocked = false; },
            async abort() { writableLocked = false; }
          };
        }
      } : null;
    },
    async open() { isOpen = true; readableStream = makeReadable(); },
    async close() { isOpen = false; readableStream = null; },
    async setSignals() {}
  };

  class FastFlasher extends EspSerialFlasher {
    constructor(opts) { super({ ...opts, delay: async () => {} }); }
  }
  const fixture = firmwareFixture();
  const offer = await fixture.load();
  await assert.rejects(
    probeDevice({ port: uartPort, manifest: offer.manifest, TransportCtor: WebSerialTransport, FlasherCtor: FastFlasher }),
    { name: "UnsupportedFlashSizeError" },
    "probeDevice must read flashId fresh after binding MAC rather than trusting connect().flashId"
  );
  assert.equal(isOpen, false);

  // attachWebInstaller with stubPath but empty stubSha256 must fail closed on stub load.
  const dom = installerDom();
  const serial = {
    async requestPort() { return uartPort; },
    async getPorts() { return [uartPort]; }
  };
  const prevLocation = globalThis.location;
  const prevSecure = globalThis.isSecureContext;
  globalThis.location = { href: "https://0bu.github.io/daikin-altherma-esp32/index.html" };
  globalThis.isSecureContext = true;
  t.after(() => { globalThis.location = prevLocation; globalThis.isSecureContext = prevSecure; });
  let capturedLoader = null;
  class CapturingFlasher {
    constructor(opts) { capturedLoader = opts.loadStub; }
    async connect() { await capturedLoader("ESP32-S3"); }
  }
  const controller = attachWebInstaller({
    root: dom.root,
    serial,
    TransportCtor: WebSerialTransport,
    FlasherCtor: CapturingFlasher,
    stubPath: "./esp-flasher-stub-2.2.0-esp32s3.json",
    fetchImpl: fixture.fetch,
    cryptoImpl: webcrypto,
    followLog: false
  });
  await controller.ready;
  await controller.connect();
  assert.match(logLines(dom, "error").at(-1), /Invalid expected SHA-256/);
});

test("inspectInstalledFirmware rethrows TimeoutError aborts, selectBootPartition ignores seq 0, and parseMetadata catches bad UTF-8", async () => {
  const partitions = parsePartitionTable(PARTITION_TABLE);
  const zeroSeq = otadataEntry(0);
  assert.equal(selectBootPartition(partitions, [zeroSeq]).label, "ota_0");
  assert.equal(selectBootPartition(partitions, [otadataEntry(2), zeroSeq]).label, "ota_1");

  const controller = new AbortController();
  const timeoutErr = new Error("timed out");
  timeoutErr.name = "TimeoutError";
  const flash = flashImage({ 0x8000: PARTITION_TABLE, 0xf000: otadataEntry(1), 0x10000: otadataEntry(2) });
  const loader = {
    async readFlash(offset, length) {
      if (offset === 0x210000) {
        controller.abort(timeoutErr);
        throw timeoutErr;
      }
      return flash(offset, length);
    }
  };
  await assert.rejects(
    inspectInstalledFirmware(loader, PARTITION_TABLE, "8MB", () => {}, () => {}, controller.signal),
    { name: "TimeoutError" }
  );

  // Invalid UTF-8 in manifest metadata must be wrapped as FirmwareIntegrityError.
  await assert.rejects(
    loadFirmwareOffer({
      manifestUrl: "https://0bu.github.io/daikin-altherma-esp32/manifest.json",
      fetchImpl: async () => new Response(new Uint8Array([0xff, 0xfe]), { status: 200 }),
      cryptoImpl: webcrypto
    }),
    { name: "FirmwareIntegrityError" }
  );
});

test("delayed disconnectAndUnpair does not pollute a newly connected port and concurrent reconnectPaired coalesces", async (t) => {
  const a = lifecyclePort("A");
  const b = lifecyclePort("B");
  a.mainWait = pendingNative();
  a.mainEntered = pendingNative();
  const { controller, dom, serial } = await attachedLifecycle(t, [a, b], { followLog: false, forget: true });
  const probingA = controller.connect();
  await a.mainEntered.promise;
  const unpairingA = controller.disconnectAndUnpair();
  // Connect Port B while Port A is still waiting to release/unpair.
  serial.choice = b;
  await controller.connect();
  assert.equal(controller.getSelectedPort(), b);
  const logBefore = logLines(dom, "status").length;
  a.mainWait.resolve();
  await probingA;
  await unpairingA;
  assert.equal(controller.getSelectedPort(), b);
  assert.equal(a.forgets, 1, "old Port A was unpaired in the background once released");
  assert.equal(
    logLines(dom, "status").slice(logBefore).some((line) => /Port unpaired/.test(line)),
    false,
    "delayed Port A unpair must not append Port unpaired to Port B's active log"
  );

  // Concurrent reconnectPaired calls coalesce into a single attempt sequence.
  await controller.disconnect();
  const busy = lifecyclePort("BUSY");
  busy.openFailures = 1;
  serial.grants = [busy];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = controller.reconnectPaired();
  const second = controller.reconnectPaired();
  assert.equal(first, second, "concurrent reconnectPaired shares one in-flight promise");
  await drainNativeTasks();
  t.mock.timers.tick(2000);
  await first;
  assert.equal(busy.opens, 2);
});

test("resetToUserFirmware always releases EN in finally when cancelled after asserting RTS", async () => {
  const signals = [];
  let failRelease = false;
  const port = {
    async setSignals(sig) {
      signals.push(sig);
      if (failRelease && !sig.requestToSend) throw new Error("device unplugged");
    }
  };
  let calls = 0;
  await assert.rejects(
    resetToUserFirmware(port, async () => {}, () => {
      calls++;
      if (calls === 2) throw new Error("cancelled mid-reset");
    }),
    /cancelled mid-reset/
  );
  assert.deepEqual(signals, [
    { dataTerminalReady: false, requestToSend: true },
    { dataTerminalReady: false, requestToSend: false }
  ]);

  signals.length = 0;
  calls = 0;
  failRelease = true;
  await assert.rejects(
    resetToUserFirmware(port, async () => {}, () => {
      calls++;
      if (calls === 2) throw new Error("cancelled during unplug");
    }),
    /cancelled during unplug/
  );
  assert.equal(signals.length, 2);
});

test("installer page enforces strict CSP without unsafe-inline or CDN and ships Daikin-styled single-step Wi-Fi modal", () => {
  const html = fs.readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");
  const cspMatch = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(cspMatch, "docs/index.html must declare a Content-Security-Policy meta tag");
  const csp = cspMatch[1];
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https?:\/\//i,
    "CSP must forbid unsafe-inline, unsafe-eval, and external origins");
  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
  const scriptMatch = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  assert.ok(styleMatch && scriptMatch);
  const styleHash = createHash("sha256").update(styleMatch[1], "utf8").digest("base64");
  const scriptHash = createHash("sha256").update(scriptMatch[1], "utf8").digest("base64");
  assert.ok(csp.includes(`style-src 'sha256-${styleHash}'`),
    `CSP style-src hash must match <style> block (expected sha256-${styleHash})`);
  assert.ok(csp.includes(`script-src 'self' 'sha256-${scriptHash}'`),
    `CSP script-src hash must match <script type="module"> block (expected sha256-${scriptHash})`);
  assert.match(html, /id="wifi-setup-modal"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*hidden/);
  assert.match(html, /id="wifi-ssid-select"[\s\S]*id="wifi-password-field"[\s\S]*id="wifi-password-input"[\s\S]*id="wifi-feedback"[^>]*hidden[\s\S]*id="wifi-skip-button"[\s\S]*id="wifi-connect-button"/);
  assert.doesNotMatch(html, /Connect .*2\.4 GHz Wi-Fi over USB/i);
  assert.doesNotMatch(html, /Leave empty for an open network/i);
  assert.doesNotMatch(html, /Once connected, <code>daikin-altherma-esp32\.local<\/code> opens automatically\./i);
  assert.doesNotMatch(html, /wifi-status-pill|USB · Improv/i);
  assert.doesNotMatch(html, /Change Wi-Fi|wifi-toolbar-button/i,
    "no separate Change Wi-Fi toolbar button should exist");
});

function attachImprovResponder(port, {
  networks = [
    ["BoilerRoom-2.4", "-66", "YES"],
    ["Home-WiFi", "-48", "YES"],
    ["Guest-Open", "-72", "NO"]
  ],
  acceptPass = "correct-pass",
  redirectUrl = "http://daikin-altherma-esp32.local"
} = {}) {
  const txFrames = [];
  port.heldWriter = {
    locked: false,
    getWriter() {
      this.locked = true;
      return {
        write: async (bytes) => {
          txFrames.push(new Uint8Array(bytes));
          const rpc = decodeImprovRpcResult(bytes.subarray(9, 9 + bytes[8]));
          if (!rpc || !port.readController) return;
          const send = (frame) => queueMicrotask(() => port.readController?.enqueue(frame));
          if (rpc.command === IMPROV_RPC.GET_CURRENT_STATE) {
            send(encodeImprovPacket(IMPROV_PACKET_TYPE.CURRENT_STATE, [IMPROV_STATE.READY]));
          } else if (rpc.command === IMPROV_RPC.GET_DEVICE_INFO) {
            send(encodeImprovRpcResult(IMPROV_RPC.GET_DEVICE_INFO, [
              "daikin-altherma-esp32", "1.0.29", "ESP32-S3", "daikin-altherma-esp32"
            ]));
          } else if (rpc.command === IMPROV_RPC.GET_WIFI_NETWORKS) {
            for (const entry of networks) send(encodeImprovRpcResult(IMPROV_RPC.GET_WIFI_NETWORKS, entry));
            send(encodeImprovRpcResult(IMPROV_RPC.GET_WIFI_NETWORKS, []));
          } else if (rpc.command === IMPROV_RPC.SEND_WIFI_SETTINGS) {
            const [, pass] = rpc.strings;
            send(encodeImprovPacket(IMPROV_PACKET_TYPE.CURRENT_STATE, [IMPROV_STATE.PROVISIONING]));
            if (pass !== acceptPass) {
              send(encodeImprovPacket(IMPROV_PACKET_TYPE.ERROR_STATE, [IMPROV_ERROR.UNABLE_TO_CONNECT]));
              send(encodeImprovPacket(IMPROV_PACKET_TYPE.CURRENT_STATE, [IMPROV_STATE.READY]));
            } else {
              send(encodeImprovPacket(IMPROV_PACKET_TYPE.CURRENT_STATE, [IMPROV_STATE.PROVISIONED]));
              send(encodeImprovRpcResult(IMPROV_RPC.SEND_WIFI_SETTINGS, [redirectUrl]));
            }
          }
        },
        releaseLock: () => { this.locked = false; }
      };
    }
  };
  return { txFrames };
}

test("Improv Wi-Fi setup triggers ONLY after Clean flash, never on Connect, normal Flash, or Reset", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const port = lifecyclePort("IMPROV");
  const { txFrames } = attachImprovResponder(port);
  const openedUrls = [];
  const { controller, dom } = await attachedLifecycle(t, [port], {
    followLog: true,
    openUrlImpl: (url) => openedUrls.push(url),
    improvProbeDelayMs: 50,
    improvProbeTimeoutMs: 200
  });

  // 1. Connect must NOT probe Improv or open the Wi-Fi modal.
  await completeLogStart(t, port, controller.connect());
  t.mock.timers.tick(500);
  await drainNativeTasks();
  assert.equal(txFrames.length, 0, "Connect must not send Improv probes");
  assert.equal(dom.element("wifi-setup-modal").hidden, true);

  // 2. Reset must NOT probe Improv or open the Wi-Fi modal.
  await completeLogStart(t, port, () => controller.reset());
  t.mock.timers.tick(500);
  await drainNativeTasks();
  assert.equal(txFrames.length, 0, "Reset must not send Improv probes");
  assert.equal(dom.element("wifi-setup-modal").hidden, true);

  // 3. Normal NVS-preserving Flash must NOT probe Improv or open the Wi-Fi modal.
  await completeLogStart(t, port, () => controller.install({ eraseFirst: false }));
  t.mock.timers.tick(500);
  await drainNativeTasks();
  assert.equal(txFrames.length, 0, "Normal Flash must not send Improv probes");
  assert.equal(dom.element("wifi-setup-modal").hidden, true);

  // 4. Clean flash (eraseFirst: true) MUST probe Improv, open modal on READY, and auto-scan networks.
  await completeLogStart(t, port, () => controller.install({ eraseFirst: true }));
  t.mock.timers.tick(60);
  await drainNativeTasks();
  assert.ok(txFrames.length >= 2, "Clean flash probes Improv and scans networks");
  assert.equal(dom.element("wifi-setup-modal").hidden, false);
  assert.equal(dom.root.dataset.wifiModal, "true");
  assert.equal(dom.doc.body.classList.contains("modal-open"), true);
  assert.equal(dom.element("wifi-ssid-select").value, "Home-WiFi", "strongest network selected first");
  assert.equal(dom.element("wifi-password-field").hidden, false, "secured network shows password field");
  assert.equal(dom.element("wifi-feedback").hidden, true, "no default helper sentence shown");

  // Switching to an unsecured scanned network hides the password field and clears any typed password.
  dom.element("wifi-password-input").value = "temp-pass";
  dom.element("wifi-ssid-select").value = "Guest-Open";
  dom.element("wifi-ssid-select").listeners.get("change")();
  assert.equal(dom.element("wifi-password-field").hidden, true, "open network hides password field");
  assert.equal(dom.element("wifi-password-input").value, "", "switching to open network clears password");
  assert.equal(dom.element("wifi-password-input").disabled, true);
  dom.element("wifi-ssid-select").value = "Home-WiFi";
  dom.element("wifi-ssid-select").listeners.get("change")();
  assert.equal(dom.element("wifi-password-field").hidden, false, "secured network restores password field");
  assert.equal(dom.element("wifi-password-input").disabled, false);

  // 5. Wrong password reports inline error and keeps modal open for retry.
  dom.element("wifi-password-input").value = "wrong-pass";
  const failed = await controller.connectWifi();
  assert.equal(failed, null);
  assert.equal(dom.element("wifi-setup-modal").hidden, false);
  assert.equal(dom.element("wifi-feedback").hidden, false);
  assert.equal(dom.element("wifi-feedback").dataset.level, "error");
  assert.match(dom.element("wifi-feedback").textContent, /Unable to connect/);
  assert.equal(openedUrls.length, 0);

  // 6. Correct password provisions, clears inputs, closes modal, opens device URL, and logs reload hint.
  dom.element("wifi-password-input").value = "correct-pass";
  const succeeded = await controller.connectWifi();
  assert.equal(succeeded.redirectUrl, "http://daikin-altherma-esp32.local/");
  assert.equal(dom.element("wifi-setup-modal").hidden, true);
  assert.equal(dom.root.dataset.wifiModal, "false");
  assert.equal(dom.doc.body.classList.contains("modal-open"), false);
  assert.equal(dom.element("wifi-password-input").value, "");
  assert.equal(dom.element("wifi-ssid-input").value, "");
  assert.deepEqual(openedUrls, ["http://daikin-altherma-esp32.local/"]);
  assert.match(logLines(dom, "ok").at(-1), /Wi-Fi connected to "Home-WiFi".*http:\/\/daikin-altherma-esp32\.local\/.*reload/i);

  await controller.disconnect();
});

test("Improv Wi-Fi modal Skip closes cleanly and unsafe redirect URLs fall back to default Daikin URL", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const port = lifecyclePort("IMPROV-SKIP");
  attachImprovResponder(port, { redirectUrl: "http://user:pass@192.0.2.10/" });
  const openedUrls = [];
  const { controller, dom } = await attachedLifecycle(t, [port], {
    followLog: true,
    openUrlImpl: (url) => openedUrls.push(url),
    improvProbeDelayMs: 20,
    improvProbeTimeoutMs: 200
  });

  await completeLogStart(t, port, controller.connect());
  await completeLogStart(t, port, () => controller.install({ eraseFirst: true }));
  t.mock.timers.tick(30);
  await drainNativeTasks();
  assert.equal(dom.element("wifi-setup-modal").hidden, false);

  // Backdrop clicks and Escape must NOT close the modal; only Skip or successful Connect closes it.
  assert.equal(dom.element("wifi-modal-backdrop").listeners.has("click"), false);
  dom.doc.listeners.get("keydown")?.({ key: "Escape" });
  assert.equal(dom.element("wifi-setup-modal").hidden, false);

  // Skip closes modal and clears any typed password, falling back to the SoftAP portal.
  dom.element("wifi-password-input").value = "secret123";
  dom.element("wifi-skip-button").listeners.get("click")();
  assert.equal(dom.element("wifi-setup-modal").hidden, true);
  assert.equal(dom.element("wifi-password-input").value, "");
  assert.equal(openedUrls.length, 0);

  // Another Clean flash with an unsafe credentialed URL falls back to http://daikin-altherma-esp32.local/.
  await completeLogStart(t, port, () => controller.install({ eraseFirst: true }));
  t.mock.timers.tick(30);
  await drainNativeTasks();
  assert.equal(dom.element("wifi-setup-modal").hidden, false);
  dom.element("wifi-password-input").value = "correct-pass";
  const outcome = await controller.connectWifi();
  assert.equal(outcome.redirectUrl, "http://daikin-altherma-esp32.local/");
  assert.deepEqual(openedUrls, ["http://daikin-altherma-esp32.local/"]);

  await controller.disconnect();
});
