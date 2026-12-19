# Relationship extraction, phases 20–23

See the [non-geographic recovery experiment](RECOVERY.md) for all five variants on a further 100 articles and the trade-offs of selective review.

This experiment covers directed relationships among known entities. It uses 100 [Re-DocRED](https://github.com/tonytan48/Re-DocRED) development articles with 2,459 distinct reference triples across the same 20 properties as the previous 100-document pilot. The new selection has no shared titles or identical normalized texts with that pilot. We excluded overlapping training titles before fitting, including the duplicate article Lark Force. Pretraining exposure is unknown. The four topic groups use keywords and contain 25 Wikipedia articles each, with at most 32 supplied entity clusters. These are approximate topics from one dataset.

See the [independent 100-article holdout run](HOLDOUT.md) for the updated scorer and explicit candidate IDs.

## Results

| Arm | Correct / predicted | Micro precision | Recall | F1 | Secondary recall | Tokens | Tokens per hit |
|---|---:|---:|---:|---:|---:|---:|---:|
| A Direct | 357 / 650 | 54.92 | 14.52 | 22.97 | 6.14 | 117406 | 328.87 |
| B Current compact + rules | 481 / 770 | 62.47 | 19.56 | 29.79 | 11.09 | 119803 | 249.07 |
| C Calibrated rules | 472 / 707 | 66.76 | 19.19 | 29.82 | 10.13 | 119803 | 253.82 |
| D Proximity + Luna | 117 / 219 | 53.42 | 4.76 | 8.74 | 0.29 | 73124 | 624.99 |
| E Local classifier + Luna | 779 / 1118 | 69.68 | 31.68 | 43.56 | 28.76 | 81404 | 104.50 |

Secondary means the head index is nonzero. Exact typed, directed matches count once per document. No credit for aliases across clusters. Scores measure reference agreement. Sentence anchors locate mentions and cannot establish entailment.

| Topic | B precision / recall | E precision / recall |
|---|---:|---:|
| Sports | 59.46 / 25.00 | 66.39 / 30.30 |
| Arts | 65.66 / 22.81 | 62.37 / 20.35 |
| Geography | 62.10 / 16.55 | 73.20 / 48.18 |
| Public affairs | 63.36 / 15.40 | 71.33 / 19.85 |

Keep E experimental. Geography accounts for much of the gain and both arts metrics regressed. The 40% recall target was missed. One run per method cannot establish precision noninferiority. A and B use ten articles per request. C reuses B's exact calls and is charged the same tokens. D and E use twenty with low reasoning effort and selected sentences. Token counts include cached inputs and all reported output including reasoning. Different batch sizes, effort and training supervision confound causal attribution. CPU training and scoring are additional costs. Review limits cap candidate counts, not actual token usage.

## Implementation and diagnostics

- Phase 20 measures endpoint coverage via subject participation, secondary recall, candidate recall, predictions, derivations and token cost in the scorer.
- Phase 21 compiles allowed type pairs. The opt-in server module accepts TBox signatures or a supplied profile and streams pairs to a bounded review list. In this experiment, type signatures observed at least twice in 600 training articles yielded 152,413 candidates covering 98.82% of references. D ranks by shared sentence, index distance and early head position. Its top 25 per document retained only 9.07% recall.
- Phase 22 trains a histogram gradient boosting classifier using the remaining eligible training articles except 300 reserved for threshold selection. Features include relation, entity types, positions, mention counts, training vocabulary and lexical cues. The lowest tested cutoff achieving 82% validation precision with at least 100 predictions was 0.60. C and E retain administrative chains, disable automatic inverse expansion and add a location-only country to containment prediction based on 58/60 matches in the prior pilot. This empirical rule is specific to this benchmark. The server keeps parent provenance separate.
- Phase 23 retains local predictions at 0.60 and above. E sends up to 28 lower-scoring candidates per document at or above 0.075 to Luna. The shortlist including local predictions covers 55.27% of references. Verified items below 0.30 stay suggestions. The 0.30 floor was a heuristic chosen during the experiment before scoring E, not independently calibrated. Future runs should avoid spending verification tokens below that floor if suggestions are unnecessary. D had four invalid returned positions and E had 76. Invalid positions were discarded. One D response omitted a document and was retried with both calls charged. Positional errors within valid ranges remain possible.

The local classifier alone at 0.60 reached 86.89% precision and 18.06% recall. Keeping the same shortlist at 0.30 without Luna or inference reached 65.84% precision, 36.60% recall and 47.05 F1 with zero model API tokens. Accepting all valid Luna selections plus local predictions before inference reached 49.17% precision and 42.21% recall. These offline diagnostics suggest testing local-only scoring against stable candidate IDs and targeted review on new articles. Neither reference accuracy nor the current classifier can be assumed to transfer to arbitrary ontologies.

## Reproduction

From the repository root with project dependencies, Python and curl, run these commands to recreate the sample and replay the recorded responses. The archive includes the type profile and local scores at or above the review minimum. Replay requires no CLI login or Python ML packages.

```sh
python research/scripts/relations-data.py
node_modules/.bin/tsx research/scripts/relations-score.ts --replay
```

For a live comparison use a fresh output/relations directory, run python research/scripts/relations-data.py --train, authenticate Codex CLI with access to gpt-5.6-luna and run the following in a Python environment with numpy 2.0.2 and scikit-learn 1.6.1. The scorer without --replay writes output/relations/predictions.json.gz. Existing responses are reused for matching prompt hashes.

```sh
OMP_NUM_THREADS=5 python research/scripts/relations-fit.py
node_modules/.bin/tsx research/scripts/relations-baseline.ts
node_modules/.bin/tsx research/scripts/relations-baseline.ts --compact
node_modules/.bin/tsx research/scripts/relations-review.ts D
node_modules/.bin/tsx research/scripts/relations-review.ts E
node_modules/.bin/tsx research/scripts/relations-score.ts
```

The Python model is a benchmark adapter. The reusable candidate service accepts a scoring callback. No default provider, storage or UI behavior changes.
