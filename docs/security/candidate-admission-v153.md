# Candidate admission in the V15.3 sandbox

This change builds on the #183 tree at 6f963a2bc11b89b0fcfa28164d428756392d1a10.
It adds an opt-in host library and a private additive migration. No endpoint,
default operator, release, federation pin, deployment or dispatch is installed.

## Trust boundary

The trusted host constructs createCandidateAdmission with a private pool,
current CIA trust store and rootSourceSha, tenant, minimumRevision, immutable
function registry, approved readPolicy and readCandidateCiPolicy snapshots,
provider readers and an enrolled OIDC anchor. Only manifestJson, graphJson
and estimateJson belong to the candidate. A serialized verdict cannot be
submitted for admission. Unknown requirements fail closed. This profile
supports a single GitHub repository with a root package-lock.json and one
run archive, with source, build and test requirements. Export semantics,
multi-repository nominations and self-contained runtime trust are outside it.

1. Recompute the estimate and graph, then verify every selected registry
   entry against the CRF release, provider, Git checkout and host lock digest.
   readSource supplies a pinned checkout and signed CRF inputs. Use an
   isolated checkout with no mutable or untracked files.
2. readArchive returns the scoped OIDC token and archive bytes. The #183
   verifier independently checks the issuer, repository, tree, workflow,
   run attempt, job, archive metadata, bytes, key and current candidate
   policy. GitHub archive metadata is run-scoped. It cannot alone identify
   which job produced the bytes.
3. readIndependentEvidence retrieves independent rebuild bytes, a report
   and two CIA statements. The GENESIS builder and RÄSTIK test reviewer
   must independently observe the recipe, subjects and ordered test counts,
   and bind the actual job output to the artifact. Use separate enrolled
   keys, independent of the candidate. Never sign a submitted digest on
   request. The signed subject covers the manifest, policy and test report.
   The policy pins the CI tuple, recipe, trust and registry revisions and
   required test counts. The manifest references exactly the archive SHA-256,
   test-report digest and lock SHA-256. A changed artifact, skipped test or
   missing proof denies verification.
4. Evidence and structural validation yield EVIDENCE_VALID and CANDIDATE_VALID.
   The independent human operator reviews the full binding. The existing
   nonce issuer signs sovereign-nonce-v1 over that binding plus nonceId,
   requestId, challenge and time window. Use the existing ledger to issue
   and bind it. A separate ARHIDEKT approval signs the complete nonce digest
   under candidate-admission-approval-v1, with tenant, keyId, issuedAt,
   expiresAt and decision APPROVE_CANDIDATE_ADMISSION. Keep signing keys
   outside the candidate, verifier and database.
5. admit re-verifies all evidence. It locks the current policy and bound nonce
   in that order. The DB checks identity, expiry, uniqueness and the receipt
   under synchronous commit. A competing revocation uses the existing nonce
   ledger. Whoever acquires the nonce lock first serializes the decision.
   Consumed approvals are terminal. Rotate policy with a higher revision
   for future admissions and update the database first to fence old hosts.
   An index prevents a second admission of the same tenant, ID and version,
   including with a different nonce. Failed transactions roll back both rows.
6. Only a confirmed commit returns CANDIDATE_ADMITTED. On ambiguous commit,
   discard the original connection and read back with the original signed
   inputs. A lost process may call recover with the same pair. A verified
   historical receipt returns RECOVERED_HISTORY. Missing or inconsistent
   state denies. Never reissue a grant to resolve an uncertain commit.
   Recovery does not imply current trust. Neither path authorizes runtime
   or release. No signing material, bearer token or artifact is journaled.

## Disposable database and roles

Apply migrations 0010, 0011, 0012, 0013 and 0022 in an isolated private
schema. A separate administrator controls candidate_admission_policy. It
has no default rows. Authority data must come from an independently approved
policy. The application cannot enroll or rotate it. Bind a non-owner login
with crf_bind_evidence_login and proof_writer. Grant SELECT and INSERT on
sovereign_nonce and candidate_admission, UPDATE on only the nonce state,
consumed_ms and execution_digest columns, and SELECT and UPDATE(lock_guard)
on candidate_admission_policy for row locking. Policy mutation is denied by
row checks and trigger. Keep the search path fixed to the private schema
and trusted catalog, with no create privilege for the application. Do not
give application credentials to a candidate. The database, operator and
verification host are separate trusted boundaries. A compromised database
owner is outside this proof. Preserve receipts and terminal nonce rows on
rollback. Disable the optional host call to revert behavior.

## Reproduction and limits

Use Node 22, Git, npm ci and a disposable loopback PostgreSQL 17 database
named kratt_inference_test. The test administrator must be able to create
temporary roles and schemas. Supply KRATT_INFERENCE_TEST_DATABASE_URL only
to the test process. Run the following from the repository root.

```sh
node --test packages/kratt-orchestrator/test/candidate-admission.test.mjs
npm test
npm run typecheck
npm run build
```

The focused suite requires eleven passes and zero skips. It uses real Git
objects, temporary keys, controlled provider and rebuild inputs, separate
Node processes and native PostgreSQL. Loss of the COMMIT reply is injected
after a real commit. Process termination is exercised on both sides of the
commit. No live operator, enrolled production witness, hosted OIDC archive
exchange or independent security review is asserted by these tests.
