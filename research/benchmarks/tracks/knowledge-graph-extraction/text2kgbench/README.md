# Text2KGBench

Extract subject–predicate–object triples from each test sentence using the supplied ontology. Preserve the sentence ID and map generated predicate IRIs to the benchmark labels. Report the dataset split and triple precision, recall and F1.

## Three-sentence music pilot

1. Select the first three IDs in the authors’ manually verified Wikidata–TekGen music list at the pinned dataset revision.
2. Give each system one sentence and the music ontology. The OntoLab arm calls the product’s extraction function and converts its graph to triples. The direct arm asks the same model for triples in one structured prompt. The model sees only the inputs.
3. Score each unique subject, predicate and object against the reference for that sentence. Ignore case, spaces and underscores. Preserve relation direction and all other characters, including punctuation. Pool the counts over the three sentences.
4. Calculate precision (matches divided by predictions), recall (matches divided by reference facts), and F1 (their harmonic mean). Inspect unmatched triples to separate naming differences, missing facts, and differences between the sentence and its reference.

From the repository root, run the following command using a signed-in Claude CLI. Omitting `--yes` displays the plan. Each live run writes its settings, per-case predictions, reference triples, and scores to a new directory under `research/eval/results/`.

```sh
node --import tsx research/eval/benchmarks/text2kgbench-music.ts --provider claude-cli --model haiku --yes
```

The first pilot used the CLI’s `haiku` model alias for one trial per method. Each method returned eight triples, of which one matched the eight reference facts. Both scored 12.5% precision, recall and F1. For example, OntoLab returned the full name of Dr. Luke where the reference used his stage name. The strict comparison counted that composer triple as a miss.

These are pooled, all-prediction pilot scores for the single-sentence extraction function. The upstream evaluator averages sentence scores and filters predictions by the reference relation types for each sentence. Use the upstream scorer on its specified split for comparisons with published results. [Runner](../../../../eval/benchmarks/text2kgbench-music.ts) · [Pinned dataset and evaluator](https://github.com/cenguix/Text2KGBench/tree/50a3d255371b8817cdff70fd88459ac82b339cfe)
