// Unit and protocol tests for the standalone Web Serial ROM/stub flasher.
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";

import {
  CHIP_DETECT_MAGIC_REG_ADDR,
  CHIP_DEFINITIONS,
  DEFAULT_SERIAL_BUFFER_SIZE,
  ESP_ERASE_FLASH,
  ESP_FLASH_DEFL_BEGIN,
  ESP_FLASH_DEFL_DATA,
  ESP_FLASH_DEFL_END,
  ESP_FLASH_WRITE_SIZE,
  ESP_GET_SECURITY_INFO,
  ESP_MEM_BEGIN,
  ESP_MEM_DATA,
  ESP_MEM_END,
  ESP_READ_FLASH,
  ESP_READ_REG,
  ESP_SPI_FLASH_MD5,
  ESP_SYNC,
  ESP_USB_OTG_RAM_BLOCK,
  ESP_WRITE_REG,
  EspSerialFlasher,
  MAX_SLIP_FRAME_BYTES,
  MAX_SLIP_QUEUED_BYTES,
  MAX_SLIP_QUEUED_FRAMES,
  MAX_STUB_BYTES,
  ROM_INVALID_RECV_MSG,
  SlipDecoder,
  USB_PID_JTAG_SERIAL,
  USB_VID_ESPRESSIF,
  WebSerialTransport,
  checksum,
  classicReset,
  computeBlockInflatedBudgets,
  createFetchStubLoader,
  deflateZlib,
  fetchStubJson,
  hardReset,
  md5Bytes,
  md5Hex,
  measureDeflatedBlockSizes,
  padTo,
  slipEncode,
  usbJtagSerialReset,
  validateStubPayload
} from "../docs/esp-serial-flasher.mjs";

const VENDORED_STUB_PATH = new URL("../docs/vendor/esp-flasher-stub-2.2.0-esp32s3.json", import.meta.url);

function u16le(value) {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function u32le(value) {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function readU32le(bytes, offset = 0) {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

function makeResponse(op, value = 0, data = new Uint8Array([0, 0])) {
  const frame = new Uint8Array(8 + data.length);
  frame[0] = 0x01;
  frame[1] = op;
  const len = u16le(data.length);
  frame[2] = len[0];
  frame[3] = len[1];
  frame.set(u32le(value), 4);
  frame.set(data, 8);
  return frame;
}

function makeSecurityInfo(chipId = 9, flags = 0) {
  const data = new Uint8Array(22);
  data.set(u32le(flags), 0);
  data.set(u32le(chipId), 12);
  data.set(u32le(1), 16);
  return data;
}

function makeStubPayload() {
  return {
    entry: 0x40379590,
    text_start: 0x40378000,
    data_start: 0x3fcb2dc4,
    text: Buffer.from(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])).toString("base64"),
    data: Buffer.from(new Uint8Array([9, 10, 11, 12])).toString("base64")
  };
}

function createFakeSerialPort({
  info = { usbVendorId: USB_VID_ESPRESSIF, usbProductId: USB_PID_JTAG_SERIAL },
  alreadyOpen = false,
  onCommand = null,
  onRawPacket = null
} = {}) {
  let rxController;
  const state = {
    isOpen: alreadyOpen,
    opens: [],
    closes: 0,
    signals: [],
    commands: [],
    rawPackets: [],
    decoder: new SlipDecoder(),
    writableLocked: false,
    readableStream: null,
    writableStream: null
  };

  const makeReadable = () => new ReadableStream({
    start(controller) { rxController = controller; },
    cancel() { state.readableStream = null; }
  });
  state.readableStream = makeReadable();
  state.writableStream = {
    get locked() { return state.writableLocked; },
    getWriter() {
      state.writableLocked = true;
      return {
        async write(bytes) {
          const frames = state.decoder.push(bytes, { allowNoise: false });
          for (const frame of frames) {
            if (onRawPacket && onRawPacket(frame, pushFrame, state)) continue;
            if (frame.length < 8 || frame[0] !== 0x00) {
              state.rawPackets.push(frame);
              continue;
            }
            const op = frame[1];
            const size = frame[2] | (frame[3] << 8);
            const chk = readU32le(frame, 4);
            const data = frame.subarray(8, 8 + size);
            state.commands.push({ op, size, chk, data: new Uint8Array(data) });
            if (onCommand) await onCommand({ op, size, chk, data }, pushFrame, state);
          }
        },
        releaseLock() { state.writableLocked = false; },
        async abort() { state.writableLocked = false; }
      };
    }
  };

  function pushRaw(bytes) {
    queueMicrotask(() => {
      if (!state.isOpen) return;
      if (!state.readableStream) state.readableStream = makeReadable();
      rxController.enqueue(bytes);
    });
  }
  function pushFrame(payload) {
    pushRaw(slipEncode(payload));
  }

  const port = {
    getInfo() { return info; },
    get readable() { return state.isOpen ? state.readableStream : null; },
    get writable() { return state.isOpen ? state.writableStream : null; },
    async open(options) {
      state.opens.push(options);
      state.isOpen = true;
      state.readableStream ||= makeReadable();
    },
    async close() {
      state.closes++;
      state.isOpen = false;
    },
    async setSignals(signals) {
      state.signals.push(signals);
    }
  };

  return { port, state, pushFrame, pushRaw };
}

function makeStandardResponder({
  stubAlreadyRunning = false,
  macLow = 0xccddee01,
  macHigh = 0x0000aabb,
  flashId = 0x001740ef,
  securityInfo = makeSecurityInfo(9, 0),
  greeting = "OHAI",
  flashMemory = new Map(),
  onExtra = null
} = {}) {
  const regs = new Map([
    [0x60007044, macLow],
    [0x60007048, macHigh],
    [CHIP_DETECT_MAGIC_REG_ADDR, 0x00000009],
    [0x3fcef14c, 0],
    [0x60002018, 0x11112222],
    [0x60002020, 0x33334444],
    [0x60002000, 0]
  ]);
  const writtenRegs = [];
  let flashStream = null;
  let deflState = null;

  const onCommand = async (cmd, pushFrame) => {
    if (onExtra && await onExtra(cmd, pushFrame, { regs, writtenRegs, flashMemory })) return;
    if (cmd.op === ESP_SYNC) {
      const value = stubAlreadyRunning ? 0 : 0x00001207;
      for (let i = 0; i < 8; i++) pushFrame(makeResponse(ESP_SYNC, value));
      return;
    }
    if (cmd.op === ESP_GET_SECURITY_INFO) {
      if (securityInfo instanceof Uint8Array) pushFrame(makeResponse(cmd.op, 0, securityInfo));
      else if (securityInfo === "invalid") pushFrame(makeResponse(cmd.op, 0, new Uint8Array([1, ROM_INVALID_RECV_MSG])));
      return;
    }
    if (cmd.op === ESP_READ_REG) {
      const addr = readU32le(cmd.data, 0);
      if (addr === 0x60002058) {
        pushFrame(makeResponse(cmd.op, flashId));
        return;
      }
      pushFrame(makeResponse(cmd.op, regs.get(addr) ?? 0));
      return;
    }
    if (cmd.op === ESP_WRITE_REG) {
      const addr = readU32le(cmd.data, 0);
      const value = readU32le(cmd.data, 4);
      writtenRegs.push([addr, value]);
      regs.set(addr, addr === 0x60002000 ? 0 : value);
      pushFrame(makeResponse(cmd.op, 0));
      return;
    }
    if (cmd.op === ESP_MEM_BEGIN || cmd.op === ESP_MEM_DATA) {
      pushFrame(makeResponse(cmd.op, 0));
      return;
    }
    if (cmd.op === ESP_MEM_END) {
      pushFrame(makeResponse(cmd.op, 0));
      if (greeting !== null) pushFrame(new TextEncoder().encode(greeting));
      return;
    }
    if (cmd.op === ESP_ERASE_FLASH) {
      flashMemory.clear();
      pushFrame(makeResponse(cmd.op, 0));
      return;
    }
    if (cmd.op === ESP_READ_FLASH) {
      const offset = readU32le(cmd.data, 0);
      const length = readU32le(cmd.data, 4);
      const blockSize = readU32le(cmd.data, 8);
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i++) bytes[i] = flashMemory.get(offset + i) ?? 0xff;
      pushFrame(makeResponse(cmd.op, 0));
      flashStream = { bytes, blockSize, sent: 0 };
      const firstEnd = Math.min(length, blockSize);
      flashStream.sent = firstEnd;
      pushFrame(bytes.subarray(0, firstEnd));
      return;
    }
    if (cmd.op === ESP_FLASH_DEFL_BEGIN) {
      deflState = {
        uncompressedSize: readU32le(cmd.data, 0),
        numBlocks: readU32le(cmd.data, 4),
        address: readU32le(cmd.data, 12),
        chunks: []
      };
      pushFrame(makeResponse(cmd.op, 0));
      return;
    }
    if (cmd.op === ESP_FLASH_DEFL_DATA) {
      const len = readU32le(cmd.data, 0);
      const chunk = cmd.data.subarray(16, 16 + len);
      assert.equal(cmd.chk, checksum(chunk));
      deflState.chunks.push(new Uint8Array(chunk));
      pushFrame(makeResponse(cmd.op, 0));
      return;
    }
    if (cmd.op === ESP_FLASH_DEFL_END) {
      const compressed = Buffer.concat(deflState.chunks.map((c) => Buffer.from(c)));
      const inflated = inflateSync(compressed);
      for (let i = 0; i < inflated.length; i++) flashMemory.set(deflState.address + i, inflated[i]);
      deflState = null;
      pushFrame(makeResponse(cmd.op, 0));
      return;
    }
    if (cmd.op === ESP_SPI_FLASH_MD5) {
      const address = readU32le(cmd.data, 0);
      const size = readU32le(cmd.data, 4);
      const region = new Uint8Array(size);
      for (let i = 0; i < size; i++) region[i] = flashMemory.get(address + i) ?? 0xff;
      const digest = md5Bytes(region);
      const resp = new Uint8Array(18);
      resp.set(digest, 0);
      pushFrame(makeResponse(cmd.op, 0, resp));
      return;
    }
    pushFrame(makeResponse(cmd.op, 0));
  };

  const onRawPacket = (frame, pushFrame) => {
    if (!flashStream || frame.length !== 4) return false;
    const acked = readU32le(frame, 0);
    assert.equal(acked, flashStream.sent);
    if (flashStream.sent >= flashStream.bytes.length) {
      pushFrame(md5Bytes(flashStream.bytes));
      flashStream = null;
      return true;
    }
    const nextEnd = Math.min(flashStream.bytes.length, flashStream.sent + flashStream.blockSize);
    const chunk = flashStream.bytes.subarray(flashStream.sent, nextEnd);
    flashStream.sent = nextEnd;
    pushFrame(chunk);
    return true;
  };

  return { onCommand, onRawPacket, regs, writtenRegs, flashMemory };
}

