# Re-DocRED entity matching and relation-pair coverage

OntoLab extracted facts using the same 24 retrieved properties per document with Haiku and Luna. The pilot has 12 previously examined documents. The fresh sample consists of the next six documents in the frozen title-hash order. This experiment evaluates the draft extraction component. All model inputs excluded reference entities and facts.

## How many reference facts did the fixes recover?

1. **Entity scoring.** On the original 12-document predictions, strict matching credited 46 Haiku facts and 29 Luna facts. Source matching credited 46 and 47. All 18 additional Luna facts concerned the same award, named with a leading article in the source. The policy uses annotated source spans, preserves lexical tokens and punctuation, and abstains if the candidate identifies multiple clusters. It has no document-specific exceptions.
2. **Scorer validation.** Across 482 other documents we generated controlled variants from actual annotated occurrences by changing article boundaries or punctuation spacing. Strict matching left 2,245 document/cluster/surface probes unresolved. Source matching mapped 2,233 to the annotated cluster, assigned 0 to a different cluster and left 12 unresolved. These controlled probes measure entity resolution on known occurrences. They do not measure extraction precision.
3. **Endpoint location.** Holding the previous instrumented model responses fixed and replaying source assembly, the new matcher increased Haiku’s matches from 52 to 57 and Luna’s from 57 to 59 under the same source scorer. Both recovered Chuck Domanico’s birth and death dates. Haiku also recovered Laurence Keitt’s two dates and a performer relation. The product retains the original matched characters. A title with a middle initial may resolve to a single full name in the body when the located quotation includes that full name.

## Live comparison

The first pass and the property-by-property review share the same initial generation. The review receives the original text, selected schema, existing entities and existing links. Additional candidates require a locatable contiguous quotation and pass through the same endpoint checks. One additional structured model call is made per reviewed text chunk. The optional family-rule evaluation then uses the existing OWL reasoner to produce separate inferred links. It only scores properties in that document’s shortlist. The primary metric uses source matching. Recall includes all reference facts, including those outside the shortlist.

| Documents | Model | Stage | Matches / predictions | Precision | Recall | F1 |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Pilot | Haiku | First pass | 57 / 92 | 62.0% | 10.0% | 17.2% |
| Pilot | Haiku | Reviewed extraction | 63 / 106 | 59.4% | 11.1% | 18.6% |
| Pilot | Haiku | Reviewed + OWL links | 72 / 115 | 62.6% | 12.6% | 21.0% |
| Pilot | Luna | First pass | 50 / 87 | 57.5% | 8.8% | 15.2% |
| Pilot | Luna | Reviewed extraction | 54 / 106 | 50.9% | 9.5% | 16.0% |
| Pilot | Luna | Reviewed + OWL links | 61 / 117 | 52.1% | 10.7% | 17.8% |
| Fresh | Haiku | First pass | 26 / 49 | 53.1% | 12.3% | 20.0% |
| Fresh | Haiku | Reviewed extraction | 27 / 50 | 54.0% | 12.8% | 20.7% |
| Fresh | Haiku | Reviewed + OWL links | 28 / 51 | 54.9% | 13.3% | 21.4% |
| Fresh | Luna | First pass | 23 / 45 | 51.1% | 10.9% | 18.0% |
| Fresh | Luna | Reviewed extraction | 26 / 57 | 45.6% | 12.3% | 19.4% |
| Fresh | Luna | Reviewed + OWL links | 28 / 59 | 47.5% | 13.3% | 20.7% |

| Documents | Reference facts / facts in shortlist | Model | Review change in F1 points [paired 95% interval] | Strict matches, first → reviewed |
| --- | ---: | --- | ---: | ---: |
| Pilot | 570 / 277 | Haiku | +1.4 [-0.0, +3.3] | 57 → 63 |
| Pilot | 570 / 277 | Luna | +0.8 [-0.3, +2.2] | 49 → 50 |
| Fresh | 211 / 131 | Haiku | +0.7 [+0.0, +1.8] | 27 → 28 |
| Fresh | 211 / 131 | Luna | +1.4 [-1.7, +4.9] | 23 → 28 |

Across both splits the extra pass added seven reference matches out of 15 additional predictions for Haiku, and seven out of 31 for Luna. On the six fresh documents it increased recall for both models, with a 5.5-point precision drop for Luna. In *The Fortunate Pilgrim*, “The Godfather” maps to multiple possible reference clusters under the source-span policy. Abstaining on that collision explains why some fresh source-matched totals are below strict totals.

The intervals use 5,000 paired document bootstrap draws. The change is measured immediately after review assembly. Measuring the exported triples gave the same match and prediction counts in this run. Each model generated each document once. The sample and public model aliases limit release-level conclusions. The first-pass column already includes the source-span fix. The historical instrumented replay above isolates that fix without generation variance. Reference matches grade the triple. Quotation entailment and human acceptance are separate measures.

The optional OWL rules make spouse and sibling symmetric. Father and mother are subproperties of has-parent, whose inverse is child. They neither assign a parent’s sex from a child link nor infer that two siblings of one person must be siblings of each other. Derivations are kept separately in the predictions artifact. These benchmark-supplied axioms are explicit inputs to the reasoner and are withheld from the extractor.

## Reproduce the scores

From the repository root, prepare the checksummed sources and replay the recorded predictions.

```bash
python3 research/eval/benchmarks/redocred.py prepare
python3 research/eval/benchmarks/redocred_coverage.py | diff - research/benchmarks/releases/0.1.0-desktop.5-relation-coverage-v15/scores.json
```

For another live generation, use the same schema selections and replay the archived responses to isolate the span change. Run the following after preparation from the repository root with both model providers configured.

```bash
run=research/eval/results/redocred-coverage-new
python3 research/eval/benchmarks/redocred_coverage.py --prepare-run "$run"
for model in haiku luna; do
  node --import tsx research/eval/benchmarks/redocred-run.ts --root "$run" --model "$model" --mode embedding --trace --yes
  node --import tsx research/eval/benchmarks/redocred-run.ts --root "$run" --model "$model" --mode embedding --replay-raw "$run/prior-trace"
done
python3 research/eval/benchmarks/redocred_coverage.py --collect "$run" --bundle "$run/replay"
```

[Strict and source metrics by document](scores.json) · [Predictions, inferred links and usage](predictions.json.gz) · [Source hashes, model IDs and document IDs](manifest.json) · [Reasoning axioms](../../tracks/knowledge-graph-extraction/re-docred/family-rules.ttl) · [Original loss audit](../0.1.0-desktop.5-redocred-retrieval/loss-trace/README.md)
