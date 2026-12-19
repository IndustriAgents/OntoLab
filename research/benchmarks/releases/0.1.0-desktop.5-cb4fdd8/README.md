# SciER extraction benchmark · local release draft

**December 3, 2026.** OntoLab 0.1.0-desktop.5, product commit `cb4fdd8`. One fully automatic trial each with Claude Haiku (`claude-cli/haiku`) and GPT-6 Luna (`codex-cli/gpt-6-luna`). Each system received the same scientific papers, three entity types, nine relation types, and overlapping 6,000-character chunks. We scored the review-ready graphs before human edits. [Protocol](../../tracks/knowledge-graph-extraction/scier/README.md) · [SciER data](https://github.com/edzq/SciER/tree/db347813de379eb200e0813bbfee350d67e7c701)

## Results

All 64 live paper runs completed. Direct prompting produced higher precision and recall with both models on both splits. On the standard split, Haiku directly recovered 172 of 1,355 reference facts, compared with 18 through OntoLab. Luna directly recovered 118, compared with 26 through OntoLab. Direct Haiku had the highest F1 on each split, while Luna had the higher F1 of the two OntoLab configurations.

Precision, recall, and F1 use exact, directed, typed facts, pooled within each split. Citation F1 also requires a quote unique to a sentence annotated for that fact. It measures citation location. Scores are on a 0–100 scale.

| Split | System | Papers completed | Matches / predicted / reference | Precision | Recall | F1 | Citation F1 |
|---|---|---:|---:|---:|---:|---:|---:|
| Standard | OntoLab + Haiku | 10/10 | 18 / 356 / 1,355 | 5.1 | 1.3 | 2.1 | 1.5 |
| Standard | Haiku directly | 10/10 | 172 / 451 / 1,355 | 38.1 | 12.7 | 19.0 | 16.4 |
| Standard | OntoLab + Luna | 10/10 | 26 / 542 / 1,355 | 4.8 | 1.9 | 2.7 | 2.1 |
| Standard | Luna directly | 10/10 | 118 / 640 / 1,355 | 18.4 | 8.7 | 11.8 | 9.9 |
| Standard | Training dictionary | 10/10 | 128 / 343 / 1,355 | 37.3 | 9.4 | 15.1 | 14.5 |
| Out of distribution | OntoLab + Haiku | 6/6 | 12 / 148 / 464 | 8.1 | 2.6 | 3.9 | 3.3 |
| Out of distribution | Haiku directly | 6/6 | 48 / 164 / 464 | 29.3 | 10.3 | 15.3 | 14.3 |
| Out of distribution | OntoLab + Luna | 6/6 | 16 / 161 / 464 | 9.9 | 3.4 | 5.1 | 4.5 |
| Out of distribution | Luna directly | 6/6 | 40 / 189 / 464 | 21.2 | 8.6 | 12.3 | 9.2 |
| Out of distribution | Training dictionary | 6/6 | 1 / 7 / 464 | 14.3 | 0.2 | 0.4 | 0.4 |

## Effect of the OntoLab workflow

Each difference is OntoLab F1 minus direct-prompt F1 for the same model on the same papers. The 95% intervals resample complete documents within each split (5,000 paired draws). They capture variation across papers in this trial. The trial used 10 standard and 6 out-of-distribution papers. Repeated model generations and additional domains would be needed to estimate broader variability.

| Model | Split | F1 difference, points | Paired 95% interval |
|---|---|---:|---:|
| Haiku | Standard | -16.9 | [-21.6, -12.9] |
| Luna | Standard | -9.1 | [-12.7, -5.7] |
| Haiku | Out of distribution | -11.4 | [-16.5, -5.2] |
| Luna | Out of distribution | -7.1 | [-9.7, -2.4] |

![Within-model workflow differences and paired document intervals](paired-f1.png)

## Runtime and usage

The live environment used Node.js 22.22.0, Claude Code 2.1.334, and Codex CLI 0.171.0. Three independent document workers ran per live method and model. The two providers overlapped in wall time. Timings are observed workflow latencies under that load. Token totals use the counters exposed by the respective CLIs, including their provider-specific cache accounting. CLI billing totals and an immutable Haiku snapshot were unavailable.

| Split | System | Median seconds per paper | Reported input + output tokens |
|---|---|---:|---:|
| Standard | OntoLab + Haiku | 92.1 | 522,868 |
| Standard | Haiku directly | 57.4 | 323,046 |
| Standard | OntoLab + Luna | 209.9 | 1,863,319 |
| Standard | Luna directly | 102.5 | 455,860 |
| Out of distribution | OntoLab + Haiku | 94.8 | 280,473 |
| Out of distribution | Haiku directly | 52.4 | 139,757 |
| Out of distribution | OntoLab + Luna | 199.9 | 924,402 |
| Out of distribution | Luna directly | 68.4 | 220,915 |

## Examples from the standard split

The [missed-fact audit](extraction-audit.md) traces the Haiku and Luna outputs from chunk extraction through merging and verification, with source-level examples and the first proposed fix.

- In paper `192546007`, sentence 40, OntoLab + Haiku recovered the annotated fact `BERT (Method) → Evaluated-With → MultiNLI (Dataset)`. The direct Haiku graph missed it.
- In paper `160009536`, sentence 53, the reference uses `MIBURI (Dataset) → Benchmark-For → gesture recognition (Task)`. OntoLab + Haiku labeled the relation `Used-For`. Direct Haiku recovered `Benchmark-For`. The two systems identified the same endpoints and the predicate determined credit.
- In paper `192546007`, sentence 41, OntoLab + Luna recovered `BERT (Method) → Compare-With → LSTM (Method)`. Direct Luna missed that relation.

On the standard split, 301 of 356 OntoLab + Haiku predictions and 420 of 542 OntoLab + Luna predictions contain an endpoint name absent from the annotated relations for that paper. The direct counts are 169 of 451 for Haiku and 376 of 640 for Luna. This check ignores endpoint type and normalizes case and whitespace. An alias, a more specific label, or a fact outside the annotation can all contribute. These counts identify where to start a manual audit.

Sentence numbers in these examples start at one. Exact scoring preserves the type, direction and wording of an endpoint, apart from case and whitespace. An unmatched prediction warrants inspection before interpreting it as an invented fact. The training dictionary uses training annotations. The two direct baselines use a supplied schema and the same underlying models as the product. This task measures an OntoLab document-level projection of SciER. Compare public task rankings only under their original protocols.

## Scope of this release comparison

This release establishes the first frozen extraction baseline. It covers the automatic product and two model-only baselines on scientific papers. An external extraction product and a previous OntoLab version have yet to run under this protocol. For the next release, run the current and candidate versions on identical papers with the same model configuration, repeat the generations, and report the paired change in precision, recall and F1. Publish external systems alongside them once their predictions can be scored on the same task.

## Reproduce the results

The bundle contains [aggregate metrics](results.csv), [per-paper and per-relation counts with paired intervals](scores.json), [model configurations and hashes](runs.json), and [frozen triples with source sentence IDs](predictions.jsonl.gz). The archive uses zero-based sentence IDs. To reproduce scoring from the repository root, fetch the pinned data and replay the predictions.

```sh
python3 research/eval/benchmarks/scier.py prepare
python3 research/eval/benchmarks/scier_release.py replay research/benchmarks/releases/0.1.0-desktop.5-cb4fdd8
```

For a fresh inference run use `scier-run.ts` with the trial, provider, model and worker settings in the manifest. Set each live arm to three shards, numbered `1/3`, `2/3` and `3/3`. Rebuild the training baseline with `python3 research/eval/benchmarks/scier.py dictionary`. Then run `python3 research/eval/benchmarks/scier_release.py pack research/eval/results/scier-card-rebuilt --trials live-haiku-1 live-luna-1` against the new predictions in a separate output directory when comparing releases.