test("SLIP encode/decode handles escaping, empty delimiters, fragmentation, noise recovery, and panics", () => {
  const payload = new Uint8Array([0x01, 0xc0, 0x02, 0xdb, 0x03]);
  const encoded = slipEncode(payload);
  const decoder = new SlipDecoder();
  const out = [];
  for (let i = 0; i < encoded.length; i += 2) {
    out.push(...decoder.push(encoded.subarray(i, i + 2)));
  }
  assert.deepEqual(out, [payload]);
  const doubled = new Uint8Array([0xc0, 0xc0, 0x01, 0x02, 0xc0, 0xc0, 0x03, 0xc0]);
  assert.deepEqual(decoder.push(doubled), [new Uint8Array([0x01, 0x02]), new Uint8Array([0x03])]);
  // Invalid escape inside boot noise recovers when allowNoise is enabled.
  const noisy = new Uint8Array([0xc0, 0x01, 0xdb, 0x99, 0xc0, 0x05, 0xc0]);
  assert.deepEqual(decoder.push(noisy, { allowNoise: true }), [new Uint8Array([0x05])]);
  assert.throws(() => decoder.push(new TextEncoder().encode("Guru Meditation Error: Core 0 panic'ed (LoadProhibited)")),
    /Guru Meditation Error detected \(LoadProhibited\)/);
  assert.throws(() => new SlipDecoder().push(new Uint8Array([0xc0, 0xdb, 0x01, 0xc0])), /Invalid SLIP escape byte/);
});

test("MD5, padding, checksum, and CompressionStream deflate match standard vectors", async () => {
  const vectors = ["", "abc", "message digest", "The quick brown fox jumps over the lazy dog"];
  for (const text of vectors) {
    const bytes = new TextEncoder().encode(text);
    assert.equal(md5Hex(bytes), createHash("md5").update(bytes).digest("hex"));
  }
  assert.deepEqual(padTo(new Uint8Array([1, 2, 3]), 4, 0xff), new Uint8Array([1, 2, 3, 0xff]));
  assert.equal(checksum(new Uint8Array([0x01, 0x02])), 0xef ^ 0x01 ^ 0x02);
  const sample = new Uint8Array(4096).fill(0x5a);
  const compressed = await deflateZlib(sample);
  assert.deepEqual(new Uint8Array(inflateSync(Buffer.from(compressed))), sample);
});

