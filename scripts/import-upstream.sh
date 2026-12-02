#!/bin/zsh
# Import a Youtarr release, whole app, into the vendor/youtarr branch.
#
# usage: scripts/import-upstream.sh <youtarr tag>   e.g. v1.97.2
#
# The branch holds the complete release (server, client, migrations, scripts,
# Docker files, docs, tests), changed the same way on every import so later
# releases merge cleanly into the work branch:
# - upstream's tool config, instructions file, CI workflows, rules-lint script
#   and logos are left out, as are node_modules and build output
# - em dashes become colons, commas or hyphens
# - the display name Youtarr becomes Tributary in text people read, but not in
#   URLs, file names, environment variable names, database, volume and image
#   names, the licence, the changelog, the website folder or a few markers and
#   identifiers an install depends on
# - the names to drop and the words to scrub live in scratch/upstream/scrub-list.txt,
#   outside the repo, so this script holds none of them
#
# The script commits the snapshot on the vendor branch from a temporary
# worktree and tags it tributary-vendor-app-youtarr-<tag>. Importing the same
# release again makes a new commit tagged ...-<tag>-r2, then -r3; a tag is
# never moved. Merging into the work branch is left to you:
#   git merge vendor/youtarr
#
# Downloads go to scratch/upstream/<tag>/ and are only read, never run.
# Branch main and the main checkout's files are never touched.

set -euo pipefail

TAG=${1:?usage: import-upstream.sh <youtarr tag, e.g. v1.97.2>}
cd ${0:A:h}
GC=$(git rev-parse --git-common-dir)
ROOT=${GC:A:h}
REPO=https://github.com/DialmasterOrg/Youtarr
BRANCH=vendor/youtarr
UP=$ROOT/scratch/upstream/$TAG
WT=$ROOT/scratch/vendor-worktree-app
LIST=$ROOT/scratch/upstream/scrub-list.txt
BASETAG=tributary-vendor-app-youtarr-$TAG

[[ -f $LIST ]] || { echo "missing $LIST (names to drop and words to scrub)"; exit 1; }
cd "$ROOT"

# The tag's commit (peeled, in case the tag is annotated); unknown when offline
COMMIT=$(git ls-remote "$REPO.git" "refs/tags/$TAG*" 2>/dev/null |
  awk -v t="refs/tags/$TAG" '{ref[$2] = $1} END {print (ref[t "^{}"] ? ref[t "^{}"] : ref[t])}') || COMMIT=
