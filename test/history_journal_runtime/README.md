# Shared journal runtime fixture

This fixture compiles the complete production `main/history.cpp` translation unit and separately
compiles the real `main/stop_observation_store.cpp`. The local ports provide only SDK mutexes,
clocks, partition transport and external service boundaries. There is no hydronic production
dependency and no extracted or rewritten production body in the baseline build.

Run from the repository root:

```sh
python3 test/history_journal_runtime/run.py --sanitizer undefined --out /private/tmp/stop-journal-run
```

An explicit output directory must be new; otherwise a private temporary directory is created.
It retains compiler commands/version, each translation unit's
MMD dependencies, dependency hashes, production snapshots, binaries, per-case stdout/stderr and
a JSON receipt. Each actual compile's dependency paths must match the preflight set for its
translation unit. A compiling control replaces only the History source path with its generated
mutation. The runner checks the input hashes across compilation, linking and the final receipt.
Each case is a fresh executable process. `--expect-red` requires the original
claim-release oracle to fail. `--expect-red --expect-red-case late-correction` instead runs the
paired seed/restore witness and requires the named acknowledged-correction oracle to fail in the
fresh process. A compiler, setup or sanitizer failure never counts as an expected RED. Historical
RED receipts retain the source and fixture hashes from the respective pre-fix execution.

The baseline process cases cover:

- Regular public Start/bind/record/seal calls creating one Stop population. Consent changes create
  reset barriers; the fixture never seeds private Store observations, claims or latches.
- Data and barrier append failures during slot-preparation reads/erases, body program and commit
  program, followed by the actual shared journal service retry and exactly one committed record.
- A failed verification read after accepted commit, kept explicitly unverified until retry. This
  test observes transport bytes separately and does not treat the original error as proof of no
  physical commit. Every valid append attempt reserves a unique sequence before any flash I/O,
  including preparation/program/verification failures; gaps do not acknowledge data. Verified
  readback alone decides the claim receipt. Retries use a new sequence and count the population once.
- A non-sector-first unverified commit after a real Core append, followed by an ordinary late Stop
  correction and real service retry in the next sector. Both physical revisions survive. A fresh
  executable process loads only the synthetic NOR bytes, runs the actual History scan and Store
  reconstruction, and must retain the same acknowledged corrected population.
- Accepted commit followed by a transport error, with valid readback deciding success and retiring
  the exact claim. No subsequent duplicate append is permitted.
- Core cursor/ahead state established by its real builder, append and future-cursor helper. A Stop
  success must preserve the independent Core cursor and ahead episode.
- The real Stop flash reader rejecting an ERASED request and corrupted committed payload, while
  accepting the exact committed, CRC-checked population. Append ownership is never read admission.
- NOR programming that rejects zero-to-one changes and requires exact aligned erase ranges.
- Core preparation/readback failure and accepted commit-error cases exercising the shared sequence
  contract and exactly one Core acknowledgment. Zero, out-of-order and already consumed requests
  must be rejected before all flash I/O. Exhaustion arithmetic is covered by the separate pure
  logic tests; this fixture does not modify private counters to manufacture an exhausted runtime.
- Forget immediately suppresses both owners and invalidates the History reader lease. Calls before
  startup, from partition lookup or a scan read, with unresolved/incompatible geometry, or after
  either mutex allocation failure must refuse without changing synthetic NOR. Both startup
  interleavings then retry in the same boot. A finished scan, including one that returned a read
  failure, permits exactly one full erase of the compatible journal. Three sentinels and the
  complete simulated partition distinguish successful erasure from a successful return alone.
- The startup Checkup query uses the real Core record from the paired synthetic NOR seed. A
  healthy scan reports pending, a contended flash mutex makes the query return immediately, and
  real restore clears pending. A Forget interleaved before the query acquires the mutex suppresses
  pending even when all erase attempts fail and both scan flags still describe pending recovery.
- Fresh-process paired/journal runs cover Cycling checkpoints (`seed`/`restore_cycling` across 8
  phases), detailed Cycling runs (`seed`/`restore_cycling_runs` across 7 phases), combined
  diagnostic journals (`seed`/`restore_combined_diagnostic_journal` across 4 phases), Modbus checkup
  (`seed`/`restore`/`verify_modbus_barrier_journal`), fault trace (`seed`/`restore`/`verify_fault_barrier_journal`
  plus `seed`/`restore_fault_future_fallback`), Modbus heating flow (`seed`/`restore`/`verify_modbus_heating_barrier_journal`),
  defrost start (`seed`/`restore`/`verify_defrost_start_barrier_journal`), and tank-cooling DHW recovery
  (`6` `dhw_cases` covering incompatible/barrier/damaged-barrier recovery plus `dhw-future-fallback`
  and `dhw-v1` upgrade/barrier migration): torn and corrupt page groups leave prior checkpoints available,
  while committed reset barriers or newer checkpoints for a different source hide older data. A full
  run executes 107 case invocations.

The append, Forget, pending-query, Cycling, DHW, and raster-anchor mutations remove failure callbacks,
restore erroneous read-header or damaged-barrier classifiers, clear the Core ahead episode after Stop
success, trust write errors over valid readback, steal shutdown budget, skip reset/DHW shutdown rules,
restore null-partition Forget success or unlocked pending reads, and drop Forget readiness/mutex/erase
checks. Another (`reuse_sequence_until_verified_success`) restores success-only sequence consumption so
data/barrier/Core reservation oracles fail and the paired late-correction process loses its
acknowledged update. Twenty-three independently compiled mutants must fail 34 named semantic oracle
checks, and 27 unknown-case probes must fail explicitly. Compilation errors never count as negative proof.

This is deterministic host evidence for the History/Stop append and Forget contracts. The lookup
and scan ports exercise specific interleavings in one thread. The Core producer and hardware flash
driver are external ports. Thread scheduling, Checkup evaluation, hardware programming, physical
reboot restoration, all wrap/power-loss outcomes, target resource fit, HTTP/UI behavior and feature
acceptance require separate evidence.