test("reset sequences emit exact USB-Serial/JTAG, classic DTR/RTS, and hard-reset transitions", async () => {
  const log = [];
  const transport = {
    async setSignals(signals) { log.push(["sig", signals]); }
  };
  const delay = async (ms) => { log.push(["delay", ms]); };
  await usbJtagSerialReset(transport, { delay });
  assert.deepEqual(log, [
    ["sig", { dataTerminalReady: false, requestToSend: false }],
    ["delay", 100],
    ["sig", { dataTerminalReady: true, requestToSend: false }],
    ["delay", 100],
    ["sig", { dataTerminalReady: true, requestToSend: true }],
    ["sig", { dataTerminalReady: false, requestToSend: true }],
    ["delay", 100],
    ["sig", { dataTerminalReady: false, requestToSend: false }]
  ]);
  log.length = 0;
  await classicReset(transport, 550, { delay });
  assert.deepEqual(log, [
    ["sig", { dataTerminalReady: false, requestToSend: true }],
    ["delay", 100],
    ["sig", { dataTerminalReady: true, requestToSend: false }],
    ["delay", 550],
    ["sig", { dataTerminalReady: false, requestToSend: false }]
  ]);
  log.length = 0;
  await hardReset(transport, { delay, usingUsbOtg: true });
  assert.deepEqual(log, [
    ["sig", { dataTerminalReady: false, requestToSend: true }],
    ["delay", 200],
    ["sig", { dataTerminalReady: false, requestToSend: false }],
    ["delay", 200]
  ]);
});

test("connect detects ESP32-S3, uploads stub on ROM sync, reads MAC and flash size, and restores SPI registers", async () => {
  const responder = makeStandardResponder();
  const fake = createFakeSerialPort(responder);
  const transport = new WebSerialTransport(fake.port);
  const flasher = new EspSerialFlasher({
    transport,
    loadStub: async () => makeStubPayload(),
    delay: async () => {}
  });
  const info = await flasher.connect();
  assert.equal(info.chipName, "ESP32-S3");
  assert.equal(info.mac, "aa:bb:cc:dd:ee:01");
  assert.equal(info.isStub, true);
  assert.equal(await flasher.detectFlashSize({ flashId: info.flashId }), "8MB");
  assert.equal(responder.regs.get(0x60002018), 0x11112222);
  assert.equal(responder.regs.get(0x60002020), 0x33334444);
  assert.equal(fake.state.opens[0].bufferSize, DEFAULT_SERIAL_BUFFER_SIZE);
  assert.ok(fake.state.commands.some((cmd) => cmd.op === ESP_MEM_BEGIN));
  assert.ok(fake.state.commands.some((cmd) => cmd.op === ESP_MEM_DATA));
  assert.ok(fake.state.commands.some((cmd) => cmd.op === ESP_MEM_END));
  await transport.disconnect();
  assert.equal(fake.state.closes, 1);
});

test("connect detects already-running stub and skips stub upload; bad OHAI greeting fails", async () => {
  const running = makeStandardResponder({ stubAlreadyRunning: true, securityInfo: "invalid" });
  const fakeRunning = createFakeSerialPort(running);
  const flasherRunning = new EspSerialFlasher({
    transport: new WebSerialTransport(fakeRunning.port),
    loadStub: async () => { throw new Error("must not load stub"); },
    delay: async () => {}
  });
  const info = await flasherRunning.connect();
  assert.equal(info.chipName, "ESP32-S3");
  assert.equal(info.mac, "aa:bb:cc:dd:ee:01");
  assert.equal(info.isStub, true);
  assert.equal(await flasherRunning.detectFlashSize({ flashId: info.flashId }), "8MB");
  assert.equal(fakeRunning.state.commands.some((cmd) => cmd.op === ESP_MEM_BEGIN), false);
  await flasherRunning.transport.disconnect();

  const badGreeting = makeStandardResponder({ greeting: "NOPE" });
  const fakeBad = createFakeSerialPort(badGreeting);
  const flasherBad = new EspSerialFlasher({
    transport: new WebSerialTransport(fakeBad.port),
    loadStub: async () => makeStubPayload(),
    delay: async () => {}
  });
  await assert.rejects(flasherBad.connect(), /Unexpected response: NOPE/);
  await flasherBad.transport.disconnect();
});

test("chip detection supports 12-byte security info fallback with SDM, skips fallback on status error, and handles magic fallback", async () => {
  const shortSec = new Uint8Array(14);
  shortSec.set(u32le(1 << 2), 0); // SECURITY_FLAG_SECURE_DOWNLOAD
  const responder = makeStandardResponder({ securityInfo: shortSec });
  const fake = createFakeSerialPort(responder);
  const flasher = new EspSerialFlasher({
    transport: new WebSerialTransport(fake.port),
    loadStub: async () => makeStubPayload(),
    delay: async () => {}
  });
  const info = await flasher.connect();
  assert.equal(info.chipName, "ESP32-S3");
  assert.equal(info.secureDownloadMode, true, "12-byte fallback preserves secureDownloadMode");
  assert.equal(info.isStub, false, "stub upload is skipped in Secure Download Mode");
  await flasher.transport.disconnect();

  // Non-short CommandStatusError ([0x01, 0x07]) must NOT trigger a redundant 12-byte retry;
  // identifyChip falls straight through to CHIP_DETECT_MAGIC_REG_ADDR.
  let calls = 0;
  const fallback = makeStandardResponder({
    onExtra: async (cmd, pushFrame) => {
      if (cmd.op !== ESP_GET_SECURITY_INFO) return false;
      calls++;
      if (calls <= 2) pushFrame(makeResponse(cmd.op, 0, new Uint8Array([0x01, 0x07])));
      else pushFrame(makeResponse(cmd.op, 0, new Uint8Array([0x01, ROM_INVALID_RECV_MSG])));
      return true;
    }
  });
  const fakeFallback = createFakeSerialPort(fallback);
  const flasherFallback = new EspSerialFlasher({
    transport: new WebSerialTransport(fakeFallback.port),
    loadStub: async () => makeStubPayload(),
    delay: async () => {}
  });
  await flasherFallback.connect();
  assert.equal(calls, 1, "getSecurityInfo only retries 12-byte fallback on shortResponse");
  await assert.rejects(
    flasherFallback.checkCommand("test status", ESP_GET_SECURITY_INFO, new Uint8Array(0), { respLen: 8 }),
    (err) => err.name === "CommandStatusError" && err.status === 1 && err.code === 0x07
  );
  await assert.rejects(
    flasherFallback.checkCommand("test rom invalid", ESP_GET_SECURITY_INFO, new Uint8Array(0), { respLen: 8 }),
    { name: "RomInvalidCommandError" }
  );
  await flasherFallback.transport.disconnect();
});

