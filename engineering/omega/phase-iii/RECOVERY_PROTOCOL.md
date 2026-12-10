# Recovery boundary
Acquire a short DB-clock lease with a host-owned worker identity; renew explicitly,
or release when safely idle. An expired lease does not imply a task never ran.
On uncertain commits retire the connection and adapter, inspect the verified
durable state with a fresh owner, and follow existing replay rules.
* Existing settled result: reuse it and reconstruct missing metadata only.
* Orphaned claim: continue holding the units, no automatic retry/release.
* Missing/changed fence: deny writing, including at commit. Acquire a new fence
  before resuming under a new owner.
* Corruption: block; use an independently pinned archive head for forensic checks.
  Never truncate, rewrite history, or invent settlement.
