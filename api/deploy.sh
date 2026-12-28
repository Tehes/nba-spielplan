#!/bin/sh
set -eu

# Stage the Worker and its shared frontend files without a bundler.
cd "$(dirname "$0")"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
output="$stage/.cloudflare/output/v1"
worker="$output/workers/default"
container="$output/containers/nba-spielplan-feeds"
mkdir -p "$container" "$worker/bundle/api" "$worker/bundle/js" "$worker/bundle/data"
echo '{"buildContext":{"isPreview":false}}' > "$output/config.json"
cp container.config.json Dockerfile container.js ../deno.lock "$container/"
cp worker.config.json "$worker/"
cp worker.js "$worker/bundle/api/"
cp ../js/excitement.js "$worker/bundle/js/"
cp ../data/teams.json "$worker/bundle/data/"
cd "$stage"
if [ "${1:-}" = "--dry-run" ]; then
    cf containers build "$container" --tag nba-spielplan-feeds:local --dry-run
else
    cf containers build "$container" --tag nba-spielplan-feeds:local
fi
cf deploy --prebuilt "$@"
