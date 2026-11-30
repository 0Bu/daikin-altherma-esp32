# Production HTTP stream runtime fixture

Run `node test/test_http_stream_runtime.mjs`; add `--sanitizer=undefined` for non-recovering UBSan.
Node and a C++20 compiler suffice. `HTTP_STREAM_RECORD` optionally saves commands, compiler/source
hashes, raw response hex and controls to a private JSON evidence file.

The complete, unextracted `http_common.cpp`, `http_status.cpp` and `state_dwell.cpp` units compile.
Actual status, values, history, scan and plain/redacted diagnostic handlers run through the common
trampoline. Service snapshots, time and SDK transport are controlled adapters. Other handlers are
compiled and discarded by linker sections. Neither serializers nor their production Dwell fold and
batch reader are substituted by a model.

Node decodes 42 baseline cases' complete response bytes with fatal UTF-8 validation and native
`JSON.parse`, runs them through the `WIRE -> UI` DOM bridge (`renderWireSnapshots`), and compares
independently specified fields (`status_schema_version` 2, `config_unreadable_status`,
`dhw_timeline_wire`, `heater_context_*`, `hydronic_status`, `heating_minimum_status`, all 288
signed/absent history samples, all held runs, separate X10A/Modbus types and protocol framing). Each
observed production C++ allocation position and every data/final send position is failed separately;
a following real request must still work.
SDK transport captures exclude their own allocations. A failed first send followed by a later OOM
also closes without a replacement response. The Dwell race matrix exercises the actual producer
before its cache commit, checking source generation, profile, fingerprint, revision and state code;
a subsequent fold during transfer cannot replace prepared values or ages.

The stop-context accessor returns the real typed report POD through a controlled adapter. Actual
status serialization distinguishes unconfirmed and unreadable null counts, supported covered-zero
counts, and populated overlapping observations with unsupported categories remaining null. Plain
and redacted populated responses keep the eight existing check rows and their original verdicts.
Their bounded chunks and allocation count are checked; both responses also enter the complete
allocation/chunk failure sweeps. Four compiling controls reject fabricated unknown counts,
missing covered-zero evidence, an omitted object and leaked unsupported counts. These are wire
and stream-boundary checks, not producer or journal restoration evidence.

Refrigerant service snapshots exercise all nine min/mean/max objects (five base metrics plus four
model-qualified temperature differences), their separate sample counts and profile-selected X10A
coordinates. Native JSON parsing checks populated and
redacted responses, sparse pressure counts, selected-but-unread inputs, absent sources, gap/source
resets and omission before profile/coverage admission. Populated metadata also enters the existing
allocation/send failure sweeps. Three compiling controls replace input counts with the overall
count, swap source coordinates, and confuse selection with reading availability. These typed
snapshot adapters do not establish poll eligibility, physical sensor pairing or on-target behavior.

Scan evidence includes an empty result, valid Unicode/escaping and 20 SSIDs containing 32 invalid
bytes each, with independent row/RSSI expectations. The maximum response spans five bounded chunks;
its production C++ allocation stays below 2 KiB and no allocation follows the first emission. Scan
allocation, every data/final-send failure, pre-send and midstream exceptions, snapshot stability and
OTA admission are exercised independently. The SDK Wi-Fi scan itself is a controlled fixed-array
adapter; target radio behavior and SDK-internal allocations require separate device evidence.

`legacy_handlers.json` freezes original functions from commit `e99da78f…` only for compiling
negative controls. Restoring old history/redaction bodies reproduces their post-send error-response
defects; restoring the old live Dwell serializer/getter reproduces its mixed-state metadata.
Additional compiling controls (52 mutations total) remove individual stream, snapshot, epoch,
DHW/heater/hydronic/heating-minimum, `config_unreadable`, `status_schema_version`, code and UTF-8
guards. Scan controls restore the old whole-body handler and remove its exception boundary.
UBSan has an explicit signed-overflow tripwire. Local tests do not establish sockets, FreeRTOS
scheduling, on-target allocation sizes/heap/stack, physical source truth or device acceptance.