test("readFlash defaults maxInFlight to 1 on USB-Serial/JTAG, checks MD5, validates bounds, and drains on error", async () => {
  const memory = new Map();
  for (let i = 0; i < 600; i++) memory.set(0x8000 + i, (i * 17) & 0xff);
  const responder = makeStandardResponder({ stubAlreadyRunning: true, flashMemory: memory });
  const fake = createFakeSerialPort(responder);
  const flasher = new EspSerialFlasher({
    transport: new WebSerialTransport(fake.port),
    delay: async () => {}
  });
  await flasher.connect();
  const data = await flasher.readFlash(0x8000, 600, { blockSize: 0x100 });
  const readCmd = fake.state.commands.find((cmd) => cmd.op === ESP_READ_FLASH);
  assert.equal(readU32le(readCmd.data, 12), 1, "USB-Serial/JTAG defaults to maxInFlight=1");
  assert.equal(data.length, 600);
  assert.equal(data[1], 17);
  assert.equal((await flasher.readFlash(0x8000, 0)).length, 0);
  await assert.rejects(flasher.readFlash(0xffffffff, 2), RangeError);
  await assert.rejects(flasher.readFlash(0x8000, 0x100, { blockSize: 0 }), TypeError);

  // Oversized chunk triggers FlashReadError and drains trailing bytes before the next command.
  const corruptResponder = makeStandardResponder({
    stubAlreadyRunning: true,
    onExtra: async (cmd, pushFrame) => {
      if (cmd.op !== ESP_READ_FLASH) return false;
      pushFrame(makeResponse(cmd.op, 0));
      pushFrame(new Uint8Array(0x101));
      pushFrame(new Uint8Array(16).fill(0xaa));
      return true;
    }
  });
  const fakeCorrupt = createFakeSerialPort({
    info: { usbVendorId: 0x10c4, usbProductId: 0xea60 },
    ...corruptResponder
  });
  const flasherCorrupt = new EspSerialFlasher({
    transport: new WebSerialTransport(fakeCorrupt.port),
    delay: async () => {}
  });
  await flasherCorrupt.connect();
  await assert.rejects(flasherCorrupt.readFlash(0x8000, 0x100, { blockSize: 0x100 }), /Received more flash data/);
  assert.equal(await flasherCorrupt.readMac(), "aa:bb:cc:dd:ee:01");
  await flasher.transport.disconnect();
  await flasherCorrupt.transport.disconnect();
});

test("eraseFlash and compressed writeFlash preserve headers, retry transient errors, skip RomInvalidCommand retries, and verify MD5", async () => {
  const image = new Uint8Array(ESP_FLASH_WRITE_SIZE + 513);
  image[0] = 0xe9;
  image[2] = 0x02;
  image[3] = 0x3f;
  for (let i = 4; i < image.length; i++) image[i] = (i * 31) & 0xff;
  let injected = false;
  const responder = makeStandardResponder({
    stubAlreadyRunning: true,
    onExtra: async (cmd, pushFrame) => {
      if (cmd.op === ESP_FLASH_DEFL_DATA && !injected) {
        injected = true;
        pushFrame(makeResponse(cmd.op, 0, new Uint8Array([0x01, 0x0a])));
        return true;
      }
      return false;
    }
  });
  const fake = createFakeSerialPort(responder);
  const flasher = new EspSerialFlasher({
    transport: new WebSerialTransport(fake.port),
    delay: async () => {}
  });
  await flasher.connect();
  const progress = [];
  await flasher.writeFlash({
    fileArray: [{ address: 0x20000, data: image }],
    eraseAll: true,
    compress: true,
    reportProgress: (idx, written, total) => progress.push([idx, written, total])
  });
  assert.equal(injected, true);
  assert.ok(fake.state.commands.some((cmd) => cmd.op === ESP_ERASE_FLASH));
  assert.ok(fake.state.commands.some((cmd) => cmd.op === ESP_FLASH_DEFL_BEGIN));
  assert.ok(fake.state.commands.some((cmd) => cmd.op === ESP_FLASH_DEFL_END));
  assert.ok(fake.state.commands.some((cmd) => cmd.op === ESP_SPI_FLASH_MD5));
  assert.equal(responder.flashMemory.get(0x20000), 0xe9);
  assert.equal(responder.flashMemory.get(0x20002), 0x02);
  assert.equal(responder.flashMemory.get(0x20003), 0x3f);
  assert.ok(progress.length >= 2);
  assert.equal(progress.at(-1)[1], progress.at(-1)[2]);

  // RomInvalidCommandError must not retry, even when the reply echoes the matching opcode.
  let attempts = 0;
  const noRetry = makeStandardResponder({
    stubAlreadyRunning: true,
    onExtra: async (cmd, pushFrame) => {
      if (cmd.op !== ESP_FLASH_DEFL_DATA) return false;
      attempts++;
      pushFrame(makeResponse(ESP_FLASH_DEFL_DATA, 0, new Uint8Array([0x01, ROM_INVALID_RECV_MSG])));
      return true;
    }
  });
  const fakeNoRetry = createFakeSerialPort(noRetry);
  const flasherNoRetry = new EspSerialFlasher({
    transport: new WebSerialTransport(fakeNoRetry.port),
    delay: async () => {}
  });
  await flasherNoRetry.connect();
  await assert.rejects(flasherNoRetry.flashDeflBlock(new Uint8Array([1, 2, 3]), 0), { name: "RomInvalidCommandError" });
  assert.equal(attempts, 1);
  // 32-bit address overflow and oversized command payloads are rejected before wire I/O.
  await assert.rejects(
    flasherNoRetry.writeFlash({ fileArray: [{ address: 0xffffffff, data: new Uint8Array([1]) }] }),
    RangeError
  );
  await assert.rejects(flasherNoRetry.command(ESP_READ_REG, new Uint8Array(0x10000)), RangeError);
  await flasher.transport.disconnect();
  await flasherNoRetry.transport.disconnect();
});

