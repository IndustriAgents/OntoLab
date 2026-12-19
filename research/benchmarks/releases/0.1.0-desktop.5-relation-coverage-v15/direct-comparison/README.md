# Direct Luna compared with OntoLab on Re-DocRED

The two workflows received the same six documents, property IDs, labels, descriptions, endpoint types and source text within each schema setting. Direct prompting requested directed triples with verbatim source quotes in one structured call per document. OntoLab used its source-grounded extractor and additional pair review. The comparison scores exported draft triples before ontology-rule inference. It uses the frozen source-matching scorer and all 211 reference facts.

| Available properties | Workflow | Reference matches / predictions | Precision | Recall | F1 | Reported input / output tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 24 | Direct | 25 / 62 | 40.3% | 11.8% | 18.3% | 63,818 / 3,816 |
| 24 | OntoLab | 26 / 57 | 45.6% | 12.3% | 19.4% | 181,852 / 13,394 |
| 96 | Direct | 29 / 71 | 40.8% | 13.7% | 20.6% | 84,068 / 4,657 |
| 96 | OntoLab | 27 / 72 | 37.5% | 12.8% | 19.1% | 247,103 / 16,404 |

The 24-property condition gives direct prompting the same precomputed OntoLab shortlist. The 96-property condition gives both workflows the full catalogue. The production selector expanded to all 96 properties on every document in this dataset. CLI token totals include native prompt overhead and caching. Dollar costs were unavailable.

- With 24 properties, the paired OntoLab minus direct difference was +1.1 F1 points (95% document bootstrap interval -1.8 to +5.4). OntoLab uniquely matched 3 reference facts and direct prompting uniquely matched 2.
- With 96 properties, the paired OntoLab minus direct difference was -1.5 F1 points (95% document bootstrap interval -5.1 to +1.1). OntoLab uniquely matched 2 reference facts and direct prompting uniquely matched 4.

Each row uses one scored generation per document. The OntoLab shortlist outputs were archived in the prior experiment. The direct and full-schema OntoLab outputs were generated for this comparison using the same Luna CLI model alias. The documents had already been scored in the preceding experiment. Source quotation correctness and human review time were not graded. The Haiku provider reported an account quota limit, so no paired Haiku score is reported here.

To replay, run the following from the repository root with the pinned Re-DocRED fixture prepared.

```bash
python3 research/eval/benchmarks/redocred_head_to_head.py
```

[Predictions and direct source quotes](luna.json.gz) · [Per-document scores and uncertainty](scores.json) · [Single-call baseline](../../../../eval/benchmarks/redocred-direct.ts) · [Previous extraction experiment](../README.md)
