# Independent heater journal integration harness

Run `python3 test/heater_journal_runtime/run.py`, then repeat with `--sanitizer undefined`.
Every run retains a unique private output directory. `--out` requires a new directory; `--root`
binds a frozen production snapshot. A `--case` subset does not run or claim the mutation suite.

The complete production Store runs as a separate translation unit. Eighteen unchanged extracted
History bodies (`body_0`–`body_17`) execute with actual record/source/state declarations: physical
validity, core exclusion, reader, slot preparation, heater building, append/readback/ACK, failure
accounting, dispatch, pinning and positive restore leaf. Source lines, dependencies, hashes and
compiler commands bind the receipts. The large restore entry and shutdown save are inspected rather
than compiled as fake clones: the positive leaf stays unconditional while pinned, all other archive
service budgets stay zero, and the actual shutdown limit stays twelve records. Source-contract
controls remove or pin-gate the leaf; runtime controls suppress its real progress. The four-argument
build dispatcher (`body_13`, `flash_build_for_service` with default `shutdown`) is included after
`body_16` (`flash_is_heater_owned`) and `body_17` (`flash_heater_append_outcome`). Both `noinline`
declarations are retained; this host fixture does not measure target stack frames.

Method 3 persists one complete Data192 per heater/hour and Fence32, without a cohort commit or
multi-piece sequence reservation. A full run executes 47 cases and requires 23 compiling mutants to
fail their named oracle; UBSan additionally proves a signed-overflow tripwire terminates.

| Case group | Substantive coverage |
| --- | --- |
| Core & sector guards | Protected corrupt/torn/unreadable sectors; clean active-cell sector protection (`clean_sector_protection_and_rebuild`); keeper fences outside records (`keeper_fence_outside_records`, `keeper_combined_fences` across 16 fences); core ACK/cursor isolation (`core_cursor_control`) and sequence exhaustion (`sequence_exhaustion`, MAX-1 commit without wrap). |
| Append, ACK & deferral | `cohort_actual_slots`, `service_pins_across_ticks`, `inflight_sector_deferral` (deferred data surviving erase/false-next ProofPending/competing writers), `accepted_program_error`, `bad_data_readback`, `unreadable_data_readback`, `opaque_archive`, `legacy_method2_archive`, `latest_revision_replace`, `late_revision_deferred_bytes`. |
| Contention & invalidation | Zero-wait vs blocking callbacks (`blocking_ack`, `blocking_failed`, `blocking_deferred`, `blocking_invalidate`, `blocking_unknown_invalidate`), `lost_scan_finish`, `partial_epoch_invalidation`, `partial_erase_invalidation`, `source_interleave`, `consent_interleave`, `clock_interleave`, `clock_negative_jitter` (-0.5 s). |
| Budgets, rotation & dispatch | `bounded_tick_budget` (256 reads), `slow_reader_deadline` (5 ms), `replay_budget` (24 hours/heater), `io_retry_repair` (1 s retry), `shutdown_budget` (12 records) and `shutdown_48_cells_best_effort` (48 dirty cells), `unrelated_erase_no_rewrite`, `unknown_mutation_no_rewrite`, `scan_survives_approved_future_erase`, `rotation_progress` (40 live cells across 3 erases + 16 rewrites on 4th), `ghost_no_data`, `dispatcher_sources`, `dispatcher_future_note`. |

The 23 compiling mutants remove `flash_note_cursor_ahead` logging, misroute Stop to core, supply
wrong physical ACK slot/token, bypass keeper or clean-sector guards, omit sequence reservation,
route heater records to legacy core ACK, drop false-next pinning or suppress pinned progress, repeat
progress inside zero-budget writers, drop contended callback waits (`appended`, `failed`, `deferred`,
`index_invalidate`, `sector_erased`) or final-scan-finish retry, redate accepted clock jitter, dirty
all cells on known/unknown erase, pass a wrong erased sector, and invent empty-candidate evidence.
The optional `HEATER_JOURNAL_LEGACY_SECTOR_CALLBACK` compile define preserves compatibility only for
older owners lacking the sector-erased callback (mapping successful erase to generic invalidation);
ordinary runs omit it without modifying production sources. Rotation positions the cursor at
occupied sectors and simulates wrap rather than running all 16384 slots as a wear test. `dispatcher_sources`
executes the real inner helper and wrapper while keeping Stop/core/trend builders as recording ports;
`dispatcher_future_note` verifies return values, wait budgets and one log-port call per rejected
future result (the separate production episode-rate limiter and target stack bounds remain outside
this fixture).

Actual MMD dependencies must match preflight for both production/fixture units and every compiled
mutant. Their unchanged production include closure and all input bytes are checked before/after.

The flash port is a 4 MiB byte array enforcing erase boundaries and one-to-zero programming.
Unknown torn bytes keep restoration incomplete. Intact-record cases use the real reader/codec.
A slice admits at most 256 Reader calls and checks a 5 ms deadline between calls; one blocking
Reader cannot be interrupted. The accepted tick composition is up to 256 restore/replay reads
plus 256 keeper reads, separately bounded claim/readback work. Explicit setup steps drain bounded
slices without moving the admitted clock backwards. The actual twelve-record best-effort drain
is exercised against 48 dirty independent cells and deliberately leaves the remaining hours pending.

Callback contention models another owner becoming runnable: a zero-wait take loses; a blocking
take acquires after that owner releases. This witnesses callback wait/receipt behavior without
claiming physical scheduling or RTOS timing.
The finalization case injects contention only after the final scan-slot update releases its lock.
The next actual service must finish and materialize rather than call Reader with slot 16384.
Every physical read also rejects execution while the modeled heater owner mutex is held.

Unrelated trend/checkup builders, Stop/manifest services and ordinary ACKs are recording ports.
Host cold-start replay is not a physical reboot. This is not the full History translation unit,
native review, target build, flash/RTOS/stack/heap measurement, power-loss or live-plant acceptance.
The separate Stop harness remains required.
