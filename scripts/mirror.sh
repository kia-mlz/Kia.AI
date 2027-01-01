#!/bin/sh
# Update the local bare mirror of Kia.AI from GitHub.
#
# Environment overrides:
#   KIA_MIRROR_REMOTE  source repository (default: https://github.com/kia-mlz/Kia.AI.git)
#   KIA_MIRROR_DIR     mirror folder (default: $HOME/.kia/mirror/Kia.AI.git)
#   KIA_MIRROR_LOG     log file (default: $HOME/.kia/mirror.log)
set -eu

REMOTE="${KIA_MIRROR_REMOTE:-https://github.com/kia-mlz/Kia.AI.git}"
MIRROR="${KIA_MIRROR_DIR:-$HOME/.kia/mirror/Kia.AI.git}"
LOG="${KIA_MIRROR_LOG:-$HOME/.kia/mirror.log}"
GIT="${GIT:-/usr/bin/git}"

mkdir -p "$(dirname "$MIRROR")" "$(dirname "$LOG")"
: >"$LOG"
echo "mirror start $(date -u '+%Y-%m-%dT%H:%M:%SZ') remote=$REMOTE dir=$MIRROR" >>"$LOG"

# The macOS LaunchAgent updates the mirror first, then runs this script from
# the mirror's main branch. It sets KIA_MIRROR_SKIP_FETCH=1 to avoid a second
# fetch.
if [ "${KIA_MIRROR_SKIP_FETCH:-0}" != "1" ]; then
  if [ ! -d "$MIRROR" ]; then
    "$GIT" clone --mirror "$REMOTE" "$MIRROR" >>"$LOG" 2>&1
  else
    "$GIT" --git-dir="$MIRROR" remote set-url origin "$REMOTE"
    "$GIT" --git-dir="$MIRROR" remote update --prune >>"$LOG" 2>&1
  fi
fi

head="$( "$GIT" --git-dir="$MIRROR" rev-parse refs/heads/main 2>/dev/null || true )"
echo "mirror done main=$head" >>"$LOG"
