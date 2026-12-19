# Re-DocRED property selection and graph extraction

Can OntoLab use a small part of an ontology and still extract the facts in a document? This benchmark measures both stages using 96 Wikidata properties, six entity types and the 500-document revised test split. Each model sees the same document text. Gold entity clusters and relations are available only to the scorer. [Dataset](https://github.com/tonytan48/Re-DocRED) · [Paper](https://aclanthology.org/2022.emnlp-main.580/) · [Property definitions and types](https://github.com/LiUSemWeb/document-contextualization/blob/170b27fc8b7500bb210a407fa8a667fa897da911/data/re-docred/rel_info_full.json)

The [candidate review experiment](candidate-review/README.md) evaluates a separate task with supplied entity clusters and 20 properties on 100 development articles.

## Measures

1. **Property selection**. For each document, count each distinct reference property once. Precision measures the share of selected properties present in the reference. Recall measures the share of reference properties selected. Also count the share of individual reference facts whose property survived. That last measure is the highest fact recall the selected schema permits.
2. **Fact extraction**. A match requires the correct source entity, property ID and target entity in the same document. Resolve generated names against unique reference aliases and token spans after case folding and whitespace normalization. Deduplicate after resolution and count unresolved or ambiguous endpoints in the prediction denominator. Pool counts across documents before calculating precision, recall and F1. Citation correctness and valid facts missing from the annotations would require additional grading.
3. **Paired comparison**. Send the same 12 documents to Haiku and Luna using each of three schemas. Compare changes within each model. Resample documents in pairs for the F1 difference and count distinct correct facts shared or found exclusively by each setting. A failed document contributes zero returned facts and keeps all its gold facts in the recall denominator.

## Comparison settings

- **Name matching, 24 properties**. Rank property names by inverse-document-frequency-weighted overlap with document words, normalized by the square root of the number of unique name words. An exact label phrase earns a bonus. A hash of title and property ID breaks ties.
- **Embeddings plus names, 24 properties**. Use OntoLab’s local MiniLM scores on the property ID, label and description. Each property receives its highest cosine similarity across 1,500-character document windows, plus the product's exact-name bonus. Restrict extraction to the top 24 properties before schema expansion. A diagnostic ranks by cosine alone.
- **Full schema, 96 properties**. The extractor may choose any benchmark property. All three live conditions use the same six entity types, property metadata, schema order, extraction prompt and validation settings. The retrieval audit also records the schema OntoLab actually returns after it adds related terms.

## Reproduce

From the repository root, prepare the checksummed sources and replay the recorded results without model access.

```bash
bundle=research/benchmarks/releases/0.1.0-desktop.5-redocred-retrieval
python3 research/eval/benchmarks/redocred.py prepare
python3 research/eval/benchmarks/redocred.py score --bundle "$bundle" | diff - "$bundle/scores.json"
```

For a fresh run, install the repository dependencies and configure local embeddings and both native model providers. Use a new results directory for each generation. The runner resumes recorded documents in that directory.

```bash
run=research/eval/results/redocred-fresh
python3 research/eval/benchmarks/redocred.py prepare --root "$run"
node --import tsx research/eval/benchmarks/redocred-run.ts --root "$run" --select
for model in haiku luna; do
  for mode in embedding name full; do
    node --import tsx research/eval/benchmarks/redocred-run.ts --root "$run" --model "$model" --mode "$mode" --yes
  done
done
python3 research/eval/benchmarks/redocred.py pack --root "$run" --bundle "$run/replay"
```

The sample is the first 12 titles after sorting by the SHA-256 digest of `ontolab-properties-v1|` plus the title. Inference uses the OntoLab extraction component with one passage per document, evidence required and new ontology terms disabled. The recorded outputs are draft relations with their source mentions. [Pilot results and artifacts](../../../releases/0.1.0-desktop.5-redocred-retrieval/README.md)


## Scoring source mentions

Use `python3 research/eval/benchmarks/redocred.py score --bundle "$bundle" --matching source` for source-anchored entity matching. New bundles use this policy for their main scores and save strict scores alongside them. The original bundle defaults to its strict policy for replay. Use `--matching strict` to request that metric explicitly. Source matching supplements annotated names with actual token spans. It preserves punctuation and word boundaries, allows spacing around punctuation, and allows a leading “the” when present in or immediately before an annotated span. If the combined matches identify more than one cluster, the endpoint stays unresolved. Neither mode uses a list of document-specific aliases.

The [relation-coverage rerun](../../../releases/0.1.0-desktop.5-relation-coverage-v15/README.md) compares first-pass and reviewed extraction on the same generations and reports ontology-derived links separately.
