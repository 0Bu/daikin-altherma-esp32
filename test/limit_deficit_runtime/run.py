#!/usr/bin/env python3
"""Compile and run main/limit_deficit_store.cpp directly with host stubs and controls."""
from pathlib import Path
import argparse
import os
import shlex
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--root', type=Path, default=HERE.parents[1])
parser.add_argument('--sanitizer', choices=['none', 'undefined'], default='none')
args = parser.parse_args()
ROOT = args.root.resolve()
STORE = ROOT / 'main/limit_deficit_store.cpp'
STUBS = ROOT / 'test/heater_context_runtime/stubs'
if not STORE.is_file() or not STUBS.is_dir():
    raise RuntimeError('--root must contain main/limit_deficit_store.cpp and stubs')

compiler = shlex.split(os.environ.get('CXX', 'c++'))
flags = ['-std=c++17', '-O1', '-g', '-Wall', '-Wextra', '-Werror',
         '-I', str(STUBS), '-I', str(ROOT / 'main')]
if args.sanitizer == 'undefined':
    flags += ['-fsanitize=undefined', '-fno-sanitize-recover=all', '-fno-omit-frame-pointer']


def build_and_run(store_src: Path, workdir: Path, expect_pass: bool = True, label: str = 'production'):
    workdir.mkdir(parents=True, exist_ok=True)
    binary = workdir / 'runtime'
    cmd = compiler + flags + [str(store_src), str(HERE / 'fixture.cpp'), '-o', str(binary)]
    res = subprocess.run(cmd, cwd=ROOT, text=True, capture_output=True)
    if res.returncode != 0:
        raise RuntimeError(f'build failed ({label}):\n{res.stdout}\n{res.stderr}')

    cases = [
        ['bootstrap_and_settle'],
        ['corrupt_and_torn'],
        ['reset_fence_and_forget'],
        ['hot_pool_and_erase_protect'],
    ]
    flash_bin = workdir / 'flash.bin'
    seq = cases + [['reboot_write', str(flash_bin)], ['reboot_restore', str(flash_bin)]]
    all_ok = True
    for argv in seq:
        run = subprocess.run([str(binary)] + argv, cwd=ROOT, text=True, capture_output=True)
        if run.returncode != 0:
            all_ok = False
            if expect_pass:
                raise RuntimeError(f'{label} {argv} failed:\n{run.stdout}\n{run.stderr}')
        elif expect_pass:
            print(run.stdout.strip())
    if not expect_pass and all_ok:
        raise RuntimeError(f'negative control {label} unexpectedly passed!')


with tempfile.TemporaryDirectory(prefix='daikin-limit-deficit-rt-') as td:
    tmp = Path(td)
    build_and_run(STORE, tmp / 'prod', expect_pass=True, label='production')

    # Source-bound negative controls against real main/limit_deficit_store.cpp.
    src_text = STORE.read_text()
    mutations = [
        ('drop-incomplete-flag', 's_ld_flags |= lh::Incomplete | lh::Loss | extra;', 's_ld_flags |= extra;'),
        ('drop-erase-protection', 'return LimitDeficitErasePermission::Protected;', 'return LimitDeficitErasePermission::Allowed;'),
        ('skip-fence-retirement', 'retirement->identity', 'lh::Identity{}'),
    ]
    for name, old, new in mutations:
        if src_text.count(old) == 0:
            raise RuntimeError(f'control anchor missing in limit_deficit_store.cpp: {old}')
        mdir = tmp / ('mut_' + name)
        mdir.mkdir(parents=True, exist_ok=True)
        mut_src = mdir / 'limit_deficit_store.cpp'
        mut_src.write_text(src_text.replace(old, new))
        build_and_run(mut_src, mdir, expect_pass=False, label='control:' + name)
        print(f'limit_deficit_runtime control detected: {name}')
