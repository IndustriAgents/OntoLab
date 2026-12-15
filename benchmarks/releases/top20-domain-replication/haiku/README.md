# Haiku source review across three domains

Every row uses ten fresh documents, twenty ranked claims, and a 180-second automated review budget. Input includes reported cache reads. Reranking reuses the direct extraction.

| Domain | Workflow | Reviewed in 180 s | Verified in 180 s | Verified in all 20 | All-20 review time | Input tokens | Output tokens | Cached input | Median extraction per doc |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Geography | Direct | 20 | 16 | 16 | 129.7 s | 30,638 | 30,593 | 30,618 | 14.2 s |
| Geography | OntoLab | 20 | 19 | 19 | 132.6 s | 39,817 | 38,736 | 39,795 | 16.3 s |
| Geography | Direct + verifier | 20 | 16 | 16 | 134.9 s | 30,638 | 30,593 | 30,618 | 14.2 s |
| Music | Direct | 20 | 20 | 20 | 131.7 s | 34,040 | 45,138 | 34,020 | 19.6 s |
| Music | OntoLab | 20 | 20 | 20 | 128.9 s | 56,870 | 55,678 | 56,850 | 20.4 s |
| Music | Direct + verifier | 20 | 20 | 20 | 131.9 s | 34,040 | 45,138 | 34,020 | 19.6 s |
| Sport | Direct | 20 | 20 | 20 | 133.3 s | 34,040 | 35,737 | 34,020 | 14.0 s |
| Sport | OntoLab | 20 | 20 | 20 | 128.1 s | 59,867 | 50,417 | 59,845 | 17.6 s |
| Sport | Direct + verifier | 20 | 20 | 20 | 130.8 s | 34,040 | 35,737 | 34,020 | 14.0 s |

## Totals across three separate budgets

| Workflow | Verified in 3 × 180 s | Verified in all 60 | Extraction tokens | Reviewer tokens in budget |
| --- | ---: | ---: | ---: | ---: |
| Direct | 56 | 56 | 210,186 | 643,105 |
| OntoLab | 59 | 59 | 301,385 | 645,073 |
| Direct + verifier | 56 | 56 | 210,186 | 644,503 |

## All-candidate reference precision and recall

Each match requires both endpoint entities and the directed property to match the dataset annotation. A source-supported claim can be absent from these annotations.

| Domain | Workflow | Reference matches | Predictions | Reference facts | Precision | Recall |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Geography | Direct | 30 | 94 | 341 | 31.9% | 8.8% |
| Geography | OntoLab | 32 | 57 | 341 | 56.1% | 9.4% |
| Music | Direct | 61 | 124 | 327 | 49.2% | 18.7% |
| Music | OntoLab | 52 | 93 | 327 | 55.9% | 15.9% |
| Sport | Direct | 55 | 98 | 340 | 56.1% | 16.2% |
| Sport | OntoLab | 49 | 85 | 340 | 57.6% | 14.4% |
| Total | Direct | 146 | 316 | 1008 | 46.2% | 14.5% |
| Total | OntoLab | 133 | 235 | 1008 | 56.6% | 13.2% |

- Verified fact counts for geography were 7 shared, 12 exclusive to OntoLab’s reviewed prefix and 9 exclusive to the direct prefix. [Review scores](geography/scores.json) · [Reference scores](geography/reference-scores.json) · [Blinded decisions and timings](geography/review.json.gz) · [All candidates](geography/candidates.json.gz)
- Verified fact counts for music were 5 shared, 15 exclusive to OntoLab’s reviewed prefix and 15 exclusive to the direct prefix. [Review scores](music/scores.json) · [Reference scores](music/reference-scores.json) · [Blinded decisions and timings](music/review.json.gz) · [All candidates](music/candidates.json.gz)
- Verified fact counts for sport were 12 shared, 8 exclusive to OntoLab’s reviewed prefix and 8 exclusive to the direct prefix. [Review scores](sport/scores.json) · [Reference scores](sport/reference-scores.json) · [Blinded decisions and timings](sport/review.json.gz) · [All candidates](sport/candidates.json.gz)

[Protocol](../protocol.md) · [Document list](../sample.json) · [Machine-readable summary](summary.json)
