"""Exact, complete ELF-body decoding for reviewed local HTTP functions.

The main checker supplies its existing gap-free raw decoder and BudgetError.  This module adds
no wildcard packed exception: the nm/ELF names, local function binding and display names below
are exact.  It does not change any frame cap, task allocation, reserve or SDK fingerprint.
"""

from __future__ import annotations

import re
import struct
import tempfile
from pathlib import Path
from typing import Callable


_RAW_NAMES = {
    "_ZN4daikL20read_config_documentEP9httpd_reqjRPKc$constprop$0":
        "_ZN4daikL20read_config_documentEP9httpd_reqjRPKc$constprop$0",
    "daik::set_wifi(httpd_req*)": "_ZN4daikL8set_wifiEP9httpd_req",
    "daik::set_hp(httpd_req*)": "_ZN4daikL6set_hpEP9httpd_req",
    "daik::set_ntp(httpd_req*)": "_ZN4daikL7set_ntpEP9httpd_req",
    "daik::set_syslog(httpd_req*)": "_ZN4daikL10set_syslogEP9httpd_req",
    "daik::set_board(httpd_req*)": "_ZN4daikL9set_boardEP9httpd_req",
    "daik::set_env3(httpd_req*)": "_ZN4daikL8set_env3EP9httpd_req",
    "daik::env3_save_preflight(httpd_req*, daik::Config const&, daik::Config&, bool&)":
        "_ZN4daikL19env3_save_preflightEP9httpd_reqRKNS_6ConfigERS2_Rb",
    "daik::set_gas_comparison(httpd_req*)": "_ZN4daikL18set_gas_comparisonEP9httpd_req",
    "daik::take_values_snapshot()": "_ZN4daikL20take_values_snapshotEv",
}

_FAULT_UNIT_STATUS = (
    'daik::append_status_fault_check_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >'
    '(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool, bool)'
    '::{lambda(unsigned short, unsigned short, daik::logic::FaultUnitOrigin, daik::logic::FaultTraceKind, bool)\x231}'
    '::operator()(unsigned short, unsigned short, daik::logic::FaultUnitOrigin, daik::logic::FaultTraceKind, bool) const')

_FMT_DOUBLE_STATUS = (
    'void daik::append_status_fmt_double<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >'
    '(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, char const*, bool, double)')

_ALIGNMENT_PACKED_SYMBOLS = frozenset({_FAULT_UNIT_STATUS, _FMT_DOUBLE_STATUS})

