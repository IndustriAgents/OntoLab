# OntoLab release benchmarks

The [Re-DocRED pilot](releases/0.1.0-desktop.5-redocred-retrieval/README.md) measures which of 96 properties OntoLab selects and how many reference facts Haiku and Luna recover from the same documents.

The [source-relations rerun](releases/0.1.0-desktop.5-source-relations-v14/README.md) measures the extraction fix against the original product and fresh direct-model baselines.

The [SciER extraction release card](releases/0.1.0-desktop.5-cb4fdd8/README.md) compares OntoLab with direct prompting using Claude Haiku and GPT-6 Luna on 16 scientific papers.

See the [verified dataset shortlist](DATASETS.md) for source downloads, reference labels and OntoLab compatibility checks.

Proposed protocol for comparing an OntoLab release with the previous release, the same underlying model used directly, and established task-specific systems. The first release card should answer three questions independently. Can OntoLab design a useful schema from documents? Can it align two existing schemas? How many correct, source-supported facts can it recover?

## Directory layout and names

Use **OntoLab Benchmarks** as the public collection name. Organize by the task a reader wants to evaluate, then by the upstream benchmark name. For example, a release table can use *Ontology alignment* as the section heading, *OAEI Conference (ra1-M3)* as the benchmark, and *OntoLab <release> + <model>* as a system row. A competitor belongs in another row of the same table.

Each track groups its dataset integrations. The release template contains the files to fill when publishing a scored release.

```text
research/benchmarks/
  README.md                         # Collection overview and release protocol
  DATASETS.md                       # Dataset sources and compatibility checks
  tracks/
    ontology-generation/
      ollm-arxiv/                   # Documents to taxonomy
      cq4oe/                        # Requirements to OWL
    ontology-alignment/
      oaei-conference/
      oaei-mse/
    knowledge-graph-extraction/
      text2kgbench/
      re-docred/
      scier/
  releases/
    _template/                        # Copy to <ontolab-version>/ for each release
      README.md                     # Public comparison, limitations, and examples
      results.csv                   # One row per system, benchmark, split, and metric
      runs.json                     # Exact configurations and prediction artifact links
```

- **Ontology generation** — [OLLM arXiv](tracks/ontology-generation/ollm-arxiv/) · [CQ4OE · CQ2Onto](tracks/ontology-generation/cq4oe/)
- **Ontology alignment** — [OAEI Conference](tracks/ontology-alignment/oaei-conference/) · [OAEI Materials Science and Engineering](tracks/ontology-alignment/oaei-mse/)
- **Knowledge graph extraction** — [Text2KGBench](tracks/knowledge-graph-extraction/text2kgbench/) · [Re-DocRED](tracks/knowledge-graph-extraction/re-docred/) · [SciER](tracks/knowledge-graph-extraction/scier/)

Download sources and integration status are recorded in each dataset README. Shared runners, metrics and experiment configurations live in [research/eval/](../eval/). Publish scored comparisons using the [release template](releases/_template/).

Use a distinct public benchmark name when OntoLab releases an original task with versioned cases, a reference standard and a reproducible scorer. A descriptive name such as *OntoLab Manuals* would fit a future independently reviewed manuals benchmark. Third-party datasets retain their published names and attribution.

## Evidence already available

The repository has a runnable [evaluation harness](../eval/run.ts), [metric implementations](../eval/metrics.ts), and [ablation grids](../eval/grids). Its [12 seed documents](../eval/gold/README.md) span manuals, contracts, and clinical examples. The documents and reference labels are synthetic, AI-drafted, and awaiting human review. Use these fixtures to exercise the software. Establish product quality on independently reviewed cases.

