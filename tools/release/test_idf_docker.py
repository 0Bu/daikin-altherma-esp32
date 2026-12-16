#!/usr/bin/env python3
"""Offline contract tests for scripts/idf-docker.sh host cache wiring and fail-closed guards."""

import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]


class IdfDockerWrapperTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="daikin-idf-docker-test-")
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.repo = self.root / "repo"
        (self.repo / "scripts").mkdir(parents=True)
        (self.repo / ".github" / "workflows").mkdir(parents=True)
        for rel in ("scripts/idf-docker.sh", "scripts/idf-version.sh", "esp-idf-toolchain.txt"):
            target = self.repo / rel
            shutil.copyfile(ROOT / rel, target)
            if rel.endswith(".sh"):
                target.chmod(0o755)
        self.home = self.root / "home"
        self.home.mkdir()
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.log = self.root / "docker-argv.json"
        fake_docker = self.bin / "docker"
        fake_docker.write_text(
            "#!/usr/bin/env python3\n"
            "import json, os, sys\n"
            "with open(os.environ['DOCKER_ARGV_LOG'], 'w', encoding='utf-8') as f:\n"
            "    json.dump(sys.argv[1:], f)\n"
        )
        fake_docker.chmod(0o755)

    def run_wrapper(self, *args, extra_env=None, strip_cache_env=True):
        env = {
            "PATH": f"{self.bin}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
            "HOME": str(self.home),
            "DOCKER_ARGV_LOG": str(self.log),
        }
        if not strip_cache_env:
            env.update(os.environ)
        if extra_env:
            for k, v in extra_env.items():
                if v is None:
                    env.pop(k, None)
                else:
                    env[k] = v
        if self.log.exists():
            self.log.unlink()
        return subprocess.run(
            ["bash", str(self.repo / "scripts/idf-docker.sh"), *args],
            cwd=self.repo,
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        )

    def read_docker_args(self):
        self.assertTrue(self.log.is_file(), "fake docker was not invoked")
        return json.loads(self.log.read_text(encoding="utf-8"))

    @staticmethod
    def pair_values(argv, flag):
        return [argv[i + 1] for i in range(len(argv) - 1) if argv[i] == flag]

    def test_default_mounts_private_ccache_and_component_cache(self):
        res = self.run_wrapper("idf.py", "build")
        self.assertEqual(res.returncode, 0, res.stderr)
        argv = self.read_docker_args()
        pin = (ROOT / "esp-idf-toolchain.txt").read_text(encoding="utf-8").strip()
        self.assertIn(f"ghcr.io/0bu/idf:{pin}", argv)

        expected_ccache = self.home / ".cache" / "daikin-altherma-esp32" / "ccache"
        expected_comp = self.home / ".cache" / "daikin-altherma-esp32" / "idf-components"
        self.assertTrue(expected_ccache.is_dir())
        self.assertTrue(expected_comp.is_dir())
        self.assertEqual(stat.S_IMODE(expected_ccache.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(expected_comp.stat().st_mode), 0o700)

        mounts = self.pair_values(argv, "-v")
        self.assertIn(f"{expected_ccache}:/ccache", mounts)
        self.assertIn(f"{expected_comp}:/idf-components", mounts)

        envs = set(self.pair_values(argv, "-e"))
        self.assertIn("IDF_CCACHE_ENABLE=1", envs)
        self.assertIn("CCACHE_DIR=/ccache", envs)
        self.assertIn("CCACHE_MAXSIZE=1.5G", envs)
        self.assertIn("CCACHE_COMPILERCHECK=content", envs)
        self.assertIn("CCACHE_BASEDIR=/project", envs)
        self.assertIn("IDF_COMPONENT_CACHE_PATH=/idf-components", envs)
        self.assertNotIn("CCACHE_DISABLE=1", envs)

    def test_existing_shared_caches_are_refused(self):
        cache = self.root / "shared"
        cache.mkdir()
        for setting in ("DAIKIN_CCACHE_DIR", "DAIKIN_IDF_COMPONENT_CACHE_DIR"):
            for mode in (0o775, 0o701, 0o740):
                with self.subTest(setting=setting, mode=oct(mode)):
                    cache.chmod(mode)
                    res = self.run_wrapper("idf.py", "build", extra_env={setting: str(cache)})
                    self.assertEqual(res.returncode, 2, res.stderr)
                    self.assertIn("must be private", res.stderr)
                    self.assertFalse(self.log.exists())
                    self.assertEqual(stat.S_IMODE(cache.stat().st_mode), mode)

    def test_incomplete_owner_cache_permissions_are_refused(self):
        cache = self.root / "private"
        cache.mkdir()
        self.addCleanup(cache.chmod, 0o700)
        for setting in ("DAIKIN_CCACHE_DIR", "DAIKIN_IDF_COMPONENT_CACHE_DIR"):
            for mode in (0o300, 0o500, 0o600):
                with self.subTest(setting=setting, mode=oct(mode)):
                    cache.chmod(mode)
                    res = self.run_wrapper("idf.py", "build", extra_env={setting: str(cache)})
                    self.assertEqual(res.returncode, 2, res.stderr)
                    self.assertFalse(self.log.exists())
                    self.assertEqual(stat.S_IMODE(cache.stat().st_mode), mode)

    def test_relative_xdg_cache_home_uses_home_default(self):
        res = self.run_wrapper("idf.py", "build", extra_env={"XDG_CACHE_HOME": "relative"})
        self.assertEqual(res.returncode, 0, res.stderr)
        mounts = self.pair_values(self.read_docker_args(), "-v")
        parent = self.home / ".cache" / "daikin-altherma-esp32"
        self.assertIn(f"{parent}/ccache:/ccache", mounts)
        self.assertIn(f"{parent}/idf-components:/idf-components", mounts)

    def test_ccache_disable_and_idf_ccache_zero_omit_mounts(self):
        for extra in ({"CCACHE_DISABLE": "1"}, {"IDF_CCACHE_ENABLE": "0"}, {"DAIKIN_IDF_CCACHE": "0"}):
            with self.subTest(extra=extra):
                res = self.run_wrapper("idf.py", "build", extra_env=extra)
                self.assertEqual(res.returncode, 0, res.stderr)
                argv = self.read_docker_args()
                mounts = self.pair_values(argv, "-v")
                self.assertFalse(any(m.endswith(":/ccache") or m.endswith(":/idf-components") for m in mounts))
                envs = set(self.pair_values(argv, "-e"))
                self.assertIn("CCACHE_DISABLE=1", envs)
                self.assertIn("IDF_CCACHE_ENABLE=0", envs)
                self.assertNotIn("IDF_CCACHE_ENABLE=1", envs)

    def test_verify_reproducible_arg_and_nested_shell_disable_cache(self):
        cases = [
            ("scripts/ci-build-all.sh", "--verify-reproducible"),
            ("bash", "-ec", 'exec scripts/ci-build-all.sh --verify-reproducible --source-sha "abc"'),
        ]
        for args in cases:
            with self.subTest(args=args):
                res = self.run_wrapper(*args)
                self.assertEqual(res.returncode, 0, res.stderr)
                argv = self.read_docker_args()
                mounts = self.pair_values(argv, "-v")
                self.assertFalse(any(m.endswith(":/ccache") or m.endswith(":/idf-components") for m in mounts))
                envs = set(self.pair_values(argv, "-e"))
                self.assertIn("CCACHE_DISABLE=1", envs)
                self.assertIn("IDF_CCACHE_ENABLE=0", envs)

    def test_rejects_symlink_relative_and_traversal_cache_paths(self):
        symlink_target = self.root / "real-target"
        symlink_target.mkdir()
        link_path = self.root / "symlink-cache"
        link_path.symlink_to(symlink_target)

        default_parent = self.home / ".cache" / "daikin-altherma-esp32"
        default_parent.mkdir(parents=True)
        (default_parent / "ccache").symlink_to(symlink_target)

        res = self.run_wrapper("idf.py", "build")
        self.assertEqual(res.returncode, 2)
        self.assertFalse(self.log.exists(), "docker must not run when default cache is a symlink")
        (default_parent / "ccache").unlink()

        for bad in ("relative/cache", "/tmp/../escape", str(link_path), str(link_path / "nested")):
            with self.subTest(bad=bad):
                res = self.run_wrapper("idf.py", "build", extra_env={"DAIKIN_CCACHE_DIR": bad})
                self.assertEqual(res.returncode, 2)
                self.assertFalse(self.log.exists(), f"docker ran for unsafe DAIKIN_CCACHE_DIR={bad}")

    def test_respects_custom_ccache_dir_and_maxsize(self):
        custom_ccache = self.root / "custom-ccache"
        custom_comp = self.root / "custom-comp"
        res = self.run_wrapper(
            "idf.py",
            "build",
            extra_env={
                "DAIKIN_CCACHE_DIR": str(custom_ccache),
                "DAIKIN_IDF_COMPONENT_CACHE_DIR": str(custom_comp),
                "CCACHE_MAXSIZE": "3G",
            },
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        argv = self.read_docker_args()
        mounts = self.pair_values(argv, "-v")
        self.assertIn(f"{custom_ccache}:/ccache", mounts)
        self.assertIn(f"{custom_comp}:/idf-components", mounts)
        envs = set(self.pair_values(argv, "-e"))
        self.assertIn("CCACHE_MAXSIZE=3G", envs)


if __name__ == "__main__":
    unittest.main()
