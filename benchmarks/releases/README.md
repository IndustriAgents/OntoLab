# Benchmark releases

## What the current evidence supports

| Capability | Measured result | What readers can infer |
|---|---|---|
| Graph extraction from scientific papers | Standard SciER canonical graph F1 rose from 2.7 to 7.8 with Luna. Fresh direct Luna scored 10.5. Direct prompting led on both splits with both models. | The candidate improved over the previous implementation on the inspected papers. Requiring a matching evidence sentence also leaves the direct baseline ahead in all four canonical comparisons. [Scores and conditions](0.1.0-desktop.5-source-relations-v14/README.md) |
| Ontology alignment | On 21 public Conference pairs, the archived OntoLab + Gemini run scored 74.2 F1. GraphMatcher scored 78.4 and LogMap 67.7 in the same replay. | Historical development-set comparison. OntoLab development used these references and archived entrants received thresholds optimized on them. A new release ranking requires independent pairs and frozen thresholds. [Full replay](../../eval/benchmarks/README.md) |
| Ontology development and downstream use | Synthetic fixtures exercise the workflow. Independent release-quality measurements of schema usefulness, answer accuracy and human review time are pending. | The product-level question is whether an engineer can deliver a graph that answers new questions with traceable evidence within a given work budget. [Worked case with evaluator key](../tracks/document-to-graph/pico-development-case.md) |

## The comparison to run next

Use unseen manual families as the independent cases. An ontology engineer defines the brief and a separate reviewer checks the hidden questions, expected bindings, evidence passages and acceptable alternatives **before** seeing any system output. Select pilot size to estimate disagreement and between-family variance, then set the release sample size and a practically meaningful difference before opening the release holdout.

1. Give the candidate, previous OntoLab release and a strong direct-model graph workflow the same documents, requirements, model snapshot and budget ceiling. Give the direct model a documented prompt, RDF serialization, validation and the same opportunity to repair its graph. Record calls, tokens, elapsed time and known cost. If the customer alternative is document search with retrieval-augmented generation, score it on the same downstream questions and citations. Its deliverable is an answer, so it has no ontology-conformance score.
2. Freeze each graph, then measure the **fraction of hidden answerable questions answered correctly with supporting source passages**. Measure correct abstentions separately. Publish automatic results first. In a separate assisted arm, give engineers the same editing budget and report final quality and active review minutes. Blinded graders inspect the exports, while the timed editors necessarily see the tools they use.
3. Keep the task-specific external checks in the release table. Run a pinned specialist extractor on the identical extraction projection, a matcher on held-out ontology pairs, and a document-to-schema baseline on the same requirements. Label which rows were run locally, replayed or obtained from the organizers. Preserve each task's original metric.
4. Repeat stochastic runs and retain per-family results. Report paired uncertainty across families and variation across generations. Publish failures, ties and regressions with the wins. Release the prompts, snapshots, scorer, redistributable cases or source hashes, predictions and one source-to-query worked example alongside the headline table.

Anthropic's Sonnet 4.5 release documents tools, budgets and trial counts per benchmark. OpenAI's GDPval uses expert-authored work and blind professional grading of completed deliverables. These practices motivate the protocol above. [Anthropic release methodology](https://www.anthropic.com/news/claude-sonnet-4-5) · [OpenAI GDPval methodology](https://openai.com/index/gdpval/)

## Release cards

| OntoLab release | Task | Models | Cases |
| --- | --- | --- | --- |
| [Timed AutoRE evidence review pilot](autore-review-pilot/README.md) | Human verification within a fixed time budget | Full source, local sentence match and OntoLab quote suggestions | Six held-out Re-DocRED documents with 59 claim cards |
| [AutoRE with OntoLab evidence checking](autore-evidence/README.md) | Source-quote retention, precision, recall and incremental tokens | AutoRE Mistral, Luna quote location and local DeBERTa | Same 24 documents, including 300 AutoRE-only reference matches |
| [Entity-pair versus document property retrieval](luna-pair-retrieval/README.md) | Paired end-to-end extraction and retrieval coverage under a common Luna budget | Two-pass OntoLab, direct Luna and AutoRE Mistral | 24 fresh Re-DocRED documents |
| [Two-pass direct Luna versus OntoLab](luna-direct-second-pass/README.md) | Paired full-graph precision and recall under a common 719,349-token ceiling | Direct Luna and OntoLab + Luna, both with review | Same 24 targeted-review documents |
| [Ontology-guided second pass](luna-targeted-review/README.md) | Marginal recall, precision and tokens over frozen first-pass graphs | Direct Luna and one- and two-pass OntoLab | 24 new extraction documents, plus 15 development misses |
| [Luna missed-relation trace](luna-extraction-recall/README.md) | First-pass recall and precision, with raw-to-final attribution | Direct Luna and two OntoLab prompts | 18 inspected documents and 18 previous direct-only matches |
| [Luna quote-repair audit](luna-quote-repair/README.md) | Quote-level recovery, deterministic replay and fresh paired full-graph scores | Direct Luna and OntoLab + Luna | 2 historical repairs and 18 comparison documents |
| [Luna extraction token audit](luna-token-audit/README.md) | Full-graph precision and recall with per-call token attribution for compact and original schema formats | Direct Luna and OntoLab + Luna | 18 previously inspected comparison documents, 96 properties |
| [Source-grounded dates and relation direction](luna-source-fixes/README.md) | Paired full-graph precision, recall and extraction token cost | Direct Luna and OntoLab + Luna | 12 new validation biographies and 18 separate comparison documents |
| [Top-20 cross-domain replication](top20-domain-replication/README.md) | Timed source review in geography, music and sport with the same direct baselines | Luna and Haiku protocol, availability reported per model | 30 new extraction documents in 3 panels |
| [Top 20 source-verified claims](luna-top20-source-review/README.md) | Three-minute blinded automated source review, including a direct-output reranking control | GPT-6 Luna | 10 fresh extraction documents, 96 properties |
| [Relation coverage and source matching](0.1.0-desktop.5-relation-coverage-v15/README.md) | Re-DocRED paired extraction, frozen-output replay, and separate inference scores | Haiku and Luna | 12 pilot and 6 fresh documents |
| [Re-DocRED property retrieval pilot](0.1.0-desktop.5-redocred-retrieval/README.md) | Large-schema property selection and fixed-schema graph extraction | Claude Haiku and GPT-6 Luna | 500 documents for selection and 12 paired documents for extraction |
| [Source-relations candidate on 0.1.0-desktop.5](0.1.0-desktop.5-source-relations-v14/README.md) | SciER before-and-after extraction rerun | Claude Haiku and GPT-6 Luna, each through OntoLab and a fresh direct prompt | Same 16 test papers, plus an independent development-paper check |
| [0.1.0-desktop.5 · cb4fdd8](0.1.0-desktop.5-cb4fdd8/README.md) | SciER document graph extraction | Claude Haiku and GPT-6 Luna, each through OntoLab and a direct prompt | 10 standard papers and 6 out-of-distribution papers |

Copy the [release template](_template/) to a directory named for the OntoLab version being evaluated. Fill it with the scorecard, scores and run records from that release. The [historical OAEI Conference replay](../../eval/benchmarks/README.md) is available under the evaluation harness.
