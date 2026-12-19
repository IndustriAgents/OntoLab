---
title: Extract ABox
---

A corpus is a separate collection of documents and a knowledge graph that uses a saved version of your ontology. Its files are separate from the sources used to build the ontology and from other corpora.

For a ready-made result, try the [reviewed Pizza preview](../start/quickstart.md#explore-a-reviewed-graph-without-a-model). Its saved graph and pending menu update work offline. Finish reviewing the draft before starting another extraction. Selecting a different extraction model may require preparing and processing unchanged sources again.

## Create a knowledge graph

Save an ontology and open **Knowledge graphs** in the project sidebar. Choose **New knowledge graph**, enter a name, select a saved ontology version and an extraction engine, then choose **Create knowledge graph**. A new graph workspace starts with no documents or facts.

Use **Knowledge graphs** or the **Selected graph** picker in the sidebar to switch workspaces. The graph navigation includes **Documents**, **Extract & review**, **Explore**, **Validation**, **Versions** and **Graph settings**. The selected ontology is pinned until you explicitly upgrade it.

When starting from a saved ontology, choose an existing graph configured for that version or name a new graph. The destination shows its own documents and review history. Check the ontology version and model before starting. An existing graph can have a pending ontology upgrade.

### Recover from a model change

If a model disappears, open **Graph settings → Refresh models**. Check your CLI sign-in if needed. Retry the original run with the same model to retain completed steps. An interrupted provider call may have incurred a charge.

To switch models, select a replacement, save the settings and open **Review the updated extraction plan**. If the document chunks were prepared for another model, use **Retry document preparation**. Check the affected documents and start a new extraction. OntoLab keeps the old run in history.

## Add and prepare sources

The project sidebar’s **Documents** page lists project files and the current sources of each managed graph. Use **Workspace** to distinguish files with the same name. Choose **Inspect** to open that specific source. **Graph documents** opens the selected graph’s upload and source history tools.

To reuse a project file, open **Documents → Add to graph** beside the file. Choose a destination and select **Add document**. You can also start from **Graph documents → Use project document** to preselect that graph.

Each graph stores and prepares an independent copy. This uses additional storage. Editing or deleting the project file leaves the graph’s evidence intact. Reusing an identical file shows its existing version. Use **Graph documents** to restore a removed source or replace a file explicitly. Files with matching names and different contents are separate sources. Reuse requires the original bytes and is available only from a project to its own managed graphs.

You can also upload corpus files directly. Parsing and token-aware chunk preparation start automatically. Inspect the original file, extracted text and chunks before extraction. Graph settings control chunk boundaries and, for Direct LLM and Three-step LLM, the generation model and token budget.

Click a document’s filename to inspect it. Each row shows its status, version and chunk count; expand **Details** for preparation settings and source history. The **•••** document actions menu contains **Replace document** and **Remove document**.

Identical file contents are deduplicated even when the filenames differ. Use **Replace document** in the source’s actions menu to upload its next version. Previous file versions, chunks and evidence remain available for history. The saved graph stays available until you review and save the update.

## Choose an extraction engine

Choose **Direct LLM**, **Three-step LLM** or **AutoRE** when creating a graph. To change it later, open **Graph settings → Extraction engine**, save the settings and check **Extract & review**. A change of engine marks previously processed documents for reconsideration. The plan shows the affected sources before any model calls.

**Direct LLM** is the default for any existing ontology with at least one class. Each uncached text passage goes to the selected model once with the complete ontology and a structured output schema. OntoLab checks returned identifiers and links, locates quotations and creates a draft. Large ontologies must fit in the model context together with the passage and response. Choose a larger context or a smaller ontology module if needed.

**Three-step LLM** uses your selected structured-output model and the imported ontology. For each text passage it selects properties, identifies subjects for those properties and extracts supported objects and literal values. The model sees each passage up to three times. The first pass suggests candidate properties. The subject pass checks the full catalogue again, even if the first pass found nothing. When a proposed name does not appear in the text, OntoLab checks an alternate mention supplied by the model. The last pass runs only for located subjects with compatible properties. Review the selected names and sentence evidence. Class-only ontologies use the single Direct LLM call. Use Direct LLM for standalone individuals in a mixed ontology, vision or interactive clarification.

This workflow supports custom properties without AutoRE adapters. The class list and initial property catalogue still need to fit the model context. A located quotation confirms the words appear in the passage. Check whether it supports the relationship and its direction. API clients can select this engine with `engine: "rhf"`.

**AutoRE** runs locally on parsed text. Its three adapters identify relations, subjects and facts. It only extracts facts for supported Re-DocRED relations. Each property must have a unique match through its Wikidata property ID, local name or label and a single explicit domain and range. For example, `P19` maps to place of birth. Choose Direct LLM for a custom vocabulary, standalone individuals, vision or interactive clarification.

AutoRE's call estimate assumes one subject for each property in each passage. Actual token counts include all completed stages. The engine can miss facts whose endpoints do not appear in the text. Its source spans locate the two mentions and can include unrelated text. Verify the relationship, direction and assigned types yourself.

All three engines queue new facts for review. Decision models, embeddings and lexical scoring are separate services. Extraction never invokes them. A cached result uses no new generation tokens. An incompatible schema or an unavailable AutoRE installation produces an error without switching to another engine.

### Set up AutoRE on the server

Use the Mistral 7B Instruct v0.2 base and the three English Re-DocRED adapters. The repository's `research/benchmarks/releases/luna-pair-retrieval/autore.md` lists the pinned weights, conversion script and upstream catalogue. Place the converted files and checkout under the same runtime directory. Run the following in a terminal on the server, adjusting the path as needed.

```bash
rt="$PWD/research/eval/results/autore-runtime"
llama-server -m "$rt/base.gguf" --lora "$rt/relation.gguf" \
  --lora "$rt/subject.gguf" --lora "$rt/fact.gguf" \
  --lora-init-without-apply -c 4096 -np 1 --host 127.0.0.1 --port 18739
```

Set these variables in the OntoLab server environment and restart OntoLab. The catalogue directory must contain `data/relations_desc/relation_pid_name.json` and `data/relations_desc/relation_description_redocred.json`.

```bash
export ONTOLAB_AUTORE_URL=http://127.0.0.1:18739
export ONTOLAB_AUTORE_DIR="$PWD/research/eval/results/autore-runtime/upstream/AutoRE"
```

Use shorter passages if the model reports truncation. OntoLab uses the released adapters with its own ontology mapping, source filtering and review logic. Scores from the separate benchmark runner do not measure this integration.

### Earlier graph versions

Standard, Selective, Record, Decision-first and Property-first extraction are archived. Existing drafts, saved graphs and evidence remain available. Cancel an unfinished historical run and start a new extraction. Use **Rebuild** to process every source with the new engine.

## Review an extraction plan

After preparation, the Documents page summarizes new files, replacements, removals and unchanged documents to reuse, with the estimated cost when available. Choose **Create knowledge graph** for the first extraction, or **Update knowledge graph** for later changes. Normal updates process only new or changed sources and preserve existing entity identities and human decisions for identical facts. Explicit reprocessing and full rebuilds remain under **Advanced processing**.

Starting extraction creates a draft. The published graph remains available while it runs. You can pause, resume or retry an interrupted run and reopen its saved stages through extraction history.

If you stay on the progress screen, **Explore** opens the resulting draft. To return later, choose **Knowledge graphs → Explore draft** or **Activity → Open graph result**. Use **Review changes** to check the source passages. Queries and RDF exports for managed graphs use accepted facts only, even when the draft shows proposals. Older extractions made directly in a project appear under **Project graph results**.

## Review and save the graph

Review opens on changed facts grouped by entity; unchanged facts stay out of the default list. Inspect new facts, added or reduced source support, changed review decisions, updated values, schema conflicts and unresolved relationships. Replaced values show the previous and proposed values with their source evidence. **Use proposed value** accepts the new assertion and confirms loss of the old source contribution together. **Keep previous as manual knowledge** retains the old assertion and any missing relationship target explicitly without claiming support from the replacement document.

Open a fact's source passage to inspect the immutable text snapshot used by that extraction. A located quote confirms the text was found; it does not establish that the claim is correct. **Accept supported changes** groups new assertions with located evidence, an entailment score of at least 0.8 and no reported validation findings or conflicts; other claims still need individual decisions. These scores are model estimates, not calibrated probabilities.

Accept or reject facts, correct entities, review possible duplicates, and resolve missing relationship targets. User identity decisions and manual corrections survive later updates. Only accepted facts enter corpus graph answers, queries and RDF exports.

Validate the draft and **Save knowledge graph** or **Save graph update**. Each save creates a graph version scoped to this corpus; earlier versions stay available in **Versions**. Use its knowledge graph, table, graph answers and download tools to explore the result. Add documents later and repeat the same update workflow.

## Update or remove a source

Removing a source prepares a graph update. Facts with independent support survive; facts losing their only source need a decision to remove them or retain them as manual knowledge. Historical files remain available for inspecting old graph versions.

**Versions** supports comparison, downloading and restoration as a new graph version. Drafts based on earlier versions remain accessible there; prepare an update against the current version before saving them. Changing the pinned ontology is an explicit draft update. A corpus backup includes its ontology package and source history without including sibling corpora.

Provider availability depends on server configuration. Extraction makes provider requests after you start it; document parsing and chunk preparation do not generate ontology or graph claims.

## Larger corpora

Corpora allow up to 1,000 source documents by default (`MAX_SOURCES_PER_CORPUS`). Replacements and preparation variants retain their source slot. The document list supports search and pages of 25. The default per-user storage quota is 10 GiB; configure `STORAGE_QUOTA_BYTES` for the expected originals, extracted text and saved history. The per-file upload limit still applies.

Uploads are sent sequentially, parsing uses a persistent queue, and extraction saves checkpoints after bounded steps. Each model request contains bounded document context rather than the entire corpus. Enable `WORKER=1` to continue extraction without an open browser tab; interrupted runs resume from their saved checkpoints. This does not guarantee a particular throughput for a given model or document size.

The default request context budget is **100,000 tokens for every model**. It includes the input and reserved output; it is separate from the document chunk size. Edit **Context limit** when a different allowance is needed, or use **Reset to default** to restore 100,000. Changing the model keeps your edited limit. Saved configurations remain available for reproducible experiments.

The application respects the saved limit and does not increase it automatically. Requests exceeding it report a limit error; reduce request context or configure a larger budget within the model’s supported capacity. A named Codex model’s reported effective capacity is shown separately as a reference and checked before inference. A 100,000-token planning budget does not increase a model’s actual context window.
