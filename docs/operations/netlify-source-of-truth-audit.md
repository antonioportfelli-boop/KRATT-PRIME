# Netlify source-of-truth and deployment provenance audit

**Review date:** 2026-12-02  
**Scope:** Three named Netlify sites, latest observed deployments, source binding, deploy metadata and connector-visible configuration.  
**Change boundary:** Read-only. No deployment, promotion, configuration edit, environment-variable change or repository binding was attempted.

## Executive finding

None of the three named sites is proven by the available Netlify deployment metadata to be connected to the inspected KRATT PRIME Git repository, branch or commit.

The inspected deployments were created by **upload**. Their Git branch and Git commit fields are empty. A reachable URL and a `ready` deploy state therefore prove only that Netlify has a deployed artifact, not that GitHub-to-Netlify CI/CD is configured or reproducible.

**Status:** Git source binding and reproducible CI/CD **UNVERIFIED**. Do not claim that `kratt-fabric.netlify.app` is deployed from the inspected personal or organization KRATT PRIME repository.

## Site and latest deployment inventory

| Site | Site ID | Latest observed deploy | State/context | Git branch | Git SHA |
|---|---|---|---|---|---|
| `kratt-fabric` | `1082c1a5-9e71-43ca-a70d-cf4c1c30c942` | `6b0bbd5d59c844d81da81c8d` | Ready / production / upload | Empty | Empty |
| `architect-3xtrinity` | `31e7cbc9-76e4-41c0-bc7b-0c089947e2a5` | `6acaf6dbb69e967e39629c62` | Ready / production / upload | Empty | Empty |
| `apex-offer-desk` | `f07f0144-9ba2-40b2-a151-840932c4142f` | `6ab86a657189d8ae2f4df66f` | Ready / production / upload | Empty | Empty |

Additional recent `kratt-fabric` deploy history also returned upload-based deploys with empty branch binding. The latest observed `kratt-fabric` deploy was created at `2026-11-29T05:51:25.438Z`.

## Site identity and provider metadata

### kratt-fabric
- Primary URL: `https://kratt-fabric.netlify.app`
- Latest deploy: `6b0bbd5d59c844d81da81c8d`
- Framework metadata: TanStack Start.
- Runtime functions: one server function and one Edge Function reported for the inspected deploy.
- Header rules: two reported; no redirects reported.
- Access control metadata: no password or team SSO requirement reported.

This is evidence that the deployment has server/edge runtime artifacts. It does not prove those routes are bound to KRATT PRIME or that their backend operations work end-to-end.

### architect-3xtrinity
- Primary URL: `https://architect-3xtrinity.netlify.app`
- Latest deploy: `6acaf6dbb69e967e39629c62`
- Framework metadata: Vite.
- Functions: none reported in the inspected deployment metadata.
- Access control metadata: team SSO is required for all project access.

### apex-offer-desk
- Primary URL: `https://apex-offer-desk.netlify.app`
- Latest deploy: `6ab86a657189d8ae2f4df66f`
- Framework metadata: not identified by the inspected metadata.
- Functions: none reported.
- Access control metadata: no password or team SSO requirement reported.

## Configuration verification matrix

| Required evidence | Result | Qualification |
|---|---|---|
| Netlify site identity | Verified | Site IDs and names match the three requested sites |
| Latest deploy IDs/states | Verified | All three latest observed deploys are ready |
| Deploy trigger | Verified | Upload-based |
| Git repository binding | **Not established** | No repository binding surfaced |
| Git branch binding | **Not established** | Branch fields empty |
| Exact deployed commit SHA | **Not established** | Commit fields empty |
| Build command | Unknown | Not exposed by the current connector response |
| Publish directory | Unknown | Not exposed |
| Build framework | Partial | TanStack Start / Vite / not identified as above |
| Functions / Edge functions | Partial | Only deploy metadata counts/types available |
| Environment-variable names | No names returned | The site-level environment-variable queries returned no entries; team query returned an empty set. This is not a secret audit and does not establish configuration in other hosting providers. |
| Redirect configuration | Partial | No redirects reported for kratt-fabric; not all site config was exposed |
| Route accessibility and API behavior | Not tested in this audit | No synthetic route or API success is claimed |
| Build logs | Not obtained | No exact Git build/run provenance to correlate |
| Deploy source reproducibility | **Not established** | Upload artifacts are not bound to a source commit |

The Netlify connector did not expose build command, publish directory, full redirect configuration, or build log content for these site records. Do not infer missing configuration from a missing connector field.

## Relationship to GitHub and Lovable

The intended Lovable project “My Side Project” has published source commit `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8` and a Supabase cloud database. That project source identity is separate evidence; no Netlify deploy metadata connected the three sites to that Lovable commit.

The inspected KRATT PRIME personal main is `2bb65273b3fd8603fc13fb7e3795a02548c53a46`; its organization counterpart is `e0f1510e4aec2c2437404b7c88030a189fb5a340`. Neither SHA appears in the inspected deploy Git binding because no Git binding was returned.

## Safe next steps

1. Obtain the authoritative Netlify site configuration from the owner/UI or API surface that exposes repository link, build settings and deploy logs.
2. For each site, record the linked repository, branch, exact commit, build command, publish directory, runtime functions, redirects and environment-variable **names only**.
3. Compare the configured source against the intended repository and Lovable source; do not infer a binding from matching names.
4. Establish one non-production preview from an isolated feature commit only after the repository binding and build settings are verified.
5. Record the preview deploy ID, exact commit SHA, build logs, test results and rollback URL.
6. Keep existing production deploys and promotions untouched until separately authorized.

## Acceptance gate

A site may be labelled **Git-integrated / reproducible** only when the provider reports the exact repository and branch and the deployed artifact is tied to a known commit SHA whose build logs and test evidence are available.

A site may be labelled **runtime-integrated** only after its actual routes and APIs have been exercised with scoped test credentials and evidence is captured for authorization, persistence, idempotency and error paths.

**No preview was created during this audit.** The source/build binding is not sufficiently established to guarantee that a preview would test the intended feature commit.
