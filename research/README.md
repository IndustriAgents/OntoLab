# OntoLab research

Run commands from the repository root. Start with `npm run eval -- --provider mock` to check the harness without calling a model provider. Generated reports go in `research/eval/results/`.

- [Benchmarks](benchmarks/README.md) lists datasets, tracks and published comparisons.
- [Evaluation harness](eval/run.ts) runs the [seed cases](eval/gold/README.md) and experiment grids. Tests still use implementations in `eval/archived/`.
- [Research scripts](scripts/) support audits, replays and relation scoring.
- [Design notes](notes/) preserve proposals and earlier architecture diagrams. See the [developer guides](../website/docs/developers/) for current setup.

Historical manifests and checksums identify files at the original revision. Use the recorded revision to verify those snapshots.
