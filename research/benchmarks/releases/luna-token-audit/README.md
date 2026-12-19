# Where OntoLab spends extra Luna tokens

## Results on 18 Re-DocRED documents

The compact format used **311,409 tokens** and matched **61 of 553 reference facts**. The previously reported OntoLab run matched the same count using 398,039 tokens, with 35.3% precision. The compact run used 21.8% fewer tokens and reached 36.3% precision. These are full-graph scores using the benchmark's source-alias matching rule.

| Fresh run | Reference matches / predictions | Precision | Recall | Input tokens | Output tokens | Total tokens | Calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct Luna | 59 / 180 | 32.8% | 10.7% | 255,337 | 11,799 | 267,136 | 18 |
| OntoLab + Luna, original format | 44 / 143 | 30.8% | 8.0% | 421,495 | 28,854 | 450,349 | 20 |
| OntoLab + Luna, compact format | 61 / 168 | 36.3% | 11.0% | 283,956 | 27,453 | 311,409 | 20 |

The compact run used 30.9% fewer tokens than the fresh original-format run. Three original-format initial calls (documents 175, 135 and 375) reported approximately 38,000 input tokens each, roughly double the usual count despite similar visible prompt sizes. The trace shows one initial extraction call per document. The cause of the excess provider-reported input is unknown. The other 15 paired documents showed an initial input reduction of about 4,431 tokens apiece.

Compact OntoLab used **44,273 more tokens than fresh direct Luna (+16.6%)**. Two quote-repair calls accounted for 20,318 tokens. The initial extraction calls accounted for the other 23,955, with 8,502 extra input and 15,453 extra output tokens. Cached inputs were 142,080 for direct, 216,576 for original OntoLab and 57,856 for compact OntoLab. The totals describe token usage. A dollar comparison would also need the applicable cache and output rates.

Compact OntoLab met the prespecified checks on this panel. Its precision advantage over fresh direct Luna was 3.53 percentage points and its recall advantage was 0.36 points. Paired 95% document-bootstrap intervals were −11.28 to +19.87 points for precision and −2.71 to +3.51 for recall. The panel was previously inspected and each workflow generated once per document. These results establish a regression check, with substantial uncertainty about performance on other documents. [Scores and per-tool usage](scores.json) · [Frozen protocol](protocol.md)

## Attribution method

The source-fixes release used 398,039 extraction tokens for OntoLab and 267,745 for direct Luna on the same 18 documents. The provider reported an exact gap of **130,294 tokens**: 108,650 input and 21,644 output. Both workflows saw the same source text and all 96 properties. Extra relation-pair review was disabled. The model still returned typed entity IDs, property IDs, mentions and evidence to OntoLab.

The original run stored document-level usage and repair notes. Sixteen documents had no repair request. On those, OntoLab used 4,900–4,908 additional input tokens per document. Two music documents (215 and 325) requested source-quote repair and showed input gaps of 15,104 and 15,086. Applying the median first-call gap of 4,904 to all 18 documents attributes about 88,272 input tokens to the first request and 20,378 to the two repair requests. The output gap includes all calls. Only the aggregate input/output counts are exact for the historical run. [Original run notes](historical-notes.json) · [Earlier scores](../luna-source-fixes/comparison-scores.json)

The fresh comparison records provider usage per successful tool call, with cache reads included in input. It also measures the visible catalogue, instructions and strict JSON output schema separately using the o200k_base tokenizer. Those component counts are estimates. Provider totals also include native CLI context, and output totals can include tokens beyond the visible JSON. Differences in cached input affect billing; token totals are not dollar prices.

## Tested change

The compact format sends the namespace once and uses the same short property and class IDs in the catalogue, typed output schema and model response. On the benchmark it retains all 96 property labels, descriptions, allowed subject and object classes, and the original instructions. OntoLab restores the full IRIs before graph assembly, date and direction correction, quote repair, or export. Luna via Codex CLI now automatically uses this format in tree mode when a flat object-relation schema has unambiguous IDs and the catalogue text becomes shorter. Schemas with restrictions, a class hierarchy, mixed namespaces within a term category or literal properties use the original encoding. The benchmark used a fixed schema. A separate integration test covers known individuals and proposed terms.

| Estimated visible tokens per initial request | Direct | OntoLab original | OntoLab compact |
| --- | ---: | ---: | ---: |
| Property and class catalogue | 4,001 | 6,763 | 3,319 |
| Structured output schema | 393 | 1,653 | 666 |
| System instructions outside the catalogue | 94 | 999 | 999 |

The catalogue accounts for 3,444 of the 4,431 estimated tokens saved per initial request. The allowed IDs in the structured output schema account for the other 987. Across 18 requests this represents about 79,758 visible input tokens.

## Replay

From the repository root, recompute scores and per-call costs from the archived outputs using the pinned Re-DocRED test file. No model calls are made during this replay.

```bash
PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_token_audit.py
```

For a live rerun, prepare the same comparison sample separately for each arm using the source-fixes harness. Avoid reusing a root containing earlier predictions. The following commands show a serial run; the reported run used three document lanes per workflow.

```bash
base=research/eval/results/replayed-token-audit
for arm in direct legacy compact; do
  python3 research/eval/benchmarks/redocred_source_fixes.py comparison --prepare --run "$base/$arm" || exit 1
  r="$base/$arm/comparison"
  if [[ $arm == direct ]]; then
    mapfile -t ids < <(python3 -c 'import json,sys; print(*json.load(open(sys.argv[1]))["sample"],sep="\n")' "$r/manifest.json")
    node --import tsx research/eval/benchmarks/redocred-direct.ts "$r" luna full --rank --usage-trace "${ids[@]}" || exit 1
  else
    flags=()
    if [[ $arm == compact ]]; then flags+=(--compact-relations); fi
    node --import tsx research/eval/benchmarks/redocred-run.ts --root "$r" --model luna --mode full --review-benchmark --source-fixes --usage-trace --yes "${flags[@]}" || exit 1
  fi
done
python3 research/eval/benchmarks/redocred_token_audit.py --collect --run "$base" --bundle "$base/report"
```

[Protocol](protocol.md) · [Per-document scores and usage](scores.json) · [Model predictions, evidence and call records](outputs.json.gz)