test("computeBlockInflatedBudgets and measureDeflatedBlockSizes cover sparse buffering lag", async () => {
  const sparse = new Uint8Array(0x40000).fill(0xff);
  const compressed = await deflateZlib(sparse);
  const measured = await measureDeflatedBlockSizes(compressed, ESP_USB_OTG_RAM_BLOCK, sparse.length);
  const budgets = computeBlockInflatedBudgets(measured, compressed.length, sparse.length, ESP_USB_OTG_RAM_BLOCK);
  assert.equal(measured.reduce((a, b) => a + b, 0), sparse.length);
  assert.ok(budgets.every((b) => b >= sparse.length / measured.length));
  const lagged = computeBlockInflatedBudgets([0, 0, 0, 0x30000, 0], 5 * 0x4000, 0x30000, 0x4000);
  assert.equal(lagged[0], 0x30000);
  await assert.rejects(
    measureDeflatedBlockSizes(new Uint8Array(0), ESP_FLASH_WRITE_SIZE, 16),
    { name: "CompressionError" }
  );
});

test("fetchStubJson and createFetchStubLoader load the pinned flat stub safely and fail closed", async () => {
  const raw = fs.readFileSync(VENDORED_STUB_PATH);
  const pinnedSha256 = createHash("sha256").update(raw).digest("hex");
  const url = "https://0bu.github.io/daikin-altherma-esp32/esp-flasher-stub-2.2.0-esp32s3.json";
  assert.equal(MAX_STUB_BYTES, 256 * 1024);
  const okFetch = async (target, init) => {
    assert.equal(target, url);
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    return new Response(raw, { status: 200, headers: { "content-length": String(raw.length) } });
  };
  const stub = await fetchStubJson(url, { fetchImpl: okFetch, expectedSha256: pinnedSha256, cryptoImpl: webcrypto });
  assert.equal(validateStubPayload(stub, "ESP32-S3"), stub);
  const loader = createFetchStubLoader(url, { fetchImpl: okFetch, expectedSha256: pinnedSha256, cryptoImpl: webcrypto });
  assert.equal((await loader("ESP32-S3")).entry, stub.entry);
  await assert.rejects(loader("ESP32-C3"), { name: "StubLoadError" });

  // Wrong SHA-256, invalid SHA-256 pin, missing Web Crypto, oversized (declared or streamed),
  // redirected, URL mismatch, HTTP error, relative URL, invalid maxBytes, and invalid JSON/base64.
  await assert.rejects(fetchStubJson(url, {
    fetchImpl: okFetch,
    expectedSha256: "0".repeat(64),
    cryptoImpl: webcrypto
  }), /SHA-256 mismatch/);
  await assert.rejects(fetchStubJson(url, {
    fetchImpl: okFetch,
    expectedSha256: "not-a-sha256",
    cryptoImpl: webcrypto
  }), /Invalid expected SHA-256/);
  await assert.rejects(fetchStubJson(url, {
    fetchImpl: okFetch,
    expectedSha256: pinnedSha256,
    cryptoImpl: {}
  }), /Stub integrity verification is unavailable/);
  await assert.rejects(fetchStubJson(url, { maxBytes: 0, fetchImpl: okFetch }), /Invalid stub maxBytes/);
  await assert.rejects(fetchStubJson(url, { maxBytes: 10 * 1024 * 1024, fetchImpl: okFetch }), /Invalid stub maxBytes/);
  let rejectedBodyCancelled = false;
  await assert.rejects(fetchStubJson(url, {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      redirected: false,
      url: "https://evil.example/stub.json",
      body: { cancel: async () => { rejectedBodyCancelled = true; } }
    })
  }), { name: "StubLoadError" });
  assert.equal(rejectedBodyCancelled, true);
  // Streaming overflow without content-length cancels the reader.
  let streamCancelled = false;
  await assert.rejects(fetchStubJson(url, {
    maxBytes: 16,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      redirected: false,
      url,
      headers: new Headers(),
      body: new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(32)); },
        cancel() { streamCancelled = true; }
      })
    })
  }), /exceeded its size limit/);
  assert.equal(streamCancelled, true);
  // Relative URL resolves against globalThis.location.href when available.
  const prevLocation = globalThis.location;
  globalThis.location = { href: "https://0bu.github.io/daikin-altherma-esp32/index.html" };
  try {
    const relStub = await fetchStubJson("./esp-flasher-stub-2.2.0-esp32s3.json", {
      fetchImpl: okFetch,
      expectedSha256: pinnedSha256,
      cryptoImpl: webcrypto
    });
    assert.equal(relStub.entry, stub.entry);
  } finally {
    globalThis.location = prevLocation;
  }
  // Whitespace-only base64 and createFetchStubLoader missing SHA-256 pins fail closed.
  assert.throws(
    () => validateStubPayload({ entry: 1, text_start: 1, data_start: 2, text: "   ", data: "AQID" }, "ESP32-S3"),
    /must not be empty/
  );
  const mapLoader = createFetchStubLoader(
    { "ESP32-S3": url, "ESP32-C3": url },
    { fetchImpl: okFetch, expectedSha256: { "ESP32-S3": pinnedSha256 }, cryptoImpl: webcrypto }
  );
  await assert.rejects(mapLoader("ESP32-C3"), /No expected SHA-256 pin/);
  await assert.rejects(mapLoader("toString"), /No flasher stub URL/);
  const stringPinLoader = createFetchStubLoader(
    { "ESP32-S3": url, "ESP32-C3": url },
    { fetchImpl: okFetch, expectedSha256: pinnedSha256, cryptoImpl: webcrypto }
  );
  await assert.rejects(stringPinLoader("ESP32-C3"), /No expected SHA-256 pin/);
  const emptyPinLoader = createFetchStubLoader(url, { fetchImpl: okFetch, expectedSha256: "", cryptoImpl: webcrypto });
  await assert.rejects(emptyPinLoader("ESP32-S3"), /Invalid expected SHA-256/);
  await assert.rejects(fetchStubJson(url, {
    maxBytes: 100,
    fetchImpl: async () => new Response(raw, { status: 200, headers: { "content-length": String(raw.length) } })
  }), { name: "StubLoadError" });
  await assert.rejects(fetchStubJson(url, {
    fetchImpl: async () => ({ ok: true, status: 200, redirected: true, url })
  }), { name: "StubLoadError" });
  await assert.rejects(fetchStubJson(url, {
    fetchImpl: async () => new Response("nope", { status: 404 })
  }), { name: "StubLoadError" });
  await assert.rejects(fetchStubJson(url, {
    fetchImpl: async () => new Response("{bad", { status: 200 })
  }), { name: "StubLoadError" });

  // Upload the real vendored stub JSON through EspSerialFlasher.
  const responder = makeStandardResponder();
  const fake = createFakeSerialPort(responder);
  const flasher = new EspSerialFlasher({
    transport: new WebSerialTransport(fake.port),
    loadStub: loader,
    delay: async () => {}
  });
  const info = await flasher.connect();
  assert.equal(info.isStub, true);
  assert.equal(CHIP_DEFINITIONS[0].stubLoader, undefined, "core chip table stays layout-agnostic");
  await flasher.transport.disconnect();
});

