# Third Wave trust and provenance convergence

Base main: 8cd8df2dec677d2cb1a7524a140b0344778dcd9f. Parent: 40a0703d6dc095606e8c3fd516dcc7e63e127b65 (PR #159, hardware route proposal only).

Preserve exact reviewed source/test blobs from #151 (restricted URI SAN binding) and #156 (unsigned SLSA projection). Main already carries the signed FRAME observation role implementation; do not replace it. Preserve all existing CI checks and require both additional markers. This is integration of existing slices, not new SPIRE federation or signed SLSA certification. Local full clone and bundle prerequisites unavailable; hosted exact-head CI required. Production admission DENY. No automatic merge.
