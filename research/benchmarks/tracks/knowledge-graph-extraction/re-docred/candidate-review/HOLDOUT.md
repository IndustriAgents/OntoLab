# Candidate review on 100 additional articles

## Results

Thirty live Codex CLI calls with gpt-5.6-luna covered all five variants. No retries were needed. The reference contains 2,751 relationships.

| Method | Correct / predicted | Precision | Recall | F1 | Reported tokens |
|---|---:|---:|---:|---:|---:|
| A Direct | 433 / 746 | 58.04% | 15.74% | 24.76 | 117,390 |
| B Current OntoLab | 526 / 833 | 63.15% | 19.12% | 29.35 | 118,326 |
| C Calibrated rules | 504 / 742 | 67.92% | 18.32% | 28.86 | 118,326 |
| D Type priors and verification | 257 / 488 | 52.66% | 9.34% | 15.87 | 74,947 |
| E Local scoring and selective verification | 1,140 / 1,487 | 76.66% | 41.44% | 53.80 | 60,597 |

| Topic | B precision / recall | E precision / recall |
|---|---:|---:|
| Geography | 50.21 / 12.32 | 78.25 / 50.31 |
| Arts | 72.81 / 27.34 | 73.97 / 28.03 |
| Science and education | 64.02 / 21.57 | 81.28 / 47.87 |
| Public affairs | 67.66 / 19.48 | 69.06 / 33.10 |

Compared with B, E used 48.8% fewer tokens and raised recall for nonzero head indices from 10.03% to 39.01%. Exploratory paired bootstrap ranges for the E minus B difference are +6.49 to +21.88 percentage points for precision and +12.83 to +32.13 for recall. The scorer enumerates all 3,125 resamples of five aligned 20-article blocks. With only five blocks, one run and topic clustering, generalization remains uncertain.

**Geographic properties account for the entire net gain.** Excluding country, administrative containment and subdivision (P17, P131, P150) across all topics leaves 1,047 references. E recovered 265 at 75.93% precision and 25.31% recall. B recovered 345 at 57.79% precision and 32.95% recall. E missed all 29 ownership links and recovered only three of 175 part/whole links. Keep this path opt-in and test relation-specific coverage floors on independent data.

The full candidate pool covered 2,742 references (99.67%). E's shortlist retained 1,294 (47.04%). Local scoring alone above the cutoff recovered 810 at 79.26% precision. Verification added 313 correct links from 429 selections. The final inference step added 17 correct links from 36 predictions and reduced precision from 77.39% to 76.66%. One batch returned 51 quoted candidate numbers. Canonical decimal strings were normalized before scoring, with all IDs checked against the request.

## Protocol

The holdout contains 25 articles each in geography, arts, science and education, and public affairs. These are keyword groups from the [Re-DocRED development split](https://github.com/tonytan48/Re-DocRED), with at most 32 supplied entity clusters per article. The first two 100-article samples were excluded by title, with an additional normalized text check. Only 11 eligible articles matched the previous sports filter, so science and education replaced sports. The sample has no title or identical normalized text overlap with the training split. Luna's pretraining exposure is unknown.

The task measures exact directed triples for 20 properties among known entities. It does not evaluate entity detection or entailment of citations. The local model uses separate Re-DocRED training labels. No holdout relationship labels or annotated evidence IDs enter the prompts or training features.

- A uses the direct prompt. B uses the compact OntoLab prompt, inverse rules and chains. Both use ten documents per call.
- C applies the [previously assessed rules](README.md) to B's exact responses, with full B token cost. This isolates postprocessing.
- D ranks candidates by mention proximity weighted by the square root of the property's relative frequency for that ordered type pair. Frequencies and compatible signatures come from 600 training articles. Luna reviews up to 20 per article.
- E adds a local gradient boosted decision tree classifier. Features include entity types, position, lexical cues, repeated mentions, competing entities and sentence context. The first cutoff reaching 77% precision on at least 100 predictions in the 300-article training validation partition was 0.50. Candidates at or above the cutoff remain local predictions. Luna reviews up to 28 per article from 0.24 to below 0.50. The lower bound is a heuristic. E applies the same inference rules as C.

D and E use explicit IDs unique within each 20-article request, selected sentences and low reasoning effort. The scorer rejects unknown IDs and deduplicates repetitions. An omitted ID may indicate either rejection or omission. The server exposes candidate review as an opt-in function accepting ontology-specific scores and a token budget. The CLI experiment measures actual reported input plus output, including cached input and reasoning. Candidate limits bound work but cannot guarantee a CLI token ceiling. Local training compute is separate. Batch size, reasoning effort and supervision all differ across methods.

## Reproduce

From the repository root with project dependencies, Python and curl, replay the frozen run without a provider login.

```sh
python research/scripts/relations-data.py --holdout
node_modules/.bin/tsx research/scripts/relations-score.ts --holdout --replay --detail
```

For a live comparison start with a fresh output/relations-holdout directory. Use NumPy 2.0.2, scikit-learn 1.6.1 and Codex CLI authenticated for gpt-5.6-luna. The commands reuse matching cached results and write a separate predictions.json.gz under output.

```sh
python research/scripts/relations-data.py --holdout --train
OMP_NUM_THREADS=5 python research/scripts/relations-fit.py --holdout
node_modules/.bin/tsx research/scripts/relations-baseline.ts --holdout
node_modules/.bin/tsx research/scripts/relations-baseline.ts --holdout --compact
node_modules/.bin/tsx research/scripts/relations-review.ts D --holdout
node_modules/.bin/tsx research/scripts/relations-review.ts E --holdout
node_modules/.bin/tsx research/scripts/relations-score.ts --holdout
```
