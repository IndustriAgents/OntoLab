# Which reference facts did direct Luna find that OntoLab missed?

In the preceding quote-repair run, **43 reference facts were shared, 18 were direct-only, and 13 were OntoLab-only**. The five-match difference in the headline score conceals 31 disagreements. The 18 direct-only facts occurred in eight documents. Both workflows had all 96 properties. The scoring rule requires the same directed property and matching source aliases for both endpoints. [Original outputs](../luna-quote-repair/outputs.json.gz) · [Per-fact ledger](misses.json)

| Signal in the actual original OntoLab graph | Direct-only facts | Example |
| --- | ---: | --- |
| Missing directed pair for the requested property and no competing edge between the same endpoints | 11 | OntoLab created nodes for John Anderson Moore, the United States Navy and World War II, but did not link his military branch or conflict. |
| Same directed endpoints, different property | 6 | Two albums had a publisher edge to their record labels. The four named hosts of *Magic Eye* were emitted as participants. Re-DocRED uses cast member for these hosts. |
| Correct edge via named graph endpoints, missed by the source-mention scorer | 1 | The Purple Heart edge belonged to Moore’s node, but its source subject was “He.” The source-mention scorer could not resolve it to Moore. |

None of the 18 scored as correct in the archived graphs just before the date fix or just after it. The exact generations did not archive raw proposals or their pre/post-evidence snapshots. The original graph signals describe the observed outputs. The separate instrumented control below records the actual first stage where a match disappears on that generation.

Several misses are clear extraction opportunities. The release date of *America’s Sweetheart* and its record label appear in the opening sentence. Other reference hits have weaker source support. A song being released in the United States does not establish its country of origin, and the quoted command of USS Grayback does not itself identify its operator. The original score counts both. Forcing all 18 edges into the graph would be a poor evidence policy.

## Change and comparison

The candidate changes the instructions in the initial extraction call. It asks for every independently supported relation in each clause, directs the model to compare applicable property definitions for the same pair, and asks for a named antecedent when the source resolves a pronoun. The same evidence and identity checks run afterward. The extractor sees no reference annotations or direct-model outputs. [Protocol](protocol.md)

## Fresh results on the same 18 documents

| Workflow | Reference matches / predictions | Precision | Recall | Input + output tokens |
| --- | ---: | ---: | ---: | ---: |
| Previous OntoLab, archived | 56 / 160 | 35.0% | 10.1% | 291,841 |
| Fresh direct Luna | 63 / 225 | 28.0% | 11.4% | 266,566 |
| Fresh OntoLab, previous prompt | 51 / 137 | 37.2% | 9.2% | 286,090 |
| Fresh OntoLab, revised prompt | 57 / 134 | 42.5% | 10.3% | 318,325 |

On the 553 reference relations the revised prompt added six matches and raised precision by 5.31 percentage points versus the fresh OntoLab control. Against the previous archived run it gained one match. Direct Luna found six more matches than the candidate and made 91 more predictions. The candidate exceeded the archived and fresh control recall and retained the precision advantage over direct. The paired 95% document-bootstrap intervals for candidate minus control were −0.87 to +3.50 points for recall and −5.52 to +16.02 for precision. Against fresh direct they were −3.93 to +2.37 and +3.52 to +26.33 points respectively. These intervals describe variation across the 18 inspected documents. Each arm generated once per document. [Scores and per-call costs](scores.json) · [Predictions and evidence](outputs.json.gz)

**Where the 18 misses went.** The instrumented previous prompt produced three of them as correct raw triples. All three survived assembly, schema conformance, quote repair and export. The remaining 15 were absent as scored from the raw rows onward. The candidate also recovered three: Moore’s Purple Heart and World War II service, and the 1952 publication year for *The Sound Barrier*. The control recovered the first two and the release date of *America’s Sweetheart*. Fresh direct repeated 13 of its own 18 previous hits. Thus the overall gain did not translate into recovering more of this particular set. Across all 18 documents neither OntoLab generation lost a raw reference match in downstream processing. [Stage counts](diagnosis.json) · [Raw rows and stage snapshots](stages.json.gz)

**Token cost.** The candidate used 32,235 more tokens than the fresh control (+11.3%) and 51,759 more than fresh direct (+19.4%). The new instructions added about 154 visible input tokens per document. The candidate made one fallback quote-repair call (10,097 tokens). On *Bone Machine*, provider-reported first-call input was 29,947 tokens, versus 14,606 for the control despite similar visible inputs. The reason for that difference is unknown. All three arms made 18 initial calls. Cached input is included in totals.

The revised instructions are enabled for Luna via Codex CLI when OntoLab uses its compact relation schema. The benchmark runner explicitly selects the previous or revised prompt so the comparison remains reproducible.

## Reproduction

From the repository root with the pinned Re-DocRED corpus prepared:

```bash
PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_recall_audit.py
```

The scorer checks the corpus hashes, scores the archived triples against document-specific reference aliases and verifies the sum of per-call provider tokens against each document total. For live runs use three separate output roots and the [earlier run commands](../luna-token-audit/README.md). Use the direct arm there. Both OntoLab arms use the compact command with `--trace`. Add `--coverage-prompt` for the candidate. Name the roots `direct`, `control` and `compact` (candidate). The collector additionally reads the previous quote-repair run's two archived local stage snapshots per document. Replaying a packaged release only needs the release files and the pinned corpus.
