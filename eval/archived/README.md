# Archived extraction workflows

On 18 December 2026 the app retired Standard, Selective, Record, Decision-first and Property-first extraction. The active entry points are `server/extract.ts` for Direct LLM, `server/services/rhf.ts` for Three-step LLM and `server/services/autore.ts` for AutoRE.

This directory retains the retired extractors and helpers used for benchmark replay and regression tests in the current tree. Keep imports one-way. Only historical evaluation code and tests should import this directory. The old decision pipeline used the separate System One client that remains under `server/decisions`.

Saved revisions and evidence remain readable. Start a new extraction to replace an unfinished historical run. A new run cannot reuse the old workflow's checkpoints.
