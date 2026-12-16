# Luna source review across three domains

Every row uses ten fresh documents, twenty ranked claims, and a 180-second automated review budget. Input includes reported cache reads. Reranking reuses the direct extraction.

| Domain | Workflow | Reviewed in 180 s | Verified in 180 s | Verified in all 20 | All-20 review time | Input tokens | Output tokens | Cached input | Median extraction per doc |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Geography | Direct | 20 | 18 | 18 | 129.5 s | 141,706 | 7,223 | 37,888 | 17.8 s |
| Geography | OntoLab | 20 | 18 | 18 | 129.8 s | 239,153 | 17,236 | 70,144 | 33.5 s |
| Geography | Direct + verifier | 20 | 17 | 17 | 133.6 s | 141,706 | 7,223 | 37,888 | 17.8 s |
| Music | Direct | 10 | 8 | 18 | 450.7 s | 141,927 | 9,497 | 66,304 | 21.1 s |
| Music | OntoLab | 20 | 20 | 20 | 131.2 s | 201,146 | 17,342 | 86,016 | 38.2 s |
| Music | Direct + verifier | 11 | 11 | 20 | 424.2 s | 141,927 | 9,497 | 66,304 | 21.1 s |
| Sport | Direct | 16 | 16 | 20 | 432.1 s | 142,023 | 8,103 | 66,304 | 16.7 s |
| Sport | OntoLab | 20 | 17 | 17 | 132.9 s | 210,271 | 17,639 | 83,456 | 32.0 s |
| Sport | Direct + verifier | 19 | 16 | 17 | 453.6 s | 142,023 | 8,103 | 66,304 | 16.7 s |

## Totals across three separate budgets

| Workflow | Verified in 3 × 180 s | Verified in all 60 | Extraction tokens | Reviewer tokens in budget |
| --- | ---: | ---: | ---: | ---: |
| Direct | 42 | 56 | 450,479 | 495,353 |
| OntoLab | 55 | 55 | 702,787 | 645,066 |
| Direct + verifier | 44 | 54 | 450,479 | 538,024 |

## All-candidate reference precision and recall

Each match requires both endpoint entities and the directed property to match the dataset annotation. A source-supported claim can be absent from these annotations.

| Domain | Workflow | Reference matches | Predictions | Reference facts | Precision | Recall |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Geography | Direct | 24 | 109 | 341 | 22.0% | 7.0% |
| Geography | OntoLab | 26 | 78 | 341 | 33.3% | 7.6% |
| Music | Direct | 38 | 136 | 327 | 27.9% | 11.6% |
| Music | OntoLab | 31 | 84 | 327 | 36.9% | 9.5% |
| Sport | Direct | 45 | 135 | 340 | 33.3% | 13.2% |
| Sport | OntoLab | 33 | 81 | 340 | 40.7% | 9.7% |
| Total | Direct | 107 | 380 | 1008 | 28.2% | 10.6% |
| Total | OntoLab | 90 | 243 | 1008 | 37.0% | 8.9% |

- Verified fact counts for geography were 1 shared, 17 exclusive to OntoLab’s reviewed prefix and 17 exclusive to the direct prefix. [Review scores](geography/scores.json) · [Reference scores](geography/reference-scores.json) · [Blinded decisions and timings](geography/review.json.gz) · [All candidates](geography/candidates.json.gz)
- Verified fact counts for music were 2 shared, 18 exclusive to OntoLab’s reviewed prefix and 6 exclusive to the direct prefix. [Review scores](music/scores.json) · [Reference scores](music/reference-scores.json) · [Blinded decisions and timings](music/review.json.gz) · [All candidates](music/candidates.json.gz)
- Verified fact counts for sport were 3 shared, 14 exclusive to OntoLab’s reviewed prefix and 13 exclusive to the direct prefix. [Review scores](sport/scores.json) · [Reference scores](sport/reference-scores.json) · [Blinded decisions and timings](sport/review.json.gz) · [All candidates](sport/candidates.json.gz)

[Protocol](../protocol.md) · [Document list](../sample.json) · [Machine-readable summary](summary.json)
