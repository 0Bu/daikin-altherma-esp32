#!/usr/bin/env bash
# Mutation self-test for the diagnostic-evidence gate. The production tree is never modified.
set -uo pipefail
cd "$(dirname "$0")/../.."

command -v node >/dev/null 2>&1 || { echo "selftest: need node (>=18)" >&2; exit 2; }
command -v python3 >/dev/null 2>&1 || { echo "selftest: need python3" >&2; exit 2; }

CHECK="$PWD/tools/diagnostic_evidence/check_diagnostic_evidence.mjs"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
pass=0 fail=0 seed_ok=1

reset() {
    seed_ok=1
    rm -rf "$WORK/main" "$WORK/docs"
    mkdir -p "$WORK/main/logic" "$WORK/main/def" "$WORK/docs"
    cp -R main/www "$WORK/main/www"
    cp main/checkup.hpp "$WORK/main/checkup.hpp"
    cp main/logic/checkup.hpp "$WORK/main/logic/checkup.hpp"
    cp main/logic/checkup_persist.hpp "$WORK/main/logic/checkup_persist.hpp"
    cp main/logic/fault_state.hpp "$WORK/main/logic/fault_state.hpp"
    cp main/checkup.cpp "$WORK/main/checkup.cpp"
    cp main/logic/stop_context.hpp main/logic/stop_context_input.hpp \
       main/logic/observation_hourly.hpp main/logic/instrument.hpp main/logic/heartbeat.hpp main/logic/defrost_start.hpp \
       main/logic/fault_trace.hpp main/logic/fault_persist.hpp main/logic/cycling_run_context.hpp \
       main/logic/cycling_run_persist.hpp main/logic/dhw_loss_trace.hpp main/logic/dhw_loss_persist.hpp \
       main/logic/hydronic_observation.hpp main/logic/hydronic_input.hpp \
       main/logic/hydronic_hourly.hpp main/logic/hydronic_payload.hpp \
       main/logic/working_figure.hpp main/logic/gas_comparison.hpp \
       main/logic/modbus_heating_flow.hpp main/logic/modbus_plan.hpp \
       "$WORK/main/logic/"
    cp main/stop_observation_store.hpp main/stop_observation_store.cpp \
       main/hydronic_observation_store.hpp main/hydronic_observation_store.cpp \
       main/history.cpp "$WORK/main/"
    cp main/logic/heater_context.hpp main/logic/heater_context_input.hpp \
       main/logic/heater_context_hourly.hpp main/logic/heater_context_cohort.hpp \
       main/logic/heater_independent_hour.hpp \
       main/logic/heater_context_payload.hpp main/logic/history_persist.hpp \
       main/logic/json_output.hpp "$WORK/main/logic/"
    cp main/heater_context_store.hpp main/heater_context_store.cpp \
       main/mqtt_ha.cpp "$WORK/main/"
    cp main/logic/limit_deficit.hpp main/logic/limit_deficit_input.hpp \
       main/logic/limit_deficit_hourly.hpp main/logic/limit_deficit_payload.hpp \
       "$WORK/main/logic/"
    cp main/limit_deficit_store.hpp main/limit_deficit_store.cpp "$WORK/main/"
    cp main/hp_poll.cpp "$WORK/main/hp_poll.cpp"
    cp main/hp_modbus.cpp "$WORK/main/hp_modbus.cpp"
    cp main/http_status.cpp "$WORK/main/http_status.cpp"
    cp main/def/overlay.hpp "$WORK/main/def/overlay.hpp"
    cp docs/REGISTERS.md "$WORK/docs/REGISTERS.md"
    cp docs/DIAGNOSTIC_EVIDENCE.md "$WORK/docs/DIAGNOSTIC_EVIDENCE.md"
}

patch_file() {
    if python3 - "$1"; then seed_ok=1
    else seed_ok=0; echo "  SEED FAILED: $1"; fi
}

run_case() {
    local name="$1" want_rc="$2" needle="$3" out rc
    if [ "$seed_ok" -ne 1 ]; then echo "  MISSED: $name — defect was not seeded"; fail=$((fail + 1)); return; fi
    out="$(node "$CHECK" --root "$WORK" --app main/www/app.sources --evidence docs/DIAGNOSTIC_EVIDENCE.md 2>&1)"; rc=$?
    if [ "$rc" -ne "$want_rc" ] || ! printf '%s' "$out" | grep -qF "$needle"; then
        echo "  MISSED: $name — expected exit $want_rc containing '$needle', got $rc"
        printf '%s\n' "$out" | sed -n '1,6p' | sed 's/^/            /'
        fail=$((fail + 1)); return
    fi
    echo "  PASS  $name"
    pass=$((pass + 1))
}

