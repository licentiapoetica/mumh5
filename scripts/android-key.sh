#!/usr/bin/env bash
# Creates the key that signs the Android app and gives it to GitHub Actions, once. Needs keytool
# (any JDK) and gh, signed in as the repository's owner.
#
#   scripts/android-key.sh <folder>    creates mumh5-android.p12 and its password file there, or
#                                      uploads the ones already in it again
#
# Keep a copy of both files offline: without them no installed app can ever be updated.
set -euo pipefail

dir="${1:?Pass a folder outside the repository for the key}"
repo="${GH_REPO:-licentiapoetica/mumh5}"
environment=android-release
for tool in keytool gh openssl base64; do
  command -v "$tool" >/dev/null || { echo "$tool is missing" >&2; exit 1; }
done
if [[ "$(gh api "repos/$repo" --jq .permissions.admin)" != true ]]; then
  echo "Only the owner of $repo can store this key. Sign in as them with: gh auth login" >&2
  exit 1
fi

umask 077
mkdir -p -- "$dir"
dir="$(cd -- "$dir" && pwd)"
if git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "$dir is inside a Git repository; the key must never be committed" >&2
  exit 1
fi
key="$dir/mumh5-android.p12"
password="$dir/mumh5-android.password"

# Only main may use the environment, so a workflow changed on another branch cannot read the key
gh api --method PUT "repos/$repo/environments/$environment" --silent --input - <<< \
  '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
policies="repos/$repo/environments/$environment/deployment-branch-policies"
if ! gh api "$policies" --jq '.branch_policies[].name' | grep -qx main; then
  gh api --method POST "$policies" -f name=main --silent
fi

stored="$(gh secret list --repo "$repo" --env "$environment" --json name --jq '.[].name')"
if [[ -e "$key" && -e "$password" ]]; then
  echo "Using the key in $dir"
elif [[ -e "$key" || -e "$password" ]]; then
  echo "$dir has only one of mumh5-android.p12 and mumh5-android.password" >&2
  exit 1
elif grep -qx ANDROID_KEYSTORE <<< "$stored"; then
  echo "$repo already has a key. A new one would cut off every installed app; pass the folder with the old one" >&2
  exit 1
else
  openssl rand -hex 24 > "$password"
  keytool -genkeypair -keystore "$key" -storetype PKCS12 -storepass:file "$password" -alias mumh5 \
    -keyalg RSA -keysize 4096 -validity 20000 -dname 'CN=mumh5'
fi
fingerprint="$(keytool -list -v -keystore "$key" -storepass:file "$password" | sed -n 's/^.*SHA256: //p' | head -n 1)"
[[ -n "$fingerprint" ]] || { echo "Could not read $key" >&2; exit 1; }

base64 -w 0 < "$key" | gh secret set ANDROID_KEYSTORE --repo "$repo" --env "$environment"
tr -d '\n' < "$password" | gh secret set ANDROID_KEYSTORE_PASSWORD --repo "$repo" --env "$environment"

cat <<EOF

Done. $repo signs the Android app with this key from the next build of main on.
Certificate SHA-256: $fingerprint

Copy both files to a safe place offline, then delete them here:
  $key
  $password

To publish now: gh workflow run build.yml --repo $repo --ref main
EOF
