"""Pack or replay the paired, per-call Luna token attribution."""

import argparse
from collections import Counter, defaultdict
from pathlib import Path
import json
import random

from redocred import ROOT, HASHES, digest, fact_sets, load, prf, save

BUNDLE = Path("research/benchmarks/releases/luna-token-audit")
PREVIOUS = Path("research/benchmarks/releases/luna-source-fixes")
RUN = Path("research/eval/results/luna-token-audit")
ARMS = ("direct", "legacy", "compact")


def pack(run, out, arms=ARMS):
    cases = load(PREVIOUS / "sample.json")["comparison"]
    records = {arm: {} for arm in arms}
    for arm in arms:
        subdir = "direct-ranked" if arm == "direct" else "source-fixes"
        panel = run / arm
        if (panel / "comparison" / "manifest.json").is_file():
            panel = panel / "comparison"
        for case in cases:
            i = case["id"]
            item = load(panel / subdir / "luna/full" / (i + ".json"))
            if arm != "direct" and item["status"] != "ok":
                raise ValueError(f"{arm}/{i}: {item.get('error')}")
            triples = (
                item["triples"]
                if arm != "direct"
                else [[f["subject"], f["property"], f["object"]] for f in item["facts"]]
            )
            records[arm][i] = {
                "triples": triples,
                "calls": item["calls"],
                "usage": item["usage"],
                "evidence": item["facts"] if arm == "direct" else item["abox"],
                "notes": item.get("notes", []),
            }
    save(out / "outputs.json.gz", records)


def score(root, out, arms=ARMS, *, ids=None, candidate="compact"):
    docs = load(root / "test.json")
    if digest(root / "test.json") != HASHES["test"]:
        raise ValueError("Unexpected corpus")
    if ids is None:
        ids = [row["id"] for row in load(PREVIOUS / "sample.json")["comparison"]]
    records = load(out / "outputs.json.gz")
    report = {"arms": {}, "reference_delta_points": {}}
    for arm in arms:
        rows = records[arm]
        if set(rows) != set(ids):
            raise ValueError("Incomplete paired sample")
        counts = {}
        usage = Counter()
        tools = defaultdict(Counter)
        inputs = defaultdict(Counter)
        for i in ids:
            row = rows[i]
            pred, gold = fact_sets(docs[int(i)], row["triples"], "source")
            counts[i] = [len(pred & gold), len(pred), len(gold)]
            per_doc = Counter()
            for call in row["calls"]:
                k = call["tool"]
                per_doc.update(call["usage"])
                tools[k].update(call["usage"])
                tools[k]["calls"] += 1
                inputs[k].update(call["estimated"])
            if dict(per_doc) != row["usage"]:
                raise ValueError(f"Trace and provider totals differ for {arm}/{i}")
            usage.update(per_doc)
        report["arms"][arm] = {
            **prf(list(map(sum, zip(*counts.values())))),
            "tokens": dict(usage),
            "total_tokens": usage["input_tokens"] + usage["output_tokens"],
            "by_tool": dict(tools),
            "estimated_visible_input_by_tool": dict(inputs),
            "cases": counts,
        }
    if "legacy" in arms:
        report["historical_cost"] = historical_cost()
    for b in (arm for arm in arms if arm != candidate):
        a = candidate
        results = report["arms"]
        rng = random.Random(9217)
        draws = defaultdict(list)
        for _ in range(5000):
            sample = rng.choices(ids, k=len(ids))
            pair = [
                prf(list(map(sum, zip(*(results[arm]["cases"][i] for i in sample)))))
                for arm in (a, b)
            ]
            for metric in ("precision", "recall"):
                draws[metric].append(100 * (pair[0][metric] - pair[1][metric]))
        report["reference_delta_points"][a + "_minus_" + b] = {
            k: {
                "delta": 100 * (results[a][k] - results[b][k]),
                "document_bootstrap_95pct": [sorted(v)[124], sorted(v)[4874]],
            }
            for k, v in draws.items()
        }
    return report


def historical_cost():
    old = load(PREVIOUS / "comparison-scores.json")["arms"]
    # Original runs have aggregate usage and notes only. The only two runs with
    # quote-repair notes had about 10k additional input tokens apiece versus
    # otherwise identical prompts. Use the clean-doc input gap as an estimate.
    orig = load(PREVIOUS / "comparison-outputs.json.gz")
    input_gaps = sorted(
        v["ontolab_usage"]["input_tokens"] - v["direct"]["usage"]["input_tokens"]
        for v in orig.values()
    )
    unit = (input_gaps[8] + input_gaps[9]) / 2
    delta_in = (
        old["fixed"]["tokens"]["input_tokens"] - old["direct"]["tokens"]["input_tokens"]
    )
    delta_out = (
        old["fixed"]["tokens"]["output_tokens"]
        - old["direct"]["tokens"]["output_tokens"]
    )
    return {
        "sorted_doc_input_gaps": input_gaps,
        "estimated_initial_input_gap": unit * len(orig),
        "estimated_remaining_input_gap": delta_in - unit * len(orig),
        "exact_output_gap": delta_out,
        "exact_total_gap": delta_in + delta_out,
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--collect", action="store_true")
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--run", type=Path, default=RUN)
    p.add_argument("--bundle", type=Path, default=BUNDLE)
    p.add_argument(
        "--paired", action="store_true", help="Score direct and compact only"
    )
    a = p.parse_args()
    arms = ("direct", "compact") if a.paired else ARMS
    if a.collect:
        pack(a.run, a.bundle, arms)
    print(json.dumps(score(a.root, a.bundle, arms), indent=2))
