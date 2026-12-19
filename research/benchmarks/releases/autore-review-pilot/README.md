# Does a suggested quote save review time?

This pilot compares three ways to verify the same AutoRE claims against original documents. Each reviewer gets up to 10 minutes per document block. The interface records decisions, cited sentence ranges and elapsed time. The primary metric is correctly approved claims with an independently adjudicated citation per 10-minute block. The secondary metrics are incorrect approvals, uncertain approvals, review coverage, elapsed time and Luna tokens per correct approval.

| Condition | Information available to the reviewer |
| --- | --- |
| Document | Directed claim, property definition and full numbered source |
| Sentence match | The same view with a local suggestion based on endpoint names |
| OntoLab quote | The same view with a passage selected by the OntoLab quote locator using Luna |

The study uses six previously unused Re-DocRED documents from the pinned test split. Each of six reviewers sees all three conditions and every document block once. Two independent assessors establish source support without seeing passage suggestions. Each condition appears twice per block and twice per session position. [Protocol](protocol.md) · [Frozen panel](manifest.json)

## Prepared materials

The timed packets contain 59 AutoRE claim cards. The local sentence match supplied 57 suggested passages and the OntoLab locator supplied 51. These are counts of available passages. Human assessment establishes which passages support their claims and which interface saves time. The shared AutoRE run used 55,766 Mistral tokens. OntoLab spent an additional 66,697 Luna tokens across six quote-location calls, including 9,600 cached input tokens counted once. [Frozen claims and quote receipts](packet-inputs.json.gz)

An AI pilot has evaluated all three conditions. It measured one additional confirmed approval from OntoLab over full-document review, with 2.09 times the token use. [AI pilot results](ai-results.md)

A rerun with GPT-6.2 Sol at extra-high effort confirmed the same 33 claims in all three conditions. OntoLab's quotes raised total token use by 80.6% over full-document review. [Extra-high review results](ai-results-sol-xhigh.md)

## Run the pilot

1. Rebuild the standalone HTML packets with `PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_timed_review.py replay` from the repository root with the pinned Re-DocRED inputs present. The output folder is `research/eval/results/autore-review-pilot/packets`.
2. Give each independent reviewer one of `reviewer-1.html` through `reviewer-6.html`. Give the two independent assessors `assessor-1.html` and `assessor-2.html`. Open the packets in a browser. Each participant uses the same browser and file for all three blocks, then downloads their decisions. The packets store current progress in that browser.
3. Put the eight returned JSON exports in `research/eval/results/autore-review-pilot/submissions`. Run `PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_timed_review.py intake` to validate files as they arrive. Use `--submissions PATH` for another folder. Resolve assessor disagreements before scoring. If an approval cites a different passage that could support the claim, ask an assessor to judge that passage with the workflow identity hidden. Use `--resolutions` for adjudicated additions or overrides. Keys are claim IDs and values contain `decision` and `citations`, with citations given as an array of inclusive sentence ranges such as `[[2, 3]]`. Preserve verified alternative ranges for supported claims.
4. Run `PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_timed_review.py score --submissions PATH` and append `--resolutions PATH` if needed. The scorer writes counts for all 18 timed blocks and each condition to `research/eval/results/autore-review-pilot/human-results.json`. Incremental Luna cost is the one-time quote-location spend, reused in both exposures of each document block. Every condition uses the same AutoRE extraction.

The unit is the claim card. Multiple surface forms can express the same fact, and every reviewer sees the same surface variants for a given block. The pilot estimates throughput within a fixed budget. Reviewers who finish a block early contribute their elapsed time so a ceiling effect is visible.
