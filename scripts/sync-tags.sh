#!/usr/bin/env bash
# labschat: sync tags to the canonical set carried by our repo (origin).
#
# Origin holds only labschat's tag namespaces:
#   - product releases     vX.Y.Z
#   - upstream mirror tags  librechat-vX.Y.Z   (created by labschat-mirror-upstream)
#
# Raw upstream tags (plain v0.8.x from danny-avila/LibreChat) live on the
# `upstream` remote and collide with the product semver namespace, so we never
# want them locally. This script prunes any local tag absent from origin and
# fetches origin's full tag set — clearing that pollution and keeping the
# librechat-v* tags needed for `git merge librechat-vX.Y.Z` catch-ups.
#
# Usage: scripts/sync-tags.sh [remote]   (remote defaults to origin)
set -euo pipefail

REMOTE="${1:-origin}"

git fetch --prune --prune-tags --tags --force "$REMOTE"

echo
echo "Tags now tracked (newest first):"
git tag --sort=-v:refname | head -n 15
echo "Total: $(git tag | wc -l | tr -d ' ') tags"
