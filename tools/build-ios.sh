#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'HELP'
Usage: bash tools/build-ios.sh [--mode all|unsigned|simulator] [--skip-install] [--output DIRECTORY]

Requires macOS, Xcode 16+, its selected Command Line Tools, Node 20+, and CocoaPods.
Builds fresh web assets and synchronizes iOS plugins before compiling.
No account, certificate, provisioning profile, signing, or upload is used.
The unsigned IPA is NOT directly installable on a normal iPhone.
HELP
}

mode=all
skip_install=false
output=
while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) [[ $# -ge 2 ]] || { usage >&2; exit 2; }; mode=$2; shift 2 ;;
    --output) [[ $# -ge 2 ]] || { usage >&2; exit 2; }; output=$2; shift 2 ;;
    --skip-install) skip_install=true; shift ;;
    --help|-h) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done
case "$mode" in all|unsigned|simulator) ;; *) printf 'Invalid build mode\n' >&2; exit 2 ;; esac
[[ $(uname -s) == Darwin ]] || { printf 'iOS compilation requires a Mac with Xcode; no IPA was built.\n' >&2; exit 1; }
if [[ -n ${DEVELOPER_DIR:-} && ! -d "$DEVELOPER_DIR" ]]; then
  printf 'Selected Xcode directory is unavailable: %s\nSelect an installed Xcode 16+ before retrying.\n' "$DEVELOPER_DIR" >&2
  exit 1
fi
for tool in node npm npx pod xcodebuild xcrun plutil ditto; do
  command -v "$tool" >/dev/null || { printf 'Missing required tool: %s\n' "$tool" >&2; exit 1; }
done
node -e 'if(Number(process.versions.node.split(".")[0])<20) process.exit(1)' || { printf 'Node 20+ required\n' >&2; exit 1; }
xcode_version=$(xcodebuild -version | awk '/^Xcode / {print $2; exit}')
[[ ${xcode_version%%.*} -ge 16 ]] || { printf 'Xcode 16+ required\n' >&2; exit 1; }

project_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$project_root"
output=${output:-"$project_root/output/ios"}
mkdir -p "$output"
output=$(cd "$output" && pwd)
[[ -f ios/App/Podfile ]] || { printf 'Missing CocoaPods iOS project\n' >&2; exit 1; }
plutil -lint ios/App/App/Info.plist ios/App/App/PrivacyInfo.xcprivacy
if [[ "$skip_install" != true ]]; then npm ci; fi
npm run build
# This refreshes assets and runs pod install. It does not sign or upload.
npx cap sync ios
[[ -f ios/App/Podfile.lock ]] || { printf 'CocoaPods dependencies were not installed\n' >&2; exit 1; }
[[ -f ios/App/App.xcworkspace/contents.xcworkspacedata ]] || { printf 'Missing CocoaPods Xcode workspace\n' >&2; exit 1; }

{
  printf 'Lambda Pro iOS build\nXcode %s\n' "$xcode_version"
  node --version
  pod --version
  printf '\nUnsigned artifacts need Apple signing before installation on a normal iPhone.\n'
  printf 'Simulator artifacts are for a Mac simulator only; BLE requires a real device.\n'
  printf 'No Apple account was used, no signing was performed, and nothing was uploaded.\n'
} > "$output/BUILD-NOTES.txt"

common=(-workspace ios/App/App.xcworkspace -scheme App CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO 'CODE_SIGN_IDENTITY=')
if [[ "$mode" == all || "$mode" == unsigned ]]; then
  archive="$output/LambdaPro-unsigned.xcarchive"
  xcodebuild "${common[@]}" -configuration Release -destination 'generic/platform=iOS' \
    -archivePath "$archive" -derivedDataPath "$output/DerivedData-device" archive 2>&1 | tee "$output/device-build.log"
  shopt -s nullglob
  apps=("$archive/Products/Applications/"*.app)
  [[ ${#apps[@]} -eq 1 ]] || { printf 'Expected exactly one archived application\n' >&2; exit 1; }
  [[ -f "${apps[0]}/PrivacyInfo.xcprivacy" ]] || { printf 'Privacy manifest missing from app bundle\n' >&2; exit 1; }
  # ZIP the archive before artifact storage so executable permissions survive transport.
  ditto -c -k --keepParent "$archive" "$output/LambdaPro-unsigned.xcarchive.zip"
  stage=$(mktemp -d "${TMPDIR:-/tmp}/lambda-pro-ipa.XXXXXX")
  cleanup() { [[ -z ${stage:-} ]] || { case "$stage" in */lambda-pro-ipa.*) rm -rf -- "$stage" ;; esac; }; }
  trap cleanup EXIT
  mkdir "$stage/Payload"
  ditto "${apps[0]}" "$stage/Payload/$(basename "${apps[0]}")"
  ditto -c -k --keepParent "$stage/Payload" "$output/LambdaPro-unsigned.ipa"
  cleanup
  stage=
fi
if [[ "$mode" == all || "$mode" == simulator ]]; then
  derived="$output/DerivedData-simulator"
  xcodebuild "${common[@]}" -configuration Debug -sdk iphonesimulator \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath "$derived" ONLY_ACTIVE_ARCH=NO build \
    2>&1 | tee "$output/simulator-build.log"
  [[ -d "$derived/Build/Products/Debug-iphonesimulator/App.app" ]] || { printf 'Simulator app missing\n' >&2; exit 1; }
  ditto -c -k --keepParent "$derived/Build/Products/Debug-iphonesimulator/App.app" "$output/LambdaPro-simulator.app.zip"
fi
printf 'Build finished: %s\nUnsigned device packages still require signing.\n' "$output"
