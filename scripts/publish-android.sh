#!/usr/bin/env bash
# Signs the unsigned release APK and replaces the rolling "android" release with it. Run by CI.
set -euo pipefail

: "${GH_REPO:?Set GH_REPO to owner/repository}"
: "${ANDROID_KEYSTORE:?Set ANDROID_KEYSTORE to the keystore, base64 encoded}"
: "${ANDROID_KEYSTORE_PASSWORD:?Set ANDROID_KEYSTORE_PASSWORD}"
: "${BUILD_SHA:?Set BUILD_SHA to the built commit}"
: "${BUILD_RUN_URL:?Set BUILD_RUN_URL to the workflow run}"
unsigned="${1:?Pass the unsigned APK}"
tag=android
name=mumh5-android.apk
tools="$(find "${ANDROID_HOME:?Set ANDROID_HOME}/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT

(umask 077; base64 -d <<< "$ANDROID_KEYSTORE" > "$work/key.p12")
"$tools/zipalign" -c -P 16 4 "$unsigned"
"$tools/apksigner" sign --ks "$work/key.p12" --ks-type PKCS12 --ks-pass env:ANDROID_KEYSTORE_PASSWORD \
  --v4-signing-enabled false --out "$work/$name" "$unsigned"
rm -f -- "$work/key.p12"

certificate() {
  "$tools/apksigner" verify --print-certs "$1" | sed -n 's/^.*certificate SHA-256 digest: //p' | sort -u
}
badge() { "$tools/aapt2" dump badging "$1" | sed -n "s/^package:.* $2='\([^']*\)'.*/\1/p"; }
cert="$(certificate "$work/$name")"
code="$(badge "$work/$name" versionCode)"
version="$(badge "$work/$name" versionName)"
[[ "$cert" =~ ^[0-9a-f]{64}$ && "$code" =~ ^[0-9]+$ ]] || { echo "Could not read the signed APK" >&2; exit 1; }

# Phones refuse an update with another key or a lower version code, so never publish one
published=no
if assets="$(gh release view "$tag" --repo "$GH_REPO" --json assets --jq '.assets[].name' 2> "$work/error")"; then
  published=yes
elif ! grep -qi 'not found' "$work/error"; then
  cat "$work/error" >&2
  exit 1
fi
if [[ $published == yes ]] && grep -qxF "$name" <<< "$assets"; then
  mkdir "$work/old"
  gh release download "$tag" --repo "$GH_REPO" --pattern "$name" --dir "$work/old"
  if [[ "$(certificate "$work/old/$name")" != "$cert" ]]; then
    echo "The published app is signed with another key; installed apps could not update to this one" >&2
    exit 1
  fi
  if (( $(badge "$work/old/$name" versionCode) > code )); then
    echo "A newer version than $code is already published" >&2
    exit 1
  fi
fi

(cd "$work" && sha256sum -- "$name" > SHA256SUMS)
notes="$work/notes.md"
{
  printf 'The mumh5 app for Android 11 and newer. Experimental.\n\n'
  printf '[Download %s](https://github.com/%s/releases/download/%s/%s) (version %s)\n\n' "$name" "$GH_REPO" "$tag" "$name" "$version"
  printf 'On the first start it asks for the address of a mumh5 site ([how to host one](https://github.com/%s/blob/main/docs/self-hosting.md)). The interface comes from that site, so this release changes only when the app around it does. Installing a newer version keeps your data; uninstalling deletes your identities.\n\n' "$GH_REPO"
  printf 'Certificate SHA-256: `%s`\n\n' "$cert"
  printf 'Built from [%s](https://github.com/%s/commit/%s). [Build details](%s).\n' "$BUILD_SHA" "$GH_REPO" "$BUILD_SHA" "$BUILD_RUN_URL"
} > "$notes"

if [[ $published == no ]]; then
  gh release create "$tag" --repo "$GH_REPO" --target "$BUILD_SHA" \
    --title 'Android app' --notes-file "$notes" --draft --prerelease --latest=false
fi
gh release upload "$tag" --repo "$GH_REPO" "$work/$name" "$work/SHA256SUMS" --clobber

# CI compares with this tag, so it moves only once the app is up. Editing a release's target does
# not move an existing tag.
if gh api "repos/$GH_REPO/git/ref/tags/$tag" >/dev/null 2>&1; then
  gh api --method PATCH "repos/$GH_REPO/git/refs/tags/$tag" -f sha="$BUILD_SHA" -F force=true --silent
else
  gh api --method POST "repos/$GH_REPO/git/refs" -f ref="refs/tags/$tag" -f sha="$BUILD_SHA" --silent
fi
gh release edit "$tag" --repo "$GH_REPO" --target "$BUILD_SHA" \
  --title 'Android app' --notes-file "$notes" --prerelease --latest=false --draft=false
echo "Published version $version ($code)"
