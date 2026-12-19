#!/usr/bin/env bash
# Build the Hermes web app and sync it into the dedicated Pages repo (default ~/gateway-site),
# served from its docs/ folder at https://haoming-chen2006.github.io/gateway/ (unlisted: noindex, no homepage link).
# Mirrors ~/paper-notes/scripts/deploy.sh, but never touches git unless asked.
#
# Usage: scripts/deploy-web.sh [--dry] [--commit] [--push]
#   (no flag)  build, sync web/dist -> $GATEWAY_SITE/docs/ (creates the folder if missing)
#   --dry      build and show what would change; writes nothing
#   --commit   also commit docs/ in the site repo (it must already be a git repo)
#   --push     also push (implies --commit)
# Env: GATEWAY_SITE (default ~/gateway-site). Last line: SYNCED, DRY_RUN, DEPLOYED <hash> or UNCHANGED.
set -euo pipefail

die() { echo "deploy-web: ERROR: $*" >&2; exit 1; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
WEB="$ROOT/web"
SITE="${GATEWAY_SITE:-$HOME/gateway-site}"
DRY=0; COMMIT=0; PUSH=0
for arg in "$@"; do
  case "$arg" in
    --dry) DRY=1 ;;
    --commit) COMMIT=1 ;;
    --push) COMMIT=1; PUSH=1 ;;
    *) die "unknown argument: $arg" ;;
  esac
done

echo "deploy-web: building"
node "$WEB/build.mjs"
[[ -f "$WEB/dist/index.html" ]] || die "web/dist/index.html missing"
grep -q 'name="robots" content="noindex' "$WEB/dist/index.html" || die "noindex meta missing from index.html"

if [[ $DRY == 1 ]]; then
  echo "deploy-web: dry run, would sync web/dist/ -> $SITE/docs/"
  if [[ -d "$SITE/docs" ]]; then rsync -ain --delete --exclude .nojekyll "$WEB/dist/" "$SITE/docs/" | head -40; fi
  echo "DRY_RUN"
  exit 0
fi

mkdir -p "$SITE/docs"
rsync -a --delete --exclude .nojekyll "$WEB/dist/" "$SITE/docs/"
touch "$SITE/docs/.nojekyll"
[[ -f "$SITE/README.md" ]] || printf '# gateway\n\nBuilt site for https://haoming-chen2006.github.io/gateway/ (source: ~/hermes-portal/web). Served from docs/.\n' > "$SITE/README.md"
echo "deploy-web: synced into $SITE/docs/"

if [[ $COMMIT == 0 ]]; then
  echo "SYNCED"
  exit 0
fi

git -C "$SITE" rev-parse --show-toplevel >/dev/null 2>&1 || die "$SITE is not a git repo (see docs/web-overlay.md for the one-time setup)"
cd "$SITE"
git add -A -- docs README.md
if git diff --cached --quiet; then
  echo "deploy-web: nothing changed"
  RESULT="UNCHANGED"
else
  git commit -q -m "gateway: deploy $(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || date +%Y%m%d-%H%M)"
  RESULT="DEPLOYED $(git rev-parse --short HEAD)"
fi
if [[ $PUSH == 1 ]]; then
  git push -q origin HEAD || die "push failed"
  echo "deploy-web: pushed"
fi
echo "$RESULT"
