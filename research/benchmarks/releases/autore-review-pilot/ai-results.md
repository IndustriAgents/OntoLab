# AI review on the 59 frozen AutoRE claims

OntoLab’s suggested quotes yielded **29 confirmed approvals**, one more than full-document review and four more than sentence matching. Quote preparation plus review took **132,958 tokens**, 2.09 times the full-document review cost. Full-document review confirmed about twice as many claims per 100,000 tokens as the OntoLab workflow.

| AI review condition | Confirmed | Incorrect approvals | Unresolved approvals | Review tokens | Tokens with quote preparation | Confirmed per 100,000 tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Full document | 28 | 3 | 3 | 63,482 | 63,482 | 44.1 |
| Document with sentence match | 25 | 4 | 4 | 76,022 | 76,022 | 32.9 |
| Document with OntoLab quote | 29 | 5 | 6 | 66,261 | 132,958 | 21.8 |

A confirmed approval requires both assessors to agree about the directed claim and its cited range. Reviewers assessed all 59 claim cards in each condition. The assessors agreed that 32 claims had support and 21 lacked support, and disagreed on six. Precision among resolved approvals was 90.3%, 86.2%, and 85.3% in table order. Unresolved approvals are excluded from those percentages. Of the 38 cards matching Re-DocRED annotations, the conditions confirmed 23, 22 and 24, respectively. [Scores and per-document counts](ai-scores.json) · [Frozen review and assessment receipts](ai-receipts.json.gz)

The paired document bootstrap interval for OntoLab's gain over full-document review was 0 to 3 confirmed approvals. Against sentence matching it was 1 to 8. There were six documents and one Luna run per condition per document. The interval describes document variation within the pilot.

With suggestions already available, OntoLab confirmed 43.8 approvals per 100,000 review tokens and full-document review confirmed 44.1. The sole sentence-match call with cached input accounted for much of the measured reviewer-token difference between suggestion arms. Usage includes cached input once and represents tokens rather than billed cost. The prior 55,766 Mistral extraction tokens were common to every arm. The two evaluation-only assessors used 150,388 tokens in total. Observed median Luna call durations were 8.47, 8.86, and 8.98 seconds in table order.

## Replay

Each condition used a fresh low-effort GPT-6 Luna session per document. Luna also produced the archived OntoLab quotes. GPT-6.1 Sol and GPT-6.2 Sol adjudicated evidence with condition labels and reviewer votes hidden. This measures AI review decisions. The human pilot separately measures how navigable the passages are and how many correct approvals people can make within ten minutes. [AI protocol](ai-protocol.md) · [Human pilot](README.md)

From the repository root with the pinned Re-DocRED inputs present, run:

```bash
PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_timed_review.py replay
PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_ai_review.py
```
