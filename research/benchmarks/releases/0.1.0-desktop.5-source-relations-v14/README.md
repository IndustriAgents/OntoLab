# SciER rerun with source-grounded relations

OntoLab working-tree candidate on base `cb4fdd8`, extraction prompt `2026-12-source-relations-v14`. Both models ran through the automatic product and a fresh direct prompt on all 16 scientific papers. The product now asks for directed relations with source mentions before assembling stable entity IDs. The [original release](../0.1.0-desktop.5-cb4fdd8/README.md) and its [missed-fact audit](../0.1.0-desktop.5-cb4fdd8/extraction-audit.md) motivated the change.

## Canonical graph results

Both precision and recall improved for both models on both splits. The largest gain was standard-split Luna, which recovered 74 reference facts compared with 26 previously. Direct prompting still had higher canonical F1 in all four comparisons. Both out-of-distribution improvement intervals include zero.

All values are percentages or F1 points. The headline uses the original display-label export, exact directed typed triples, paper-level deduplication and pooled micro scores. A failed paper contributes its entire reference set and zero predictions. Citation F1 additionally requires a quote unique to an annotated sentence.

| Split | Model | Original OntoLab P / R / F1 | Candidate OntoLab P / R / F1 | F1 change [95% interval] | Fresh direct P / R / F1 | Candidate citation F1 |
|---|---|---:|---:|---:|---:|---:|
| Standard | Haiku | 5.1 / 1.3 / 2.1 | 9.1 / 2.1 / 3.4 | +1.3 [+0.7, +1.8] | 28.7 / 8.9 / 13.5 | 2.3 |
| Standard | Luna | 4.8 / 1.9 / 2.7 | 13.8 / 5.5 / 7.8 | +5.1 [+2.6, +8.4] | 17.6 / 7.5 / 10.5 | 6.9 |
| Out of distribution | Haiku | 8.1 / 2.6 / 3.9 | 13.4 / 3.4 / 5.5 | +1.6 [-1.4, +4.1] | 31.3 / 9.1 / 14.0 | 4.8 |
| Out of distribution | Luna | 9.9 / 3.4 / 5.1 | 17.0 / 5.2 / 7.9 | +2.8 [-1.8, +5.3] | 17.6 / 7.1 / 10.1 | 5.6 |

The 95% intervals resample paired papers 5,000 times within each split. They measure paper-to-paper variation over a single live generation per configuration. Previous and current trials used CLI model aliases. Variation in model generations also contributes to the observed change.

Fresh runs completed successfully on 63 of 64 paper runs. Recorded failures include Haiku direct, Standard, paper `192546007` (Malformed direct fact).

On the 9 standard papers that succeeded in both fresh Haiku arms, canonical OntoLab F1 was 3.3 and direct F1 was 14.6. The table above includes every paper.

## Source mentions and runtime

The second projection reads source names stored with each assertion and falls back to canonical labels for links without mention evidence. It uses the same predictions and scorer, and requires no additional model call. The median seconds shown are for the complete product under three concurrent document workers per model and method. Provider CLI billing totals were unavailable.

| Split | Model | Canonical matches / predictions / gold | Source-mention P / R / F1 | Source-mention citation F1 | Original / candidate median seconds |
|---|---|---:|---:|---:|---:|
| Standard | Haiku | 28 / 307 / 1355 | 23.9 / 6.1 / 9.7 | 7.4 | 92 / 101 |
| Standard | Luna | 74 / 537 / 1355 | 18.7 / 7.5 / 10.7 | 9.0 | 210 / 209 |
| Out of distribution | Haiku | 16 / 119 / 464 | 23.0 / 6.2 / 9.8 | 8.1 | 95 / 91 |
| Out of distribution | Luna | 24 / 141 / 464 | 17.2 / 5.6 / 8.5 | 6.2 | 200 / 148 |

## Previously missed facts

The chunk traces distinguish missing candidates from losses in graph assembly. On the standard split, the raw source-relation rows matched 83 of 1,355 reference facts for Haiku and 101 for Luna. Across the 32 product runs, every correct raw source triple was still present under its source names at the first saved chunk graph. Validation discarded 190 invalid or ungrounded rows across the two models and splits, counted before deduplication. The remaining recall gap starts with relations absent from the model's candidate list and grows when the export uses a single canonical name. [Per-paper stage counts](stage-counts.csv)

Each cell counts the specified exact reference facts. Sentence numbers start at one.

