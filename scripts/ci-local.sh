#!/bin/bash
# Local pre-push checks: tsc + unit + integration + e2e.
# Rust checks (cargo test / clippy) live in .github/workflows/ci.yml only;
# they are intentionally not run here so the gate stays fast and does not
# require a writable cargo registry on every dev machine.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== tsc =="
npx tsc --noEmit

echo "== unit =="
npm run test:unit

echo "== integration =="
npm run test:integration

echo "== e2e =="
# Deterministic suites (mocked CLI smoke + ephemeral-port test server),
# so the chain covers every suite a bare `vitest run` would.
npx vitest run tests/e2e/

echo "OK — tsc + unit + integration + e2e."
