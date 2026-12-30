#!/usr/bin/env bash
# Which parts of CI the changed files need (one path per line on stdin), as GitHub step outputs.
# Anything not known to be harmless counts as code. An empty list runs everything.
set -euo pipefail

code=false gateway=false android=false empty=true
while IFS= read -r file; do
  [[ -n "$file" ]] || continue
  empty=false
  case "$file" in
    # Ships in the app and is checked by CI, unlike other Markdown
    THIRD_PARTY_NOTICES.md) code=true ;;
    # docs/ also holds the example add-on, which the tests use, so only these types
    *.md | docs/*.png | .github/dependabot.yml | .github/CODEOWNERS) ;;
    .github/workflows/* | scripts/ci-changes.sh) code=true gateway=true android=true ;;
    crates/* | proto/* | Cargo.toml | Cargo.lock | rust-toolchain.toml | .cargo/* | Dockerfile | .dockerignore)
      code=true gateway=true ;;
    android/*) code=true android=true ;;
    *) code=true ;;
  esac
done
if [[ "$empty" == true ]]; then code=true gateway=true android=true; fi

printf 'code=%s\ngateway=%s\nandroid=%s\n' "$code" "$gateway" "$android"
