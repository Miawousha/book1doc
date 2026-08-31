#!/usr/bin/env bash
# Produit les paquets prêts à téléverser.
#   dist/doctobook-chrome.zip   (Chrome Web Store / Edge)
#   dist/doctobook-firefox.zip  (addons.mozilla.org)
set -euo pipefail
cd "$(dirname "$0")"
rm -rf dist build && mkdir -p dist build

copy() { mkdir -p "$1"; cp -R src icons "$1/"; }

# Chrome : browser_specific_settings n'est pas reconnu, on le retire
copy build/chrome
python3 - <<'PY'
import json, collections
m = json.load(open('manifest.json'), object_pairs_hook=collections.OrderedDict)
m.pop('browser_specific_settings', None)
json.dump(m, open('build/chrome/manifest.json','w'), ensure_ascii=False, indent=2)
PY

# Firefox : on le garde (id + version minimale)
copy build/firefox
cp manifest.json build/firefox/manifest.json

(cd build/chrome  && zip -qr ../../dist/doctobook-chrome.zip  .)
(cd build/firefox && zip -qr ../../dist/doctobook-firefox.zip .)
rm -rf build
ls -la dist/