# Status and value serializers can share a packed linker span after a layout change.
# Admit only these matched local functions and decode each complete ELF body.
_RAW_NAMES.update({
    'daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)::{lambda(char const*, std::basic_string_view<char, std::char_traits<char> >)\x231}::operator()(char const*, std::basic_string_view<char, std::char_traits<char> >) const':
        '_ZZN4daikL18append_status_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_bENKUlPKcSt17basic_string_viewIcSt11char_traitsIcEEE_clES7_SB_',
    'daik::append_status_fault_check_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool, bool)::{lambda(char const*, char const*)\x231}::operator()(char const*, char const*) const':
        '_ZZN4daikL30append_status_fault_check_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_NS_17DiagnosticsSourceEbbbENKUlPKcS8_E_clES8_S8_',
    '_ZN4daikL21append_status_rfc3339INS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcbx$constprop$0':
        '_ZN4daikL21append_status_rfc3339INS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcbx$constprop$0',
    'void daik::append_status_opt_quoted<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, std::basic_string_view<char, std::char_traits<char> >)':
        '_ZN4daikL24append_status_opt_quotedINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcbSt17basic_string_viewIcSt11char_traitsIcEE',
    'daik::h_scan(httpd_req*)':
        '_ZN4daikL6h_scanEP9httpd_req',
    '_ZN4daikpLINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_NS_12RedactedJsonE$isra$0':
        '_ZN4daikpLINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_NS_12RedactedJsonE$isra$0',
    'daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)::{lambda(char const*, unsigned long long)\x231}::operator()(char const*, unsigned long long) const':
        '_ZZN4daikL18append_status_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_bENKUlPKcyE_clES7_y',
    'void daik::append_status_service_meta<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, daik::logic::RefrigerantServiceMetricSnapshot const&, daik::logic::RefrigerantServiceSource const&)':
        '_ZN4daikL26append_status_service_metaINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcRKNS_5logic32RefrigerantServiceMetricSnapshotERKNS8_24RefrigerantServiceSourceE',
    'daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)::{lambda(char const*, int)\x231}::operator()(char const*, int) const':
        '_ZZN4daikL18append_status_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_bENKUlPKciE_clES7_i',
    'daik::append_status_fault_check_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool, bool)::{lambda(char const*, unsigned long long)\x231}::operator()(char const*, unsigned long long) const':
        '_ZZN4daikL30append_status_fault_check_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_NS_17DiagnosticsSourceEbbbENKUlPKcyE_clES8_y',
    _FAULT_UNIT_STATUS:
        '_ZZN4daikL30append_status_fault_check_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_NS_17DiagnosticsSourceEbbbENKUlttNS_5logic15FaultUnitOriginENS7_14FaultTraceKindEbE_clEttS8_S9_b',
    'void daik::append_status_opt_uint<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, unsigned long long)':
        '_ZN4daikL22append_status_opt_uintINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcby',
    'daik::h_active_model_values(httpd_req*)':
        '_ZN4daikL21h_active_model_valuesEP9httpd_req',
    'daik::do_detect(httpd_req*)':
        '_ZN4daikL9do_detectEP9httpd_req',
    'void daik::append_status_tenths_value<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, int)':
        '_ZN4daikL26append_status_tenths_valueINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_i',
    'void daik::append_status_signed_tenths<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, int)':
        '_ZN4daikL27append_status_signed_tenthsINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcbi',
    'void daik::append_status_tenths_field<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, int)':
        '_ZN4daikL26append_status_tenths_fieldINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKci',
    'void daik::append_status_outdoor_context<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::logic::CheckupOutdoorReport const&)':
        '_ZN4daikL29append_status_outdoor_contextINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_RKNS_5logic20CheckupOutdoorReportE',
    'void daik::append_status_service_metric<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, daik::logic::RefrigerantServiceMetricSnapshot const&)':
        '_ZN4daikL28append_status_service_metricINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcRKNS_5logic32RefrigerantServiceMetricSnapshotE',
    'daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)::{lambda(char const*, long long)\x231}::operator()(char const*, long long) const':
        '_ZZN4daikL18append_status_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_bENKUlPKcxE_clES7_x',
    'void daik::append_status_opt_int<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, long long)':
        '_ZN4daikL21append_status_opt_intINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcbx',
    'void daik::append_status_fmt_double<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, char const*, bool, double)':
        '_ZN4daikL24append_status_fmt_doubleINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcS7_bd',
    'void daik::append_status_g6<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, bool, double)':
        '_ZN4daikL16append_status_g6INS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcbd',
    'daik::append_status_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, bool)::{lambda(char const*, bool)\x231}::operator()(char const*, bool) const':
        '_ZZN4daikL18append_status_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_bENKUlPKcbE_clES7_b',
    'void daik::append_status_working_figure_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::logic::WorkingFigureReport const&)':
        '_ZN4daikL33append_status_working_figure_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_RKNS_5logic19WorkingFigureReportE',
    'daik::append_status_fault_check_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, daik::DiagnosticsSource, bool, bool, bool)::{lambda(char const*, bool)\x231}::operator()(char const*, bool) const':
        '_ZZN4daikL30append_status_fault_check_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_NS_17DiagnosticsSourceEbbbENKUlPKcbE_clES8_b',
    '_ZZN4daikL30append_status_fault_check_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_NS_17DiagnosticsSourceEbbbENKUlRKNS_5logic18CheckupFaultLatestEE_clESA_$part$0':
        '_ZZN4daikL30append_status_fault_check_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_NS_17DiagnosticsSourceEbbbENKUlRKNS_5logic18CheckupFaultLatestEE_clESA_$part$0',
    'daik::append_cycling_run_contexts_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, unsigned long, unsigned long)::{lambda(char const*, short)\x231}::operator()(char const*, short) const':
        '_ZZN4daikL32append_cycling_run_contexts_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_mmENKUlPKcsE_clES7_s',
    'void daik::append_status_service_pair_meta<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, char const*, daik::logic::RefrigerantServiceMetricSnapshot const&, daik::logic::RefrigerantServicePairSource const&)':
        '_ZN4daikL31append_status_service_pair_metaINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_PKcRKNS_5logic32RefrigerantServiceMetricSnapshotERKNS8_28RefrigerantServicePairSourceE',
    'daik::h_history(httpd_req*)':
        '_ZN4daikL9h_historyEP9httpd_req',
    'void daik::append_cycling_run_contexts_json<daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u> >(daik::BoundedChunkSink<daik::HttpChunkEmitter, 1024u>&, unsigned long, unsigned long)':
        '_ZN4daikL32append_cycling_run_contexts_jsonINS_16BoundedChunkSinkINS_16HttpChunkEmitterELj1024EEEEEvRT_mm',
})
CONFIG_PACKED_SYMBOLS = frozenset(_RAW_NAMES)
_FUNCTION = re.compile(r"^\s*([0-9a-fA-F]+)\s+<(.+)>:\s*$")
_INSTRUCTION = re.compile(r"^\s*([0-9a-fA-F]+):\s+([0-9a-fA-F]+)(?:\s+(.*))?$")
_SECTION = re.compile(r"^Disassembly of section .+:$")
_ENTRY = re.compile(r"entry\s+a1,\s*(0x[0-9a-fA-F]+|[0-9]+)")
_WORD = re.compile(r"\.word\s+0x([0-9a-fA-F]{8})")
_MOVSP = re.compile(r"movsp\s+a1\s*,")


