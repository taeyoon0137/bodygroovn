#!/usr/bin/env bash

# Publishes the signed ZXP of the checked out commit. The release is prepared and
# verified as a private draft first, so an upload failure leaves nothing public.
# Every step can run again after a failure.
#
#   VERSION=X.Y.Z SHA256=<digest> AFTER_EFFECTS_TESTED=<true|false> publish.sh <directory>
#
# The directory holds bodygroovn-vX.Y.Z.zxp and its .sha256, and nothing else.

set -euo pipefail

directory="${1:?usage: publish.sh <directory>}"
: "${VERSION:?}" "${SHA256:?}" "${AFTER_EFFECTS_TESTED:?}"

tag="v$VERSION"
zxp="bodygroovn-$tag.zxp"
commit="$(git rev-parse HEAD)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fail() {
  echo "::error::$1" >&2
  exit 1
}

printf '%s  %s\n' "$SHA256" "$zxp" | cmp - "$directory/$zxp.sha256" ||
  fail "$zxp.sha256 does not match the digest from the signing job."
(cd "$directory" && shasum -a 256 --check "$zxp.sha256") ||
  fail "$zxp does not match the digest from the signing job."

awk -v heading="## $VERSION" '/^## / { found = ($0 == heading); next } found' CHANGELOG.md > "$work/notes.md"
grep -q '[^[:space:]]' "$work/notes.md" || fail "CHANGELOG.md has no notes for $VERSION."
if [ "$AFTER_EFFECTS_TESTED" != true ]; then
  printf '\n**Not tested in After Effects.** This version was reviewed and passed the automated checks only.\n' >> "$work/notes.md"
fi

# An annotated tag also lists the commit it points to, last.
tagged="$(git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}" | tail -n 1 | cut -f 1)"
if [ -n "$tagged" ] && [ "$tagged" != "$commit" ]; then
  fail "$tag already exists on another commit."
fi

drafts="$(gh release list --limit 1000 --json tagName,isDraft --jq ".[] | select(.tagName == \"$tag\") | .isDraft")"
published=false
if grep -qx false <<< "$drafts"; then published=true; fi

if [ "$published" = false ]; then
  # A draft left by a failed run may hold another signature or only part of the files.
  if [ -n "$drafts" ]; then gh release delete "$tag" --yes; fi
  gh release create "$tag" "$directory/$zxp" "$directory/$zxp.sha256" \
    --draft --target "$commit" --title "bodygroovn $tag" --notes-file "$work/notes.md"
fi

gh release download "$tag" --dir "$work/assets"
diff -r "$directory" "$work/assets" || fail "The files of release $tag differ from the signed files."

git push --atomic origin "$commit:refs/heads/main" "$commit:refs/tags/$tag"
if [ "$published" = false ]; then gh release edit "$tag" --draft=false; fi
