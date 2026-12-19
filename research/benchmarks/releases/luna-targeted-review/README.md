# Does an ontology-guided second pass recover missed facts?

## Results on 24 fresh documents

The second pass added **11 reference matches in 16 distinct new predictions**, for 68.8% marginal precision. Compared with the identical single-pass graph, recall rose from 8.87% to 10.14% and precision rose from 36.84% to 39.11%. Compared with direct Luna, two-pass OntoLab matched 18 more reference facts and made 48 fewer predictions. All arms were scored against the same 868 reference relations.

| Workflow | Reference matches / predictions | Precision | Recall | Provider tokens |
| --- | ---: | ---: | ---: | ---: |
| Direct Luna | 70 / 273 | 25.64% | 8.06% | 359,502 |
| OntoLab + Luna, one pass | 77 / 209 | 36.84% | 8.87% | 405,525 |
| OntoLab + Luna, targeted second pass included | 88 / 225 | 39.11% | 10.14% | 719,349 |

The 24 review calls cost **313,824 extra tokens** (303,764 input and 10,060 output), a 77.4% increase over single-pass OntoLab and about 28,529 tokens per additional reference match. The complete workflow used 2.00 times the tokens of direct Luna. Each arm made 24 initial calls. Both OntoLab scores include the same first-pass quote repair. Local embedding compute is separate from Luna token usage. Provider input includes cached input, so token totals alone do not measure dollar cost. Direct Luna ran once per document; this experiment does not compare the workflows at equal token budgets. [Scores, usage and document-level counts](scores.json)

The reviewer proposed 27 rows, 24 had located quotes and 17 passed the remaining checks. Those rows added 16 distinct scored triples after entity-alias matching. Nine documents gained an accepted edge, six gained a reference match, and 11 review calls proposed nothing. Two examples of new reference matches were the record labels Cooking Vinyl and Sanctuary Records for *Bicycles & Tricycles*. Across all documents just 293 of 791 still-missing reference facts had their predicate in the 12-property shortlist. This measures a retrieval ceiling before evidence and endpoint checks. [All new triples](additions.json) · [Graphs, evidence, calls and shortlists](outputs.json.gz)

Paired 95% document-bootstrap intervals for two passes minus one were **+0.40 to +2.19 percentage points for recall** and **+0.10 to +4.78 for precision**. Against direct Luna they were +0.31 to +4.14 for recall and +5.50 to +22.29 for precision. These intervals reflect variation across these documents, with one generation per arm per document. “Correct” here means a directed reference match after the source-alias scorer. The second pass remains opt-in in the benchmark.

## Tracing the 15 development misses

These are the 15 direct-only reference facts absent as scored from the revised Luna prompt’s raw output on the previous panel. They span eight documents. We gave the reviewer each archived OntoLab graph and the original source, then checked which target properties it shortlisted and which target triples it actually recovered. Its inputs did not include direct Luna’s answers or the target list. [Fact-level trace](misses.json) · [Archived raw extraction](../luna-extraction-recall/stages.json.gz)

| Previous miss | Count | What the raw generation and review show |
| --- | ---: | --- |
| Moore’s military branch and the album *America’s Sweetheart*’s release date | 2 | Both predicates were absent from the raw rows for the respective document. Both properties reached the shortlist and the second pass recovered both facts. |
| Record labels for *Bone Machine* and *America’s Sweetheart* | 2 | The first pass linked the correct endpoints as publisher. The reviewer saw record label in both shortlists and proposed neither label edge. |
| Four *Magic Eye* hosts scored as cast members | 4 | The revised first pass emitted no cast edges. The reviewer saw cast member and returned no rows. The source describes hosts, while the ontology defines cast member as an actor in the production. |
| Album country of origin, the film’s production company, and Troy’s administrative location in Michigan | 3 | All three properties reached the shortlist. The album citation describes its musician as American. The film-company claim requires resolving “it” in a later sentence. The draft already linked Troy to Oakland County and the county to Michigan. None of the three target edges was added. |
| The submarine’s operator, the song’s country of origin, the show’s country of origin, and the memorial’s administrative locality | 4 | All four properties missed the shortlist for their documents. Direct’s song citation establishes its US release market. The show’s raw country edge used “South Korea” while the text says “South Korean”; the row disappeared in assembly. The memorial already had the same endpoints under generic location. |

Of the 15 misses, the expected predicate was absent everywhere in the document’s raw output for 13. For the other two, inspect the endpoint as well as the predicate: *Magic Eye* had the surface-form mismatch and Troy had only its nearer administrative parent. Overall, **11/15** reached the reviewer’s property shortlist and **2/15** were recovered. Nine remained missing despite a shortlist hit. No rejection by the later evidence filters accounts for those nine: on the corresponding development documents the reviewer either returned no row or its located proposals all survived. [Reviewed development graphs and per-call usage](development.json.gz)

## What the reviewer saw

The first pass and direct Luna both had the full 96-property catalogue. The reviewer received the same source, the completed first-pass graph, and a 12-property shortlist. OntoLab ranked labels and definitions using its local MiniLM embeddings and lexical bonus, reserved eight slots for predicates missing from the draft, and filled the remaining slots by relevance. It could add new entities and links. Each accepted row required a new directed edge, valid endpoint types and a locatable contiguous quotation containing both endpoint mentions. The rule checks textual location and types; entailment still depends on the model’s judgment.

The 24 evaluation documents were selected by a frozen hash ordering, excluding 88 previous extraction or pilot-reserved IDs and duplicate titles/texts. The earlier retrieval-only sweep used all 500 texts. “Unseen” refers to this project's extraction experiments. Every single-pass graph was frozen before review. Incremental additions and token costs therefore use exactly the same first generation. [Protocol](protocol.md) · [Sample and exclusions](manifest.json)

## Replay

From the repository root with the pinned Re-DocRED inputs prepared, recompute the scores and both fact ledgers with no model calls.

```bash
PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_targeted_review.py
```

For a live rerun, prepare the fixed sample in a new directory. The development replay uses the archived first-pass graphs.

```bash
r=research/eval/results/replayed-luna-targeted-review
python3 research/eval/benchmarks/redocred_targeted_review.py --prepare --run "$r"
mapfile -t ids < <(python3 -c 'import json,sys; print(*json.load(open(sys.argv[1]))["sample"],sep="\n")' "$r/manifest.json")
node --import tsx research/eval/benchmarks/redocred-direct.ts "$r" luna full --rank --usage-trace "${ids[@]}"
node --import tsx research/eval/benchmarks/redocred-run.ts --root "$r" --model luna --mode full --review-benchmark --source-fixes --compact-relations --coverage-prompt --trace --usage-trace --yes
for panel in "$r" "$r/development"; do
  node --import tsx research/eval/benchmarks/redocred-run.ts --root "$panel" --model luna --mode full --targeted-review --yes
done
mkdir -p "$r/report"
cp research/benchmarks/releases/luna-targeted-review/manifest.json "$r/report/"
python3 research/eval/benchmarks/redocred_targeted_review.py --collect --run "$r" --bundle "$r/report"
```
