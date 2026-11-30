# Complete History journal runtime fixture

`python3 test/hydronic_history_runtime/run.py --sanitizer undefined` compiles the complete production
`history.cpp` with both actual independent observation stores and real codec/index headers. Only the
SDK NOR-flash transport, mutex/clock ports and external services are modeled. Core Checkup's callback
checks that only its own format reaches it; Checkup semantics have a separate runtime fixture.

Cases cover mixed Core/Stop/HYDR heads and revisions, hooks before Store startup, recognizable damaged
envelopes, uncommitted bodies, partial scans, erase-sector reuse, verified append receipts, rejected
commits, accepted writes that report failure, unreadable commit verification, bounded shutdown drain
and early History forget. Compiling mutations must fail their named semantic oracle; compile errors
and unrelated failures do not count.

Each valid append attempt reserves its sequence before slot preparation or programming. Failed
attempts leave gaps; verified readback alone acknowledges the logical population. A retry uses a
new sequence and must not double-count its data. The pure host suite covers zero/stale requests and
the final usable sequence followed by fail-closed exhaustion.

Four paired cases start separate executable processes with only synthetic flash bytes carried
between them. A reset fence hides the old population after its real journal commit. Before that
commit, a new process may still restore the old compatible records. No fixture clears a Store privacy
latch or seeds private Store state to represent a new boot.

The late-delta pair first commits a real Core record in slot zero. Public reader expiry closes an
unsealed Hydronic hour; its slot-one commit succeeds but verification cannot be read. A delayed
delta with an increasing sample time corrects that same old hour, and the real shared service retries
in the next sector. Both revisions and the byte-identical prior Core record remain. A fresh process
must reconstruct the same two acknowledged samples and eight qualified seconds. The sequence-reuse
mutation must allow its seed to pass, then lose the correction at the exact fresh-restore oracle.

A full run executes 24 standalone cases and 4 paired seed/restore processes (32 case runs total)
plus 1 unknown-case guard, covering Stop data/fence commit failures through the public poll retry,
independent Stop/HYDR successes preserving a real Core future cursor/ahead episode, and
zero/stale/consumed request rejection before flash I/O. Thirteen compiling controls (14 oracle
checks, including Stop failure cleanup, classifying an ERASED Stop fence request with the
committed reader, clearing Core ahead after HYDR success, and `reuse_sequence_until_verified_success`
failing both the late-delta restore and pre-transport request oracles) must fail their named
assertion. Retained output binds source hashes, compiler, each translation unit's MMD inputs,
commands, binaries, synthetic NOR bytes and results. Git is not invoked. This proves modeled
component integration, not ESP-IDF flash-driver behavior, FreeRTOS scheduling, physical measurements,
real reboot/power-loss persistence or hardware acceptance.
