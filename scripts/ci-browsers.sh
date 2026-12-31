#!/usr/bin/env bash
# GitHub runners only: Playwright browsers and the Linux packages they need. usage: ci-browsers.sh <browser>...
# The packages come from an Ubuntu mirror that is sometimes very slow (27 min once, ISSUES #100), so: they are kept in
# ~/apt-debs (cached by ci.yml), and a try that takes too long is stopped and repeated without the Azure mirror.
# What the first try already downloaded is used again.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "GitHub runners only (on a Mac: npx playwright install)"; exit 1; }

debs="$HOME/apt-debs"
mkdir -p "$debs"
echo "cached packages: $(find "$debs" -maxdepth 1 -name '*.deb' | wc -l)"
printf 'Dir::Cache::Archives "%s";\nAPT::Keep-Downloaded-Packages "true";\n' "$debs" | sudo tee /etc/apt/apt.conf.d/99share-debs >/dev/null

# Run as root, so that the time limit can also stop apt itself.
deps() { sudo timeout --kill-after=20s "$1" env "PATH=$PATH" npx playwright install-deps "${@:2}"; }

if ! deps 5m "$@"; then
  echo "::warning::Linux packages failed or took over 5 minutes; trying again without the Azure mirror"
  sudo sed -i '/azure/d' /etc/apt/apt-mirrors.txt
  sudo dpkg --configure -a
  deps 8m "$@"
fi
sudo apt-get autoclean -qq # drops superseded versions, so the cache doesn't grow
npx playwright install "$@"