test("AbortSignal cancels connect, mid-flight readFlash/writeFlash, resets safely, and after(hard_reset) skips register I/O", async () => {
  const responder = makeStandardResponder({ stubAlreadyRunning: true });
  const fake = createFakeSerialPort(responder);
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  const flasher = new EspSerialFlasher({
    transport: new WebSerialTransport(fake.port),
    delay: async () => {}
  });
  await assert.rejects(flasher.connect({ signal: controller.signal }), /cancelled/);

  // Mid-flight readFlash abort (between chunk 1 and chunk 2) and length=0 pre-aborted.
  const midReadMem = new Map();
  for (let i = 0; i < 0x200; i++) midReadMem.set(0x8000 + i, i & 0xff);
  const midReadFake = createFakeSerialPort(makeStandardResponder({ stubAlreadyRunning: true, flashMemory: midReadMem }));
  const midReadFlasher = new EspSerialFlasher({ transport: new WebSerialTransport(midReadFake.port), delay: async () => {} });
  await midReadFlasher.connect();
  await assert.rejects(midReadFlasher.readFlash(0x8000, 0, { signal: controller.signal }), /cancelled/);
  const readAbort = new AbortController();
  await assert.rejects(
    midReadFlasher.readFlash(0x8000, 0x200, {
      blockSize: 0x100,
      signal: readAbort.signal,
      onProgress: () => readAbort.abort(new Error("mid-read abort"))
    }),
    /mid-read abort/
  );
  // Mid-flight writeFlash abort during compressed block upload.
  const writeAbort = new AbortController();
  await assert.rejects(
    midReadFlasher.writeFlash({
      fileArray: [{ address: 0x20000, data: new Uint8Array(ESP_FLASH_WRITE_SIZE * 2).fill(0x55) }],
      signal: writeAbort.signal,
      reportProgress: (_idx, written) => {
        if (written === 0) writeAbort.abort(new Error("mid-write abort"));
      }
    }),
    /mid-write abort/
  );
  await midReadFlasher.transport.disconnect();

  // hardReset, usbJtagSerialReset, and classicReset always release EN/RTS low in finally if aborted mid-pulse.
  for (const [label, fn] of [
    ["hardReset", (t, opts) => hardReset(t, opts)],
    ["usbJtagSerialReset", (t, opts) => usbJtagSerialReset(t, opts)],
    ["classicReset", (t, opts) => classicReset(t, 50, opts)]
  ]) {
    const resetSignals = [];
    const resetAbort = new AbortController();
    const resetTransport = { async setSignals(signals) { resetSignals.push(signals); } };
    let delayCalls = 0;
    await assert.rejects(
      fn(resetTransport, {
        signal: resetAbort.signal,
        delay: async () => {
          delayCalls++;
          if (label !== "usbJtagSerialReset" || delayCalls === 2) {
            resetAbort.abort(new Error(`${label} aborted`));
            throw resetAbort.signal.reason;
          }
        }
      }),
      new RegExp(`${label} aborted`)
    );
    assert.deepEqual(
      resetSignals.at(-1),
      { dataTerminalReady: false, requestToSend: false },
      `${label} must release signals in finally on mid-pulse abort`
    );
  }

  // SlipDecoder caps frame growth at MAX_SLIP_FRAME_BYTES and caps queued frames/bytes.
  assert.equal(MAX_SLIP_FRAME_BYTES, 256 * 1024);
  const runaway = new Uint8Array(MAX_SLIP_FRAME_BYTES + 2);
  runaway[0] = 0xc0;
  runaway.fill(0x41, 1);
  const strictDecoder = new SlipDecoder();
  assert.throws(() => strictDecoder.push(runaway, { allowNoise: false }), { name: "SlipFramingError" });
  const noisyDecoder = new SlipDecoder();
  const recovered = noisyDecoder.push(
    new Uint8Array([...runaway, 0xc0, 0x05, 0x06, 0xc0]),
    { allowNoise: true }
  );
  assert.deepEqual(recovered, [new Uint8Array([0x05, 0x06])]);
  const strictQueue = new SlipDecoder();
  for (let i = 0; i < MAX_SLIP_QUEUED_FRAMES; i++) strictQueue.push(slipEncode(new Uint8Array([i & 0xff])));
  assert.throws(() => strictQueue.push(slipEncode(new Uint8Array([0xaa]))), { name: "SlipFramingError" });
  const noisyQueue = new SlipDecoder();
  for (let i = 0; i < MAX_SLIP_QUEUED_FRAMES + 5; i++) {
    noisyQueue.push(slipEncode(new Uint8Array([i & 0xff])), { allowNoise: true });
  }
  assert.equal(noisyQueue.frames.length, MAX_SLIP_QUEUED_FRAMES);
  assert.equal(noisyQueue.shiftFrame()[0], 5);
  assert.ok(noisyQueue.queuedBytes <= MAX_SLIP_QUEUED_BYTES);

  // Oversized 256 KiB malformed stub greeting must raise StubLoadError, not RangeError.
  const hugeGreeting = makeStandardResponder({ greeting: null, onExtra: async (cmd, pushFrame) => {
    if (cmd.op !== ESP_MEM_END) return false;
    pushFrame(makeResponse(cmd.op, 0));
    pushFrame(new Uint8Array(MAX_SLIP_FRAME_BYTES).fill(0x42));
    return true;
  } });
  const fakeHuge = createFakeSerialPort(hugeGreeting);
  const flasherHuge = new EspSerialFlasher({
    transport: new WebSerialTransport(fakeHuge.port),
    loadStub: async () => makeStubPayload(),
    delay: async () => {}
  });
  await assert.rejects(flasherHuge.connect(), { name: "StubLoadError" });
  await flasherHuge.transport.disconnect();

  // after("hard_reset") must not issue readReg when usingUsbOtg was never queried.
  const bareTransport = new WebSerialTransport(fake.port);
  const bareFlasher = new EspSerialFlasher({ transport: bareTransport, delay: async () => {} });
  bareFlasher.chip = CHIP_DEFINITIONS[0];
  bareFlasher.usingUsbOtg = null;
  await bareFlasher.after("hard_reset");
  assert.equal(fake.state.commands.length, 0);
  assert.equal(fake.state.signals.length, 2);
});

