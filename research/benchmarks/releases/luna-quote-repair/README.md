# What the two Luna quote repairs recovered

The previous compact OntoLab run spent **20,318 tokens on two quote-location calls**. They located four citations, two for entity types and two for relations. Neither relation matched a Re-DocRED reference. Both calls corrected a single missing space before the final period. In each document the model selected one complete source line for both citations. [Original model outputs and usage](../luna-token-audit/outputs.json.gz) · [Quote-by-quote replay](replay.json)

| Document | Original repair tokens | Relation whose citation was repaired | What the reference and source say |
| --- | ---: | --- | --- |
| The Sound Barrier | 10,161 | The Sound Barrier → series → In Which We Serve | The line describes a similar filmmaking approach. It does not establish a shared series, and the reference has no series edge between these films. |
| Soldier (Gavin DeGraw song) | 10,157 | Gavin DeGraw → present in work → One Tree Hill | The source describes a guest appearance. The reference encodes One Tree Hill → cast member → Gavin DeGraw. Repairing the citation leaves the predicted property and direction as generated. |

## Fixed-output replay

OntoLab now tries a local repair after its existing quote locator misses. It requires a unique full source line matching the entire quotation after trimming boundary whitespace and normalizing horizontal space immediately before the final period, question mark or exclamation mark. It copies the original line, keeps the citation eligible for the usual support checks, and sends unresolved cases to the existing model repair. No model prompt or relation scorer changed.

We restored the four original unlocated citations on the two archived final graphs, ran the production repair, and checked both graphs for deep equality against the archived model-repaired graphs, including every evidence reference. Both were identical and the local replay used zero model tokens. The other 16 documents incurred zero repair calls in the original run. Holding all initial outputs fixed therefore gives **291,091 OntoLab tokens**, versus 267,136 for the archived direct run, with the original 61/168 matches/predictions and 11.0% recall. That reduces the premium from **16.57% to 8.97%**, removing **45.9% of the original excess**. [Archived scores](../luna-token-audit/scores.json) · [Replay implementation](../../../eval/benchmarks/redocred-quote-replay.ts)

## Fresh paired rerun

All workflows had the same 18 documents and full 96-property catalogue. The scorer matched directed triples against 553 reference relations. Each fresh workflow made 18 initial calls. OntoLab made zero model quote-repair calls. [Protocol](protocol.md) · [Per-document scores and call totals](scores.json) · [Fresh predictions, evidence and usage](outputs.json.gz)

| Workflow | Reference matches / predictions | Precision | Recall | Input tokens | Output tokens | Total tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Previous compact OntoLab, model repair | 61 / 168 | 36.3% | 11.0% | 283,956 | 27,453 | 311,409 |
| Fresh direct Luna | 61 / 205 | 29.8% | 11.0% | 254,405 | 12,998 | 267,403 |
| Fresh compact OntoLab, local repair first | 56 / 160 | 35.0% | 10.1% | 263,845 | 27,996 | 291,841 |

The measured premium fell from **16.57% to 9.14%**, or from 44,273 to 24,438 tokens. That closes 19,835 tokens (44.8%) of the prior excess. The remaining premium consists of 9,440 extra input and 14,998 extra output tokens. Usage includes cached input. The table measures extraction tokens, not billing.

The local repair copied eight citations across two different documents from those in the archived replay. Four were relation citations. Two of those four relations matched the reference, the album relation linking *America’s Sweetheart* to *Mono* and the subclass relation linking Shanghainese to Wu Chinese. The other four citations were for entity types. All eight retained their original source lines without another model call.

Fresh OntoLab retained a 5.24 percentage point precision advantage over fresh direct, with 0.90 points lower recall. Against its previous generation, OntoLab lost 20 distinct reference matches and gained 15, a net loss of five. Precision also fell 1.31 points from the archived result. The fixed-output replay isolates the citation edit. The fresh run measures end-to-end behavior and missed the quality-preservation target. With one generation per workflow on 18 previously inspected documents, paired 95% document-bootstrap intervals for OntoLab minus direct were −5.74 to +22.86 points for precision and −4.30 to +1.89 for recall.

## Reproduction

From the repository root with the pinned Re-DocRED inputs prepared, replay the original two repairs and independently recompute the fresh scores from the archived generations.

```bash
node --import tsx research/eval/benchmarks/redocred-quote-replay.ts
python3 research/eval/benchmarks/redocred_token_audit.py --paired --bundle research/benchmarks/releases/luna-quote-repair
```

For fresh generations, use the direct and compact commands in the [previous audit](../luna-token-audit/README.md) with a new run directory. Collect the results with the paired scorer and a new output directory.

```bash
python3 research/eval/benchmarks/redocred_token_audit.py --paired --collect --run "$base" --bundle "$base/report"
```
