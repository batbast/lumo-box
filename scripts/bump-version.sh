#!/bin/bash
# Pre-commit hook (run through prek, see .pre-commit-config.yaml).
# Bumps the version in package.json on every commit so each build is
# identifiable: /health, /metrics and the UI header show the running
# version, and a stale process is obvious when the number is behind HEAD.
#
# Format follows the dev-track convention already used by semantic-release
# on the dev branch: 1.1.0 -> 1.1.1-dev.1 -> 1.1.1-dev.2 ... The -dev.N
# suffix is what src/app/updates.ts reads to decide the update track, so a
# local build never looks like a released version. semantic-release
# overwrites the version with the real release number at release time.

set -euo pipefail
cd "$(dirname "$0")/.."

# shellcheck disable=SC2016  # JS template literals are meant to stay single-quoted
node --input-type=module -e '
import { readFileSync, writeFileSync } from "fs";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const m = /^(\d+)\.(\d+)\.(\d+)(?:-dev\.(\d+))?$/.exec(pkg.version);
if (!m) {
  console.error(`bump-version: unexpected version "${pkg.version}"`);
  process.exit(1);
}
let [, major, minor, patch, pre] = m;
if (pre === undefined) {
  patch = String(Number(patch) + 1);
  pre = "0";
}
pkg.version = `${major}.${minor}.${patch}-dev.${Number(pre) + 1}`;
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
