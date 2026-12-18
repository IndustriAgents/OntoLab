---
title: Extract ABox
---

A corpus is a separate collection of documents and a knowledge graph that uses a saved version of your ontology. Its files are separate from the sources used to build the ontology and from other corpora.

For a ready-made result, try the [reviewed Pizza preview](../start/quickstart.md#explore-a-reviewed-graph-without-a-model). Its saved graph and pending menu update work offline. Finish reviewing the draft before starting another extraction. Selecting a different extraction model may require preparing and processing unchanged sources again.

## Create a knowledge graph

Save an ontology and open **Knowledge graphs** in the project sidebar. Choose **New knowledge graph**, enter a name, select a saved ontology version and an enabled extraction model, then choose **Create knowledge graph**. A new graph workspace starts with no documents or facts.

Use **Knowledge graphs** or the **Selected graph** picker in the sidebar to switch workspaces. The graph navigation includes **Documents**, **Extract & review**, **Explore**, **Validation**, **Versions** and **Graph settings**. The selected ontology is pinned until you explicitly upgrade it.

When starting from a saved ontology, choose an existing graph configured for that version or name a new graph. The destination shows its own documents and review history. Check the ontology version and model before starting. An existing graph can have a pending ontology upgrade.

### Recover from a model change

If a model disappears, open **Graph settings → Refresh models**. Check your CLI sign-in if needed. Retry the original run with the same model to retain completed steps. An interrupted provider call may have incurred a charge.

To switch models, select a replacement, save the settings and open **Review the updated extraction plan**. If the document chunks were prepared for another model, use **Retry document preparation**. Check the affected documents and start a new extraction. OntoLab keeps the old run in history.

## Add and prepare sources

The project sidebar’s **Documents** page lists project files and the current sources of each managed graph. Use **Workspace** to distinguish files with the same name. Choose **Inspect** to open that specific source. **Graph documents** opens the selected graph’s upload and source history tools.

To reuse a project file, open **Documents → Add to graph** beside the file. Choose a destination and select **Add document**. You can also start from **Graph documents → Use project document** to preselect that graph.

Each graph stores and prepares an independent copy. This uses additional storage. Editing or deleting the project file leaves the graph’s evidence intact. Reusing an identical file shows its existing version. Use **Graph documents** to restore a removed source or replace a file explicitly. Files with matching names and different contents are separate sources. Reuse requires the original bytes and is available only from a project to its own managed graphs.

You can also upload corpus files directly. Parsing and token-aware chunk preparation start automatically. Inspect the original file, extracted text and chunks before extraction. The corpus settings contain the embedding model, generation model and separate token budgets.

Click a document’s filename to inspect it. Each row shows its status, version and chunk count; expand **Details** for preparation settings and source history. The **•••** document actions menu contains **Replace document** and **Remove document**.

Identical file contents are deduplicated even when the filenames differ. Use **Replace document** in the source’s actions menu to upload its next version. Previous file versions, chunks and evidence remain available for history. The saved graph stays available until you review and save the update.

## Use a decision model for extraction

The pilot is available in **Graph settings → Extraction pipeline** when a System One decision model responds and a connected local CLI
is available. A supported local Ollama installation can serve `nimble`. OntoLab defaults to `http://127.0.0.1:11434` and `nimble`.
For a different server or model, set `DECISION_BASE_URL` and `DECISION_MODEL` on the OntoLab server. Set `DECISION_API_KEY` there
if the server requires authentication.

1. Choose **Decision model first (pilot)** and pick the CLI and model to draft the ontology questions and handle difficult passages.
2. Select **Generate question bank**. Inspect the reusable Noul and Choice questions, then save the graph settings to approve the bank.
3. Open **Extract & review** and start the graph update. The decision model assesses source candidates first. OntoLab groups up to four
   unresolved passages from one document into a single CLI request. The request names the uncertain facts and supplies the source context
   needed to find missing facts. OntoLab keeps supported facts and retries omitted or ambiguous CLI scopes individually within the
   run’s fallback limit. Scopes that remain unresolved appear in the run trace. Review the draft before saving it.

The decision model assigns repeated chunk text to the earlier passage and still examines statements that cross chunk boundaries.
A named ontology match gets a short yes-or-no check. When a passage has no matching entity, value, or property cue, a vague
coverage result stays in the decision trace. A strong coverage result can still send that passage to the CLI.
An unresolved entity type also sends dependent property checks to the CLI when the passage contains plausible candidates.
Adjacent passages that both need a coverage review go to the CLI as one continuous excerpt so it can resolve references across them.
OntoLab splits large decision batches and keeps completed answers when the endpoint reaches a context limit. Questions it cannot assess
go to the CLI for review. Literal selection checks the source context for numbers and excludes numbered table rows and list markers.
After the first CLI pass, OntoLab compares the draft with ontology cues in the source. It asks the decision model about missing
attributes and relationships. A remaining gap is sent to the CLI as a specific fact request with its evidence excerpt. The coverage
check uses at most one CLI call per document and skips that call when there are no qualifying gaps.
Run traces record reported decision and CLI token usage, including CLI cache reads when available. The reusable bank records its
generation usage separately.

The pilot supports parsed text and ontologies with up to 40 classes and properties combined. Switching to another ontology requires
a matching question bank. If the decision service is unavailable when planning a new update, the plan uses standard extraction for the
sources that need processing. An in-progress decision run records its selected model and can be retried if the service goes down.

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
