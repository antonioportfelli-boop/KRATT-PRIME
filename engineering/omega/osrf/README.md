# W03 · V20.4 pair conformance

Run an isolated FRAME.9 observation and KRATT PRIME review on Linux x86-64. The producer and consumer use an inherited Unix socket pair with one-session mutual TLS 1.3. Credentials are generated in a private temporary directory. The output contains a real host observation, so keep it private. The review creates no service, public listener, business permission or GOLIATH acknowledgement.

## Inputs

Use trusted local clones of the two canonical repositories with these commits available. The KRATT adapter revision precedes this test directory so the manifests can identify the exact commit they test. The file hashes in `BUILD_EVIDENCE/build-A.json` describe the source closure built from those revisions. They do not certify a running deployment.

| Component | Repository ID | Pinned source |
| --- | --- | --- |
| FRAME.9 | 1408364881 | [dbf4574](https://github.com/antonioportfelli-boop/FRAME.9/commit/dbf4574c7ac446154816590f95308a3f8c8f860f) |
| KRATT PRIME | 1440426380 | [aae3649](https://github.com/antonioportfelli-boop/KRATT-PRIME/commit/aae36491e8289060e16313fd7f758d18a2f5cc84) |

Use Node 22.24.0 and Python 3.12 with the packages in [REVIEW/requirements.txt](REVIEW/requirements.txt) in an isolated environment. No production material or external services are needed. Review the harness and the pinned sources before running them.

## Reproduce the pair

Start at the root of the KRATT PRIME checkout containing this directory. Adjust the sibling FRAME.9 path if needed. The detached worktrees keep existing branches unchanged. Preparation checks both commits, both trees, the manifests, the contract, the complete file sets and the artifact digests. Output paths must be new.

```bash
set -euo pipefail
umask 077
K=$(pwd -P)
F=$(cd ../FRAME.9 && pwd -P)
S="$K/engineering/omega/osrf"
D=$(mktemp -d)
git -C "$F" worktree add --detach "$D/frame" dbf4574c7ac446154816590f95308a3f8c8f860f
git -C "$K" worktree add --detach "$D/adapter" aae36491e8289060e16313fd7f758d18a2f5cc84
python3 -I -B "$S/prepare.py" --frame "$D/frame" --adapter "$D/adapter" --output "$D/kit"
python3 -I -B "$D/kit/CLI/check.py" validate --json
python3 -I -B "$D/kit/CLI/check.py" plan --json
python3 -I -B "$D/kit/CLI/check.py" pair-test --output "$D/sample" --json
(cd "$D/kit/SDK" && python3 -B -m unittest -v test_pair)
OSRF_DIAGNOSTICS="$D/diagnostics" node --test "$D/kit/PRODUCT_INTERFACE/measure.test.mjs"
(cd "$D/adapter" && OSRF_SAMPLE="$D/sample" node --test \
  packages/kratt-core/test/integration/osrf-review.test.mjs \
  packages/kratt-orchestrator/test/{function-graph,osrf-plan}.test.mjs)
```

The pair result reports `STOPPED` after both children exit. The optional `health --json` command returns exit code 3 and `BLOCKED` for the full system. The command returns 2 for rejected input or failed verification. The plan and observation grant no authority.

## Optional PostgreSQL replay

Use a disposable, non-root engineering environment with PostgreSQL 17.12 binaries on PATH and the repository's locked Node dependencies including pg 8.23.1 available in the detached adapter checkout. Keep the worktrees and output from the preceding steps. The following command creates two temporary SCRAM clusters on loopback. It kills test writers, restarts the second cluster, checks fencing and duplicate handling, then deliberately corrupts a disposable journal entry. Both clusters are stopped and removed on normal completion. Never point this test at an existing database.

```bash
bash "$S/REVIEW/run-pg.sh" "$D/adapter" "$D/sample" "$D"
```

This checks KRATT journal recovery against a saved observation. It does not test GOLIATH admission, full runtime recovery or power loss. Keep the local reports under `$D/pg-evidence` private.

## Finish

Remove the two temporary worktrees after review. Retain or securely dispose of the local observations and test results under `$D` according to your data policy. Do not commit their contents.

```bash
git -C "$F" worktree remove "$D/frame"
git -C "$K" worktree remove "$D/adapter"
```
