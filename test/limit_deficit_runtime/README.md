# limit_deficit_runtime

Compiles `main/limit_deficit_store.cpp` as a separate translation unit under `-Werror` and
`-fsanitize=undefined -fno-sanitize-recover=all`, linking it with `test/limit_deficit_runtime/fixture.cpp`
and the minimal host RTOS/timer stubs in `test/heater_context_runtime/stubs/`.

Verifies:
- Static DRAM footprint (`limit_deficit_private_static_bytes() <= 2800`) and zero heap allocation.
- Settling/deficit state machine through the real store (`MAX_GAP_US`, `SETTLE_US`, `NOTICE_US`).
- Independent two-process cold reboot restoration from simulated 256-byte flash slots.
- Rejection of torn/corrupt records without phantom counters (`Incomplete` flag).
- Retirement fences on reset/consent change (`limit_deficit_reset()`, `limit_deficit_forget()`).
- Hot-pool demotion (`kHotCap = 2`), clean-totals rebuild, and sector erase protection (`Protected`).
- Source-bound negative controls proving mutated safety invariants fail the runtime oracle.
