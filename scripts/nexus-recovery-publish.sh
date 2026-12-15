#!/usr/bin/env bash
set -euo pipefail
# Trusted authenticated clone only. Default is local verification; --publish
# explicitly permits a normal fast-forward push to the reserved integration ref.
[[ $# -ge 1 && $# -le 2 ]] || { echo 'Usage: bash nexus-recovery-publish.sh EXTRACTED_PACK [--publish]'; exit 2; }
pack=$(cd -- "$1" && pwd)
mode=verify
if [[ $# == 2 ]]; then [[ "$2" == --publish ]] || exit 2; mode=publish; fi

base=af2a26597f80fed6863e87c05a9a5adc57a05c3f
vi2=c1327d793faafa102d71706fe41d318acaa64ef2
vi5=22512cbc86a18dcc3b7f95b97db70b898d7d008d
v1=f28b0f8e101d3e86a5da00554b4de1d6012e66a4
tree=7046eb3675f239f7b6b7153cc01ffa2c8af8f113
target=refs/heads/integration/nexus-omnilink-v1.1
fail() { printf 'BLOCKED: %s\n' "$1" >&2; exit 2; }
(
  cd "$pack"
  printf '%s\n' \
    'acad4746bd86fb7cd641a84b93eabdbed0cde92ba5054e19477f2ce6e72b4eee  NEXUS_OMNILINK.bundle' \
    '32d45446c074d725efcb2e08f094fa847739b1cfb985fccbcc10e02d7a28567e  NEXUS_V1_1.patch' \
    'cbdb663ee03aaba53b8f6d84cbb296aa8caec0258eb4e8a33fc6ff1218a76c91  NEXUS_V1_2.patch' | sha256sum -c -
)
case "$(git remote get-url origin)" in
  https://github.com/antonioportfelli-boop/KRATT-PRIME.git|https://github.com/antonioportfelli-boop/KRATT-PRIME|git@github.com:antonioportfelli-boop/KRATT-PRIME.git|ssh://git@github.com/antonioportfelli-boop/KRATT-PRIME.git) ;;
  *) fail 'origin mismatch';;
esac
remote_sha() { git ls-remote --exit-code origin "$1" | cut -f1; }
[[ "$(remote_sha refs/heads/main)" == "$base" ]] || fail 'main changed; re-audit'
[[ "$(remote_sha "$target")" == "$base" ]] || fail 'reserved target changed; re-audit'
git fetch --no-tags origin refs/heads/main
[[ "$(git rev-parse FETCH_HEAD)" == "$base" ]] || fail 'base fetch mismatch'
git bundle verify "$pack/NEXUS_OMNILINK.bundle"
git fetch --no-tags "$pack/NEXUS_OMNILINK.bundle" refs/heads/feature/nexus-omnilink
[[ "$(git rev-parse FETCH_HEAD)" == "$v1" ]] || fail 'bundle tip mismatch'
[[ "$(git rev-parse "$v1^1")" == "$vi5" && "$(git rev-parse "$v1^{tree}")" == "$tree" ]] || fail 'lineage mismatch'
git merge-base --is-ancestor "$base" "$vi2"
git merge-base --is-ancestor "$vi2" "$vi5"
git fsck --connectivity-only --no-dangling "$v1"
work=$(mktemp -d)
git worktree add --detach "$work" "$v1"
printf 'Isolated worktree: %s\n' "$work"
cd "$work"
for patch in NEXUS_V1_1.patch NEXUS_V1_2.patch; do
  git apply --check --index "$pack/$patch"
  git apply --index "$pack/$patch"
done
git diff --cached --check
node --test packages/kratt-orchestrator/test/nexus*.test.mjs
npm ci
npm run typecheck
npm test
npm run build
git diff --exit-code
git commit -m 'feat(nexus): runtime probe and isolated closure verification'
candidate=$(git rev-parse HEAD)
[[ "$(git rev-parse HEAD^1)" == "$v1" ]] || fail 'candidate parent mismatch'
printf 'CANDIDATE_SHA=%s\n' "$candidate"
if [[ "$mode" == publish ]]; then
  [[ "$(remote_sha refs/heads/main)" == "$base" && "$(remote_sha "$target")" == "$base" ]] || fail 'remote changed before push'
  git push origin "HEAD:$target"
  [[ "$(remote_sha "$target")" == "$candidate" ]] || fail 'remote post-push mismatch'
  printf 'PUBLISHED_SHA=%s\n' "$candidate"
fi
echo 'PostgreSQL and native GET require matching remote closure workflow; external authorities remain unverified.'
