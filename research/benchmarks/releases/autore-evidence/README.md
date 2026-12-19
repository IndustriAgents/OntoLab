# Which AutoRE facts retain evidence?

**140 of the 300 extra reference matches (46.7%) passed OntoLab's evidence check.** Luna located source passages for 280 of them. The local entailment check retained half of those 280. The 300 are the AutoRE matches absent from the previous OntoLab document-shortlist graph. We ran the checker on every AutoRE prediction before identifying this subset. [Frozen protocol](protocol.md) · [Original comparison](../luna-pair-retrieval/README.md)

| Stage | Matches / distinct predictions | Precision | Recall | F1 | Extra matches retained / 300 |
| --- | ---: | ---: | ---: | ---: | ---: |
| AutoRE alone | 346 / 578 | 59.86% | 38.66% | 46.98% | 300 |
| Source passage located | 326 / 513 | 63.55% | 36.42% | 46.31% | 280 |
| Located and passed entailment (≥0.35) | 167 / 259 | 64.48% | 18.66% | 28.94% | 140 |
| Located and high entailment (≥0.80) | 124 / 190 | 65.26% | 13.85% | 22.86% | 102 |

Across the same 24 documents and 895 annotated facts, filtering at 0.35 raised precision by 4.62 percentage points (paired 95% document-bootstrap interval −1.97 to +12.27) and lowered recall by 20.00 points (−25.29 to −14.47). Most of the observed precision gain came from locating passages. Applying entailment after location gained another 0.93 precision points and lost 159 reference matches, including 140 of the extra matches. The 0.35 threshold is the existing local review threshold calibrated on ContractNLI. The 0.80 row measures the stricter evidence threshold alone. The table counts a directed fact once if any surface form passes. [Per-document counts and intervals](scores.json)

**Incremental cost was 278,295 Luna tokens** for 24 quote-location calls, including 251,411 input (62,080 cached, counted once) and 26,884 output. The original frozen AutoRE run consumed 272,899 Mistral tokens. Local DeBERTa checked 604 located quotations among 677 raw candidate triples, processing 34,315 non-padding input tokens with no provider call. Both thresholds use the same scores and cost the same. Each model uses its own tokenizer.

## What a pass means

Luna selected line ranges for unchanged subject–property–object candidates using readable property labels. The application copied exact contiguous source text. OntoLab resolved the citation and scored the directed claim against the passage with its usual nearby context. The archived ledger includes raw triple, exact UTF-16 source offsets, quote, verifier premise, hypothesis and score. This is machine-assessed support. The benchmark's precision and recall measure agreement with reference triples. [Evidence ledger](evidence.json.gz)

In *Zarir*, the same two sentences yielded **0.985** for “Balash has father Yazdegerd II” and **0.020** for “Yazdegerd II has child Balash.” Both directions matched the benchmark. This illustrates how a hard cutoff can give opposite decisions for equivalent facts. In *George Kretsinger*, the checker retained the Civil War participation fact at 0.992, backed by the sentence identifying Kretsinger as a Union Army soldier in the war.

## Reproduction

From the repository root with the pinned Re-DocRED inputs prepared, replay the metrics without model calls.

```bash
python3 research/eval/benchmarks/redocred_autore_evidence.py
```

For a fresh run, choose an empty run directory. The locator reads source texts, schema labels and archived AutoRE triples. The scorer alone uses reference annotations.

```bash
r=research/eval/results/replayed-autore-evidence
node --import tsx research/eval/benchmarks/redocred-autore-evidence.ts locate "$r"
node --import tsx research/eval/benchmarks/redocred-autore-evidence.ts verify "$r"
python3 research/eval/benchmarks/redocred_autore_evidence.py --collect --run "$r" --bundle "$r/report"
```
