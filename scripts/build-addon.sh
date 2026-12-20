#!/usr/bin/env bash
#
# Build the native connector addon (crates/lumo-tools-core-napi) and copy
# it to build/Release/lumo-tools-core-napi.node.
#
# Uses cargo's default target dir unless CARGO_TARGET_DIR is set; the copy
# step resolves the built library via `cargo metadata`, so custom CARGO_HOME
# or CARGO_TARGET_DIR values (e.g. read-only default installs) just work.

set -euo pipefail

cd "$(dirname "$0")/.."

CRATE="crates/lumo-tools-core-napi/Cargo.toml"

cargo build --release --manifest-path "$CRATE"

# Resolve the built shared library from cargo metadata (source path +
# artifact location, independent of CARGO_TARGET_DIR).
lib_path=$(cargo metadata --format-version 1 --manifest-path "$CRATE" --no-deps |
  node -e '
    const meta = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const pkg = meta.packages.find((p) => p.name === "lumo-tools-core-napi");
    const name = process.platform === "win32" ? "lumo_tools_core_napi.dll"
      : process.platform === "darwin" ? "liblumo_tools_core_napi.dylib"
      : "liblumo_tools_core_napi.so";
    const hit = pkg.targets
      .filter((t) => t.crate_types.includes("cdylib"))
      .map((t) => require("path").join(meta.target_directory, "release", name))
      .find((p) => require("fs").existsSync(p));
    if (!hit) {
      console.error("built addon library not found");
      process.exit(1);
    }
    console.log(hit);
  ')

dest_dir="build/Release"
mkdir -p "$dest_dir"
cp "$lib_path" "$dest_dir/lumo-tools-core-napi.node"
echo "addon -> $dest_dir"