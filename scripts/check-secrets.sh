#!/usr/bin/env bash
set -euo pipefail
# Official Gitleaks release, pinned archive hash. No production secrets are required.
version=8.30.1
archive="gitleaks_${version}_linux_x64.tar.gz"
expected=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
task_tmp=$(mktemp -d)
trap 'rm -rf "$task_tmp"' EXIT
curl --fail --silent --show-error --location "https://github.com/gitleaks/gitleaks/releases/download/v${version}/${archive}" --output "$task_tmp/$archive"
printf '%s  %s\n' "$expected" "$task_tmp/$archive" | sha256sum --check --status
tar -xzf "$task_tmp/$archive" -C "$task_tmp" gitleaks
"$task_tmp/gitleaks" git . --redact --no-banner
