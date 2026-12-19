# AutoRE specialist control

Use the published English relation, subject and fact adapters from dante123/AutoRE at revision d796db9bed84d2c6a91913e31b83a8aba4634e19. Use the Q6_K Mistral-7B-Instruct-v0.2 base from TheBloke/Mistral-7B-Instruct-v0.2-GGUF revision 3a6fbf4a41a1d52e415a4958cde6856d34b2db93. Verify the base SHA-256 a4643671c92f47eb6027d0eff50b9875562e8e172128a4b10b2be250bb4264de and the adapter hashes checked by the converter. The checkpoint was trained on the fixed Re-DocRED task. It receives each source passage and learned relation definitions. It emits triples without evidence quotes. [Released adapters](https://huggingface.co/dante123/AutoRE/tree/d796db9bed84d2c6a91913e31b83a8aba4634e19/mistral) · [Quantized base](https://huggingface.co/TheBloke/Mistral-7B-Instruct-v0.2-GGUF/tree/3a6fbf4a41a1d52e415a4958cde6856d34b2db93)

Use the authors' prompts, inverse-relation expansion, subject normalization and triplet parser from THUDM/AutoRE commit 68a69c440770f702eec3d3fe77b04a46a2a45ab8. Use their distributed 96-relation definition file. For parsing generated lists, the runner substitutes Python literal parsing for upstream expression evaluation. Feed the original document sentences joined by a space. Map relation names to Wikidata IDs and score actual output triples with the same source-alias evaluator as Luna. [Upstream inference and parser](https://github.com/THUDM/AutoRE/tree/68a69c440770f702eec3d3fe77b04a46a2a45ab8/AutoRE/utils)

The backend is llama.cpp b6500 on CPU. Use 6-bit base weights, 16-bit adapters, temperature 0.95, top-p 0.6, top-k 50, up to 1024 generated tokens per prompt, and a deterministic seed derived from the document, stage and prompt. The original paper used a different inference stack. Cache hits count as input tokens, and the Mistral tokenizer differs from Luna's. Native token totals and hardware timings should be interpreted separately. [Release binaries](https://github.com/ggml-org/llama.cpp/releases/tag/b6500) · [Original paper](https://aclanthology.org/2024.acl-demos.20/)

## Reproduction

Place the GGUF base at `$rt/base.gguf` and the released adapter_config.json and adapter_model.safetensors under `$rt/pinned-adapters/{relation,subject,fact}/`. Check out the pinned AutoRE source under `$rt/upstream`. The conversion environment requires numpy, safetensors and gguf 0.17.1. The inference driver uses fuzzywuzzy 0.18 with python-Levenshtein, filelock and tqdm for the upstream parser. The following commands run all cases on one machine with four slots. For the parallel run start three independent servers and give each driver `--shards 3` and its own zero-based `--shard`. Every prompt receipt persists for resumption.

```bash
rt=research/eval/results/autore-runtime
r=research/eval/results/replayed-luna-pair-retrieval
python3 research/eval/benchmarks/redocred_autore_adapters.py "$rt"
llama-server -m "$rt/base.gguf" --lora "$rt/relation.gguf" --lora "$rt/subject.gguf" --lora "$rt/fact.gguf" \
  --lora-init-without-apply -c 12288 -np 4 -t 12 -tb 12 -b 1024 -ub 512 --host 127.0.0.1 --port 18547
# In another terminal, with the same environment variables
python3 research/eval/benchmarks/redocred_autore.py --panel "$r" --upstream "$rt/upstream/AutoRE" --slots 4
python3 research/eval/benchmarks/redocred_pair_review.py --run "$r" --bundle "$r/report" --collect --include-autore
```