def _code(data: bytes, nm_text: str, raw_name: str, address: int,
          error: type[Exception]) -> bytes:
    """Bind nm's one local function to its exact ELF32 symbol and executable byte extent."""
    rows = [line.split() for line in nm_text.splitlines()
            if line.split() and line.split()[-1] == raw_name]
    if (len(rows) != 1 or len(rows[0]) != 4 or rows[0][2] != "t"
            or not all(re.fullmatch(r"[0-9a-fA-F]+", value) for value in rows[0][:2])):
        raise error("exactly one defined local nm function is required")
    actual_address, size = (int(value, 16) for value in rows[0][:2])
    if actual_address != address or size < 4:
        raise error("nm entry address/size disagrees with disassembly")

    def bounded(offset: int, length: int) -> bytes:
        if offset < 0 or length < 0 or offset + length > len(data):
            raise error("truncated ELF range")
        return data[offset:offset + length]

    if len(data) < 52 or data[:7] != b"\x7fELF\x01\x01\x01":
        raise error("ELF32 little-endian image is required")
    header = struct.unpack("<16sHHIIIIIHHHHHH", bounded(0, 52))
    if (header[1:4] != (2, 94, 1) or header[8] != 52 or header[11] != 40
            or not header[12] or header[13] >= header[12]):
        raise error("unsupported Xtensa executable ELF header")
    sections = list(struct.iter_unpack("<IIIIIIIIII", bounded(header[6], 40 * header[12])))

    def section_data(index: int, kind: int) -> bytes:
        if index >= len(sections) or sections[index][1] != kind:
            raise error("missing ELF symbol/string section")
        section = sections[index]
        return bounded(section[4], section[5])

    def string(table: bytes, offset: int) -> bytes:
        if offset >= len(table) or (end := table.find(b"\0", offset)) < 0:
            raise error("unterminated ELF name")
        return table[offset:end]

    section_names = section_data(header[13], 3)
    symbols = []
    for section in sections:
        if section[1] != 2:
            continue
        if section[9] != 16 or section[5] % 16:
            raise error("malformed ELF symbol table")
        names = section_data(section[6], 3)
        for symbol in struct.iter_unpack("<IIIBBH", bounded(section[4], section[5])):
            if string(names, symbol[0]) == raw_name.encode("ascii"):
                symbols.append(symbol)
    if (len(symbols) != 1 or symbols[0][1:3] != (address, size)
            or symbols[0][3] != 0x02 or symbols[0][4] != 0
            or symbols[0][5] >= len(sections)):
        raise error("nm disagrees with the unique local ELF function symbol")
    section = sections[symbols[0][5]]
    if (section[1] != 1 or section[2] & 6 != 6
            or string(section_names, section[0]) not in (b".text", b".flash.text", b".iram0.text")
            or address < section[3] or address + size > section[3] + section[5]):
        raise error("function escapes executable text section")
    code = bounded(section[4] + address - section[3], size)
    first = int.from_bytes(code[:3], "little")
    if first & 0xFFF != 0x136:
        raise error("first ELF bytes are not the Xtensa ENTRY opcode")
    if first >> 12 == 0:
        raise error("empty first stack frame")
    return code


