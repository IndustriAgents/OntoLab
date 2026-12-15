# OLLM arXiv

Induce a taxonomy from paper titles and abstracts. Deduplicate papers by ID and keep their reference categories and hierarchy edges on the scoring side. Compare the predicted graph with the released test graph using the authors’ evaluator.

**Integration status.** The input graph format has been checked. OntoLab needs an importer for the paper text and an exporter for the predicted hierarchy. [Dataset](https://huggingface.co/datasets/andylolu24/arxiv-ol) · [Evaluator](https://github.com/andylolu2/ollm)
