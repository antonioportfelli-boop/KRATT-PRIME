# Comparing W03 replay results offline

A reviewer can now check a source run and a CLI rebuild from one GOLIATH
test job together. The check is intentionally outside native intake, the
signed evidence ledger and candidate admission. A consistent pair can still
be fabricated if the producer and the reference data are both untrusted.

## Collect the inputs

1. Check the three canonical provider identities, commit and tree IDs, CLI
   source revision and expected zipapp SHA-256 out of band. Do not copy
   reference values from an unverified summary.
2. Inspect the provider job, its pipeline, the checkout log and retention
   deadline. Save only the projected fields below. Do not store a raw
   job log, access token, host measurement or operator identity.
3. Obtain source.json and cli.json for that job. Compare their SHA-256
   digests against independently retained values. If recovering from a
   trace, preserve the two original JSON blocks, without runner prefixes.
   Trace bytes do not establish the identity of a downloadable archive.
4. Serialize each file with JSON.stringify(value, null, 2) and one LF.
   Deliver the SHA-256 of expected.json to the reviewer separately. A
   digest obtained only from the same package is a consistency check.
   Refresh provider state, time and the exclusion list for each review.

## Run on a trusted Linux workstation

```sh
node scripts/check-w03-review-pair.mjs "$EXPECTED_SHA256" \
  expected.json provider.json source.json cli.json
```

Append any locally excluded positive job IDs as extra arguments. An empty
list means there are no *local* exclusions. No remote revocation service
is consulted. The operator owns the reference digest and the system clock.
The script opens four regular files of up to 16 KiB each, rejects symbolic
links at the final path component and does not print error payloads.

### Reference fields

| File | Required keys |
| --- | --- |
| expected.json | frameId, krattId, projectId, pipelineId, jobId, frame, frameTree, kratt, krattTree, goliath, goliathTree, cliCommit, node, packageSha256, providerSha256, sourceSha256, cliSha256 |
| provider.json | projectId, pipelineId, jobId, name, status, pipelineStatus, commit, pipelineCommit, allowFailure, startedAt, finishedAt, expiresAt |
| source.json and cli.json | Exact goliath-w03-review-test/v1 producer output, in SOURCE then REBUILT_CLI order |

Provider IDs are positive integers. The two commit fields come from job.commit.id
and job.pipeline.sha. expiresAt is the artifact retention deadline. Timestamps
are UTC with three fractional digits and a trailing Z. Expected input hashes
use lowercase hex without a prefix. packageSha256 covers the inner zipapp.
The byte hashes cover the complete JSON files including their final LF.

## Interpret the result

Exit 0 reports STRUCTURAL_PAIR_MATCH only. Each run must keep a single
receipt across duplicates and restart. The two runs are separate observations
and must have distinct receipts. Invalid order, excluded job, incomplete CI,
out-of-window time, byte or source drift, altered results and extra fields
return a nonzero exit. The pair digest commits to the checked reference values
under the W03 domain. It is not a signature, an OIDC verification or an
approval. A new job or source revision requires a new comparison.
