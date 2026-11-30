# Vendored web minifiers

These two pure-Python modules are used only while building the embedded dashboard:

- `rjsmin.py` 1.2.4
- `rcssmin.py` 1.2.1

Both are Copyright 2011-2025 André Malo or his licensors under Apache-2.0 (`LICENSE`). They are
vendored so the pinned ESP-IDF container builds offline without Node or runtime package
installation, trying their optional C extensions first and falling back to Python otherwise.

## Asset gzip encoder

`zopfli/` contains the unmodified gzip-only C sources and Apache-2.0 `COPYING` from
[Google Zopfli 1.0.3](https://github.com/google/zopfli/tree/bd64b2f0553d4f1ef4e6627647c5d9fc8c71ffc0),
tag `zopfli-1.0.3`, commit `bd64b2f0553d4f1ef4e6627647c5d9fc8c71ffc0`.
`zopfli/UPSTREAM.json` records the source archive and file hashes. PNG code, the upstream CLI, the
zlib container and the unused library dispatcher are omitted; no generated binaries are vendored.

The firmware build (`main/CMakeLists.txt`) selects Zopfli with five iterations for **all** embedded
gzipped web assets (`index.html.gz`, the five `UI_LOCALE_PACK_FILES` packs, `setup.html.gz`,
`favicon.ico.gz` and `mcp.html.gz`) as well as the twelve build-time `locale-source-*.js.gz`
quality-check artifacts. The Python adapter compiles its stdin/stdout helper via native `cc`
(`HOST_CC` overrides), without package installation or network access, and publishes atomically
into a private temporary cache keyed by source/adapter hashes, compiler identity, options and
platform (`WEB_ASSET_CACHE_DIR` overrides). Each emitted gzip has zero timestamp, no filename, OS
byte `255` and a verified exact decode. Standalone CLI runs of `minify_and_gzip.py` and
`minify_js_and_gzip.py` default to `zlib` (no native compiler needed) unless `--gzip-encoder
zopfli` is passed (`minify_and_gzip.py` also requires `--zopfli-iterations 5`);
`build_locale_bundle.py` has no `--gzip-encoder` flag and always uses Zopfli (five iterations,
requiring native `cc` when building packs).

## Browser decoder

`../lzma1_decoder.js` is a first-party, pure-TypedArray standalone LZMA1 decoder with strict
13-byte header and bounds checks and zero globals. `pack_startup_script.py` and
`build_locale_bundle.py` use Python's standard-library LZMA encoder and embed this decoder in the
dashboard and the four cognate locale packs (`de` is served as plain gzipped JavaScript). The
[architecture reference](../../../docs/ARCHITECTURE.md#http-and-browser-transport) owns the delivery
and resource bounds.
