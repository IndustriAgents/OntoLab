# How many source-supported facts can a reviewer verify in three minutes?

OntoLab + Luna returned **20 source-supported claims in 136.5 seconds of automated review**. Direct Luna returned **18 in 132.6 seconds**. Both completed their top 20 within the prespecified 180-second budget. Direct Luna generated its claims in less time and with fewer tokens. This pilot supports a claim about review precision on these documents. It leaves human throughput and generalization to new domains open.

| Workflow | Verified at 60 s | At 120 s | At 180 s | All 20 review time | Documents with a verified fact |
| --- | ---: | ---: | ---: | ---: | ---: |
| Direct Luna, ranked by its confidence | 7 | 16 | 18 | 132.6 s | 9 |
| OntoLab extraction + local evidence verifier | 7 | 17 | 20 | 136.5 s | 8 |
| Same direct Luna outputs + local verifier | 7 | 13 | 15 | 133.2 s | 8 |

Nine verified facts appeared in both primary queues. Eleven appeared only in OntoLab’s top 20 and nine only in direct Luna’s. Four of the eleven were album-to-track links from one sentence in *The Eminem Show*. Direct Luna omitted all four from its entire output. OntoLab also surfaced that the Garibaldi Volcanic Belt is part of the Cascade Volcanic Arc, an edge absent from the direct pool. Conversely, direct Luna identified *Ire Works*’s record label, Relapse Records, an edge absent from OntoLab’s output. Other apparent differences involved phrasing, such as “the estuary” and “Exe estuary.” Top-20 exclusivity includes differences in rank.

The plain direct queue included a reversed claim that Ljiljana Raičević was founded by the Women’s Safe House. The source identifies her as its founder. The direct-plus-verifier queue concentrated ten cards in a single film document and promoted three unsupported producer claims with verifier scores of 0.988 or higher. All three quotes mentioned real associates of the production banner. They did not establish the proposed producer edges. Direct Luna gave 23 candidates the same highest confidence, 99, so its frozen tie-breaker also influenced which 20 were reviewed.

| All-candidate diagnostic | Direct Luna | OntoLab + Luna |
| --- | ---: | ---: |
| Distinct surface triples | 97 | 80 |
| Reference matches / predictions after alias matching | 31 / 96 | 34 / 79 |
| Precision against Re-DocRED | 32.3% | 43.0% |
| Recall of the 403 reference facts | 7.7% | 8.4% |
| Reference F1 | 12.4% | 14.1% |
| Reported extraction input / output tokens | 141,747 / 7,193 | 230,736 / 15,919 |
| Cached input included above | 0 | 49,664 |
| Median extraction time per document | 14.6 s | 34.6 s |
| Sum of extraction times across documents | 163.0 s | 328.2 s |
| Ranking time for ten documents | 0.02 s | 2.79 s |

Across the entire candidate pools, both workflows matched 20 of the same reference facts. OntoLab alone matched 14 and direct Luna alone matched 11. The paired document bootstrap interval for the +1.7-point F1 difference was −2.0 to +6.0 points. Reference recall measures recovery of annotated relations, while the timed review credits a relation supported by the source even when it lacks a dataset label. Postprocessing the direct pool with the verifier took 0.94 seconds, using the already-loaded model.

## What was measured

Both extractors received the same ten Re-DocRED documents and all 96 Wikidata property IDs, labels, descriptions and endpoint types. These were the next ten documents in the frozen title-hash order after the 18 used for earlier live extraction. All ten had participated in an earlier retrieval-only evaluation. Both extractors used the same GPT-6 Luna CLI alias. Each document was generated once per workflow.

Direct Luna returned a directed claim, citation and confidence. OntoLab used its tree-style schema, grounded relation assembly and quote repair. We turned off the extra relation-pair pass based on earlier development results, where it added three reference matches in twelve new Luna predictions. We ran the local DeBERTa verifier on the source context and ranked located claims by its confidence. The third queue used the same verifier on the direct extractor’s unchanged outputs. The experiment ran the extraction and verification components. Product navigation and human editing were outside the timer.

Each queue contained the 20 highest-ranked claims across the ten documents. A blinded GPT-6.1 Sol reviewer read the full source, property definition, directed claim and submitted quotation. All 40 distinct claim-and-citation cards had exact source quotations. For each accepted claim, the reviewer also had to provide a supporting span that could be located in the document. Source support includes property meaning, entity identity and direction. In particular, a real quotation can still support the reverse of the proposed edge.

The timer charges the measured wall time of each completed review call in queue order. The same card costs the same time wherever it appears. Direct and OntoLab generation ran concurrently in three document lanes each. The per-document generation times include CLI overhead and quote repairs where invoked. Token counts are provider-reported and include native CLI context. Cached input is a subset of input. The reviewer used the same CLI service family as the extractor. These are automated judgments on a small public sample. Human review time and dollar cost were unmeasured.

[Prespecified protocol](protocol.md) · [Reviewer availability amendment](reviewer-amendment.md) · [Dataset hashes, sample and settings](manifest.json)

## Replay

From the repository root, recompute the primary metrics offline from the archived queues, decisions and timings.

```bash
python3 research/eval/benchmarks/redocred_top20.py score
```

For the secondary gold-reference scores, use a directory containing the pinned Re-DocRED test file. The prepare command downloads and checks the public files in a new directory.

```bash
r=research/eval/results/redocred-top20-replay
python3 research/eval/benchmarks/redocred_top20.py prepare --root "$r"
python3 research/eval/benchmarks/redocred_top20.py reference --root "$r"
```

To repeat live generation in Bash, use an authenticated Luna and Sol CLI, the local DeBERTa model and the prepared directory. The following executes the same document lanes as the pilot. Timing and model generations can vary on replay.

```bash
set -e
mapfile -t ids < <(python3 -c 'import json,sys; print(*json.load(open(sys.argv[1]))["sample"],sep="\n")' "$r/manifest.json")
pids=()
for lane in 0 1 2; do
  docs=()
  flags=()
  for ((i=lane; i<${#ids[@]}; i+=3)); do
    docs+=("${ids[i]}")
    flags+=(--document "${ids[i]}")
  done
  node --import tsx research/eval/benchmarks/redocred-direct.ts "$r" luna full --rank "${docs[@]}" &
  pids+=("$!")
  node --import tsx research/eval/benchmarks/redocred-run.ts --root "$r" --model luna --mode full --review-benchmark --yes "${flags[@]}" &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
node --import tsx research/eval/benchmarks/redocred-top20.ts rank "$r"
node --import tsx research/eval/benchmarks/redocred-top20.ts judge "$r" gpt-6.1-sol
out="$r/bundle"
mkdir -p "$out"
cp research/benchmarks/releases/luna-top20-source-review/{protocol,reviewer-amendment}.md "$out/"
python3 research/eval/benchmarks/redocred_top20.py pack --root "$r" --bundle "$out"
python3 research/eval/benchmarks/redocred_top20.py score --bundle "$out"
```

[All candidates with ranking scores](ranking-details.json.gz) · [Extraction outputs](candidates.json.gz) · [Ranked cards, evidence, decisions, reasons and timings](review.json.gz) · [Scores by review budget](scores.json) · [Reference scores by document](reference-scores.json) · [Review runner](../../../eval/benchmarks/redocred-top20.ts) · [Scorer](../../../eval/benchmarks/redocred_top20.py)
