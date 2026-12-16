#!/usr/bin/env bash
# Deploy news.e-accs.com from your machine (deploy/README.md). The server side is deploy/remote.sh, sent over ssh.
#   deploy/update.sh               deploy origin/main after isolated local release checks
#   deploy/update.sh <commit>      deploy that pushed commit instead
#   deploy/update.sh --rollback [<commit>]   switch back to the previous build (or that one)
#   deploy/update.sh --status      the live build, the services, the last deploys
#   deploy/update.sh --stats [7|30|90]   the site's own page views and interactions (default 30 days)
# HOST is the ssh host alias and DEPLOY_TARGET how it runs the site (systemd or launchd). With neither set, this
# machine's git config names the current origin (eacc.deployHost, eacc.deployTarget); else dmit over systemd.
# Release checks cannot be skipped. When the server's worker is WORKER_ROLE=core, MODELS_UPDATE must name a command
# that switches the separate models worker to a commit (called with its sha); deploys and rollbacks call it once live.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# The git config stays on this machine (never committed) and is shared by the repository's worktrees.
if [ -z "${HOST:-}" ] && [ -z "${DEPLOY_TARGET:-}" ]; then
  HOST=$(git -C "$HERE" config --get eacc.deployHost || true)
  DEPLOY_TARGET=$(git -C "$HERE" config --get eacc.deployTarget || true)
fi
HOST=${HOST:-dmit}
DEPLOY_TARGET=${DEPLOY_TARGET:-systemd}

# The launchd origin has its own native build/switch/rollback implementation.
# Keep the same main ancestry, live baseline and verification checks for both origins.
remote() {
  case "$DEPLOY_TARGET" in
    systemd) ssh -x "$HOST" "bash -s -- $*" <"$HERE/remote.sh" ;;
    launchd)
      case "$1" in
        status) ssh -x "$HOST" '~/eacc-site/bin/update --status' ;;
        deploy) ssh -x "$HOST" "~/eacc-site/bin/update $2" ;;
        rollback)
          [[ -z "${2:-}" || "$2" =~ ^[0-9a-f]{40}$ ]] || return 1
          ssh -x "$HOST" "~/eacc-site/bin/update --rollback ${2:-}" ;;
        # Read-only, from the live build with the service's own Node and environment; days checked by the caller.
        stats) ssh -x "$HOST" 'cd ~/eacc-site/current && /opt/homebrew/opt/node@24/bin/node --env-file="$HOME/.config/eacc-site/env" scripts/site-stats.ts '"$2" ;;
        *) echo "unsupported launchd operation: $1" >&2; return 1 ;;
      esac ;;
    *) echo "unknown DEPLOY_TARGET" >&2; return 1 ;;
  esac
}
# The two workers share one database and must run the same build (docs/deploy.md).
models_needed() {
  [ "$(remote status | sed -n 's/^==> worker role: //p')" = core ] || return 1
  [ -n "${MODELS_UPDATE:-}" ] || { echo "error: $HOST runs WORKER_ROLE=core; set MODELS_UPDATE to the command that switches the models worker" >&2; exit 1; }
}
models_follow() {
  local live; live=$(remote status | sed -n 's/^==> live: //p')
  echo "switching the models worker to $live"
  "$MODELS_UPDATE" "$live" || { echo "error: the server is live on $live but the models worker did not switch; rerun: $MODELS_UPDATE $live" >&2; exit 1; }
}

case "${1:-}" in
  --status) remote status; exit ;;
  --stats)
    # Checked here: the days become part of a command line run on the server.
    days=${2:-30}
    [[ $days =~ ^(7|30|90)$ ]] || { echo "error: --stats takes 7, 30 or 90 days, got '$days'" >&2; exit 1; }
    remote stats "$days"; exit ;;
  --rollback) if models_needed; then remote rollback "${2:-}"; models_follow; else remote rollback "${2:-}"; fi; exit ;;
  -*) sed -n '2,11p' "$0"; exit 1 ;;
esac

git -C "$HERE" fetch -q origin
sha=$(git -C "$HERE" rev-parse --verify "${1:-origin/main}^{commit}")
git -C "$HERE" merge-base --is-ancestor "$sha" origin/main || { echo "error: $sha is not on origin/main; push it first" >&2; exit 1; }
[ "$(git -C "$HERE" rev-parse HEAD)" = "$sha" ] || echo "note: deploying $(git -C "$HERE" log --oneline -1 "$sha"), not your HEAD"

split=false; models_needed && split=true
base=$(remote status | sed -n 's/^==> live: //p')
[[ "$base" =~ ^[0-9a-f]{40}$ ]] || { echo "error: cannot identify the previous release for migration validation" >&2; exit 1; }
# VERIFY_RUNNER swaps in another command with verify.sh's arguments, such as a faster machine's wrapper.
"${VERIFY_RUNNER:-$HERE/verify.sh}" "$sha" "$base"

echo "deploying $(git -C "$HERE" log --oneline -1 "$sha") to $HOST"
remote deploy "$sha"
if $split; then models_follow; fi