test("WebSerialTransport adopts open ports, preserves dtr/rts on setSignals error, and releases/disconnects cleanly", async () => {
  const fake = createFakeSerialPort({ alreadyOpen: true });
  const transport = new WebSerialTransport(fake.port);
  await transport.connect(115200);
  assert.equal(fake.state.opens.length, 0);
  fake.port.setSignals = async () => { throw new Error("signal failed"); };
  await assert.rejects(transport.setSignals({ dataTerminalReady: true, requestToSend: true }), /signal failed/);
  assert.deepEqual([transport.dtr, transport.rts], [false, false]);
  await transport.release();
  assert.equal(fake.state.isOpen, true);
  assert.equal(fake.state.closes, 0);

  // Synchronous getReader() failure must not leak an unhandled rejection.
  const badPort = {
    getInfo() { return {}; },
    readable: { locked: false, getReader() { throw new Error("reader boom"); } },
    writable: { locked: false }
  };
  const badTransport = new WebSerialTransport(badPort);
  await badTransport.connect(115200);
  await assert.rejects(badTransport.readPacket({ timeoutMs: 200 }), /reader boom/);
  await badTransport.release();
});

test("WebSerialTransport.release handles hanging cancel, aborts stuck writes on disconnect, and recovers from reader rotation", async () => {
  // Hanging reader.cancel() times out cleanly with SerialCleanupError.
  const hangPort = {
    getInfo() { return {}; },
    writable: { locked: false },
    readable: {
      locked: false,
      getReader() {
        this.locked = true;
        return {
          read: () => new Promise(() => {}),
          cancel: () => new Promise(() => {}),
          releaseLock: () => { this.locked = false; }
        };
      }
    }
  };
  const hangTransport = new WebSerialTransport(hangPort);
  await hangTransport.connect(115200);
  await assert.rejects(hangTransport.release({ timeoutMs: 40 }), { name: "SerialCleanupError" });

  // disconnect() aborts a stuck mid-write so port.close() runs and succeeds.
  let closed = false;
  let aborted = false;
  let releaseWrite;
  const stuckWritePort = {
    getInfo() { return {}; },
    get readable() { return null; },
    get writable() {
      return closed ? null : {
        locked: false,
        getWriter() {
          this.locked = true;
          return {
            write: () => new Promise((_, reject) => {
              releaseWrite = (err) => { reject(err); };
            }),
            abort: async (reason) => { aborted = true; releaseWrite?.(reason); },
            releaseLock: () => { this.locked = false; }
          };
        }
      };
    },
    async close() { closed = true; }
  };
  const stuckTransport = new WebSerialTransport(stuckWritePort);
  const abortController = new AbortController();
  const writing = stuckTransport.writeRaw(new Uint8Array([1, 2, 3]), { signal: abortController.signal });
  abortController.abort(new Error("stop write"));
  await assert.rejects(writing, /stop write/);
  await stuckTransport.disconnect({ timeoutMs: 200 });
  assert.equal(aborted, true);
  assert.equal(closed, true);

  // release() runs abortWrites even when readLoopPromise rejects, and bounds hanging port.close().
  let writeAbortedAfterReadFail = false;
  let readLoopReject;
  const failedReadPort = {
    getInfo() { return {}; },
    readable: { locked: false },
    writable: { locked: false }
  };
  const failedReadTransport = new WebSerialTransport(failedReadPort);
  failedReadTransport.readLoopPromise = new Promise((_, reject) => { readLoopReject = reject; });
  failedReadTransport.activeWriters.add({ abort: async () => { writeAbortedAfterReadFail = true; } });
  readLoopReject(new Error("loop exploded"));
  await assert.rejects(failedReadTransport.release({ timeoutMs: 200, abortWrites: true }), /loop exploded/);
  assert.equal(writeAbortedAfterReadFail, true);

  // Recoverable FramingError rotates reader and receives the next frame; persistent FramingError caps and sets readDone.
  let readerIndex = 0;
  const rotatingPort = {
    getInfo() { return {}; },
    writable: { locked: false },
    readable: {
      locked: false,
      getReader() {
        this.locked = true;
        const idx = readerIndex++;
        return {
          async read() {
            if (idx === 0) {
              const err = new Error("framing glitch");
              err.name = "FramingError";
              throw err;
            }
            if (idx === 1) return { value: slipEncode(new Uint8Array([0xde, 0xad])), done: false };
            return new Promise(() => {});
          },
          async cancel() { this.locked = false; },
          releaseLock: () => { this.locked = false; }
        };
      }
    }
  };
  const rotatingTransport = new WebSerialTransport(rotatingPort);
  await rotatingTransport.connect(115200);
  const pkt = await rotatingTransport.readPacket({ timeoutMs: 300 });
  assert.deepEqual(pkt, new Uint8Array([0xde, 0xad]));
  await rotatingTransport.release({ timeoutMs: 200 });

  let persistentCalls = 0;
  const persistentErrPort = {
    getInfo() { return {}; },
    writable: { locked: false },
    readable: {
      locked: false,
      getReader() {
        this.locked = true;
        return {
          async read() {
            persistentCalls++;
            const err = new Error("stuck framing error");
            err.name = "FramingError";
            throw err;
          },
          async cancel() {},
          releaseLock: () => { this.locked = false; }
        };
      }
    }
  };
  const persistentTransport = new WebSerialTransport(persistentErrPort);
  await persistentTransport.connect(115200);
  await assert.rejects(persistentTransport.readPacket({ timeoutMs: 500 }), /stuck framing error/);
  assert.equal(persistentTransport.readDone, true);
  assert.equal(persistentCalls, 10, "recoverable errors stop at cap instead of spinning forever");
  await persistentTransport.release({ timeoutMs: 200 });

  // disconnect() bounds a hanging port.close() by timeoutMs, and real reader.cancel() rejection is not swallowed.
  const hangingClosePort = {
    getInfo() { return {}; },
    readable: { locked: false, getReader() { return { read: () => new Promise(() => {}), cancel: async () => {}, releaseLock() {} }; } },
    writable: { locked: false },
    close: () => new Promise(() => {})
  };
  const hangingCloseTransport = new WebSerialTransport(hangingClosePort);
  await assert.rejects(hangingCloseTransport.disconnect({ timeoutMs: 40 }), { name: "SerialCleanupError" });

  let resolveCancelRead;
  const cancelFailPort = {
    getInfo() { return {}; },
    writable: { locked: false },
    readable: {
      locked: false,
      getReader() {
        this.locked = true;
        return {
          read: () => new Promise((resolve) => { resolveCancelRead = resolve; }),
          cancel: async () => {
            resolveCancelRead?.({ value: undefined, done: true });
            await Promise.resolve();
            const err = new Error("USB cancel failed");
            err.name = "NetworkError";
            throw err;
          },
          releaseLock: () => { this.locked = false; }
        };
      }
    }
  };
  const cancelFailTransport = new WebSerialTransport(cancelFailPort);
  await cancelFailTransport.connect(115200);
  await assert.rejects(cancelFailTransport.release({ timeoutMs: 200 }), /USB cancel failed/);
});