def _resync_two_byte_zero_pad(decoded: str, address: int, code: bytes, objdump: str,
                              tool_output: Callable[[list[str]], str],
                              tail_file: Path) -> tuple[str, tuple[int, ...]]:
    """Resync raw binary objdump across one unreachable 2-byte zero alignment pad."""
    lines = decoded.splitlines()
    insts: list[tuple[int, int, str, str]] = []
    targets: set[int] = set()
    for line_idx, line in enumerate(lines):
        match = _INSTRUCTION.match(line)
        if not match:
            continue
        addr = int(match.group(1), 16)
        raw = match.group(2)
        mnemonic = (match.group(3) or "").strip()
        insts.append((line_idx, addr, raw, mnemonic))
        opcode = mnemonic.split()[0] if mnemonic else ""
        if opcode == "j" or opcode.startswith("b"):
            hit = re.search(r"(?:^|[\s,])0x([0-9a-f]+)$", mnemonic)
            if hit:
                targets.add(int(hit.group(1), 16))
    for idx in range(1, len(insts)):
        _, prev_addr, prev_raw, prev_mnem = insts[idx - 1]
        pad_line, pad_addr, pad_raw, _ = insts[idx]
        pad_off = pad_addr - address
        if not (re.match(r"(?:j\s|retw(?:\.n)?$)", prev_mnem)
                and len(prev_raw) % 2 == 0
                and prev_addr + len(prev_raw) // 2 == pad_addr
                and len(pad_raw) == 6
                and pad_raw.lower().startswith("0000")
                and 0 < pad_off and pad_off + 2 < len(code)
                and code[pad_off:pad_off + 2] == b"\x00\x00"
                and code[pad_off + 2] != 0
                and pad_addr not in targets
                and (pad_addr + 2) in targets):
            continue
        tail_file.write_bytes(code[pad_off + 2:])
        tail_decoded = tool_output([objdump, "-D", "-b", "binary", "-m", "xtensa",
                                    f"--adjust-vma=0x{pad_addr + 2:x}", str(tail_file)])
        tail_sections = 0
        tail_headers = 0
        tail_lines: list[str] = []
        for line in tail_decoded.splitlines():
            if _SECTION.match(line):
                if line != "Disassembly of section .data:":
                    return decoded, ()
                tail_sections += 1
            elif header := _FUNCTION.match(line):
                if int(header.group(1), 16) != pad_addr + 2 or header.group(2) != ".data":
                    return decoded, ()
                tail_headers += 1
            elif _INSTRUCTION.match(line):
                tail_lines.append(line)
            elif re.match(r"^\s*[0-9a-fA-F]+:", line):
                return decoded, ()
        if tail_sections != 1 or tail_headers != 1 or not tail_lines:
            return decoded, ()
        return "\n".join(lines[:pad_line] + tail_lines) + "\n", (pad_addr,)
    return decoded, ()


def restore_packed_config(disassembly: str, data: bytes, elf: Path, objdump: str,
                          tool_output: Callable[[list[str]], str],
                          raw_body: Callable[..., str],
                          error: type[Exception]) -> str:
    """Raw-decode every present reviewed body, even when its first ENTRY is already readable.

    Per-symbol extraction avoids linker padding and a preceding body's odd length changing the
    decoder's alignment. Missing symbols remain the main checker's required-inventory failure.
    The result contains ordinary ENTRY instructions, never a packed-prologue acceptance marker.
    """
    lines = disassembly.splitlines(keepends=True)
    blocks = []
    seen = set()
    for start, line in enumerate(lines):
        header = _FUNCTION.match(line)
        if not header or header.group(2) not in CONFIG_PACKED_SYMBOLS:
            continue
        name = header.group(2)
        if name in seen:
            raise error(f"packed config {name}: duplicate application function")
        seen.add(name)
        end = next((index for index in range(start + 1, len(lines))
                    if _FUNCTION.match(lines[index]) or _SECTION.match(lines[index])), len(lines))
        blocks.append((start, end, name, int(header.group(1), 16)))
    if not blocks:
        return disassembly
    targets: dict[int, set[str]] = {}
    for line in lines:
        if (target := _FUNCTION.match(line)):
            targets.setdefault(int(target.group(1), 16), set()).add(target.group(2))
    if not objdump.endswith("objdump"):
        raise error("packed config: cannot bind nm to the supplied objdump tool")
    nm = objdump[:-len("objdump")] + "nm"
    nm_text = tool_output([nm, "-n", "-S", "--defined-only", str(elf)])
    replacements = []
    with tempfile.TemporaryDirectory(prefix="daikin-stack-packed-config-") as temporary:
        for number, (start, end, name, address) in enumerate(blocks):
            try:
                first = next((_INSTRUCTION.match(line) for line in lines[start + 1:end]
                              if re.match(r"^\s*[0-9a-fA-F]+:", line)), None)
                if first is None or int(first.group(1), 16) != address:
                    raise error("first instruction is not at the exact function entry")
                code = _code(data, nm_text, _RAW_NAMES[name], address, error)
                mnemonic = (first.group(3) or "").strip()
                if len(first.group(2)) == 8 and (not mnemonic or _WORD.fullmatch(mnemonic)):
                    word = int(first.group(2), 16)
                    if (word != int.from_bytes(code[:4], "little")
                            or mnemonic and word != int(_WORD.fullmatch(mnemonic).group(1), 16)):
                        raise error("packed first word disagrees with ELF bytes")
                else:
                    entry = _ENTRY.fullmatch(mnemonic)
                    frame = (int.from_bytes(code[:3], "little") >> 12) * 8
                    if (len(first.group(2)) != 6 or entry is None
                            or int(entry.group(1), 0) != frame
                            or int(first.group(2), 16) not in
                            (int.from_bytes(code[:3], "little"), int.from_bytes(code[:3], "big"))):
                        raise error("wrong first prologue before raw body decoding")
                if end < len(lines) and (following := _FUNCTION.match(lines[end])):
                    if int(following.group(1), 16) < address + len(code):
                        raise error("nested symbol overlaps the complete function")
                raw_file = Path(temporary) / f"config-{number}.raw"
                raw_file.write_bytes(code)
                decoded = tool_output([objdump, "-D", "-b", "binary", "-m", "xtensa",
                                       f"--adjust-vma=0x{address:x}", str(raw_file)])
                skipped_zero_pads: tuple[int, ...] = ()
                if name in _ALIGNMENT_PACKED_SYMBOLS:
                    tail_file = Path(temporary) / f"config-{number}-tail.raw"
                    decoded, skipped_zero_pads = _resync_two_byte_zero_pad(
                        decoded, address, code, objdump, tool_output, tail_file)
                replacement = raw_body(decoded, address, code,
                                       allow_alignment=name in _ALIGNMENT_PACKED_SYMBOLS,
                                       skipped_zero_pads=skipped_zero_pads)
                first_line, newline, body = replacement.partition("\n")
                expected = f"{address:08x} <daik::hp_detect_run()>:"
                if first_line != expected or not newline:
                    raise error("raw body decoder returned an unexpected function identity")
                if any(_MOVSP.match((instruction.group(3) or "").strip())
                       for line in body.splitlines() if (instruction := _INSTRUCTION.match(line))):
                    raise error("unreviewed dynamic stack adjustment (movsp a1)")

                if name == "daik::do_detect(httpd_req*)":
                    def resolve(match: re.Match[str]) -> str:
                        target = int(match.group(2), 16)
                        if address <= target < address + len(code):
                            return match.group(0)
                        names = targets.get(target, set())
                        if len(names) != 1:
                            return match.group(0)
                        return match.group(1) + f"{target:x}" + " <" + next(iter(names)) + ">"

                    body = re.sub(
                        r"((?:call[0-9]+|j)\s+)((?:0x)?[0-9a-f]+)(?:\s+<[^\n]*>)?", resolve, body)
                replacements.append((start, end, f"{address:08x} <{name}>:\n" + body))
            except error as exc:
                raise error(f"packed config {name}: {exc}") from exc
    for start, end, replacement in reversed(replacements):
        lines[start:end] = [replacement]
    return "".join(lines)