The [frozen OAEI replay](../eval/benchmarks/README.md) is already suitable for a clearly labelled **public development-set comparison**. Across 21 Conference pairs, OntoLab + Gemini recovered 214 of 305 reference equivalences from 272 predictions (78.7% precision, 70.2% recall, 74.2 F1 points). GraphMatcher 2023 scored 78.4 F1 and LogMap 2025 scored 67.7 on this replay. OntoLab development used this public reference. Archived entrants received the threshold that maximized their replay F1. The organizers used a different main reference, rar2-M3, in 2025. Link the full table and these conditions whenever quoting the figures. [Replay data](../eval/benchmarks/oaei-conference.csv) · [Official OAEI 2025 evaluation](https://oaei.ontologymatching.org/2025/results/conference/index.html)

## What each system receives and how it earns credit

| Track | Inputs and expected output | Primary result | Diagnostics |
| --- | --- | --- | --- |
| Ontology development | An independent document collection, scope, and approved requirements questions → an OWL schema. Give every system the same requirements. Keep the reference schema and additional evaluation questions hidden. | Direct subclass-edge F1 after concept mapping. Also publish held-out question coverage, since several sound schemas can model the same material. | Class and property P/R/F1, domain/range correctness, unsatisfiable named classes, expert review of alternative designs. |
| Ontology alignment | Two ontologies → scored mappings between their classes and properties. Start with equivalence. Evaluate subsumption as a separate task with direction preserved. | Mapping micro-P/R/F1 across the declared ontology pairs at a threshold frozen on development data. | Class versus property F1, pair-level scores, candidate recall before verification, mapping-induced incoherence, runtime. |
| Knowledge extraction | Documents and the same supplied schema → typed entities, relationships, literal values, and source passages. Each system resolves its own mentions. | Assertion micro-P/R/F1 and evidence-supported assertion P/R/F1. Publish object relationships and literal attributes separately. | Entity detection and typing, wrong merges, units and dates, cross-sentence facts, unsupported assertions, cost per document. |
| End-to-end workflow | Documents and requirements → induced schema → populated graph → answers to hidden questions. | Exact answer-set accuracy on executable questions, with evidence-supported answer accuracy alongside it. | Paired gap against extraction with the supplied schema, review minutes and edits if there is a separate human-assisted run. |

**Ontology development.** Persist a one-to-one mapping between predicted and reference concepts using frozen aliases and blinded adjudication for ambiguous matches. Score direct edges after mapping, counting unmatched predictions. Report ancestor recovery separately. A predicted schema can express a requirement with a property where the reference uses a class. Give functional credit if a blinded evaluator can express the held-out question in the predicted vocabulary and a query returns the expected bindings on controlled positive and negative examples. For this schema-only test, supply evaluation facts through a reviewed mapping to isolate schema quality. Use the system's extracted facts in the end-to-end test. The existing harness measures term coverage and whether a query returned any rows. Add expected-answer checks, including empty answers and aggregates, before claiming question-answer correctness. OLLM offers an additional public taxonomy comparison on its native data and protocol. [OLLM paper](https://proceedings.neurips.cc/paper_files/paper/2024/hash/9e89f068a62f6858c661a8abecf5bb0a-Abstract.html)

**Extraction.** Freeze the unit of evaluation, such as a unique fact per document or per cross-document case. Canonicalize aliases, dates and unit-equivalent quantities with published rules. Keep subject, predicate, object, polarity, and any in-scope qualifiers attached. A wrong value contributes a false positive and leaves the correct value as a false negative. Precision is matched predictions divided by all predictions. Recall is recovered reference facts divided by all reference facts. F1 is their harmonic mean. For evidence-supported scoring, a match also needs a passage or set of passages that supports the entire assertion. A correct triple with an irrelevant citation earns ordinary triple credit only. Freeze acceptable evidence alternatives or adjudicate equivalent passages blind. The current text-overlap and quote checks are diagnostics.

## Data and comparisons

| Track | First comparison to build | External comparison |
| --- | --- | --- |
| Development | Same model given the documents, requirements, and an OWL output specification. Compare with full OntoLab and with repair disabled. | Reproduce an OLLM taxonomy baseline on the overlapping taxonomy task. Document differences in scope and training data. |
| Alignment | Exact normalized-label matching, then OntoLab lexical + structural matching, then full OntoLab with the verifier. | Run a pinned LogMap build on the same held-out pairs. Keep the archived OAEI replay as a separate historical result. |
| Extraction | Same model prompted directly for triples and evidence. Give both systems the identical schema, documents, context access and budget ceiling. Compare full OntoLab with evidence verification disabled. | Run Text2KGBench with its native scorer for a public sentence-level comparison. Use the reviewed document suite for cross-paragraph facts, numeric literals, entity resolution and passage support. [Text2KGBench datasets and scorer](https://github.com/cenguix/Text2KGBench) |

For a product comparison, identify the whole stack: OntoLab version, model snapshot, prompts, tools, parsers, retrieval and review settings. Optimize each baseline on the same development split and record its configuration. Run the previous and candidate releases on the same model snapshot to isolate the software change. Swap models within one OntoLab version to measure provider sensitivity. Keep human-assisted and fully automatic rows separate. Mark external rows as locally rerun, replayed from predictions, or quoted from a paper. Direct numerical comparisons require equivalent inputs, splits, metrics and aggregation.

## Build the reference set

1. **Start with manuals.** Use the four existing manual documents to train reviewers on the rubric. Then select independent manual families and create cases with component aliases, numeric values and units, conditional statements, and facts spanning paragraphs. A useful pilot is 10–15 new documents across several families. Use it to estimate disagreement, cost and variance before committing to a release-test size.
2. **Annotate before seeing predictions.** Two reviewers independently mark concepts, relations, in-scope facts, exact evidence spans and competency questions with expected answers. Record source version, stable document ID and offsets. Include unanswerable questions and plausible unsupported facts. Adjudicate disagreements and publish agreement and coverage by annotation type. Exhaustively label a bounded scope so recall has a meaningful denominator.
3. **Split by source family.** Keep revisions of a manual, near-duplicate passages and related ontology versions together. Reserve a visible development split and a locked release split from other families. For induction, the independent case is a document collection with its own schema. For alignment, reserve new ontology families or use an organizer-held reference. A random split of pairs that share ontologies can leak vocabulary.
4. **Version the gold.** Save case IDs, source checksums, splits, annotation policy, licenses and scorer version. If pooled, anonymized predictions expose a real omission, adjudicate it, publish a new gold version and rescore every system. Retire repeatedly inspected holdouts into the regression suite and replenish them with fresh cases.

## Run and publish each release

- **On changes to the pipeline**, run the mock harness and deterministic scorer fixtures. Include known perfect, wrong-direction, duplicate, empty-output and irrelevant-citation predictions. A mock pass establishes that the evaluation runs.
- **Before scoring a release candidate**, freeze the manifest, primary endpoints, thresholds, repetitions, predeclared useful improvement and tolerable regressions. Use identical input checksums for all systems. Record model snapshots, decoding settings, token/cost limits, timeout and retry rules, cache policy, hardware, commit and date. Label unavailable cost explicitly.
- **Capture each trial.** Save raw outputs, normalized predictions, case-level counts, errors, wall time and token usage. Start the pilot with three independent trials per stochastic configuration, report the mean single-run performance and variation, and increase trials if rankings are unstable. A timeout counts as a failed case with its reference items missed. Publish completion rate so empty or partial runs are visible.
- **Estimate paired differences.** Resample the same independent cases across systems and recompute the full metric from counts per draw. Use source families or collections where documents share a schema. Report 95% intervals for the change in F1 points and show domain-level scores. For the 21 overlapping Conference pairs show pair-level variation and describe shared ontologies. With very few independent families, publish descriptive results and collect more cases before making a general superiority claim.
- **Publish a release card.** Show candidate, previous release, model-only baseline and strongest comparable external baseline. Give precision, recall, F1, paired change, case count, failure count, cost and latency per task. Include an inspectable win and regression with source passages or mappings, plus machine-readable scores and a replay command. Keep private test labels with an independent evaluator and publish a licensed sample and its complete scoring trace. Anthropic's release methodology provides examples of reporting the evaluation setup and repeated runs. [Claude Sonnet 4.5 methodology](https://www.anthropic.com/news/claude-sonnet-4-5) · [Anthropic on designing evaluations](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)

## Implementation order

1. Run the existing smoke evaluation from the repository root with `npm run eval -- --provider mock --domains manuals --stages induction,extraction,evidence`. Use the [existing replay instructions](../eval/benchmarks/README.md) to reproduce the alignment table.
2. Deliver a manuals pilot with reviewed reference facts and evidence, a direct-model adapter, and per-case prediction export. Feed both OntoLab and the adapter through one scorer. Verify that a stored run can reproduce its counts offline.
3. Add held-out schema questions, answer-set and passage-support grading, a fresh alignment test and the pinned external matcher. Extend the pilot to a second domain before reporting cross-domain results.
4. Freeze benchmark v1 and run the previous release, candidate and baselines. Generate the public release card from the saved results. Reuse the same manifest at the next release and retain both score histories whenever the suite changes.
