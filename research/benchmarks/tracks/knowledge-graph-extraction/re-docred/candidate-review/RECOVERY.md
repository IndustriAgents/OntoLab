# Recovering non-geographic relationships

The five original systems and the first revision ran on 100 additional [Re-DocRED](https://github.com/tonytan48/Re-DocRED) development articles. After examining those results we tried two changes on the same articles. **G and H are exploratory.** They require independent confirmation. The deployed defaults are unchanged.

## Results

The primary score counts 909 unique directed triples after excluding country (P17), administrative containment (P131) and subdivision (P150) from predictions and references. Total tokens cover the full document task including geography, cached input, reasoning and final output.

| Method | Non-geographic hits / predictions | Precision | Recall | F1 | All-property precision / recall | Tokens |
|---|---:|---:|---:|---:|---:|---:|
| A Direct | 236 / 438 | 53.88 | 25.96 | 35.04 | 48.22 / 14.21 | 124,535 |
| B Compact + rules | 243 / 478 | 50.84 | 26.73 | 35.04 | 52.35 / 17.27 | 121,888 |
| C Calibrated rules | 220 / 383 | 57.44 | 24.20 | 34.06 | 57.05 / 16.81 | 121,888 |
| D Type priors + verification | 121 / 342 | 35.38 | 13.31 | 19.34 | 39.92 / 8.95 | 78,572 |
| E Previous hybrid | 220 / 291 | 75.60 | 24.20 | 36.67 | 73.18 / 38.15 | 61,854 |
| F Per-property review | 187 / 241 | 77.59 | 20.57 | 32.52 | 76.75 / 29.10 | 49,630 |
| G Restore strong deferred candidates | 231 / 296 | 78.04 | 25.41 | 38.34 | 76.53 / 32.48 | 49,630 |
| H Add one overflow call | 244 / 312 | 78.21 | 26.84 | 39.97 | 76.61 / 33.07 | 57,439 |

H recovered 24 additional non-geographic links compared with E but lost 135 geographic links. Across all 2,189 references F1 fell from 50.15 to 46.20. H recovered 15 of 41 inception dates versus 6 for E, and 15 of 46 memberships versus 9. Ownership stayed weak at 1 of 50. H recovered only 17 of 208 part/whole relationships. High precision on sparse predictions can conceal those failures.

H matched just one more non-geographic link than B. The exploratory paired 95% ranges for H minus E span −1.38 to +5.69 recall points and −4.78 to +8.30 precision points. The scorer resamples five aligned 20-document blocks. These ranges omit model variability, post-selection effects and dependence from one shared overflow call. A precision guarantee would be premature.

## Protocol

Seeded ordering selects the first 100 unused articles with at most 32 supplied entity clusters. We checked titles and normalized text against all three previous local samples and the public training split. Pretraining exposure is unknown. This is a mixed sample, with 63 articles unmatched by the topic heuristics. The remaining labels are arts (19), public affairs (9), sports (6), science and education (2), and geography (1). They cannot support domain-level conclusions. We score among known entities. The test does not measure end-to-end entity identification.

The [previous comparison](HOLDOUT.md) defines A–E. All model calls used Codex CLI gpt-5.6-luna. The experiment consumed 444,288 reported tokens in 36 calls. Each method is charged for all of its own calls. C shares B's calls, and G and H share F's calls. CPU training cost is separate. CLI budgets constrain candidates and text length, with token consumption verified afterward.

- F combines the previous classifier (35%) with a non-geographic specialist (65%) using endpoint context and local lexical cues. Geographic scores use the previous classifier. The calibration partition has 300 training articles. For each property, scan thresholds 0.38–0.80 in steps of 0.02 for at least 18 predictions reaching 80% precision. Use 0.65 when support is insufficient. Non-geographic properties with fewer than 60 predictions at 0.40 receive priority. The review floor is 0.16 for priority properties, 0.21 for other non-geographic properties and 0.32 for geographic properties. A joint mention and matching cue can nominate a priority candidate from 0.06. The six-slot budget first considers each priority property's best eligible link. F also tests three inverse directions supported by training labels. The six-slot cap excluded too many candidates.
- G replays F with the same prompt hashes. We compared several fallback thresholds from 0.40 to 0.50 after the first run. G restores candidates displaced by the review cap at 0.42 for non-geographic and 0.46 for geographic links. It never restores a link sent to Luna and omitted by the verifier. G and H disable F's additional inverse expansion.
- H sends the highest-scoring remaining non-geographic links at or above 0.20 for review. The extra call is limited to 55 candidates and 11,200 prompt characters. It fit 34 candidates, returned 16, and added 13 correct links for 7,809 tokens. The entire F cost is included in H.

## Reproduction

Run from the repository root with project dependencies, Python and curl. Offline scoring after downloading the digest-pinned public development file needs no provider login.

```sh
python research/scripts/relations-data.py --recovery
node_modules/.bin/tsx research/scripts/relations-score.ts --recovery --replay --detail
```

For a live comparison start with a fresh output/relations-recovery directory. Use NumPy 2.0.2, scikit-learn 1.6.1 and Codex CLI authenticated for gpt-5.6-luna. Matching prompts reuse local responses.

```sh
python research/scripts/relations-data.py --recovery --train
OMP_NUM_THREADS=5 python research/scripts/relations-fit.py --recovery
OMP_NUM_THREADS=5 python research/scripts/relations-fit.py --specialist
python research/scripts/relations-calibrate.py
node_modules/.bin/tsx research/scripts/relations-baseline.ts --recovery
node_modules/.bin/tsx research/scripts/relations-baseline.ts --recovery --compact
node_modules/.bin/tsx research/scripts/relations-review.ts D --recovery
node_modules/.bin/tsx research/scripts/relations-review.ts E --recovery
node_modules/.bin/tsx research/scripts/relations-review.ts F --recovery
node_modules/.bin/tsx research/scripts/relations-review.ts overflow --recovery
node_modules/.bin/tsx research/scripts/relations-score.ts --recovery --detail
```
