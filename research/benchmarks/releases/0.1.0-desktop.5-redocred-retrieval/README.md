# OntoLab property selection and graph extraction on Re-DocRED

The pilot uses 96 Wikidata properties and six entity types. Retrieval is evaluated on all 500 revised test documents. Live extraction uses 12 documents sampled by title hash before inference, with identical inputs across all six conditions. Each extractor received only document text, title and its assigned schema. [Paper](https://aclanthology.org/2022.emnlp-main.580/) · [Data](https://github.com/tonytan48/Re-DocRED) · [Protocol and replay commands](../../tracks/knowledge-graph-extraction/re-docred/README.md)

At 24 properties per document, the embedding-based shortlist retrieved more relevant properties than name matching. Both models also recovered more reference facts with embeddings than with name matching. The full schema had the highest observed fact recall and F1 for both models. All four paired extraction F1 intervals include zero.

The [fact-by-fact loss audit](loss-trace/README.md) traces the 277 eligible facts, including an entity-matching issue that cost Luna 18 matches on a single award name.

## Which properties reached the model?

| Selector | Properties per document | Relevant selected / total selected | Property precision | Property recall | Gold facts with an available property |
| --- | ---: | ---: | ---: | ---: | ---: |
| Name matching | 24 | 1,911 / 12,000 | 15.9% | 40.1% | 8,241 / 17,448 (47.2%) |
| Embedding cosine alone | 24 | 2,253 / 12,000 | 18.8% | 47.2% | 9,158 / 17,448 (52.5%) |
| Embeddings + names | 24 | 2,304 / 12,000 | 19.2% | 48.3% | 9,344 / 17,448 (53.6%) |
| Full schema | 96 | 4,769 / 48,000 | 9.9% | 100.0% | 17,448 / 17,448 (100.0%) |
| OntoLab after schema expansion | 96 | 4,769 / 48,000 | 9.9% | 100.0% | 17,448 / 17,448 (100.0%) |

At a fixed budget of 24 properties, embeddings plus the exact-name bonus recovered 393 more document–property pairs than name matching across 4,769 reference pairs. This made 1,103 additional reference facts available in aggregate. The name baseline uses property labels. The embedding methods also use each property’s description. Their difference measures these retrieval approaches as implemented, including that metadata advantage.

The paired property recall gain was +8.2 percentage points (95% document bootstrap interval +6.4 to +10.1, 5,000 resamples).

OntoLab starts with 24 properties and also selects up to 24 classes. Here, all six classes fit. Schema expansion then restores every property whose domain and range fit those classes, producing exactly the full set of 96 properties on every document. The top-24 extraction rows measure what happens when the shortlist is enforced before expansion. The full-schema row represents the set of properties produced by the current selector on this benchmark.

## Which facts did the extractor recover?

A true positive matches a unique directed subject, property and object in the same document. The denominator for recall is 570 reference facts. Each numerator and denominator below is pooled across the same 12 documents.

| Model | Available properties | Matches / predictions | Fact precision | Fact recall | Fact F1 | Matches / reference facts available under schema |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Haiku | Name matching (24) | 41 / 69 | 59.4% | 7.2% | 12.8% | 41 / 245 |
| Haiku | Embeddings + names (24) | 46 / 78 | 59.0% | 8.1% | 14.2% | 46 / 277 |
| Haiku | Full schema (96) | 57 / 102 | 55.9% | 10.0% | 17.0% | 57 / 570 |
| Luna | Name matching (24) | 16 / 91 | 17.6% | 2.8% | 4.8% | 16 / 245 |
| Luna | Embeddings + names (24) | 29 / 102 | 28.4% | 5.1% | 8.6% | 29 / 277 |
| Luna | Full schema (96) | 36 / 110 | 32.7% | 6.3% | 10.6% | 36 / 570 |

### Paired differences

| Model and comparison | Change in fact F1, points [95% interval] | Correct in both | Correct only with embeddings | Correct only with comparison |
| --- | ---: | ---: | ---: | ---: |
| Haiku, embeddings vs name matching | +1.4 [-5.2, +6.0] | 26 | 20 | 15 |
| Haiku, embeddings vs full schema | -2.8 [-7.5, +0.5] | 34 | 12 | 23 |
| Luna, embeddings vs name matching | +3.8 [-1.9, +8.2] | 8 | 21 | 8 |
| Luna, embeddings vs full schema | -2.0 [-6.4, +1.6] | 17 | 12 | 19 |

Intervals use 5,000 paired document bootstrap resamples with seed 72. They quantify variation across this small sample. Each condition has one scored generation per document, so between-generation variance is unknown. Model IDs are provider aliases. Public Wikipedia articles may have appeared in model training. Scores apply to the draft extraction component using source mentions, prior to project-level merging and human acceptance. Gold entity clusters are used only during scoring. An unmatched prediction counts against precision even if a human could verify it.

### Two documents that explain the scores

- **Berge Meere und Giganten**. The first sentence calls it a “1924 science fiction novel”. The embedding shortlist included P577 (publication date), and Haiku returned the reference fact linking the book to 1924. The name-only shortlist omitted P577.
- **Laurence M. Keitt**. Both the embedding shortlist and the full schema included P569 (date of birth) and P570 (date of death). Full-schema Haiku recovered both dates. Top-24 Haiku recovered neither. A property reaching the prompt is necessary for a match, and extraction can still miss the fact.

## Run records

72 of 72 scored document runs completed. 5 runs received a retry after the native provider timed out. The original timeout record is included alongside each retry. A successful first completion takes precedence over any diagnostic duplicate. Failures with no successful completion contribute zero predicted triples and retain the reference denominator.

The run used Node 22.22.0, Claude Code 2.1.334 and Codex CLI 0.171.0 on December 3, 2026. The extraction engine was the working-tree source-relations candidate on base commit `cb4fdd8`, using the tree prompt, required evidence, assertion review and a fixed schema. The manifest identifies source versions by content hash. The score grades the triple. Source quotation quality would require independent review. [Manifest](manifest.json) · [Scores by document](scores.json) · [All property selections](selection.json.gz) · [All scored predictions and run status](predictions.json.gz)
