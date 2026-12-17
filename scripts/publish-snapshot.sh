#!/usr/bin/env bash
set -euo pipefail

: "${GH_REPO:?Set GH_REPO to owner/repository}"
: "${SNAPSHOT_SHA:?Set SNAPSHOT_SHA to the built commit}"
: "${SNAPSHOT_RUN_URL:?Set SNAPSHOT_RUN_URL to the successful workflow run}"
artifact_dir="$(cd "${1:?Pass the downloaded artifacts directory}" && pwd)"
publish_dir="$(mktemp -d)"
trap 'rm -rf -- "$publish_dir"' EXIT

# Stable filenames keep direct download links working across version changes.
extensions=(AppImage deb tar.gz exe)
filenames=(mumh5-linux-x64.AppImage mumh5-linux-x64.deb mumh5-linux-x64.tar.gz mumh5-win-x64.exe)
labels=('Linux AppImage' 'Debian / Ubuntu' 'Linux portable' 'Windows installer')
for i in "${!extensions[@]}"; do
  mapfile -d '' -t matches < <(find "$artifact_dir" -type f -name "*.${extensions[$i]}" -print0)
  if [[ ${#matches[@]} -ne 1 ]]; then
    echo "Expected one ${extensions[$i]} installer; found ${#matches[@]}" >&2
    exit 1
  fi
  cp -- "${matches[0]}" "$publish_dir/${filenames[$i]}"
done
# The updater's feed files name the installers they describe; point them at the stable names
# (the files are copies, so size and hash stay right). latest.yml is Windows, latest-linux.yml Linux.
feeds=(latest-linux.yml latest.yml)
feed_installers=(mumh5-linux-x64.AppImage mumh5-win-x64.exe)
for i in "${!feeds[@]}"; do
  mapfile -d '' -t feed < <(find "$artifact_dir" -type f -name "${feeds[$i]}" -print0)
  if [[ ${#feed[@]} -ne 1 ]]; then
    echo "Expected one ${feeds[$i]}; found ${#feed[@]}" >&2
    exit 1
  fi
  ext="${feed_installers[$i]#*.}"
  mapfile -t original < <(sed -n -E 's/^path: (.*\.'"$ext"')$/\1/p' "${feed[0]}")
  if [[ ${#original[@]} -ne 1 ]]; then
    echo "Could not read the installer name from ${feeds[$i]}" >&2
    exit 1
  fi
  sed "s|${original[0]}|${feed_installers[$i]}|g" "${feed[0]}" > "$publish_dir/${feeds[$i]}"
done
# electron-builder writes no update info for archives; the in-app updater of a .tar.gz install
# (electron/updater.ts) finds its file in latest-linux.yml beside the AppImage, with the same version
tarball="$publish_dir/mumh5-linux-x64.tar.gz"
tar_sha512="$(openssl dgst -sha512 -binary "$tarball" | base64 -w 0)"
tar_size="$(stat -c %s "$tarball")"
grep -qx 'files:' "$publish_dir/latest-linux.yml" || { echo "latest-linux.yml has no files list" >&2; exit 1; }
# Appended at the end of the files list, after the entries electron-builder wrote
awk -v entry="  - url: mumh5-linux-x64.tar.gz\n    sha512: ${tar_sha512}\n    size: ${tar_size}" '
  list && /^[^ ]/ { print entry; list = 0 }
  { print }
  /^files:$/ { list = 1 }
  END { if (list) print entry }
' "$publish_dir/latest-linux.yml" > "$publish_dir/latest-linux.yml.new"
mv -- "$publish_dir/latest-linux.yml.new" "$publish_dir/latest-linux.yml"
(cd "$publish_dir" && sha256sum -- "${filenames[@]}" > SHA256SUMS)

notes="$publish_dir/notes.md"
{
  printf 'Automatically updated builds from `main`. Download an installer below.\n\n'
  printf '| System | Download |\n| --- | --- |\n'
  for i in "${!filenames[@]}"; do
    printf '| %s | [%s](https://github.com/%s/releases/download/snapshot/%s) |\n' \
      "${labels[$i]}" "${filenames[$i]}" "$GH_REPO" "${filenames[$i]}"
  done
  printf '\n[SHA256 checksums](https://github.com/%s/releases/download/snapshot/SHA256SUMS)\n\n' "$GH_REPO"
  printf 'Built from [%s](https://github.com/%s/commit/%s). [Build details](%s).\n' \
    "$SNAPSHOT_SHA" "$GH_REPO" "$SNAPSHOT_SHA" "$SNAPSHOT_RUN_URL"
} > "$notes"

if ! gh release view snapshot --repo "$GH_REPO" >/dev/null 2>&1; then
  gh release create snapshot --repo "$GH_REPO" --target "$SNAPSHOT_SHA" \
    --title 'Latest snapshot' --notes-file "$notes" --draft --prerelease --latest=false
fi

assets=()
for name in "${filenames[@]}" "${feeds[@]}" SHA256SUMS; do
  assets+=("$publish_dir/$name")
done
gh release upload snapshot --repo "$GH_REPO" "${assets[@]}" --clobber

# Updating a release's target does not move an existing tag; move it explicitly.
if gh api "repos/$GH_REPO/git/ref/tags/snapshot" >/dev/null 2>&1; then
  gh api --method PATCH "repos/$GH_REPO/git/refs/tags/snapshot" \
    -f sha="$SNAPSHOT_SHA" -F force=true --silent
else
  gh api --method POST "repos/$GH_REPO/git/refs" \
    -f ref=refs/tags/snapshot -f sha="$SNAPSHOT_SHA" --silent
fi

gh release edit snapshot --repo "$GH_REPO" --target "$SNAPSHOT_SHA" \
  --title 'Latest snapshot' --notes-file "$notes" --prerelease --latest=false --draft=false
