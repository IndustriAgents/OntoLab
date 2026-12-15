# Quote repair regression protocol

Use the same 18 documents, 96 relations, compact schema, settings, scorer and Luna model as the token audit. Generate once per document for direct Luna and once for OntoLab with the local repair. Keep both new runs, including any regressions. Record successful calls and total provider input plus output tokens. Compare the premium over fresh direct to the archived 16.57% premium. Check precision and recall against both the archived compact result (61/168, 553 reference facts) and fresh direct.

Separately replay the two original repair cases with the original unlocated quotations. Check that the local rule reproduces each archived source quotation and that the predictions and scores are preserved when the extraction is held fixed. This replay isolates the fix from generation variability. A reference match requires the same source-alias triple matcher as the original release. Individual type assertions are outside that metric.
