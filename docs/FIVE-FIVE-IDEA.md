# 5_5IDEA v1: offline estimation

The current slice compares planning estimates inside KRATT; it neither authorizes nor executes plans. No database, new dependency, provider or deployment is needed. A score is not an evidence verifier.

- `objectiveMath(operation, first, second)` requires quantities of the form `{value, unit}`. Units are fixed by operation (seconds, objective units, resource units, ratios, or costs). It implements forward/inverse planning, cost efficiency, break-even and Amdahl's bound. A negative or zero per-run saving yields no break-even. Computations use binary floating point, not accounting arithmetic. Break-even rejects unsafe integer counts; decimal inputs at integer boundaries can round up by one run.
- `assessIdeaEstimates(jsonText)` expects schema `kratt-five-five-idea/v1`, an objective with an ID and version, baseline metrics and at most 32 candidates. Goal and reliability are normalized estimates in [0, 1]. Cost metrics must use milliseconds and consistent profile-local complexity/resource scales for all candidates. Costs divide by the baseline per dimension; weights shape the ranking, while hard estimate thresholds exclude rows before Pareto filtering.
- Equal or worse estimated scores leave the baseline recommendation in place. Where there is an improvement, candidate ID breaks ties. There is still no selected verified candidate. `ESTIMATED_SCORE`, `INSUFFICIENT_VERIFIED_EVIDENCE`, `authority: NONE`, and `dispatchAllowed: false` are fixed outputs. Input cannot supply approval flags.
- `replayIdeaEstimate(jsonText, expectedDigest)` recomputes the estimate digest with the existing CIA canonical serializer. Keep the original input and expected digest separately for replay. It is not a signature, independent verification, or a durable receipt store. Duplicate JSON members are treated according to JavaScript parsing; the digest binds the parsed semantics, not wire bytes. Do not use this parser as an authorization boundary.
- `projectIdeaWork(jsonText)` delegates scheduling, cycle detection, resource capacities and critical path to the existing JACKBOT planner. Timeline/dependency estimates do not establish interface compatibility or tenant authorization.

Run `node --test packages/kratt-orchestrator/test/five-five-idea.test.mjs` on Node 22. A future authoritative consumer must reuse existing tenant, evidence, and approval checks independently of this estimator.

`compareIdeaObjectives(jsonText)` reuses RELATIVITY's comparison and stability
functions. It holds baseline and candidate inputs fixed and varies the profile
thresholds or weights in up to 16 named, equal-weight counterfactuals of the
same objective ID/version. A context with no estimated option is counted and
reported separately, not included in the stability denominator. The report
distinguishes weight sensitivity, infeasible constraints and an unresolved
comparison. Its digest binds the baseline receipt and counterfactual receipts.
It is neither statistical confidence nor policy or evidence verification.

The `DISCRETE_SUGGESTION_ID_MATCH` metric compares recommendation IDs. Its
denominator includes only named counterfactuals with a non-null outcome and a
non-null baseline to compare against. `evaluated` still counts named
counterfactuals only; `noEstimatedOption` counts null suggestions across the
baseline **and** all named counterfactuals. A missing baseline or no comparable
context makes stability unresolved. Receipt schema v2 makes this correction explicit to the
reported count; receipt digests from prior revisions are not rewritten.
