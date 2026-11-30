# Production poll runtime fixture

`run.py` compiles the complete selected `main/hp_poll.cpp`, `main/hp_convert.cpp`, generated profile
tables and production logic headers, executing 51 cases and 66 compiling mutations. Cases run as
separate processes, so static caches, detection tallies, saturation carry, tickets and the boot
capture budget do not leak between cases.

- `outdoor_hx_scale` runs signed Q8.8 samples through the complete poll/formatter/cache path,
  the known detector representative and an excluded profile, plus invalid/absent-unit controls.
  Its mutation removes the profile context and must reproduce the old scale failure.
- `oom_raii` keeps the original seven task iterations, real reserve/copy allocation failures,
  cache aging, quiescence, recovery and mutex-unwind checks and their semantic controls.
- `heater_auto_gap` verifies an auto-detection sweep cannot promote to a completed heater sweep.
- `mqtt_scalar_source` verifies allocation-free scalar MQTT sampling and empty-sweep/exact-expiry
  grace rules.
- Detection cases feed the real `poll_detect()` with independent adapter sweeps: adjacent agreeing
  incomplete results, silence, no-match, changed representatives and an in-flight generation change.
  A real allocator failpoint after an allocation-free result return targets the production profile
  copy. Another armed at link-commit return requires allocation-free by-value model arguments with
  their exact profile and synthetic long EEPROM contents. Adapter bookkeeping runs after disarming.
  The config adapters record owned link/model calls; they do not implement NVS or config persistence.
- Saturation cases populate the shipped monobloc profile with RPS 42, zero liquid temperature and
  pressure bytes that its actual R32/405 decoder resolves to approximately 49 C. They distinguish a
  recent witness from quiescence, reserve OOM, UART-init failure, a long gap, an absent witness page
  and a newly cold witness. Synthetic bytes are software input, not physical measurements.
- Probe cases execute both `hp_probe_run()` and `poll_probe_service()`. Binary-semaphore callbacks
  advance a synthetic monotonic clock. One joined host thread pauses the real old service at the
  UART adapter: A times out, B arms its slot, then A completes before B. The same schedule runs
  across the 24-bit ticket wrap. Separate cases cover no task, busy, a drained old wake and repeated
  foreign wakes against the absolute deadline.
- Raw-capture cases require actual successful 0x10/0x20 payloads, test recovery after both are absent,
  one available page, the 32-byte line bound and at most eight successful rounds per boot.
- Refrigerant cases run the real service sampler on shipped profiles: with both structural high-side
  rows fresh it reads the hydronic one, a lost 0x62 page leaves the side missing while 0x20/12 is
  fresh, a heat-sink temperature at 0x20/12 is never read as the high-side pressure, and a fresh
  unpaired 0x20/14 pressure is read as neither side.
- Held cases run the compressor witness through the real sweep: running, stopped, a lost or unreadable
  speed after a stop (outdoor readings dropped from the cache, the MQTT state and the rings' input), a
  lost speed after a run, a stop read too long ago or under an older target generation, a witness that
  never answered and a profile without one (readings kept and marked unknown), plus the heartbeat's
  verdict ending with the link and with the source age.
- Consent cases toggle the modeled external checkup service at the real config, UART-init and late
  history callbacks. The actual `poll_once()` must capture its token before config/UART work and
  forward that same token to the populated and UART-failure observations; a following sweep must
  submit the new token. Two mutations delay capture past config or capture again at submission.
  The checkup adapter only records tokens and calls. Production admission is tested separately by
  `test/checkup_runtime`; these are separate component proofs, not a combined physical timing test.

Every semantic mutation must compile and fail its named oracle. Compile commands, complete input
hashes, case results and mutation output are retained in the printed temporary `evidence.json`.
`--sanitizer undefined` applies UBSan to the same fixture; `--case` selects focused cases.

For comparison with a frozen older tree, use `--root /path/to/archive --no-mutations`. The explicit
`--expect-failures` mode accepts only the listed historical regression oracles and cannot run
mutations; ordinary gate runs require every case to pass.

SDK mutexes, scheduling, UART transport, stores, flags and sampling remain adapters. This fixture
does not prove ESP32 heap/stack margins, RTOS race timing, physical protocol replies, durable history
or NVS persistence. Device acceptance remains a separate delivery step.
