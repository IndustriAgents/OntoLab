# Paired source-review results

Every domain gets a fresh 180-second review budget and a maximum of 20 claims per workflow.

| Extractor | Domain | Direct in budget | OntoLab in budget | Direct in all slots | OntoLab in all slots | Direct extraction tokens | OntoLab extraction tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Luna | Geography | 18 | 18 | 18 | 18 | 148,929 | 256,389 |
| Luna | Music | 8 | 20 | 18 | 20 | 151,424 | 218,488 |
| Luna | Sport | 16 | 17 | 20 | 17 | 150,126 | 227,910 |
| Luna | Total | 42 | 55 | 56 | 55 | 450,479 | 702,787 |
| Haiku | Geography | 16 | 19 | 16 | 19 | 61,231 | 78,553 |
| Haiku | Music | 20 | 20 | 20 | 20 | 79,178 | 112,548 |
| Haiku | Sport | 20 | 20 | 20 | 20 | 69,777 | 110,284 |
| Haiku | Total | 56 | 59 | 56 | 59 | 210,186 | 301,385 |

Luna music is sensitive to a reviewer service failure. Counting only the successful attempt gives 18 direct and 20 OntoLab facts in 180 seconds. Without a time cutoff, direct had 18 and OntoLab had 20 source-supported facts in their top 20.
Luna sport is sensitive to a reviewer service failure. Counting only the successful attempt gives 20 direct and 17 OntoLab facts in 180 seconds. Without a time cutoff, direct had 20 and OntoLab had 17 source-supported facts in their top 20.

[Luna detailed scorecard](luna/README.md) · [Haiku detailed scorecard](haiku/README.md)
