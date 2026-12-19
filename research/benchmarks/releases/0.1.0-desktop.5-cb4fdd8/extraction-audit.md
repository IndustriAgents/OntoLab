# Where the SciER extraction gap opens

The largest gap is already present in the first saved graph for each chunk. The traces show three distinct failure modes. Some supported relations never appear, some survive under a different entity name, and a smaller group use the wrong relation or direction. This audit uses the original Haiku and Luna runs and the frozen release scorer.

## Trace through the pipeline

The counts are unique, correct, directed, typed facts per paper, summed within the split. The chunk column takes the union of chunk graphs before the cross-chunk merge. An edge to a previously known entity uses the label available to that chunk. Each of the 32 reconstructed review-ready graphs reproduced its frozen prediction set exactly.

| Model and split | Direct prompt | OntoLab chunk graphs | After merging, at duplicate review | After evidence verification | Final scored graph |
|---|---:|---:|---:|---:|---:|
| Haiku, standard | 172 | 23 | 18 | 18 | 18 |
| Luna, standard | 118 | 29 | 26 | 26 | 26 |
| Haiku, out of distribution | 48 | 13 | 12 | 12 | 12 |
| Luna, out of distribution | 40 | 16 | 16 | 16 | 16 |

Both models processed all 35 standard chunks with the full schema. On the other split each model screened out the same one of 18 chunks and received the full schema on the other 17. Across both splits, the sets of labeled relations at duplicate review, after verification, and in the scored graph were identical for each paper. The first chunk checkpoint comes **after** the initial model response, schema conformance, source quote repair, assertion review, and name grounding. The traces localize the main loss to that part of the pipeline, but do not distinguish which of those operations caused each early miss. [Chunk extraction](../../../../server/extract.ts#L111) · [Run workflow](../../../../server/services/runs.ts#L995)

## Which misses explain the gap?

For each model, we selected reference facts its direct prompt recovered and its OntoLab run missed. We looked for the two reference names among **all** individuals in the final graph, including individuals with no outgoing relation. We ignored type for this name check and applied the scorer's case and whitespace normalization. Absence of an exact name can reflect an alias or an omitted entity.

| Model and split | Direct-only correct facts | At least one exact name absent in final graph | Already missing at least one exact name across chunk graphs | Exact fact present at chunk stage, lost by final |
|---|---:|---:|---:|---:|
| Haiku, standard | 160 | 151 | 144 | 4 |
| Luna, standard | 103 | 94 | 90 | 2 |
| Haiku, out of distribution | 38 | 38 | 34 | 1 |
| Luna, out of distribution | 26 | 23 | 20 | 0 |

As a diagnostic, we also allowed either half of a final label such as `Named Entity Recognition (NER)` when the parenthetical pair contained an uppercase acronym, leaving both types, the relation, and direction fixed. This recovered only 10 of the 160 direct-only standard facts for Haiku and 4 of 103 for Luna. This narrow check tests a specific naming pattern. Other aliases and paraphrases need separate review. The published scores retain exact matching.

## Four source-level checks

Sentence numbers start at one. The saved graphs and reference sentences can be inspected with the [release bundle and replay instructions](README.md#reproduce-the-results).

| Paper and sentence | What direct extraction recovered | What happened in OntoLab |
|---|---|---|
| `52169846`, 93 | Both models extracted all six methods that the sentence explicitly lists as used for HTC, including SVM, Rocchio, and boosting methods. | Haiku attached that sentence as evidence for SVM and Rocchio and labeled the target `hierarchical text classification (HTC)`. Luna linked SVM to that expanded target but had no Rocchio-to-HTC edge, even though its graph contained Rocchio. Changing the display label alone cannot recover that missing edge. |
| `202719492`, 43 | Both recovered `BERT → Used-For → NER`. | Both OntoLab chunk graphs also contained the exact fact. At merge the same target ID kept the earlier label `Named Entity Recognition (NER)`. The assertion survived, but the benchmark exports one display label per entity and lost the match. The merge keeps the first available label. [Merge rule](../../../../src/lib/ontology/aboxMerge.ts#L57) · [Benchmark export](../../../eval/benchmarks/scier-run.ts#L69) |
| `52169846`, 112 | Direct Luna recovered `word 2 vec → Trained-With → Google News dataset`. | OntoLab + Luna emitted `Google News dataset → Trained-With → word 2 vec`. Both names and types matched. Reversing the relation changes which entity was trained. |
| `160009536`, 53 | Direct Haiku recovered `MIBURI → Benchmark-For → gesture recognition`. | OntoLab + Haiku used `Used-For` between the same typed endpoints. The supplied schema names the relations but gives no definitions or domain/range restrictions. |

## First change to test

For extraction against a fixed schema, have the chunk extractor emit one record per supported relation with both **source mentions**, their types, the directed predicate, and the supporting sentence or span. Expand explicit lists into individual claims. Link each mention to a stable OntoLab entity ID afterward and keep the original mention on the assertion. This lets a reviewer see the author's wording and lets the graph retain one canonical entity across papers. The current [production prompt](../../../../server/prompts.ts#L243) asks for early consolidation of names, while the [direct prompt](../../../eval/benchmarks/scier-run.ts#L110) explicitly requests source labels and directed relations. The contracts differ in several ways, so their score gap alone cannot identify the effect of a single instruction.

Test the change on separate development papers with the models and evidence checks held fixed. Record candidates immediately after the model response, after conformance and grounding, and after merging. Compare a source-mention-only change with a relation-first pass that also handles lists. Report exact precision and recall at each stage, citation F1, and both the mention-level and canonical-graph results. The frozen release metric provides the comparison with the current product. A later test can supply predicate definitions and examples to both comparison systems and measure the effect on direction and relation choice.
