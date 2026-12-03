#!/usr/bin/env bash
# Self-test for the value-description audit: does the gate still catch what it was BUILT to catch?
#
# The failure this gate prevents is invisible by construction — a value row that simply isn't
# tappable — so nobody will notice if the checker quietly stops checking. Every case below
# re-introduces a real defect into a THROWAWAY COPY of the tree and asserts the audit fails on it
# with the right finding code. The working tree is never touched.
#
# Case 2 is the specific regression that motivated the gate: the page-0x10 protection rows shipped
# with no explainer, so removing that copy again must go red.
#
# Usage: tools/descriptions/selftest.sh     Exit: 0 = all caught, 1 = a case was missed.
# No `set -e`: a missed case must be counted and reported, not abort the suite.
set -uo pipefail
cd "$(dirname "$0")/../.."

command -v node >/dev/null 2>&1 || { echo "selftest: need node (>=18)" >&2; exit 2; }

CHECK="$PWD/tools/descriptions/check_descriptions.mjs"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
pass=0 fail=0

reset() {   # a pristine copy of everything the audit reads
    rm -rf "$WORK/main" "$WORK/exc.txt"
    mkdir -p "$WORK/main"
    cp -R main/www "$WORK/main/www"
    cp -R main/def "$WORK/main/def"
    cp tools/descriptions/audit_exceptions.txt "$WORK/exc.txt"
}

# run_case <name> <expect-rc> <expect-needle> [additional needles]
# Runs the audit over the patched copy; asserts the exit code and that the report names the finding.
run_case() {
    local name="$1" want_rc="$2" needle="$3" out rc target
    shift 3
    out="$(node "$CHECK" --app "$WORK/main/www/app.sources" --def "$WORK/main/def" \
                         --exceptions "$WORK/exc.txt" 2>&1)"; rc=$?
    if [ "$rc" -ne "$want_rc" ]; then
        echo "  MISSED: $name — expected exit $want_rc, got $rc"
        printf '%s\n' "$out" | sed -n '1,3p' | sed 's/^/            /'
        fail=$((fail + 1)); return
    fi
    for target in "$needle" "$@"; do
        if ! printf '%s' "$out" | grep -qF "$target"; then
            echo "  MISSED: $name — exit $rc was right, but the report never says \"$target\""
            printf '%s\n' "$out" | sed -n '1,3p' | sed 's/^/            /'
            fail=$((fail + 1)); return
        fi
    done
    echo "  PASS  $name"
    pass=$((pass + 1))
}

echo "== 0. the unpatched tree is clean (otherwise every case below proves nothing) =="
reset
run_case "clean tree passes, including every base/native source row" 0 "clean" \
    "38/38 base rows" "82/82 native rows"

echo "== 1. a NEW catalog label nobody wrote copy for =="
# The generator emitting one new row is the routine way this gap re-opens.
reset
python3 - "$WORK/main/def/altherma3_r_erga.hpp" <<'PY'
import sys, re
p = sys.argv[1]; s = open(p).read()
s = s.replace('    {0x10,  0, 217, 1, -1, "Operation Mode"},',
              '    {0x10,  0, 217, 1, -1, "Operation Mode"},\n'
              '    {0x10,  3, 152, 1, -1, "Zorblatt Manifold Qty"},', 1)
open(p, 'w').write(s)
PY
run_case "uncovered label is caught" 1 "D001"

echo "== 2. THE regression: the page-0x10 protection copy is removed again =="
# def/overlay.hpp's 11 rows reached the UI with no explainer (9) or the wrong one (2). Deleting the
# section that fixed it must fail — this is the case the gate exists for.
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
start = s.index('  // ── Protection retries & drop control')
end = s.index('  // ── Outdoor / refrigerant circuit ──')
open(p, 'w').write(s[:start] + s[end:])
PY
run_case "removing the protection copy is caught" 1 "Comp. INV Current Drop"

echo "== 3. an entry that matches nothing (a renamed label left its regex behind) =="
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
s = s.replace('const DESCRIPTIONS = [',
              'const DESCRIPTIONS = [\n  { re: /zorblatt manifold/i, what: "x", de: { what: "x" } },', 1)
open(p, 'w').write(s)
PY
run_case "dead entry is caught" 1 "D002"

echo "== 4. an entry with no German copy (a German page would print English) =="
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
s = s.replace('const DESCRIPTIONS = [',
              'const DESCRIPTIONS = [\n  { re: /outdoor air/i, what: "x" },', 1)
