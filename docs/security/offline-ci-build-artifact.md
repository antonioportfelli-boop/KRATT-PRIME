# Offline CI build evidence check

Use the untouched Actions archive, a separately fetched Actions REST artifact
object, and expected pins from an independently selected candidate and workflow:

```sh
python3 scripts/verify-ci-build-artifact.py artifact.zip provider-metadata.json expected-pins.json
```

The expected-pins object must contain exactly: artifactId (integer), repository,
repositoryId, commit, tree, lockfileSha256, workflowRef, workflowSha, runId,
runAttempt and jobKey (strings). Tree and lockfile digest refer to the checked-out
candidate. Get the workflow revision and actual checkout from the run/job
evidence. Do not populate expected pins from the untrusted archive manifest.
Retrieve metadata through an authenticated provider connection; saved JSON is
not independently authenticated by this CLI.

The check caps input size, checks the provider digest and repository/run/ref
bindings, reads only the two expected regular ZIP entries in memory, verifies
the inner archive's SHA-256 without unpacking it, and requires an unexpired
provider artifact and a complete passing regression summary. It exits nonzero
on rejection. No network call, signature verification, job-log certification,
build-witness enrollment, candidate admission or runtime authority is implied.
`BYTE_BINDINGS_MATCH` reports consistency of supplied pins and retrieved bytes.