def self_test(error: type[Exception], raw_body: Callable[..., str]) -> int:
    """Execute the production adapter against deterministic tools, without subprocess calls."""
    address = 0x42001000
    objdump = "xtensa-esp32s3-elf-objdump"
    elf = Path("fixture.elf")
    frame = 48
    code = bytes.fromhex("3661001df0")
    controls = 0

    def image(raw_name: str, body: bytes = code, info: int = 0x02, other: int = 0,
              flags: int = 6, size: int | None = None, duplicate: bool = False) -> bytes:
        names = b"\0.flash.text\0.symtab\0.strtab\0.shstrtab\0"
        strings = b"\0" + raw_name.encode("ascii") + b"\0"
        data = bytearray(52)

        def append(value: bytes) -> int:
            offset = len(data)
            data.extend(value)
            return offset

        code_offset = append(body)
        strings_offset = append(strings)
        names_offset = append(names)
        symbol = struct.pack("<IIIBBH", 1, address, len(body) if size is None else size, info, other, 1)
        symbols = bytes(16) + symbol + (symbol if duplicate else b"")
        symbols_offset = append(symbols)
        sections = [(0,) * 10,
                    (names.index(b".flash.text"), 1, flags, address, code_offset, len(body), 0, 0, 1, 0),
                    (names.index(b".symtab"), 2, 0, 0, symbols_offset, len(symbols), 3, 1, 4, 16),
                    (names.index(b".strtab"), 3, 0, 0, strings_offset, len(strings), 0, 0, 1, 0),
                    (names.index(b".shstrtab"), 3, 0, 0, names_offset, len(names), 0, 0, 1, 0)]
        section_offset = append(b"".join(struct.pack("<IIIIIIIIII", *section) for section in sections))
        identity = b"\x7fELF\x01\x01\x01" + bytes(9)
        data[:52] = struct.pack("<16sHHIIIIIHHHHHH", identity, 2, 94, 1, address,
                               0, section_offset, 0, 52, 0, 0, 40, len(sections), 4)
        return bytes(data)

    def exercise(name: str, *, data: bytes | None = None, standard: str | None = None,
                 nm: str | None = None, decoded: str | None = None,
                 tail_decoded: str | None = None, tail_address: int | None = None,
                 tail_body: bytes | None = None,
                 body: bytes = code, fail_tool: str = "") -> tuple[str, list[str]]:
        raw_name = _RAW_NAMES[name]
        if data is None:
            data = image(raw_name, body)
        if standard is None:
            word = int.from_bytes(body[:4], "little")
            standard = f"{address:08x} <{name}>:\n{address:x}: {word:08x}\n"
        if nm is None:
            nm = f"{address:08x} {len(body):08x} t {raw_name}\n"
        if decoded is None:
            decoded = (f"Disassembly of section .data:\n{address:08x} <.data>:\n"
                       f"{address:x}: {body[:3].hex()} entry a1, {frame}\n"
                       f"{address + 3:x}: 1df0 retw.n\n")
        calls = []

        def tool(arguments: list[str]) -> str:
            if arguments == ["xtensa-esp32s3-elf-nm", "-n", "-S", "--defined-only", str(elf)]:
                calls.append("nm")
                output = nm
            elif tail_decoded is not None and arguments[:-1] == [
                    objdump, "-D", "-b", "binary", "-m", "xtensa",
                    f"--adjust-vma=0x{tail_address:x}"]:
                assert Path(arguments[-1]).read_bytes() == tail_body
                calls.append("raw-tail")
                output = tail_decoded
            else:
                assert arguments[:-1] == [objdump, "-D", "-b", "binary", "-m", "xtensa",
                                          f"--adjust-vma=0x{address:x}"]
                assert Path(arguments[-1]).read_bytes() == body
                calls.append("raw")
                output = decoded
            if calls[-1] == fail_tool:
                raise error("injected tool failure")
            return output

        return restore_packed_config(standard, data, elf, objdump, tool, raw_body, error), calls

    # All exact bindings, not one representative with a namespace/clone wildcard.
    for name in CONFIG_PACKED_SYMBOLS:
        restored, calls = exercise(name)
        assert calls == ["nm", "raw"]
        assert restored.startswith(f"{address:08x} <{name}>:\n")
        assert "<daik::hp_detect_run()>" not in restored
        ordinary = f"{address:08x} <{name}>:\n{address:x}: 006136 entry a1, 48\n"
        assert exercise(name, standard=ordinary)[1] == ["nm", "raw"]

    name = "daik::set_wifi(httpd_req*)"
    raw_name = _RAW_NAMES[name]
    standard = f"{address:08x} <{name}>:\n{address:x}: 1d006136\n"
    nm = f"{address:08x} 00000005 t {raw_name}\n"
    raw = (f"Disassembly of section .data:\n{address:08x} <.data>:\n"
           f"{address:x}: 366100 entry a1, 48\n{address + 3:x}: 1df0 retw.n\n")

    def reject(label: str, expected: str, *, symbol: str = name, **options: object) -> None:
        nonlocal controls
        try:
            exercise(symbol, **options)
        except error as exc:
            assert expected in str(exc), (label, str(exc))
        else:
            raise AssertionError(f"packed config self-test accepted {label}")
        controls += 1

    reject("missing local nm", "local nm function", nm="")
    reject("duplicate local nm", "local nm function", nm=nm + nm)
    reject("global nm", "local nm function", nm=nm.replace(" t ", " T "))
    reject("data nm", "local nm function", nm=nm.replace(" t ", " D "))
    reject("nm clone", "local nm function", nm=nm.replace(raw_name, raw_name + "$isra$0"))
    reject("wrong nm address", "entry address/size", nm=nm.replace(f"{address:08x}", f"{address + 1:08x}"))
    reject("wrong nm size", "unique local ELF", nm=nm.replace("00000005", "00000004"))
    reject("wrong ELF symbol", "unique local ELF", data=image(raw_name + "$isra$0"))
    reject("global ELF symbol", "unique local ELF", data=image(raw_name, info=0x12))
    reject("non-function ELF symbol", "unique local ELF", data=image(raw_name, info=0x01))
    reject("hidden ELF symbol", "unique local ELF", data=image(raw_name, other=2))
    reject("duplicate ELF symbol", "unique local ELF", data=image(raw_name, duplicate=True))
    reject("non-executable section", "executable text", data=image(raw_name, flags=2))
    reject("non-allocated section", "executable text", data=image(raw_name, flags=4))
    reject("symbol beyond section", "executable text", data=image(raw_name, size=6),
           nm=nm.replace("00000005", "00000006"))
    reject("truncated ELF", "truncated ELF", data=image(raw_name)[:-1])
    reject("wrong ELF format", "ELF32 little-endian", data=b"bad" + image(raw_name)[3:])
    reject("wrong ELF machine", "Xtensa executable", data=image(raw_name)[:18] + b"\x03\0" + image(raw_name)[20:])
    wrong = bytes.fromhex("3561001df0")
    reject("wrong ELF ENTRY opcode", "ENTRY opcode", data=image(raw_name, wrong), body=wrong)
    zero = bytes.fromhex("3601001df0")
    reject("zero frame", "empty first stack frame", data=image(raw_name, zero), body=zero)
    reject("wrong first address", "exact function entry", standard=standard.replace(f"\n{address:x}:", f"\n{address + 1:x}:"))
    reject("wrong first word", "packed first word", standard=standard.replace("1d006136", "1d006137"))
    reject("wrong word mnemonic", "packed first word", standard=standard.replace("1d006136\n", "1d006136 .word 0x1d006137\n"))
    reject("wrong first mnemonic", "first prologue", standard=standard.replace("1d006136", "366100 nop"))
    reject("wrong ordinary first bytes", "first prologue", standard=standard.replace("1d006136", "356100 entry a1, 48"))
    reject("missing first line", "exact function entry", standard=standard.split("\n")[0] + "\n")
    reject("duplicate display symbol", "duplicate application", standard=standard + standard)
    reject("nested next symbol", "nested symbol", standard=standard + f"{address + 4:x} <unrelated()>:\n")
    reject("wrong raw start", "raw function entry", decoded=raw.replace(f"{address:08x} <.data>", f"{address + 1:08x} <.data>"))
    reject("raw byte drift", "instruction bytes disagree", decoded=raw.replace("1df0", "1cf0"))
    reject("raw gap", "invalid raw instruction", decoded=raw.replace(f"{address + 3:x}:", f"{address + 4:x}:"))
    reject("raw overlap", "invalid raw instruction", decoded=raw.replace(f"{address + 3:x}:", f"{address + 2:x}:"))
    reject("raw truncated tail", "complete function", decoded=raw.split(f"{address + 3:x}:")[0])
    reject("raw data directive", "invalid raw instruction", decoded=raw.replace("retw.n", ".word 0xf01d"))
    reject("raw invalid opcode", "invalid raw instruction", decoded=raw.replace("retw.n", "ill.n"))
    reject("raw wrong ENTRY", "ENTRY disagrees", decoded=raw.replace("a1, 48", "a1, 64"))
    reject("raw wrong section", "raw disassembly section", decoded=raw.replace("section .data:", "section .text:"))
    reject("duplicate raw header", "duplicate raw function", decoded=raw + f"{address:08x} <.data>:\n")
    for failing in ("nm", "raw"):
        reject("failed " + failing, "injected tool failure", fail_tool=failing)
    dynamic = bytes.fromhex("3661001018001df0")
    dynamic_raw = (f"Disassembly of section .data:\n{address:08x} <.data>:\n"
                   f"{address:x}: 366100 entry a1, 48\n"
                   f"{address + 3:x}: 101800 movsp a1, a8\n{address + 6:x}: 1df0 retw.n\n")
    reject("hidden interior MOVSP", "dynamic stack adjustment", body=dynamic, decoded=dynamic_raw)
    padded = bytes.fromhex("3661008600000000001df0")
    padded_raw = (f"Disassembly of section .data:\n{address:08x} <.data>:\n"
                  f"{address:x}: 366100 entry a1, 48\n{address + 3:x}: 860000 j 0x{address + 9:x}\n"
                  f"{address + 6:x}: 000000 ill\n{address + 9:x}: 1df0 retw.n\n")
    for aligned in sorted(_ALIGNMENT_PACKED_SYMBOLS):
        restored, _ = exercise(aligned, body=padded, decoded=padded_raw)
        assert "ill" not in restored and "entry a1, 48" in restored and "retw.n" in restored
    reject("alignment for another symbol", "invalid raw instruction", body=padded, decoded=padded_raw)
    for label, expected, changed in (
        ("reachable zero word", "unconditional jump", padded_raw.replace(" j 0x", " beqz a8, 0x")),
        ("target inside zero word", "lacks a decoded instruction",
         padded_raw.replace(f"j 0x{address + 9:x}", f"j 0x{address + 7:x}")),
        ("computed jump around zero word", "unreviewed control flow",
         padded_raw.replace("retw.n", "jx a8")),
        ("unknown opcode", "invalid raw instruction", padded_raw.replace("ill", "unknown")),
    ):
        reject(label, expected, symbol=_FAULT_UNIT_STATUS, body=padded, decoded=changed)
    # Two-byte zero alignment padding after retw.n before a branch target (resynced fail-closed).
    two_pad = bytes.fromhex("366100163a021df000008600000000001df0")
    two_pad_raw = (
        f"Disassembly of section .data:\n{address:08x} <.data>:\n"
        f"{address:x}: 366100 entry a1, 48\n"
        f"{address + 3:x}: 163a02 beqz a10, 0x{address + 10:x}\n"
        f"{address + 6:x}: 1df0 retw.n\n"
        f"{address + 8:x}: 000086 mul16u a0, a0, a0\n"
        f"{address + 11:x}: 0000 nop\n"
        f"{address + 13:x}: 000000 ill\n"
        f"{address + 16:x}: 1df0 retw.n\n"
    )
    two_pad_tail = (
        f"Disassembly of section .data:\n{address + 10:08x} <.data>:\n"
        f"{address + 10:x}: 860000 j 0x{address + 16:x}\n"
        f"{address + 13:x}: 000000 ill\n"
        f"{address + 16:x}: 1df0 retw.n\n"
    )
    for aligned in sorted(_ALIGNMENT_PACKED_SYMBOLS):
        restored, calls = exercise(
            aligned, body=two_pad, decoded=two_pad_raw,
            tail_decoded=two_pad_tail, tail_address=address + 10, tail_body=two_pad[10:])
        assert calls == ["nm", "raw", "raw-tail"]
        assert "mul16u" not in restored and "ill" not in restored
        assert f"{address + 10:x}: 860000 j 0x{address + 16:x}" in restored
    reject("two-byte pad for another symbol", "invalid raw instruction",
           body=two_pad, decoded=two_pad_raw)
    reject("two-byte pad after non-terminator", "unconditional jump",
           symbol=_FAULT_UNIT_STATUS,
           body=bytes.fromhex("366100163a023df000008600000000001df0"),
           decoded=two_pad_raw.replace("1df0 retw.n\n", "3df0 nop.n\n", 1))
    reject("two-byte pad with hidden movsp in tail", "dynamic stack adjustment",
           symbol=_FAULT_UNIT_STATUS,
           body=bytes.fromhex("366100163a021df000001018001df0"),
           decoded=(
               f"Disassembly of section .data:\n{address:08x} <.data>:\n"
               f"{address:x}: 366100 entry a1, 48\n"
               f"{address + 3:x}: 163a02 beqz a10, 0x{address + 10:x}\n"
               f"{address + 6:x}: 1df0 retw.n\n"
               f"{address + 8:x}: 000010 mul16u a0, a0, a0\n"
               f"{address + 11:x}: 1800 nop\n"
               f"{address + 13:x}: 1df0 retw.n\n"
           ),
           tail_decoded=(
               f"Disassembly of section .data:\n{address + 10:08x} <.data>:\n"
               f"{address + 10:x}: 101800 movsp a1, a8\n"
               f"{address + 13:x}: 1df0 retw.n\n"
           ),
           tail_address=address + 10,
           tail_body=bytes.fromhex("1018001df0"))
    reject("two-byte pad with unexpected tail function header", "unconditional jump",
           symbol=_FAULT_UNIT_STATUS,
           body=two_pad,
           decoded=two_pad_raw,
           tail_decoded=two_pad_tail + f"{address + 16:08x} <extra>:\n",
           tail_address=address + 10,
           tail_body=two_pad[10:])
    for label, expected, kwargs in (
        ("two-byte pad without allow_alignment", "unreviewed two-byte zero alignment",
         {"allow_alignment": False, "skipped_zero_pads": (address + 8,)}),
        ("two-byte pad on non-zero ELF bytes", "disagrees with ELF",
         {"allow_alignment": True, "skipped_zero_pads": (address + 8,),
          "code": bytes.fromhex("366100163a021df000018600000000001df0")}),
        ("two-byte pad without branch target", "precede a branch target",
         {"allow_alignment": True, "skipped_zero_pads": (address + 8,),
          "decoded": (
              f"Disassembly of section .data:\n{address:08x} <.data>:\n"
              f"{address:x}: 366100 entry a1, 48\n"
              f"{address + 3:x}: 163a02 beqz a10, 0x{address + 6:x}\n"
              f"{address + 6:x}: 1df0 retw.n\n"
              f"{address + 10:x}: 860000 j 0x{address + 16:x}\n"
              f"{address + 13:x}: 000000 ill\n"
              f"{address + 16:x}: 1df0 retw.n\n"
          )}),
    ):
        try:
            raw_body(
                kwargs.get("decoded", (
                    f"Disassembly of section .data:\n{address:08x} <.data>:\n"
                    f"{address:x}: 366100 entry a1, 48\n"
                    f"{address + 3:x}: 163a02 beqz a10, 0x{address + 10:x}\n"
                    f"{address + 6:x}: 1df0 retw.n\n"
                    f"{address + 10:x}: 860000 j 0x{address + 16:x}\n"
                    f"{address + 13:x}: 000000 ill\n"
                    f"{address + 16:x}: 1df0 retw.n\n"
                )),
                address,
                kwargs.get("code", two_pad),
                allow_alignment=kwargs["allow_alignment"],
                skipped_zero_pads=kwargs["skipped_zero_pads"],
            )
        except error as exc:
            assert expected in str(exc), (label, str(exc))
            controls += 1
        else:
            raise AssertionError(f"raw_body accepted {label}")
    assert restore_packed_config("", b"", elf, objdump, lambda _: "", raw_body, error) == ""
    return controls
