# Top-20 replication across geography, music and sport

The pilot found 20 source-supported claims for OntoLab with Luna and 18 for direct Luna. This replication retained its extraction prompts, full 96-property catalogue, native verifier, disabled extra relation-pair pass, three ranking arms and final blinded reviewer. Each subject domain gets ten fresh documents, twenty review slots per workflow, and 180 seconds of automated review. Both extractors receive identical documents and property metadata. The title-based eligibility correction for the sport panel is recorded in the protocol. All documents come from the same public encyclopedia corpus. [Original pilot](../luna-top20-source-review/README.md) · [Frozen protocol](protocol.md) · [Sample](sample.json)

[Paired results by model and domain](results.md) · [Reviewer timeout and sensitivity analysis](runtime-notes.md)

## Luna finding

Across all 60 review slots, the blinded reviewer supported 55 OntoLab facts and 56 direct Luna facts. OntoLab won the music panel, tied geography and lost sport. The official timed total was 55 versus 42. Two five-minute reviewer outages affected direct-queue cards. Charging only the successful attempts yields the same 55 versus 56 as reviewing all slots. These runs give no evidence of a general review-speed advantage.

OntoLab’s most consistent advantage here was precision across all predictions against Re-DocRED, which increased in each subject domain. Pooled precision was 37.0% for OntoLab and 28.2% for direct Luna. Pooled recall was 8.9% and 10.6%, respectively. OntoLab used 702,787 extraction tokens against 450,479 for direct Luna, an additional 56.0%. The Haiku comparison has its own availability record and separate scorecard when completed. [Luna results and raw evidence](luna/README.md)

[Trace of all 44 direct-only Luna reference matches](luna/loss-trace/README.md)

## Scope and measurement

The primary result counts distinct directed facts verified before the first card that would exceed the time budget. Counts across domains sum three separate review budgets. Unrestricted top-20 results isolate claim quality from changes in reviewer service latency. GPT-6.1 Sol judged each distinct card serially against its document, definition and citation, with generator identity hidden. Repeated cards receive identical decisions and measured time. The review timer excludes extraction. Queue overlap counts apply to ranked and completed claims. Independent full-candidate reference precision and recall are included for each panel.

Input and output counts include native CLI context. Cache-read tokens are part of input. The Claude adapter does not report cache-write tokens. Token figures measure this instrumented workflow. Dollar charges and human review time were unavailable. Reusing the verifier on direct outputs reuses the extraction tokens. Reviewer tokens are shown separately and shared cards are charged identically to compared queues. Each system generated its outputs once.

[Provider availability and scheduled Haiku retry](provider-status.json)

## Reproduction

From the repository root, select a model, prepare the pinned source files and frozen sample, extract, review, archive and replay. Use a fresh run directory and an independent output directory to avoid modifying the archived measurements. The CLI providers require the relevant accounts and model aliases. The judge process uses a shared review cache across panels and models. Run one judge process at a time.

```bash
release=research/eval/results/replayed-domain-release
run=research/eval/results/replayed-domain-runs
mkdir -p "$release"
cp research/benchmarks/releases/top20-domain-replication/{protocol.md,sample.json} "$release/"
for model in luna haiku; do
  for action in prepare extract judge pack score; do
    python3 research/eval/benchmarks/redocred_domain_repeat.py "$action" --model "$model" --root "$run" --release "$release" || exit 1
  done
done
```

Offline replay of a completed model uses the archived decisions and timings and makes no provider calls.

```bash
python3 research/eval/benchmarks/redocred_domain_repeat.py score --model luna
```
