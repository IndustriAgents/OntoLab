# Source-grounded dates and relation direction with Luna

**On the fresh 18-document comparison, the changes recovered five additional reference facts with zero additional model tokens.** OntoLab’s precision rose by 1.9 percentage points and recall by 0.9 points. All five additions came from the date rule and were supported by the cited text. The direction guard made no changes on this panel. Direct Luna recovered one more reference fact than fixed OntoLab and used fewer tokens.

| Workflow | Reference matches / predictions | Precision | Recall of 553 facts | F1 | Input tokens | Output tokens | Total extraction tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| OntoLab before fixes | 56 / 168 | 33.3% | 10.1% | 15.5% | 363,979 | 34,060 | 398,039 |
| OntoLab after dates | 61 / 173 | 35.3% | 11.0% | 16.8% | 363,979 | 34,060 | 398,039 |
| OntoLab after dates and direction | 61 / 173 | 35.3% | 11.0% | 16.8% | 363,979 | 34,060 | 398,039 |
| Direct Luna | 62 / 199 | 31.2% | 11.2% | 16.5% | 255,329 | 12,416 | 267,745 |

The three OntoLab rows share the same 18 generations. OntoLab used 130,294 more tokens than direct Luna (+48.7%). Cache reads included in input were 170,496 for OntoLab and 113,664 for direct. The five added facts were birth and death dates for Henri de Boulainvilliers and John Anderson Moore, and a birth date for Yuri Ushakov. The fresh panel contained five extracted rows for the performer/founder properties and none triggered reversal. The paired 95% document-bootstrap intervals for fixed OntoLab minus direct Luna were −3.3 to +13.0 points for precision and −2.0 to +2.0 for recall. Fixed minus original OntoLab intervals were 0.0 to +4.5 and 0.0 to +2.0 points, respectively. All intervals are conditional on one generation per document. [Per-document counts and changes with source evidence](comparison-scores.json) · [Frozen candidate outputs and usage](comparison-outputs.json.gz)

## Design

The two panels are disjoint and exclude documents used in the earlier live Re-DocRED experiments. Both use the same public encyclopedia corpus, Luna CLI alias, 96 relations, full schema, and standard source-entity reference matching. The validation and comparison sample IDs were selected before generation. The sampled comparison mixes six biographies, six arts or music leads and six other texts. Precision is the fraction of unique predicted triples matching the reference. Recall is the fraction of unique reference triples recovered. These metrics cover the complete extracted graphs. They differ from top-20 review precision.

The production extractor applies both deterministic changes after its final source-grounding pass and before the normal evidence verifier. A biography lead must identify one extracted person and give a full calendar date for a schema-mapped birth or death property. Existing dates are retained; unsupported date representations, conflicting previous claims and ambiguous identities cause abstention. Supported properties include Wikidata birth/death and schema.org birthDate/deathDate with a compatible time-node range or an XSD date literal range.

For performer and founder relations, every source citation must establish the opposite direction and the corrected endpoint types must satisfy the schema. Supported cues include explicit active/passive founder and performer phrases and releases by an unambiguous band described in the document. For resolved pronouns the corrected citation includes the antecedent. The fix skips conflicting or unlocated evidence. Five original direction errors across two development documents were corrected: four work-to-band edges and the founder of the Monaco Grand Prix. Those five were used to develop the fix. [Development changes and verbatim evidence](direction-development.json)

For validation we generated fresh OntoLab graphs and applied the date rule to those frozen graphs. For the main comparison both OntoLab and direct Luna were run live from the same texts. We captured OntoLab’s graph immediately before the fixes, after date recovery, and after direction correction in a single execution per document. This controls for model generation variability while measuring exactly how many predictions each stage changes. The direct baseline uses the pilot’s structured, evidence-requesting confidence prompt. Token totals include reported cache reads and native CLI overhead. Costs in dollars were unavailable. [Protocol](protocol.md) · [Sample](sample.json) · [Implementation hashes frozen before comparison](frozen-sha256.txt)

## Date validation

On 12 unused biographies, the rule added three reference-matched facts across two documents. The date spans give Ernst Anton Nicolai’s birth and death and Edward Ngoyai Lowassa’s birth. Reference precision rose from 45/109 (41.3%) to 48/112 (42.9%), and recall rose from 45/398 (11.3%) to 48/398 (12.1%). All three additions were directly supported. Other biographies already had dates or lacked an eligible unambiguous full date. For example, the rule abstained on Myra Clark Gaines’s malformed date range and Frederick August Wenderoth’s years-only range. [Validation scores and citations](validation-scores.json) · [Frozen validation outputs](validation-outputs.json.gz)

## Reproduction

Recompute each score offline with the pinned Re-DocRED test file. To regenerate the graphs use an authenticated Luna CLI, installed project dependencies and a fresh run directory. The pre-fix graph and each deterministic stage are captured in the live comparison output. The original run used three document lanes per workflow. Model generations and cache usage can vary across reruns.

```bash
python3 research/eval/benchmarks/redocred_source_fixes.py validation
python3 research/eval/benchmarks/redocred_source_fixes.py comparison
```

```bash
run=research/eval/results/replayed-source-fixes
for panel in validation comparison; do
  python3 research/eval/benchmarks/redocred_source_fixes.py "$panel" --prepare --run "$run" || exit 1
done
r="$run/validation"
node --import tsx research/eval/benchmarks/redocred-run.ts --root "$r" --model luna --mode full --review-benchmark --yes
node --import tsx research/eval/benchmarks/redocred-run.ts --root "$r" --model luna --mode full --validate-dates --yes
r="$run/comparison"
node --import tsx research/eval/benchmarks/redocred-run.ts --root "$r" --model luna --mode full --review-benchmark --source-fixes --yes
mapfile -t ids < <(python3 -c 'import json,sys; print(*json.load(open(sys.argv[1]))["sample"],sep="\n")' "$r/manifest.json")
node --import tsx research/eval/benchmarks/redocred-direct.ts "$r" luna full --rank "${ids[@]}"
bundle="$run/output"
mkdir -p "$bundle"
cp research/benchmarks/releases/luna-source-fixes/sample.json "$bundle/"
for panel in validation comparison; do
  python3 research/eval/benchmarks/redocred_source_fixes.py "$panel" --collect --run "$run" --bundle "$bundle" || exit 1
done
```
