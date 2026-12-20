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

# Folders and files that a config names for upload or bundling. They can sit
# outside the project folder. `main` counts as the folder that holds it.
named_outputs() {
  local config base line key value
  for config in wrangler.toml wrangler.jsonc wrangler.json "$(redirected)"; do
    [ -f "$config" ] || continue
    base=$(dirname "$config")
    grep -ohE "[\"']?(pages_build_output_dir|directory|bucket|base_dir|main)[\"']?[[:space:]]*[:=][[:space:]]*[\"'][^\"']+[\"']" "$config" |
      while IFS= read -r line; do
        key=$(sed -E "s/^[\"']?([a-z_]+).*/\1/" <<<"$line")
        value=$(sed -E "s/.*[:=][[:space:]]*[\"']([^\"']+)[\"']$/\1/" <<<"$line")
        [ "${value#/}" = "$value" ] && value=$base/$value
        [ "$key" = main ] && value=$(dirname "$value")
        [ -e "$value" ] && printf '%s\n' "$value"
      done
  done
}

# The commit, and the contents of every file that can be uploaded. Build output
# is usually ignored by git, so the files are read directly.
fingerprint() {
  local outputs
  mapfile -t outputs < <(named_outputs)
  {
    git rev-parse HEAD 2>/dev/null
    find -L . "${outputs[@]}" \( -name node_modules -o -name .git -o -name .wrangler \) -prune \
      -o -type f -print0 2>/dev/null | sort -zu | xargs -0 -r sha256sum --
    sha256sum .wrangler/deploy/config.json "$(redirected)" 2>/dev/null
  } | sha256sum | cut -c1-16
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
