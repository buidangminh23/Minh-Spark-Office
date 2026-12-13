#!/bin/bash
set -euo pipefail

root="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$root"
export PATH="$HOME/bin:$HOME/.cargo/bin:/usr/bin:/bin:/opt/homebrew/bin:$PATH"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-1}"
export CARGO_INCREMENTAL=0
export CI=true

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  printf '%s\n' 'This build requires an Apple Silicon Mac.' >&2
  exit 1
fi
if [ ! -f dist/index.html ] || [ -d dist/downloads ] || [ -d dist/updates ] || grep -q 'seo-fallback' dist/index.html; then
  printf '%s\n' 'Provide prepared frontend assets without release downloads in dist/.' >&2
  exit 1
fi

version="$(node -p 'JSON.parse(require("fs").readFileSync("src-tauri/tauri.conf.json", "utf8")).version')"
cli_version="$(node -p 'JSON.parse(require("fs").readFileSync("package-lock.json", "utf8")).packages["node_modules/@tauri-apps/cli"].version')"
tools_directory="$root/.macos-tools"
npm install --prefix "$tools_directory" --ignore-scripts --no-audit --no-fund "@tauri-apps/cli@$cli_version"

iconset="$tools_directory/Office.iconset"
mkdir -p "$iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" src-tauri/icons/128x128@2x.png --out "$iconset/icon_${size}x${size}.png" >/dev/null
  retina_size=$((size * 2))
  sips -z "$retina_size" "$retina_size" src-tauri/icons/128x128@2x.png --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil --convert icns "$iconset" --output src-tauri/icons/icon.icns

signing_name="Minh Spark Code Signing"
signing_p12="$HOME/.tauri/minhspark-codesign.p12"
signing_password_file="$HOME/.tauri/minhspark-codesign.password"
signing_keychain="$HOME/.tauri/minhspark-codesign.keychain-db"
signing_hash=""
if [ -f "$signing_p12" ] && [ -s "$signing_password_file" ]; then
  signing_password="$(cat "$signing_password_file")"
  if [ ! -f "$signing_keychain" ]; then
    security create-keychain -p "$signing_password" "$signing_keychain"
    security set-keychain-settings "$signing_keychain"
    security unlock-keychain -p "$signing_password" "$signing_keychain"
    security import "$signing_p12" -k "$signing_keychain" -P "$signing_password" -T /usr/bin/codesign >/dev/null
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$signing_password" "$signing_keychain" >/dev/null
  fi
  security unlock-keychain -p "$signing_password" "$signing_keychain"
  signing_hash="$(security find-certificate -c "$signing_name" -Z "$signing_keychain" | awk '/SHA-1 hash:/ {print $NF; exit}')"
fi
if [ -z "$signing_hash" ]; then
  printf '%s\n' "No $signing_name certificate; the app is signed ad-hoc and macOS asks again for its permissions after every update. Run scripts/macos-signing-cert.sh from the quota-control repo once." >&2
fi

sign_app() {
  [ -n "$signing_hash" ] || return 0
  codesign --force --deep --options runtime --timestamp=none --keychain "$signing_keychain" --sign "$signing_hash" "$1"
  codesign -dr - "$1" 2>&1 | grep -q 'certificate leaf' || { printf '%s\n' "$1 is not signed with $signing_name" >&2; exit 1; }
}

output="$root/release"
mkdir -p "$output"
rustup target add aarch64-apple-darwin x86_64-apple-darwin >/dev/null
checksums=()
for arch in arm64 x64; do
  case "$arch" in
    arm64) rust_target=aarch64-apple-darwin lipo_arch=arm64 ;;
    x64) rust_target=x86_64-apple-darwin lipo_arch=x86_64 ;;
  esac
  "$tools_directory/node_modules/.bin/tauri" build --target "$rust_target" --config src-tauri/tauri.macos.conf.json --bundles app
  app="$root/src-tauri/target/$rust_target/release/bundle/macos/Office 23.app"
  test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" = "$version"
  test "$(lipo -archs "$app/Contents/MacOS/minh-spark-office")" = "$lipo_arch"
  sign_app "$app"
  codesign --verify --deep --strict --verbose=2 "$app"
  codesign --display --verbose=2 "$app" 2>&1
  file "$app/Contents/MacOS/minh-spark-office"
  updater="MinhSparkOffice-$version-macos-$arch.app.tar.gz"
  dmg="MinhSparkOffice-$version-macos-$arch.dmg"
  COPYFILE_DISABLE=1 tar -czf "$output/$updater" -C "$(dirname "$app")" 'Office 23.app'
  stage="$(mktemp -d "$tools_directory/dmg-stage.XXXXXX")"
  ditto "$app" "$stage/Office 23.app"
  ln -s /Applications "$stage/Applications"
  hdiutil create -volname 'Office 23' -srcfolder "$stage" -ov -format UDZO "$output/$dmg"
  hdiutil verify "$output/$dmg"
  rm -rf "$stage"
  checksums+=("$dmg" "$updater")
done
(cd "$output" && shasum -a 256 "${checksums[@]}" > SHA256SUMS-macos.txt)
if [ -n "$signing_hash" ]; then signed_with="$signing_name"; else signed_with="ad-hoc code signing"; fi
printf '%s\n' "Apple Silicon and Intel artifacts built with $signed_with; no Apple notarization. Publish the curl installer (public/install-macos.sh) as the primary macOS install path; browser-downloaded DMGs are quarantined and blocked by Gatekeeper."
cat "$output/SHA256SUMS-macos.txt"
