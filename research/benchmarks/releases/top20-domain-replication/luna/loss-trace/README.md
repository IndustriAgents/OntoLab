# Where Luna’s direct-only reference matches went

The original 30 documents contain 63 reference facts matched by both workflows, 44 matched only by direct Luna and 27 matched only by OntoLab. The 44 direct-only matches came from 18 documents, with 8 in geography, 18 in music and 18 in sport. The audit uses all predictions before the top-20 review cutoff. A reference match requires a directed property and two entities under the original source-alias scorer.

## Where the losses happened

The original run preserved the final graph, source evidence and the full ranked candidate pool. All 90 OntoLab reference matches survived into that pool. Its local evidence verifier scored and ordered the claims. The top-20 cutoff affected visibility in review, while the full-candidate recall figure used all predictions.

The original raw model rows were unavailable. We instrumented a fresh Luna extraction on every document containing a direct-only match. It used the original 96-property catalogue, tree prompt, required quotes, quote repair and disabled extra relation-pair pass. It received no direct outputs, target facts or reference labels. Diagnostic selection of documents used the original scores. The table follows the same 44 target facts across this new generation.

| Stage | Targets matching at this stage |
| --- | ---: |
| Raw Luna relation rows | 12 / 44 |
| Source mention and entity-ID assembly | 12 / 44 |
| Schema conformance | 12 / 44 |
| Quote repair | 12 / 44 |
| Final extraction | 12 / 44 |

All twelve raw matches reached the final graph. Of the 32 unmatched at raw output, 26 had a property Luna never emitted anywhere in that document. For six targets Luna emitted the property with other endpoint strings. For example, the citizenship object for Héctor Hernán Caputto was “Chile” while the reference credited “Chilean.” This is an entity-representation discrepancy. A different subject, such as a player in place of his club, changes the fact itself. The repeat identifies the stage for this generation. The original and repeated generations differed even with the same configuration. [All 44 facts, supporting direct citations, original graph signals and repeat stages](ledger.json) · [Raw rows and intermediate graph snapshots](instrumented.json.gz)

## Signals in the original graphs

- Five target facts existed with the same property pointing backward. Four were works by Dustin’s Bar Mitzvah encoded as band → performer → work. A fifth represented Antony Noghès as founded by the Monaco Grand Prix. These examples cross music and sport, although four of the five came from one document.
- Eight had the same entities in the requested order linked by another property. For example, OntoLab called Household Name Records the album’s publisher and direct Luna selected record label. In other cases both predicates can be defensible. Existing endpoints show that those cases need property disambiguation.
- One had a valid converse. OntoLab identified Wilhelm as Ib Lanzky-Otto’s father, while the target asked for Wilhelm’s child. A derived inverse can be recorded separately from an additional observed assertion.
- One target matched the original graph’s canonical node labels. The draft-inception edge pointed to 1965, with the source mention “The first draft.” Scoring that mention missed the reference for “The First-Year Player Draft.” Preserving canonical identity alongside the quoted mention allows this discrepancy to be audited without broadening entity matching globally.
- A reference match sometimes has weak evidence. The direct Ottawa River → administrative territory → Canada citation describes moving logs to the river. It does not establish that administrative relation. Requiring a supporting citation remains important for precision.

## First fix to trial

Recover explicit birth and death dates from biographical introductions when the schema declares those roles. A source-only replay looked at each of the 30 original documents. It required the name before the opening parenthesis to match one existing person, a biographical lead, and a complete calendar date introduced by “born” or an unambiguous date range. It kept the verbatim span, deduplicated against the frozen outputs and abstained on conflicting existing values. This prototype targets the two Re-DocRED date properties. A product version should use an explicit schema mapping and a compatible date representation.

| Frozen outputs plus deterministic additions | Reference matches | Predictions | Reference precision | Reference recall |
| --- | ---: | ---: | ---: | ---: |
| Original OntoLab | 90 | 243 | 37.0% | 8.9% |
| With the biography rule | 95 | 250 | 38.0% | 9.4% |

The rule supplied seven new source-backed dates without another model call. Five matched direct-only reference facts across three biographies. The other two are Nazar Mohammad’s full birth and death dates. The source states both, while the annotations split the month/day from the year. All seven quotes are available for inspection. This was designed and evaluated on the diagnosed sample. Validate the rule on unused biographies with both positive and conflicting date cases before enabling it. This diagnostic made no production or published baseline changes. [Date candidates and source spans](biography-candidates.json) · [Scores](summary.json)

The next general extraction change to test is a property-direction check for cue-supported relationships. For example, validate that the cited text says the work was performed by the band, or the event was founded by the person. A schema type mismatch can flag a candidate for review. Generic endpoint swapping would also affect pairs for which the source establishes neither proposed direction. Measure newly recovered and newly incorrect edges separately on fresh documents.

## Reproduce

From the repository root with the pinned Re-DocRED fixture prepared, replay the archived diagnostic without model calls.

```bash
PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_domain_loss.py
```

For a new instrumented generation, prepare fresh panel directories and use both trace flags. The extractor reads only the text, schema and document list. Raw generation is stochastic. Write the new diagnostic outputs to a separate destination.

```bash
run=research/eval/results/replayed-domain-loss
python3 research/eval/benchmarks/redocred_domain_loss.py --prepare --run "$run"
for topic in geography music sport; do
  node --import tsx research/eval/benchmarks/redocred-run.ts --root "$run/$topic" --model luna --mode full --review-benchmark --trace --yes
done
python3 research/eval/benchmarks/redocred_domain_loss.py --collect --run "$run" --dest "$run/audit"
```
