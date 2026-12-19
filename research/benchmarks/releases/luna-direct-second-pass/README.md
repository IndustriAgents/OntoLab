# Does direct Luna catch up on a second pass?

OntoLab matched **seven more reference facts** and returned **45 fewer predictions** than direct Luna after both workflows reviewed the same 24 documents under a common 719,349-token ceiling.

| Workflow | Reference matches / predictions | Precision | Recall | F1 | Provider tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Direct Luna, one pass | 70 / 273 | 25.64% | 8.06% | 12.27% | 359,502 |
| Direct Luna, two passes | 81 / 270 | 30.00% | 9.33% | 14.24% | 711,128 |
| OntoLab + Luna, two passes | 88 / 225 | 39.11% | 10.14% | 16.10% | 719,349 |

Against two-pass direct Luna, OntoLab gained **9.11 percentage points in precision** (paired 95% document-bootstrap interval +2.99 to +17.00) and **0.81 points in recall** (−1.03 to +2.96). Precision improved on this panel. The recall interval allows a small advantage for either workflow. Against the single-pass direct baseline the corresponding differences were +13.47 points (+5.50 to +22.29) and +2.07 points (+0.31 to +4.14). There was one generation per document per pass. These intervals describe variation across documents.

Direct's review added 95 distinct predictions including 14 reference matches and removed 98 including three matches. Both two-pass workflows therefore gained 11 net matches over their own first pass. Their final graphs shared 61 matches, with 27 unique to OntoLab and 20 unique to direct. OntoLab found more matches on eight documents, direct on six, and ten tied. [Scores and per-document counts](scores.json) · [Frozen predictions, evidence and usage](outputs.json.gz)

Direct spent 351,626 tokens on self-review and finished 8,221 below the common ceiling. OntoLab used 1.16% more total provider tokens. Direct made 48 calls and OntoLab made 49, including one first-pass quote repair. The totals include cached input once. Local embedding compute, elapsed review time and dollar cost are separate quantities. Reference matches use the annotated graph and can differ from a human assessment of source support.

## Comparison design

The unit of comparison is the same document. We reused all 24 frozen direct first-pass drafts and the complete two-pass OntoLab graphs from the targeted-review release. Direct Luna reviewed the source, all 96 properties and its own draft in a fresh CLI session for each document. It could remove unsupported facts, correct them or add missing facts. OntoLab's second pass used a 12-property shortlist, checked proposed additions and retained its first-pass graph. The review workflows differ by design. Both were scored against the same 868 Re-DocRED reference relations using the existing source-alias matcher. [Frozen protocol](protocol.md) · [Original panel and exclusions](../luna-targeted-review/manifest.json)

## What to test for higher recall

The original review shortlist contained the correct property for only 293 of 791 first-pass misses. EP-RSR retrieves relations using the context of each candidate entity pair and reports 56.81 end-to-end Re-DocRED test F1 when it must find the entities itself. DiVA first identifies relations and then resolves subject and object, reporting 15.81 zero-shot F1 and 56.87 fine-tuned F1 on complete triples. These are author-reported test results on a fixed schema. [OntoLab shortlist audit](../luna-targeted-review/README.md) · [EP-RSR, Appendix E](https://aclanthology.org/2025.findings-naacl.224.pdf#page=12) · [DiVA, Table 4](https://arxiv.org/html/2409.13717v1)

On development documents, extract entities and cluster aliases, then use their mentions and surrounding sentences to rank properties per ordered pair. Track which reference facts have both endpoints proposed, which have the correct property retrieved, and which pass source verification. Freeze the method and compare it with the current document shortlist, direct Luna and the available AutoRE specialist checkpoint on untouched documents with the same scorer. Report model tokens and local compute separately. [AutoRE checkpoint and evaluation code](https://github.com/THUDM/AutoRE)

## Replay

From the repository root with the pinned Re-DocRED inputs prepared, recompute scores, budget accounting and paired document-bootstrap intervals from the archived outputs.

```bash
PYTHONDONTWRITEBYTECODE=1 python3 research/eval/benchmarks/redocred_direct_review.py
```

For a fresh direct review, use an empty output directory. Successful per-document receipts are retained for resuming an interrupted run. The generator reads the same frozen direct first pass and the same original document text and catalogue. Collection includes the unchanged OntoLab outputs.

```bash
r=research/eval/results/replayed-direct-second-pass
node --import tsx research/eval/benchmarks/redocred-direct-review.ts research/eval/results/redocred-retrieval "$r"
python3 research/eval/benchmarks/redocred_direct_review.py --collect --run "$r" --bundle "$r/report"
```