SRC=$(print -l "$UP"/*(/N) | head -1)
if [[ -z $SRC ]]; then
  [[ -n $COMMIT ]] || { echo "tag $TAG not found in $REPO and no copy in $UP"; exit 1; }
  mkdir -p "$UP"
  curl -fsSL -o "$UP/source.tar.gz" "$REPO/archive/refs/tags/$TAG.tar.gz"
  tar -xzf "$UP/source.tar.gz" -C "$UP"
  SRC=$(print -l "$UP"/*(/) | head -1)
fi
[[ -f $SRC/package.json && -d $SRC/server && -d $SRC/client/src ]] || { echo "not a Youtarr tree: $SRC"; exit 1; }
: ${COMMIT:=unknown}

# First free tag name: <tag>, then -r2, -r3 ...
VTAG=$BASETAG; REV=1
while git rev-parse -q --verify "refs/tags/$VTAG" >/dev/null; do
  REV=$((REV + 1)); VTAG=$BASETAG-r$REV
done
SUBJECT="vendor: Youtarr $TAG"
(( REV > 1 )) && SUBJECT="$SUBJECT (import r$REV)"

# A worktree of the vendor branch (created empty on first import)
git worktree prune
git worktree remove --force "$WT" 2>/dev/null || rm -rf "$WT"
if git rev-parse -q --verify "refs/heads/$BRANCH" >/dev/null; then
  git worktree add -q "$WT" "$BRANCH"
else
  git worktree add -q --detach "$WT"
  git -C "$WT" checkout -q --orphan "$BRANCH"
  git -C "$WT" rm -rfq .
fi

# Whole tree again, from nothing
find "$WT" -mindepth 1 -maxdepth 1 -not -name .git -exec rm -rf {} +
rsync -a --exclude='.git/' --exclude='node_modules/' \
  --exclude='/client/build/' --exclude='/client/dist/' --exclude='coverage/' \
  --exclude='/client/src/Youtarr_text.png' --exclude='/client/public/logo192.png' \
  --exclude='/client/public/logo512.png' --exclude='/client/public/favicon.ico' \
  --exclude='/website/static/img/Youtarr_text.png' --exclude='/website/static/img/logo512.png' \
  --exclude='/website/static/img/favicon.ico' \
  "$SRC/" "$WT/"

# Names to drop (scrub list)
while IFS= read -r line; do
  [[ $line == drop\ * ]] || continue
  p=${line#drop }
  [[ -n $p && $p != /* && $p != *..* ]] || { echo "bad drop path: $p"; exit 1; }
  rm -rf "$WT/$p"
done < "$LIST"

# Em dashes, the display name and the scrub list, in text files only
find "$WT" -type f -not -path "$WT/.git" -not -name .git -not -name .npmrc -print0 |
  perl -e '
use strict; use warnings; use utf8;
binmode STDERR, ":encoding(UTF-8)";
my ($list, $wt) = @ARGV;
my (@subs, @lines, @checks);
open my $L, "<:encoding(UTF-8)", $list or die "$list: $!";
while (<$L>) {
  chomp; next if /^\s*(#|$)/;
  if (/^sub (.*) => (.*)$/) { my ($p, $r) = ($1, $2); $r = "" if $r eq "(none)"; push @subs, [qr/$p/, $r]; }
  elsif (/^line (.*)$/)     { push @lines, qr/$1/; }
  elsif (/^check (.*)$/)    { push @checks, qr/$1/; }
}
my $NAME = qr{(?<![\w/@.-])Youtarr(?![\w/-]|\.\w)};
# Lines holding identifiers an install or another program relies on keep the old name
my @keep = (qr/\[Youtarr:/, qr/X-Plex-Product/, qr/product%5D=Youtarr/, qr/User-Agent.*Youtarr/);
my @files = do { local $/ = "\0"; map { chomp; $_ } <STDIN> };
my @bad;
for my $f (@files) {
  next if -l $f;
  open my $in, "<:raw", $f or die "$f: $!";
  my $s = do { local $/; <$in> }; close $in;
  next if index($s, "\0") >= 0 or !utf8::decode($s);
  my $orig = $s;
  my $rel = substr($f, length($wt) + 1);
  (my $base = $rel) =~ s{.*/}{};
  unless ($rel =~ m{^LICENSE}) {
    if ($base =~ /\.(js|ts|tsx|cjs|mjs|json|html|css|md|mdx|ya?ml|sh|py|txt|example)$/ || $base =~ /^Dockerfile/) {
      $s =~ s/ \x{2014} /: /g; $s =~ s/(?<=\S)\x{2014}(?=\S)/, /g; $s =~ s/\x{2014}/-/g;
      unless ($rel =~ m{^(CHANGELOG\.md|CONTRIBUTORS\.md|website/)} or $base eq "package-lock.json") {
        $s = join "", map { my $l = $_; (grep { $l =~ $_ } @keep) ? $l : $l =~ s/$NAME/Tributary/gr } split /(?<=\n)/, $s;
        # test and story files also hold the name inside regex literals, /...Youtarr.../i, in any case
        if ($rel =~ m{__tests__|\.test\.|\.stories\.}) {
          $s =~ s{(?<=[\s(,=:\[]/)([^/\n]+)(?=/([gimsuy]*)[,;)\s\]])}{ my $r = $1; my $ci = $2 =~ /i/; $r =~ s/(?<![\w.\\\/@-])([Yy])outarr(?![\w\/-])/$1 eq "Y" ? "Tributary" : $ci ? "tributary" : "youtarr"/ge; $r }ge;
        }
      }
    }
    $s =~ s/$_->[0]/$_->[1]/g for @subs;
    my $n = 0;
    $s = join "", grep { my $l = $_; $n++; my $hit = grep { $l =~ $_ } @lines; print STDERR "removed $rel:$n: $l" if $hit; !$hit } split /(?<=\n)/, $s;
  }
  if ($s ne $orig) {
    my $out = $s; utf8::encode($out);
    open my $o, ">:raw", $f or die "$f: $!"; print $o $out; close $o;
  }
  for my $c (@checks) { if ($s =~ $c) { push @bad, "$rel ($c)"; last; } }
}
if (@bad) { print STDERR "scrub check failed in:\n  $_\n" for @bad; exit 1; }
' "$LIST" "$WT" || { echo "scrub failed; the worktree is left at $WT for inspection"; exit 1; }

# Tributary's own logos replace the dropped ones (taken from main), and the two
# components that import the dropped wordmark now import the SVG one
for a in frontend/public/favicon.ico:client/public/favicon.ico \
         frontend/public/logo192.png:client/public/logo192.png \
         frontend/public/logo512.png:client/public/logo512.png \
         frontend/src/tributary-wordmark.svg:client/src/tributary-wordmark.svg; do
  git show "main:${a%%:*}" > "$WT/${a##*:}"
done
perl -pi -e 's{/Youtarr_text\.png}{/tributary-wordmark.svg}' \
  "$WT/client/src/components/AuthSplash.tsx" "$WT/client/src/components/layout/NavHeader.tsx"

git -C "$WT" add -A -f
if git -C "$WT" diff --cached --quiet; then
  echo "nothing changed since the last import of $TAG; no new commit"
  git worktree remove "$WT"
  exit 0
fi
git -C "$WT" commit -q -F - <<EOF
$SUBJECT

Imported by scripts/import-upstream.sh from $REPO
at $TAG ($COMMIT), under the ISC license.
EOF
git -C "$WT" tag -a "$VTAG" -m "$SUBJECT"
git -C "$WT" log --oneline -1 --decorate=short
git worktree remove "$WT"
