#!/usr/bin/env bash
# Deploy or roll back exactly what the confirm dialog showed.
#
#   deploy.sh state <dir>
#       Two lines: a fingerprint of the checkout, and its branch@commit.
#   deploy.sh run <dir> <account id> <fingerprint> deploy|pages|rollback <name>
set -u

refuse() {
  echo "Refused: $1" >&2
  exit 1
}

# The config a build step redirects `wrangler deploy` to, if there is one.
redirected() {
  local target
  target=$(sed -n 's/.*"configPath"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' .wrangler/deploy/config.json 2>/dev/null)
  [ -n "$target" ] && echo ".wrangler/deploy/$target"
}

fingerprint() {
  {
    git rev-parse HEAD
    git status --porcelain
    git diff HEAD
    cat wrangler.toml wrangler.jsonc wrangler.json .wrangler/deploy/config.json "$(redirected)"
  } 2>/dev/null | sha256sum | cut -c1-16
}

# Every account_id that wrangler could read ahead of CLOUDFLARE_ACCOUNT_ID:
# the project's configs, and the Pages cache here or in a parent folder.
pinned_accounts() {
  local at=$PWD
  local files=(wrangler.toml wrangler.jsonc wrangler.json "$(redirected)")
  while :; do
    files+=("$at/node_modules/.cache/wrangler/pages.json" "$at/.wrangler/cache/pages.json")
    [ "$at" = / ] && break
    at=$(dirname "$at")
  done
  grep -shoE "[\"']?account_id[\"']?[[:space:]]*[:=][[:space:]]*[\"'][^\"']*[\"']" "${files[@]}" |
    sed -E "s/.*[:=][[:space:]]*[\"']([^\"']*)[\"']/\1/"
}

mode=$1
cd -- "$2" || refuse "cannot open $2"

if [ "$mode" = state ]; then
  fingerprint
  if commit=$(git rev-parse --short HEAD 2>/dev/null); then
    echo "$(git rev-parse --abbrev-ref HEAD)@$commit"
  else
    echo ""
  fi
  exit 0
fi

account=$3 expected=$4 kind=$5 name=$6
[ -n "$account" ] || refuse "no account"
[ "$(fingerprint)" = "$expected" ] || refuse "the checkout changed after you confirmed. Try again."
while IFS= read -r pinned; do
  [ -z "$pinned" ] || [ "$pinned" = "$account" ] ||
    refuse "this project is set to account $pinned, not $account."
done < <(pinned_accounts)

export CLOUDFLARE_ACCOUNT_ID=$account
unset CLOUDFLARE_ENV

case $kind in
  deploy) exec wrangler deploy --name "$name" ;;
  pages) exec wrangler pages deploy --project-name "$name" ;;
  rollback) exec wrangler rollback --name "$name" ;;
  *) refuse "unknown action $kind" ;;
esac
