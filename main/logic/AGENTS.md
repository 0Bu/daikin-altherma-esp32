# Pure Logic Invariants (Zero-IDF)

1. **Strict Portability**: Files in `main/logic/` must compile with any standard C++17
   host compiler (GCC, Clang) without ESP-IDF SDK headers (`esp_log.h`, `freertos/*`,
   `nvs.h`, `sdkconfig.h` are strictly forbidden).
2. **Test Enforcement**: Any new function, converter, enum, or validator added here
   MUST have a corresponding `CHECK` in `test/test_logic.cpp`.
3. **No Generated Table Edits**: The per-model X10A profiles in `main/def/`
   (`altherma*.hpp`, `minichiller*.hpp`, `model_names.hpp`, `models_catalog.hpp`, excluding
   hand-written `altherma3_r_erga.hpp` and `altherma4.hpp`) are machine-generated catalog outputs.
   Never edit them directly; put corrections to generated rows in the adjudication layer
   (`main/logic/conv_override.hpp`, `main/logic/availability.hpp`, `main/logic/label_override.hpp`)
   and use `main/def/overlay.hpp` only to supplement omitted rows. Hand-written files there
   (`altherma3_r_erga.hpp`, `altherma4.hpp`, `homehub.hpp`, `profile_storage.hpp`,
   `protocol_s.hpp`, `registry.hpp`, `signatures.hpp`, `overlay.hpp`) are maintained in place — see
   `docs/ARCHITECTURE.md#logic-and-value-definitions`.