open(p, 'w').write(s)
PY
run_case "missing de block is caught" 1 "D004"

echo "== 4b. a MODEL_DESCRIPTIONS entry with no German copy =="
# The Model card's copy is a second table with no catalog to check coverage against, so the shape
# checks are the only thing standing between it and a German page silently printing English.
reset
python3 - "$WORK/main/www/js/history.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
s = s.replace('const MODEL_DESCRIPTIONS = {',
              'const MODEL_DESCRIPTIONS = {\n  zorblatt: { what: "x" },', 1)
open(p, 'w').write(s)
PY
run_case "model entry without de is caught" 1 "MODEL_DESCRIPTIONS.zorblatt"

echo "== 4c. external German copy must be reachable through the shipped selector =="
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = 'return LANG === "en" ? null : MODEL_DESCRIPTION_I18N[LANG]?.[id] || null;'
assert s.count(old) == 1
open(p, 'w').write(s.replace(old, 'return null;', 1))
PY
run_case "unreachable external German model copy is caught" 1 "D004" "MODEL_DESCRIPTIONS.health_fault"

echo "== 5. a ledger line that no longer suppresses anything =="
reset
printf 'D002 /no such pattern ever/i\n' >> "$WORK/exc.txt"
run_case "stale ledger line is caught" 1 "D005"

echo "== 6. a D001 can NOT be adjudicated away =="
# The one finding with no legitimate adjudication. Suppressing it would restore exactly the blind
# spot this gate closes, so the ledger refuses the line outright (exit 2, not a quiet pass).
reset
python3 - "$WORK/main/def/altherma3_r_erga.hpp" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
s = s.replace('    {0x10,  0, 217, 1, -1, "Operation Mode"},',
              '    {0x10,  0, 217, 1, -1, "Operation Mode"},\n'
              '    {0x10,  3, 152, 1, -1, "Zorblatt Manifold Qty"},', 1)
open(p, 'w').write(s)
PY
printf 'D001 Zorblatt Manifold Qty\n' >> "$WORK/exc.txt"
run_case "D001 suppression is refused" 2 "cannot be adjudicated"

