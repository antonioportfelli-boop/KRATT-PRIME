# Verified baseline
#120 exact head `28bd823dbca6dfd4a806f043806eba8aa2e8b7f8`; historical
durability CI `48417679788`. The PR merged into the stacked Phase II branch
at `577c426875bcfc6c5a5babaae3aa45da6ed52eeb`, not directly into main.
Main `74201c7b0ad30a39e8ae4aa20b823bea21353fbd` already contained the
merged #118 and the #115 continuum. Phase III reconciles those branches only
on its own branch: seven documentation conflicts retained both layers, and
two add/add conflicts kept the #120 capability changes after checking that
the main-side files were byte-identical to #118. Reconciled base tree
`413a64c006711709c2106357a31fcfe0325f16c2`.
