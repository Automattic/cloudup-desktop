#!/usr/bin/env bash

set -eu -o pipefail



echo "--- :ruby: Install Ruby tooling"
install_gems

echo "--- :lock_with_ink_pen: Configure code signing"
bundle exec fastlane configure_code_signing

echo "--- :npm: Install Node dependencies"
npm ci

echo "--- :typescript: Build"
# CLOUDUP_ENV controls which backend the packaged app connects to (baked into build-env.json).
# Defaults to production; set CLOUDUP_ENV=staging on the build for a staging build.
export CLOUDUP_ENV="${CLOUDUP_ENV:-production}"
echo "CLOUDUP_ENV=${CLOUDUP_ENV}"
npm run build

echo "--- :electron: Package, sign and notarize"
export CSC_KEYCHAIN=fastlane_tmp_keychain
# build/after-sign.js notarizes and staples the .app before the DMG and ZIP are made.
export CLOUDUP_NOTARIZE=1
# `--publish never` prevents electron-builder from automatically uploading the artifact to
# GitHub Releases. We handle distribution separately (internal testing only for now).
# See https://www.electron.build/publish for available publish options.
npx electron-builder --mac --publish never

echo "--- :apple: Notarize the DMG"
bundle exec fastlane notarize_disk_images

echo "--- :mag: Verify the shipped ZIP holds a stapled app"
verify_dir="$(mktemp -d)"
ditto -x -k release/*.zip "$verify_dir"
xcrun stapler validate "$verify_dir/Cloudup.app"
spctl --assess --type execute --verbose=2 "$verify_dir/Cloudup.app"
rm -rf "$verify_dir"