test("readFlash enforces overall deadline timeout, rejects digest mismatch, short chunks, and invalid options", async () => {
  const slowResponder = makeStandardResponder({
    stubAlreadyRunning: true,
    onExtra: async (cmd, pushFrame) => {
      if (cmd.op !== ESP_READ_FLASH) return false;
      pushFrame(makeResponse(cmd.op, 0));
      return true;
    }
  });
  const fakeSlow = createFakeSerialPort(slowResponder);
  const slowFlasher = new EspSerialFlasher({
    transport: new WebSerialTransport(fakeSlow.port),
    delay: async () => {}
  });
  await slowFlasher.connect();
  await assert.rejects(slowFlasher.readFlash(0x8000, 0x100, { blockSize: 0x100, timeoutMs: 40 }),
    { name: "SerialTimeoutError" });
  await assert.rejects(slowFlasher.readFlash(0x8000, 0x100, { blockSize: MAX_SLIP_FRAME_BYTES + 1 }), RangeError);
  await assert.rejects(slowFlasher.readFlash(0x8000, 0x100, { timeoutMs: Number.NaN }), TypeError);
  await slowFlasher.transport.disconnect();

  const shortResponder = makeStandardResponder({
    stubAlreadyRunning: true,
    onExtra: async (cmd, pushFrame) => {
      if (cmd.op !== ESP_READ_FLASH) return false;
      pushFrame(makeResponse(cmd.op, 0));
      pushFrame(new Uint8Array(0x80));
      return true;
    }
  });
  const fakeShort = createFakeSerialPort(shortResponder);
  const shortFlasher = new EspSerialFlasher({
    transport: new WebSerialTransport(fakeShort.port),
    delay: async () => {}
  });
  await shortFlasher.connect();
  await assert.rejects(shortFlasher.readFlash(0x8000, 0x200, { blockSize: 0x100 }),
    /Corrupt flash read/);
  await shortFlasher.transport.disconnect();

  // Bad readFlash MD5 digest raises FlashVerificationError.
  const badDigestResponder = makeStandardResponder({
    stubAlreadyRunning: true,
    onExtra: async (cmd, pushFrame) => {
      if (cmd.op !== ESP_READ_FLASH) return false;
      pushFrame(makeResponse(cmd.op, 0));
      pushFrame(new Uint8Array(0x100).fill(0x5a));
      return true;
    }
  });
  const fakeBadDigest = createFakeSerialPort({
    onCommand: badDigestResponder.onCommand,
    onRawPacket: (frame, pushFrame) => {
      if (frame.length !== 4) return false;
      pushFrame(new Uint8Array(16).fill(0x99));
      return true;
    }
  });
  const badDigestFlasher = new EspSerialFlasher({
    transport: new WebSerialTransport(fakeBadDigest.port),
    delay: async () => {}
  });
  await badDigestFlasher.connect();
  await assert.rejects(badDigestFlasher.readFlash(0x8000, 0x100, { blockSize: 0x100 }),
    { name: "FlashVerificationError" });
  await badDigestFlasher.transport.disconnect();
});

test("connect defers Connecting log until port opens and supports skipFlashId", async () => {
  const logs = [];
  const busyPort = {
    getInfo() { return {}; },
    readable: null,
    writable: null,
    async open() {
      const err = new Error("port busy");
      err.name = "InvalidStateError";
      throw err;
    }
  };
  const busyFlasher = new EspSerialFlasher({
    transport: new WebSerialTransport(busyPort),
    onLog: (line) => logs.push(line),
    delay: async () => {}
  });
  await assert.rejects(busyFlasher.connect(), /port busy/);
  assert.deepEqual(logs, [], "failed port.open must not emit Connecting... log");

  const responder = makeStandardResponder({ stubAlreadyRunning: true });
  const fake = createFakeSerialPort(responder);
  const flasher = new EspSerialFlasher({
    transport: new WebSerialTransport(fake.port),
    delay: async () => {}
  });
  const connected = await flasher.connect({ skipFlashId: true });
  assert.equal(connected.flashId, undefined);
  assert.equal(responder.writtenRegs.length, 0, "skipFlashId avoids touching SPI registers before MAC binding");
  await flasher.transport.disconnect();
});

test("writeFlash rejects MD5 mismatch after upload", async () => {
  const responder = makeStandardResponder({
    stubAlreadyRunning: true,
    onExtra: async (cmd, pushFrame) => {
      if (cmd.op !== ESP_SPI_FLASH_MD5) return false;
      const bad = new Uint8Array(18);
      bad.fill(0x11, 0, 16);
      pushFrame(makeResponse(cmd.op, 0, bad));
      return true;
    }
  });
  const fake = createFakeSerialPort(responder);
  const flasher = new EspSerialFlasher({
    transport: new WebSerialTransport(fake.port),
    delay: async () => {}
  });
  await flasher.connect();
  await assert.rejects(
    flasher.writeFlash({ fileArray: [{ address: 0x20000, data: new Uint8Array(64).fill(0xaa) }], compress: true }),
    { name: "FlashVerificationError" }
  );
  await flasher.transport.disconnect();
});

test("runStub wraps invalid base64 segment data as StubLoadError", async () => {
  const flasher = new EspSerialFlasher({
    transport: { getVid: () => undefined, getPid: () => undefined, trace() {} },
    loadStub: async () => ({ entry: 1, text_start: 0x40000000, data_start: 0x3fc00000, text: "!!!", data: "AAAA" }),
    delay: async () => {}
  });
  flasher.chip = { chipName: "ESP32-S3", usbOtgSupported: true, imageChipId: 9 };
  flasher.usingUsbOtg = false;
  await assert.rejects(flasher.runStub(), { name: "StubLoadError" });
});
