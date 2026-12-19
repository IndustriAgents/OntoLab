---
title: "Methods and limitations"
description: "Understand the implemented pipeline and the boundaries of its measurements."
---

OntoLab exposes the methods used by each workflow. These pages describe implementation behavior; they are not a claim that every stage has been validated against an independent benchmark.

## Preprocessing and induction

Native or optional Docling parsing produces text with available sections, pages and tables. Chunking uses paragraph, section or fixed-character boundaries with overlap. These chunking strategies do not use cosine similarity to choose every boundary.

Induction can group topics, propose classes, consolidate terms, generate relations and supported axioms, retrieve reusable vocabulary and scan modelling pitfalls. Inspect sampled passages and intermediate artifacts to see what a run used.

## Extraction

[Direct LLM, Three-step LLM and AutoRE](../guides/extract-abox.md#choose-an-extraction-engine) operate on a saved ontology. Direct LLM uses the full schema in one structured request per uncached text chunk. Three-step LLM groups relation selection, subject identification and fact extraction into up to three structured requests per passage using the supplied ontology. AutoRE uses the released relation, subject and fact adapters, then filters outputs to compatible ontology properties. Cache keys distinguish the engine, model, ontology and passage.

## Resolution and evidence

OntoLab merges stable identifiers and retains prior human decisions. Review possible duplicate labels and inspect source passages. A located quote confirms a text match. AutoRE spans locate mentions. Neither establishes that the statement is true. New graph extractions leave support assessment to the reviewer. Earlier runs can include retrieval, decision or entailment scores.

## Interpret numerical tables

Recorded cosine scores, relevance values, thresholds and merge comparisons explain decisions. They are not calibrated confidence or accuracy values. An uncomputed field must not be treated as zero. A configured embedding model can fall back; use the recorded actual backend.

Run score tables retain up to 2,000 rows per operation/group and display evaluated totals when capped. Alignment tables show retrieved candidates rather than the full Cartesian product.

## Reproducibility boundaries

Provider output can vary. Verbatim model prompts/responses are not captured by the existing inspection records. Provider-based NLI usage is not included in the existing token counters. Historical records can lack inputs or measurements added later. See [experiment inspection](./experiments.md) and [evaluation](./evaluation.md).
