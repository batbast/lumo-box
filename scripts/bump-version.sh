#!/bin/bash
# Pre-commit hook (run through prek, see .pre-commit-config.yaml).
# Bumps the version in package.json on every commit so each build is
# identifiable: /health, /metrics and the UI header show the running
# version, and a stale process is obvious when the number is behind HEAD.
#
# Flat semver, one patch bump per commit: 1.1.0 -> 1.1.1 -> 1.1.2 ...
# semantic-release still owns the real release number (and the -dev.N
# prereleases it publishes from the dev branch); it rewrites package.json
# at release time, so local commits just keep the number moving forward.

set -euo pipefail
cd "$(dirname "$0")/.."

# shellcheck disable=SC2016  # JS template literals are meant to stay single-quoted
node --input-type=module -e '
import { readFileSync, writeFileSync } from "fs";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const m = /^(\d+)\.(\d+)\.(\d+)/.exec(pkg.version);
if (!m) {
  console.error(`bump-version: unexpected version "${pkg.version}"`);
  process.exit(1);
}
const [, major, minor, patch] = m;
pkg.version = `${major}.${minor}.${Number(patch) + 1}`;
writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n");
console.log(`bump-version: ${pkg.version}`);
'

# Stage it so the bumped version lands in the same commit.
git add package.json

# Keep package-lock.json in sync (its root "version" mirrors package.json);
# --package-lock-only touches no node_modules.
if grep -q '"version":' package-lock.json 2>/dev/null; then
  npm install --package-lock-only --no-audit --no-fund --silent
  git add package-lock.json
fi
