# SciER document graph extraction

**Release question.** When both systems receive the same complete paper, ontology and language model, does OntoLab produce a more accurate typed graph than a direct structured prompt? Score the automatic draft presented for review, before any human edits. Use both complete published test splits. SciER covers research methods, datasets, and tasks in scientific papers. [Dataset and annotation formats](https://github.com/edzq/SciER/tree/db347813de379eb200e0813bbfee350d67e7c701) · [SciER paper](https://aclanthology.org/2024.emnlp-main.726/)

| Split | Papers | Sentences | Annotated relation mentions | Unique typed facts across papers |
| --- | ---: | ---: | ---: | ---: |
| Standard test | 10 | 854 | 1,626 | 1,355 |
| Out-of-distribution test | 6 | 580 | 582 | 464 |

## Frozen inputs and comparison systems

The [0.1.0-desktop.5 release card](../../../releases/0.1.0-desktop.5-cb4fdd8/README.md) records the Haiku and Luna runs, with downloadable predictions, per-paper results and scoring replay instructions.

The preparation script pins the authors’ dataset revision, records file checksums and separates input text from test annotations. One independent case is one complete paper as represented in the released sentence files. The model receives the sentences in source order and the schema of three entity types and nine relation types. Only the scorer reads test labels. The dictionary baseline also reads the training annotations.

| System | Procedure |
| --- | --- |
| OntoLab | Create an isolated project, upload the document, commit the supplied OWL schema, create and advance an automatic extraction run, then read the saved review-ready graph. Current product defaults cover evidence verification, entity resolution and schema selection. Record effective options and backend IDs. Score candidate and accepted object-property assertions, excluding rejected assertions. |
| Direct model | Use the same model, the same uploaded text chunks and schema, and one structured prompt per chunk. Request both typed endpoints, relation and a verbatim supporting quotation. |
| Training dictionary | Learn typed triples from training papers. Emit a known triple if both complete argument strings appear together in a test sentence. This is a supervised lexical baseline. |

Use paragraph chunks of 6,000 characters with 12% overlap in both model arms. OntoLab can spend additional calls on summaries, verification and repair. Report quality together with actual token use, time, completion and known cost. CLI model aliases and unavailable monetary cost must be disclosed. For release comparisons, freeze the provider snapshot where possible, use a separate trial directory for each repetition and the previous release, and retain the same input IDs and scorer.

## Scoring and interpretation

- **Primary endpoint:** micro-F1 over document-level typed facts. Both entity labels, both types, the relation and direction must match. Normalize case and whitespace. Deduplicate within each paper. Report TP, number predicted, number of reference facts, precision, recall and F1 per split. This graph-level projection uses the SciER annotations. The paper’s mention-level results use a different task.
- **Evidence diagnostic:** credit a correct typed fact if at least one predicted quote occurs within a unique sentence in that paper and that sentence is annotated for the same fact. Keep the same precision and recall denominators. This measures citation location. Human review would be needed to establish whether a short quote expresses the whole claim.
- **Coverage and uncertainty:** retain failed papers as empty predictions. Missing result files make scoring fail, preventing a partial run from being presented as complete. Report per-relation counts and paired 95% bootstrap intervals on the primary F1 difference, resampling whole papers 5,000 times within each split. With six or ten independent papers these intervals are descriptive. A single trial measures one run of each model.
- **Analysis before publishing:** inspect the largest per-paper losses and matched facts with missing evidence. Distinguish alias mismatches, wrong relation direction and unsupported assertions. For a superiority claim, add a specialist system evaluated through the same graph projection, and repeat model trials. The initial benchmark covers extraction from scientific text with a supplied schema.

## Reproduce from the repository root

Prepare the datasets, validate the scorer against perfect predictions and known mistakes, and run the offline baseline:

```sh
python3 research/eval/benchmarks/scier.py prepare
python3 research/eval/benchmarks/scier.py check
python3 research/eval/benchmarks/scier.py dictionary
python3 research/eval/benchmarks/scier.py score --arms dictionary
```

The measured dictionary baseline recovered 128 of 1,355 reference facts from 343 predictions on the standard split (37.3% precision, 9.4% recall, 15.1% F1). On the out-of-distribution split it recovered 1 of 464 from 7 predictions (14.3% precision, 0.2% recall, 0.4% F1).

Run the two live arms on the signed-in provider and score the saved outputs. Omitting `--yes` prints the plan without inference. The default uses one worker per arm. To divide the same 16 papers across three workers, start the arm with each of `--shard 1/3`, `--shard 2/3` and `--shard 3/3` once. The manifest pins the worker count. Restart an interrupted arm with the same arguments to use completed document files. Recorded failures remain in that trial.

```sh
node --import tsx research/eval/benchmarks/scier-run.ts --trial trial-1 --arm ontolab --provider claude-cli --model haiku --yes
node --import tsx research/eval/benchmarks/scier-run.ts --trial trial-1 --arm direct  --provider claude-cli --model haiku --yes
python3 research/eval/benchmarks/scier.py score --arms trial-1/ontolab trial-1/direct dictionary
```

Predictions, quotes, configurations and split scores are under `research/eval/results/scier/`. Keep the result bundle with the release card. The initial offline workflow check processed all 16 papers, 53 chunks and 117 OntoLab workflow steps using the mock provider. Use the live arms for model quality.

For extractors that retain endpoint mentions on the evidence, pass `--save-mentions` to save a second view in the trial's `mentions/` directory. Both views come from one review-ready graph. The headline workflow comparison always uses `ontolab/` with canonical labels. The mention view scores the original names stored for each assertion occurrence. It uses canonical labels for edges without mention evidence. Pass `--include-mentions` to the release packer to archive and replay both views.

## Score a specialist extractor

The SciER authors evaluated supervised systems including PURE. For a comparable result, supply a system’s actual predictions on these same papers. The importer accepts PURE-style document JSONL with `sentences`, `predicted_ner`, and `predicted_relations`, using inclusive document-token offsets. It maps those predictions to the same typed facts and annotated-sentence diagnostic as OntoLab. It validates the complete ordered source text and resolves two OOD document-ID differences between the authors’ PLM and LLM files. [PURE implementation](https://github.com/princeton-nlp/PURE)

```sh
python3 research/eval/benchmarks/scier.py import-pure --predictions /path/to/prediction-directory
python3 research/eval/benchmarks/scier.py score --arms trial-1/ontolab trial-1/direct pure dictionary
```

The prediction directory contains `test.jsonl` and `test_ood.jsonl`. Round-tripping the authors’ annotated spans as perfect predictions recovered all 1,819 reference facts. This verifies the converter and scorer. A specialist performance row requires model-produced predictions and the checkpoint and training split used to generate them.