echo "== 0. clean reviewed contract =="
reset
run_case "current diagnostic evidence passes" 0 "diagnostic evidence audit: clean"

echo "== 1. visible diagnosis without an evidence section =="
reset
patch_file "$WORK/docs/DIAGNOSTIC_EVIDENCE.md" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read(); old = '### 5. Lowest water pressure (`pressure`)\n'
if old not in s: sys.exit(1)
open(p, 'w').write(s.replace(old, '### 5. Lowest water pressure (`missing_pressure`)\n', 1))
PY
run_case "missing evidence section is caught" 1 "E001 pressure"

echo "== 2. external basis removed =="
reset
patch_file "$WORK/docs/DIAGNOSTIC_EVIDENCE.md" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read(); old = '**External evidence:**'
if old not in s: sys.exit(1)
open(p, 'w').write(s.replace(old, '**Unsupported claim:**', 1))
PY
run_case "missing external basis is caught" 1 "E002 fault"

echo "== 3. firmware rule removed =="
reset
patch_file "$WORK/docs/DIAGNOSTIC_EVIDENCE.md" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
a = s.index('<a id="diagnosis-fault">'); b = s.index('<a id="diagnosis-dhw-loss">', a)
block = s[a:b]
if '**Firmware rule:**' not in block: sys.exit(1)
open(p, 'w').write(s[:a] + block.replace('**Firmware rule:**', '**Unclear rule:**', 1) + s[b:])
PY
run_case "missing firmware rule is caught" 1 "E003 fault"

echo "== 4. unsupported-claim boundary removed =="
reset
patch_file "$WORK/docs/DIAGNOSTIC_EVIDENCE.md" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
a = s.index('<a id="diagnosis-fault">'); b = s.index('<a id="diagnosis-dhw-loss">', a)
block = s[a:b]
if '**Not established:**' not in block: sys.exit(1)
open(p, 'w').write(s[:a] + block.replace('**Not established:**', '**Open question:**', 1) + s[b:])
PY
run_case "missing claim boundary is caught" 1 "E004 fault"

echo "== 5. project threshold presented without a boundary =="
reset
patch_file "$WORK/docs/DIAGNOSTIC_EVIDENCE.md" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
a = s.index('### 4. Defrost events (`defrost`)'); b = s.index('### 5. Lowest water pressure', a)
block = s[a:b]
if '**Project boundary:**' not in block: sys.exit(1)
open(p, 'w').write(s[:a] + block.replace('**Project boundary:**', '**Context:**', 1) + s[b:])
PY
run_case "missing project boundary is caught" 1 "E005 defrost"

echo "== 6. external claim without a catalog source =="
reset
patch_file "$WORK/docs/DIAGNOSTIC_EVIDENCE.md" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
a = s.index('### 7. Electric backup and booster heaters (`heater`)'); b = s.index('### 8. Protection-limit counter changes', a)
block = s[a:b]
if '[D1]' not in block: sys.exit(1)
open(p, 'w').write(s[:a] + block.replace('[D1]', '[unlinked source]') + s[b:])
PY
run_case "missing source id is caught" 1 "E006 heater"

echo "== 7. unresolved source URL =="
reset
patch_file "$WORK/docs/DIAGNOSTIC_EVIDENCE.md" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = '[R2-doi]: https://doi.org/10.1016/j.applthermaleng.2009.01.003\n'
if old not in s: sys.exit(1)
open(p, 'w').write(s.replace(old, '', 1))
PY
run_case "unresolved evidence URL is caught" 1 "E009 R2"

echo "== 8. manufacturer metadata weakened =="
reset
patch_file "$WORK/docs/DIAGNOSTIC_EVIDENCE.md" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read(); old = 'revision 2019-10'
if old not in s: sys.exit(1)
open(p, 'w').write(s.replace(old, 'revision unknown', 1))
PY
run_case "missing manufacturer revision is caught" 1 "E009 D1"

echo "== 9. implementation changed without evidence review =="
reset
printf '\n// selftest: changed diagnostic meaning\n' >> "$WORK/main/logic/checkup.hpp"
run_case "stale review fingerprint is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"

reset
printf '\n// selftest: changed DHW timed-window retention\n' >> "$WORK/main/logic/dhw_loss_trace.hpp"
run_case "changed DHW timeline source is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"

echo "== 10. changed register evidence without review =="
reset
printf '\n| selftest | Protection Retry Qty |\n' >> "$WORK/docs/REGISTERS.md"
run_case "changed project evidence is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"