| Paper / sentence | Model | Fact or list | Previous graph | Candidate graph | Candidate source mentions |
|---|---|---|---:|---:|---:|
| `52169846` / 93 | Haiku | Methods used for HTC | 0/6 | 0/6 | 3/6 |
| `52169846` / 93 | Luna | Methods used for HTC | 0/6 | 0/6 | 6/6 |
| `202719492` / 43 | Haiku | BERT used for NER | 0/1 | 0/1 | 1/1 |
| `202719492` / 43 | Luna | BERT used for NER | 0/1 | 1/1 | 1/1 |
| `52169846` / 112 | Luna | word 2 vec trained with Google News dataset | 0/1 | 1/1 | 1/1 |
| `160009536` / 53 | Haiku | MIBURI benchmark for gesture recognition | 0/1 | 1/1 | 1/1 |

## Does automatic acceptance identify correct relations?

This retrospective check reads the saved review decisions from all 32 product runs. Reconstructing the full canonical graph reproduced every paper's frozen triple set. Each cell gives exact reference matches divided by the number of unique canonical triples selected, pooled across papers. The middle column after the draft counts accepted relations regardless of endpoint review status. The accepted-only export additionally requires the types of **both** endpoint entities to be accepted. All decisions in these runs were automatic. [Review and export rules](../../../../src/lib/ontology/factReview.ts)

| Model and split | Full draft | Relation accepted | Accepted-only export | Fresh direct model, all predictions |
|---|---:|---:|---:|---:|
| Haiku, standard | 28/307 (9.1%) | 19/133 (14.3%) | 1/22 (4.5%) | 120/418 (28.7%) |
| Luna, standard | 74/537 (13.8%) | 48/250 (19.2%) | 7/23 (30.4%) | 101/574 (17.6%) |
| Haiku, out of distribution | 16/119 (13.4%) | 11/39 (28.2%) | 4/12 (33.3%) | 42/134 (31.3%) |
| Luna, out of distribution | 24/141 (17.0%) | 14/62 (22.6%) | 1/3 (33.3%) | 33/187 (17.6%) |

Relation acceptance increased the fraction of exact matches in all four draft comparisons. Requiring accepted endpoint types removed many correct relations too. On standard Luna, for example, the accepted-only export retained 7 of the 74 draft matches. Exact matching also penalizes alternate names and valid relations outside the annotations. A human precision audit would need to distinguish these from unsupported claims.

On the ten standard papers, direct Luna found 101 reference facts and OntoLab + Luna found 74. They shared 42, so together they found 133 distinct reference facts across papers. The 32 OntoLab-only matches came from 391 additional predictions. One example was the annotated BERT training objective of next sentence prediction (paper `202719492`, sentence 41). The OntoLab relation was automatically accepted with evidence from that sentence, and the fresh direct Luna output missed it. Ranking the additional predictions well enough for efficient review remains an open product question. These comparisons use a single generation per workflow and do not control the review budget.

## Independent development paper

We also used the first paper in upstream file order from the pinned SciER development split, paper `53719258` (106 sentences). It was selected before looking at its relations or scores. Both versions ran the complete paper via the automatic product. This is a separate check on one paper. The 16 release papers had informed the earlier error analysis.

| Model | Original P / R / F1 | Candidate P / R / F1 | Candidate mentions P / R / F1 |
|---|---:|---:|---:|
| Haiku | 2.5 / 0.6 / 0.9 | 3.8 / 0.6 / 1.0 | 32.5 / 7.4 / 12.1 |
| Luna | 7.5 / 1.7 / 2.8 | 14.1 / 5.1 / 7.5 | 22.1 / 8.6 / 12.3 |

## Replay and provenance

The release bundle includes [system and file hashes](runs.json), [CSV scores](results.csv), [per-paper and per-relation counts](scores.json), and [frozen output triples and source sentence IDs](predictions.jsonl.gz). The [development predictions and counts](development.json) are separate from the release splits. To verify the release from the repository root, prepare the pinned data and replay the predictions.

```sh
python3 research/eval/benchmarks/scier.py prepare
python3 research/eval/benchmarks/scier_release.py replay research/benchmarks/releases/0.1.0-desktop.5-source-relations-v14
```

To repeat inference use the [SciER protocol](../../tracks/knowledge-graph-extraction/scier/README.md) and supply `--save-mentions` to the product. Use the recorded provider and model with three shards per method, a new trial name, and the same schema and chunks. To pack the two new trials, pass both trial names and `--include-mentions` to `scier_release.py pack`.