echo "== 7. vacuity: an empty catalog must not read as full coverage =="
reset
rm -f "$WORK"/main/def/*.hpp
run_case "empty catalog refuses to pass" 2 "no .hpp files"

echo "== 8. vacuity: a changed row format must fail loudly, not silently match nothing =="
# The nastiest failure mode: if the generator changes the row shape and the scraper stops matching,
# "0 labels, 0 uncovered" looks exactly like success. The per-file cross-check turns that into an
# error instead.
reset
python3 - "$WORK/main/def/altherma3_r_erga.hpp" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
# A row whose label is no longer an inline string literal — the shape a generator change would
# plausibly take (a shared constant, an enum, a macro). The row still OPENS like a row, so only the
# count cross-check can notice that the scraper skipped it.
s = s.replace('{0x10,  0, 217, 1, -1, "Operation Mode"},', '{0x10,  0, 217, 1, -1, LBL_OPERATION_MODE},', 1)
open(p, 'w').write(s)
PY
run_case "unparsable row format is caught" 2 "extraction is unreliable"

echo "== 9. the DESCRIPTIONS table itself going missing is an error, not a pass =="
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
open(p, 'w').write(s.replace('const DESCRIPTIONS = [', 'const DESCRIPTIONS_RENAMED = [', 1))
PY
run_case "missing table is caught" 2 "must appear exactly once"

echo "== 10. a raw ON/OFF catalog suffix must not return to the visible label =="
reset
python3 - "$WORK/main/www/js/history.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
s = s.replace('  const shown = cleaned || raw;', '  const shown = raw;', 1)
open(p, 'w').write(s)
PY
run_case "raw ON/OFF label suffix is caught" 1 "D006"

echo "== 11. an exact semantic entry must not be shadowed by broader copy =="
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
s = s.replace('const DESCRIPTIONS = [',
              'const DESCRIPTIONS = [\n'
              '  { re: /smart.*operation mode/i, what: "wrong register", '
              'de: { what: "falsches Register" } },', 1)
open(p, 'w').write(s)
PY
run_case "shadowed exact description is caught" 1 "D008"

echo "== 12. native source copy works without a label-regex match; base rows remain covered =="
reset
python3 - "$WORK/main/def/altherma4.hpp" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = '"Weather-dependent Main Heating offset"'
assert s.count(old) == 1
open(p, 'w').write(s.replace(old, '"Native metadata fixture label"', 1))
PY
run_case "native offset/profile copy and the unchanged base countercontrol pass" 0 "clean" \
    "38/38 base rows" "82/82 native rows"

echo "== 13. a native mapping cannot borrow an identically named base explanation =="
# Current operation mode still matches generic DESCRIPTIONS and is also an EKRHH label. Removing
# only its source-qualified mapping must fail for THAT native helper, not an unrelated new label.
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys, re
p = sys.argv[1]; s = open(p).read()
s, count = re.subn(r'\b38:\s*"a4\.current_help",\s*', '', s, count=1)
assert count == 1
open(p, 'w').write(s)
PY
run_case "missing native mapping is caught despite generic/base label coverage" 1 \
    'native help "a4.current_help" is unreachable' "D009"

echo "== 14. an I18N fallback key is not explanatory text =="
reset
python3 - "$WORK/main/www/js/i18n.js" <<'PY'
import sys, re
p = sys.argv[1]; s = open(p).read()
s, count = re.subn(r'^\s*"a4\.heating_offset_help":.*\n', '', s, count=1, flags=re.M)
assert count == 1
open(p, 'w').write(s)
PY
run_case "missing native English key is caught through real t()" 1 \
    'missing English I18N text "a4.heating_offset_help"' "D003"

echo "== 15. native helpers must be reachable behind the actual profile guard =="
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = 'if (row?.profile === "altherma4") {'
assert s.count(old) == 1
open(p, 'w').write(s.replace(old, 'if (row?.profile === "homehub") {', 1))
PY
run_case "broken native guard is caught on source-qualified current-mode help" 1 \
    'native help "a4.current_help" is unreachable' "D009"

echo "== 16. native help must not leak into the independent base profile =="
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = 'if (row?.profile === "altherma4") {'
assert s.count(old) == 1
open(p, 'w').write(s.replace(old, 'if (row) {', 1))
PY
run_case "missing profile guard is caught by the base countercontrol" 1 \
    'base row 38 "Current operation mode" uses native helper "a4.current_help"' "D008"

echo "== 17. an uncovered native row cannot hide behind a fully covered label set =="
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = 'function descFor(label, row = null) {'
assert s.count(old) == 1
open(p, 'w').write(s.replace(old, old + '\n'
    '  if (row?.profile === "altherma4" && row.space === "input" && row.off === 79) return null;', 1))
PY
run_case "every native catalog row is checked through descFor" 1 \
    'no description for altherma4 row 79 "Water pressure"' "D001"

echo "== 18. an empty native catalog must not pass through another catalog's labels =="
reset
python3 - "$WORK/main/def/altherma4.hpp" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
start = s.index('inline constexpr HomeHubReg ALTHERMA4_REGS[] = {')
body = s.index('{', start) + 1
end = s.index('\n};', body)
open(p, 'w').write(s[:body] + s[end:])
PY
run_case "native vacuity is refused" 2 "empty ALTHERMA4_REGS catalog"

echo "== 19. a native (space, offset) collision makes row provenance ambiguous =="
reset
python3 - "$WORK/main/def/altherma4.hpp" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = '{38, MbFunc::ReadInput'
assert s.count(old) == 1
open(p, 'w').write(s.replace(old, '{37, MbFunc::ReadInput', 1))
PY
run_case "duplicate native (space, offset) keys are refused" 2 "invalid or duplicate HomeHub (space, offset) keys"

echo "== 20. a missing production resolver is a parser failure =="
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = 'function descFor(label, row = null) {'
assert s.count(old) == 1
open(p, 'w').write(s.replace(old, 'function renamedDescFor(label, row = null) {', 1))
PY
run_case "missing actual resolver is refused" 2 "function descFor(label, row = null) {"

echo "== 21. unreachable native copy cannot be adjudicated away =="
reset
python3 - "$WORK/main/www/js/descriptions.js" <<'PY'
import sys, re
p = sys.argv[1]; s = open(p).read()
s, count = re.subn(r'\b38:\s*"a4\.current_help",\s*', '', s, count=1)
assert count == 1
open(p, 'w').write(s)
PY
printf 'D009 a4.current_help\n' >> "$WORK/exc.txt"
run_case "D009 suppression is refused" 2 "D009 cannot be adjudicated"

echo
if [ "$fail" -eq 0 ]; then
    echo "description audit selftest: all $pass cases caught"
else
    echo "description audit selftest: $fail of $((pass + fail)) cases MISSED" >&2
fi
[ "$fail" -eq 0 ]
