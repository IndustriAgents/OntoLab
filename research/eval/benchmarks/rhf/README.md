# Three-step LLM benchmark

Compare the updated general-purpose staged extractor with the fixed Direct LLM, local AutoRE and original three-step LLM receipts. The two samples are the same eight original and twelve follow-up Re-DocRED biographies used in earlier development. Neither is an unseen holdout. The test only measures fact extraction on these short articles and this 16-property schema.

## Run

From an OntoLab checkout with the paired controls under `research/eval/results/engines`, choose a fresh directory for new model calls. The runner uses the provider and model from the original schema. It skips existing receipts in the output directory so an interrupted run can be resumed. Do not mix receipts from different engine versions.

```bash
base=research/eval/results/engines
out=$(mktemp -d)
LLM_TIMEOUT_MS=900000 node --import tsx research/eval/benchmarks/rhf/run.mjs "$base" "$out"
python3 -B research/eval/benchmarks/rhf/score.py "$base" "$out" research/eval/results/rhf
```

## Replay without inference

After unzipping the benchmark bundle, run the following commands from its root. Only the Python standard library is needed. The scorer verifies source, schema and reference digests, checks each receipt against its source and token totals, and checks all control scores against the previous benchmark.

```bash
python3 -B research/eval/benchmarks/rhf/score.py research/eval/results/engines research/eval/results/rhf-v2 research/eval/results/rhf
python3 -B research/eval/benchmarks/rhf/score.py research/eval/results/engines research/eval/results/rhf-revised research/eval/results/rhf
```

The rhf-v2 directory contains fresh predictions before person label cleanup. The rhf-revised directory contains the same model responses assembled with the final label rules. This additional adjustment was made after inspecting development outputs. Both sets of results are provided to separate prompt changes from deterministic cleanup. In a checkout with the project dependencies installed, regenerate the revised graphs offline with the following command. The replay verifies every request hash and usage receipt.

```bash
node --import tsx research/eval/benchmarks/rhf/replay.mjs research/eval/results/engines research/eval/results/rhf-v2 research/eval/results/rhf-revised
```

## Selection audit

The last argument is the baseline three-step output directory. With this argument, the scorer verifies those previous scores and reads the new stage checkpoints. It reconciles token counts for each stage and produces `selection.csv`. The two eligibility columns count references whose property appeared in the first or second pass. They do not require the right subject. The recovered hits column counts exact reference matches whose property was absent from the first pass. The per-document notes report alternate-name use and rejected candidates. Stage checkpoints contain model responses, which may contain source text.

The first stage proposes properties. The second sees the full catalogue and can add omitted properties even if the first stage returned no candidates. It proposes an optional alternate source mention. The last stage uses only located subjects and compatible properties and cites numbered source sentences. Names must appear in the passage itself. The retrieval and decision services are not used.

## Interpretation

* Each article is one passage. The staged extractor receives the same original ontology as Direct LLM. Property and class keys are generated from the ontology. There are no benchmark property IDs, per-property allowlists or reference entities supplied to the model. The prompt includes role distinctions motivated by prior biography experiments. The earlier AutoRE run supplied P1344 as a label to map participantOf to its fixed catalogue.
* The original scorer resolves unique aliases within an article, counts unresolved predictions against precision and deduplicates triples. A match requires both endpoints and the directed property. Metrics pool counts across documents. Precision measures reference matches per prediction, recall measures coverage of reference facts, and F1 is their harmonic mean. The scorer does not assess quote entailment or class assignments.
* Each workflow is charged for all retained input and output tokens including cached input once. Local Mistral and hosted LLM tokenizers differ. Counts do not directly measure monetary cost. See the baseline usage audit for interrupted work excluded from the original controls.
* The files scores.csv, documents.csv, stages.csv and properties.csv give aggregate counts, document performance, call usage and per-property scores. The file paired.csv gives three-step F1 minus each baseline in percentage points with descriptive 95% paired bootstrap intervals from 10,000 article resamples with seed 72. These intervals exclude model generation variation.
