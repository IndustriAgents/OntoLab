# GPT-6.2 Sol at extra-high effort

All three conditions confirmed the same 33 claims on the frozen 59-card pilot. Full-document review used 83,898 tokens. With OntoLab's suggested quotes, the review used 84,825 tokens and the quotes cost another 66,697 tokens to prepare. The combined cost was 151,522 tokens, an increase of 80.6% over full-document review.

| Context shown to Sol | Confirmed | Incorrect approvals | Unresolved approvals | Review tokens | Tokens with quote preparation |
| --- | ---: | ---: | ---: | ---: | ---: |
| Full document | 33 | 0 | 2 | 83,898 | 83,898 |
| Full document with sentence match | 33 | 0 | 5 | 84,523 | 84,523 |
| Full document with OntoLab quote | 33 | 0 | 3 | 84,825 | 151,522 |

Two blinded assessors agreed that 33 claims had source support and 21 lacked support. They disagreed on five. All three conditions confirmed all 33 claims that both assessors judged supported, including 27 matching Re-DocRED annotations. A confirmed approval requires both assessors to accept the cited range as evidence for the original directed relation. Incorrect and unresolved approvals are reported separately. [Per-document scores and usage](ai-scores-sol-xhigh.json) · [Frozen reviewer and assessor outputs](ai-receipts-sol-xhigh.json.gz)

Full-document review confirmed 39.3 claims per 100,000 tokens. Sentence matching confirmed 39.0. OntoLab confirmed 21.8 with quote preparation and 38.9 using review tokens alone. The shared AutoRE extraction and the 148,829 tokens used by the evaluation-only assessors are outside those totals.

This is one review per condition for each of six short documents. GPT-6.2 Sol at low effort served as one assessor alongside GPT-6.1 Sol. Their fresh sessions were blinded to the conditions and saw only the union of submitted citation ranges for each card. These findings are scoped to model review. The timed human pilot measures the value of suggested passages for people. [Protocol](ai-sol-xhigh-protocol.md) · [Human pilot](README.md)

## Replay

From the repository root with the pinned Re-DocRED source present, rebuild the study and score the archived outputs.

```bash
PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_timed_review.py replay
PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_ai_review.py --variant sol-xhigh
```
