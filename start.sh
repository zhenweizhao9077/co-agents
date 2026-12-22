#!/usr/bin/env bash
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
exec bash "$REPO_DIR/setup.sh" "$@"