echo "== 11. persistence changed without evidence review =="
reset
printf '\n// selftest: changed restore semantics\n' >> "$WORK/main/logic/checkup_persist.hpp"
run_case "changed persistence contract is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"

echo "== Defrost start rules changed without evidence review =="
reset
printf '\n// selftest: changed defrost start admission\n' >> "$WORK/main/logic/defrost_start.hpp"
run_case "changed defrost start admission is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"

echo "== 12. published evidence fields changed without review =="
reset
patch_file "$WORK/main/http_status.cpp" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = '        append_status_k_bool(j, "full_span", hr.full_span);\n'
if s.count(old) != 1: sys.exit(1)
open(p, 'w').write(s.replace(old, '        append_status_k_bool(j, "full_window", hr.full_span);\n', 1))
PY
run_case "changed status evidence contract is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"

echo "== Hydronic settling, sweep start and serializer are part of the evidence =="
reset
patch_file "$WORK/main/logic/hydronic_observation.hpp" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
source = p.read_text()
assert source.count('600000000') == 1
p.write_text(source.replace('600000000', '900000000'))
PY
run_case "changed hydronic settling rule is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"
reset
patch_file "$WORK/main/hp_poll.cpp" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
old = "sweep_started_us);"
assert s.count(old) == 1
p.write_text(s.replace(old, "esp_timer_get_time());"))
PY
run_case "changed hydronic sweep timestamp is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"
reset
patch_file "$WORK/main/http_status.cpp" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
start = s.index("append_hydronic_status(")
end = s.index("append_status_service_metric(", start)
helper = s[start:end]
assert helper.count("secondary_supply") == 1
p.write_text(s[:start] + helper.replace("secondary_supply", "new_secondary_supply") + s[end:])
PY
run_case "changed secondary supply output key is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"

reset
patch_file "$WORK/main/hp_modbus.cpp" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
old = 'gates.hot_start_clear = raw == 0;'
assert s.count(old) == 1
p.write_text(s.replace(old, 'gates.hot_start_clear = true;'))
PY
run_case "changed Modbus heating witness is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"

echo "== Heater context rules and outputs are part of the evidence =="
for component in main/logic/heater_context.hpp main/logic/heater_context_input.hpp \
    main/logic/heater_context_hourly.hpp main/logic/heater_context_cohort.hpp \
    main/logic/heater_independent_hour.hpp \
    main/logic/heater_context_payload.hpp main/logic/history_persist.hpp \
    main/logic/json_output.hpp main/heater_context_store.hpp main/heater_context_store.cpp \
    main/mqtt_ha.cpp; do
    reset
    printf '\n// selftest: changed heater evidence contract\n' >> "$WORK/$component"
    run_case "changed heater source $component is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"
done

echo "== Limit-deficit rules, store, and payload are part of the evidence =="
reset
patch_file "$WORK/main/logic/limit_deficit.hpp" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
old = "900000000LL"
assert s.count(old) == 1
p.write_text(s.replace(old, "1200000000LL"))
PY
run_case "changed limit-deficit settling rule is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"

for component in main/logic/limit_deficit_input.hpp main/logic/limit_deficit_hourly.hpp \
    main/logic/limit_deficit_payload.hpp main/limit_deficit_store.hpp main/limit_deficit_store.cpp; do
    reset
    printf '\n// selftest: changed limit-deficit evidence contract\n' >> "$WORK/$component"
    run_case "changed limit-deficit source $component is caught" 1 "E010 docs/DIAGNOSTIC_EVIDENCE.md"
done

echo "== 13. reviewed implementation can be deliberately re-stamped =="
reset
printf '\n// selftest: reviewed diagnostic change\n' >> "$WORK/main/logic/checkup.hpp"
out="$(node "$CHECK" --root "$WORK" --app main/www/app.sources --evidence docs/DIAGNOSTIC_EVIDENCE.md --update 2>&1)"; rc=$?
if [ "$rc" -ne 0 ] || ! printf '%s' "$out" | grep -qF "updated review fingerprint"; then
    echo "  MISSED: reviewed evidence could not be re-stamped"
    printf '%s\n' "$out" | sed -n '1,6p' | sed 's/^/            /'
    fail=$((fail + 1))
else
    run_case "updated review fingerprint passes" 0 "diagnostic evidence audit: clean"
fi

echo
if [ "$fail" -eq 0 ]; then
    echo "diagnostic evidence audit selftest: all $pass cases caught"
else
    echo "diagnostic evidence audit selftest: $fail of $((pass + fail)) cases MISSED" >&2
fi
[ "$fail" -eq 0 ]
