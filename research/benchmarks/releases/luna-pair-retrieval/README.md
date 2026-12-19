# Entity-pair retrieval on 24 fresh Re-DocRED documents

The pair-based reviewer preserved a precision advantage over direct Luna. The existing document shortlist recovered four more annotated facts and spent 17,283 fewer tokens than pair retrieval.

| Luna workflow | Matches / predictions | Precision | Recall | F1 | Provider tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Direct Luna, two passes | 64 / 271 | 23.62% | 7.15% | 10.98% | 691,651 |
| OntoLab, shared first pass | 63 / 184 | 34.24% | 7.04% | 11.68% | 431,360 |
| OntoLab, document shortlist | 69 / 208 | 33.17% | 7.71% | 12.51% | 718,605 |
| OntoLab, pair-based shortlist | 65 / 189 | 34.39% | 7.26% | 11.99% | 735,888 |

There were 895 annotated directed facts. All Luna workflows finished within the same 792,000-token panel allowance. Direct reviewed its own draft against all 96 properties. Both OntoLab workflows reviewed identical frozen drafts with the same model and evidence checks. Direct made 48 calls, and each two-pass OntoLab workflow made 52 including four first-pass quote repairs. The pair workflow used 6.40% more tokens than direct and 2.41% more than the document shortlist. Luna usage includes cached input once. Local embedding compute is separate. [Protocol](protocol.md) · [Panel, corpus hashes and exclusions](manifest.json)

| Pair-based review compared with | Precision difference in points (95% interval) | Recall difference in points (95% interval) |
| --- | ---: | ---: |
| Direct Luna, two passes | +10.78 (+2.83 to +18.48) | +0.11 (−1.25 to +1.40) |
| Document shortlist | +1.22 (−2.37 to +5.02) | −0.45 (−1.28 to +0.13) |

Intervals are paired bootstraps across documents with one generation per arm per document. Correctness is a match to the reference graph using the common source-alias scorer. The previous all-text retrieval sweep included this corpus. These documents were fresh to this project's extraction experiments. [Per-document scores and intervals](scores.json) · [Frozen predictions, evidence, retrieval decisions and model usage](outputs.json.gz)

## AutoRE on the same documents

The released Mistral specialist matched **346 of 895 reference facts** in 578 predictions, with **59.86% precision, 38.66% recall and 46.98% F1**. Compared with pair retrieval it gained 25.47 precision points (paired 95% interval +9.36 to +41.81) and 31.40 recall points (+23.18 to +39.09). AutoRE and the document-shortlist workflow shared 46 reference matches. AutoRE found 300 additional matches the document shortlist missed, and the shortlist found 23 that AutoRE missed.

AutoRE ran 24 relation prompts, 187 subject prompts and 482 final fact prompts. It consumed 256,636 input and 16,263 output Mistral tokens, **272,899 in total**, with 18.5 minutes of generation wall time across three concurrent CPU workers. One subject response reached the 1,024-token generation limit. This was a local run of the released adapters on a 6-bit base under the same corpus and scorer as the Luna workflows. AutoRE learned the benchmark's fixed 96 relations and emits triples without source quotes. The native token counts use different tokenizers and compute platforms. [Weights, upstream code and exact inference settings](autore.md) · [Per-document output and call receipts](outputs.json.gz)

## Where the pair reviewer lost recall

| Successive requirement for a missing reference fact | Facts remaining |
| --- | ---: |
| Missing after the shared first pass | 832 |
| Both endpoints found among draft names, observed aliases and new source spans | 557 |
| Correct directed pair selected for review | 61 |
| Correct property presented for that pair | 10 |
| Added to the graph and matched to the reference | 2 |

The candidate enumerator looked for same- or adjacent-sentence names, filtered properties using known types and existing edges, then embedded the 128 closest eligible ordered pairs at most. It presented up to 24 pairs with up to three properties each from a union of 24 properties. All 24 documents filled their pair slots. Names are taken from the draft, its edge evidence and capitalized source spans or years. This version has no trained coreference resolver.

The document reviewer had the right property available for 335 of the 832 misses, with freedom to find the endpoints. It proposed 40 rows, located quotes for 37 and accepted 24, including six new reference matches. The pair reviewer proposed ten, located eight and accepted five, including two new matches. In *Asus VivoTab*, the document reviewer recovered four annotated product-series facts. Pair retrieval had all the needed endpoint names, but showed the correct directed pair for only one of the four. The next development experiment should measure pair coverage and correct-property coverage before spending Luna tokens on a review call.

## Replay

From the repository root, recompute scores from frozen outputs against the pinned Re-DocRED data. Preparation verifies source checksums, panel selection and identity of the inference texts.

```bash
python3 research/eval/benchmarks/redocred_pair_review.py --prepare
python3 research/eval/benchmarks/redocred_pair_review.py
```

For fresh Luna generations, set the run directory to an empty path. Wait for the first passes to complete before starting review. Each review consumes only its own workflow's draft.

```bash
r=research/eval/results/replayed-luna-pair-retrieval
python3 research/eval/benchmarks/redocred_pair_review.py --prepare --run "$r"
mapfile -t ids < <(python3 -c 'import json,sys; print(*json.load(open(sys.argv[1]))["sample"],sep="\n")' "$r/manifest.json")
node --import tsx research/eval/benchmarks/redocred-direct.ts "$r" luna full --rank --usage-trace "${ids[@]}"
node --import tsx research/eval/benchmarks/redocred-run.ts --root "$r" --model luna --mode full --review-benchmark --source-fixes --compact-relations --coverage-prompt --usage-trace --yes
node --import tsx research/eval/benchmarks/redocred-direct-review.ts --fresh "$r" "$r/direct-review"
for mode in targeted-review pair-review; do
  node --import tsx research/eval/benchmarks/redocred-run.ts --root "$r" --model luna --mode full "--$mode" --yes
done
mkdir -p "$r/report"
cp research/benchmarks/releases/luna-pair-retrieval/manifest.json "$r/report/"
python3 research/eval/benchmarks/redocred_pair_review.py --run "$r" --bundle "$r/report" --collect
```
