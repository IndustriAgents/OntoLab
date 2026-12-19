# Where the 277 eligible Re-DocRED facts went

The original 17-match lead for Haiku disappears when recognizable variants of entity names receive credit. In a separate instrumented generation, the largest loss for both models occurred in the first model response. This audit covers the same 12 documents, the same saved top-24 property lists and the same 277 reference facts as the [pilot](../README.md).

## What the original predictions establish

| Outcome on the same 277 facts | Haiku | Luna |
| --- | ---: | ---: |
| Matched under the published scorer | 46 | 29 |
| Additional returned matches identified by the entity audit | 4 | 24 |
| Total identified in the saved output | 50 | 53 |
| No matching triple identified in the saved output | 227 | 224 |

Both models listed the same 18 recipients of the **Avery Fisher Career Grant** with the correct property and direction. Luna used “The Avery Fisher Career Grant” as the object every time. The reference cluster contains “Avery Fisher Career Grant”, “Career Grants” and “Grants”. The scorer rejected all 18 of Luna’s award facts and credited all 18 of Haiku’s. The extra 24 Luna matches include those 18. The audit also recognized, for example, “Sir Robert Peel” as the document’s “Robert Peel”. These totals diagnose entity matching on inspected outputs. The published strict scores remain available for comparison.

The original bundle contains final triples. Its missing facts cannot individually be attributed to an earlier processing stage. The [fact ledger](facts.csv) gives a separate original and rerun outcome for every eligible fact and model.

## Where the rerun loses facts

Both models saw the same source text and schema as before. All 24 document runs completed. We saved the first model response before graph assembly, the graph after source-mention checks, the graph after schema conformance, the graph after quote repair, and the final export. Each fact occupies one row in the following partition.

| Outcome | Haiku | Luna |
| --- | ---: | ---: |
| The model never proposed the property in that document | 62 | 73 |
| The model proposed the property, but no matching directed entity pair was identified | 148 | 142 |
| The raw model response contained the fact under the entity audit, but source assembly dropped it | 9 | 2 |
| Lost during graph conformance, quote repair or subsequent export | 0 | 0 |
| Survived to the output, matched only by the entity audit | 6 | 3 |
| Survived to the output and matched under the strict scorer | 52 | 57 |
| **Total eligible facts** | **277** | **277** |

The initial response contained **67 Haiku matches and 62 Luna matches** using reviewed entity names. After source assembly, 58 and 60 remained. Every one survived the later checks. This measures the draft extraction path. The pilot did not run project-level merging, entailment acceptance or human review. Quote repair can change citations even when the matched triple is retained.

**Source grounding.** Haiku generated five reference matches about Laurence Keitt under the subject “Laurence M. Keitt”, copied from the document title. The passage itself calls him “Laurence Massillon Keitt” and “Keitt”. Even with a verbatim birth-and-death quotation, assembly could not bind the generated subject string to the passage. Both models also emitted Chuck Domanico’s correct birth and death dates using a conventional comma. The benchmark text has a space before each comma. All four date predictions failed source assembly. These are endpoint-location failures before quote repair.

**Relation coverage.** The Laytongku and Medan documents account for 102 of Haiku’s 210 unmatched raw facts and 100 of Luna’s 215. Laytongku has 66 eligible geography facts, including administrative containment in both directions and distinct reference clusters for “Thai” and “Thailand”. In the Medan document, both models returned the five listed brothers as siblings of Medan. The reference has 40 directed sibling facts, including reverse relations and links between brothers. A missing reference row can reflect a different amount of inference or a split reference identity. Each model also missed all three grant-document reference rows that link recipients to the *Avery Fisher Prize*. The passage explicitly lists the recipients for the *Career Grant* and mentions the Prize as a separate award. Those three rows should not be used to encourage the extractor to infer unsupported awards.

## Fix order

1. **Fix evaluation-side entity matching before comparing models.** Anchor a generated mention to a source occurrence and resolve it to a unique reference cluster. Allow article and punctuation-spacing variants when the identity is unambiguous. Preserve abstention on collisions, retain the original strict metric, and validate the policy on fresh documents. The audit’s document-specific decisions are for diagnosis.
2. **Target relation-pair coverage in the extractor.** Test a second pass that takes a selected property, enumerates candidate entity pairs in the document, and verifies direction and evidence for each. Keep stated facts and rule-derived facts separately identifiable. There is a small measurable opportunity even without a new model call. Applying only spouse/sibling symmetry and father/mother-to-child inverses to the original audited predictions yielded 7 additional reference matches for Haiku and 10 for Luna, out of 7 and 10 added edges respectively. The same check on the rerun yielded 11 of 11 for each model. These are retrospective results on the 12 documents. The test only uses target properties in the shortlist and does not infer siblinghood transitively.
3. **Repair endpoint location for already-proposed facts.** Normalize punctuation spacing while mapping back to source offsets, and resolve a title alias through a uniquely supported body mention in the quoted context. Keep the quote requirement. The nine Haiku and two Luna losses show where to test this separately from a change to the extraction prompt.

## Audit and replay

The diagnostic first uses the strict scorer’s case-folded names and annotated spans. For unresolved names it allows a unique match after normalizing a leading “the” and whitespace adjacent to punctuation, followed by the listed source-reviewed, document-specific variants. A single pronoun claim was resolved to Sidney Peel from its sentence context. Each endpoint can receive at most one reference-cluster ID. We did not expand ambiguous acronym/name combinations to multiple clusters, equate a subgenre with its parent, or treat a correct property with unrelated endpoints as a match. The remaining unmatched counts can include unresolved semantic equivalents. This is a retrospective, single-reviewer diagnostic with one fresh generation per model.

[Per-fact CSV](facts.csv) · [Counts and rule check](counts.json) · [Raw candidate rows, quotations and stage snapshots](snapshots.json.gz) · [Audit code and entity decisions](../../../../eval/benchmarks/redocred_trace.py)

From the repository root, replay the audit using the saved model outputs.

```bash
python3 research/eval/benchmarks/redocred.py prepare
python3 research/eval/benchmarks/redocred_trace.py
```

To collect another generation, use the pilot runner with `--trace --model haiku --mode embedding --yes` and the corresponding Luna command in a fresh prepared run directory with the saved selections. The trace flag records intermediate values without changing the model prompt. To analyze those traces independently, copy the pilot bundle to a new location and pass that path with `--bundle` and the fresh trace directory with `--collect`.
