# W03 — STEEL / AURA spectrum handoff

Status: review-only candidate. W03 extends the existing AURA root shell and JACKBOT event store, without competing with the W01 transport or W02 analysis runtime.

Source inspected:
- STEEL org main 12fe999789fe7c415baa6a09139a95d8e3f4acc7: src/lib/aura/engine.ts (STEEL master tap, Web Audio AnalyserNode, frequency/time-domain reads), src/components/aura-stage.tsx.
- AURA org main 22caaeac17bf157cc6354d570f574bff2731e644: src/App.tsx (simulated spectrum).
- KRATT main 53ac3290a6534d7d87331d8a19db50480720756c: existing AURA root shell and JACKBOT event store.
- Both org branch-creation attempts returned HTTP 403 Resource not accessible by integration. No org code was changed. Personal AURA address redirects to the org repo; personal STEEL inspected paths returned 404. No canonical substitution was made.

## Data contract and usage

`packages/kratt-core/src/audio-spectrum.mjs` is the shared portable contract. A frame contains 64 equal-width frequency-band averages of Web Audio's quantized dB display bins (0..255), capture time, FFT size, sample rate and display scaling. These are NOT linear RMS/energy, raw PCM, a recording, source authentication or verified evidence. A spectrum can still contain sensitive derived information. Transfer only on explicit user request; no auto-upload, network bridge or microphone permission. JSON limit 8 KiB. Unverified labels and authority NONE are mandatory.

The KRATT root AURA shell now renders an explicitly imported frame and labels it an unverified offline snapshot, not live STEEL audio. It does not send the import to a server or persist it. Clear removes the in-memory snapshot. Existing demo remains distinct.

A trusted host may call `recordImportedSpectrum(raw,{context,eventStore,authorize})` using the existing JACKBOT event store and PrimeStore. Default DENY. SourceId, principal and correlation must be bound by the trusted host; never pass a browser-declared identity. The journal retains only metadata/digest and an explicitly unverified reference, not the spectrum itself. This is local metadata registration, not TÖEPÄRA evidence verification, CERBERUS admission, provider connection or an execution receipt. Do not promote the unverified reference to evidence. No automatic browser-to-JACKBOT transfer is configured.

## STEEL integration when write access is restored

Reuse the portable contract module (and .d.mts declaration) at a pinned version in STEEL. In its existing aura engine, expose an explicit capture function checking the real active handle (handle.steelTap, useAura.getState().source === "steel", playing state, current tapSteelMaster()?.ctx === handle.ctx and running AudioContext) before invoking captureAnalyserSpectrum(handle.analyser, "steel-master"). Export JSON only after a user click. No new audio tap, no raw PCM export. In official AURA port the existing KRATT root import change after confirming source ancestry and compatible file hash. Verify the two actual browser apps and their handoff before claiming live integration.

## Verification and rollback

`npm run kratt:test` covers contract and metadata journal restart/deduplication, malformed data, authorization and bounds. `npm run typecheck`, `npm run build` cover root AURA. Fixtures/test doubles are not physical audio capture evidence. Browser interaction, official product export and cross-repository runtime remain NOT_RUN / NOT_CONNECTED. Revert the scoped PR to roll back source; no migrations, no production changes. Existing journals are not deleted by rollback.
