# Shared journal runtime fixture

This fixture compiles the complete production `main/history.cpp` translation unit against local
ports for SDK mutexes, clocks, partition transport and external service boundaries. There is no
hydronic production dependency and no extracted or rewritten production body in the baseline build.

Run from the repository root:

```sh
python3 test/history_journal_runtime/run.py --sanitizer undefined
```

An explicit output directory must be new; otherwise a private temporary directory is created.
It retains compiler commands/version, translation-unit MMD dependencies, dependency hashes,
production snapshots, binaries, per-case stdout/stderr and a JSON receipt. A compiling control
replaces only the History source path with its generated mutation. The runner checks input hashes
across compilation, linking and the final receipt. Each case runs in a fresh executable process.

The baseline process cases cover:

- Trend append and restore across X10A, Modbus and ENV III sources, including semantic manifest
  verification, torn/uncommitted slot handling, write retries, and sector rotation.
- Upgrade compatibility with legacy retired diagnostic (`RetiredCheckup`) journal records: initial
  flash scanning advances `s_flash_next_sequence` and `s_flash_next_slot` past retired records
  without failing the scan so surviving 24-hour X10A, Modbus and ENV III sensor trends restore.
- NOR programming that rejects zero-to-one changes and requires exact aligned erase ranges.
- Forget immediately suppresses the history owner. Calls before startup, from partition lookup or a
  scan read, with unresolved/incompatible geometry, or after mutex allocation failure must refuse
  without changing synthetic NOR. A finished scan permits exactly one full erase of the compatible
  journal.

Compiled mutants remove failure guards, skip legacy `RetiredCheckup` record advancement, and drop
Forget readiness/mutex/erase checks, failing their named semantic oracles. Compilation errors never
count as negative proof.

This is deterministic host evidence for the History append, legacy-record skip, and Forget
contracts. Thread scheduling, hardware programming, physical reboot restoration, wrap/power-loss
outcomes, target resource fit, HTTP/UI behavior and feature acceptance require separate evidence.
