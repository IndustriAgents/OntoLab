"""Archive and replay the paired source-fix evaluation without regenerating model output."""

import argparse
from collections import Counter
import json
from pathlib import Path
import random

from redocred import ROOT, HASHES, digest, fact_sets, load, prepare, prf, save
from redocred_trace import graph_rows

BUNDLE = Path("research/benchmarks/releases/luna-source-fixes")
RUN = Path("research/eval/results/redocred-source-fixes")


def prepare_panel(panel, root, run, bundle):
    if not (root / "inputs.json").exists():
        prepare(root)
    if any(
        digest(root / (name + ".json")) != expected for name, expected in HASHES.items()
    ):
        raise ValueError("Unexpected corpus or property catalogue")
    docs = {d["id"]: d for d in load(root / "inputs.json")}
    panels = load(bundle / "sample.json")
    cases = panels["validation"] + panels["comparison"]
    if len({case["id"] for case in cases}) != 30 or any(
        docs[c["id"]]["title"] != c["title"] for c in cases
    ):
        raise ValueError("Overlapping samples or mismatched titles")
    dest = run / panel
    dest.mkdir(parents=True, exist_ok=False)
    for name in ("inputs.json", "properties.json"):
        (dest / name).symlink_to((root / name).resolve())
    ids = [c["id"] for c in panels[panel]]
    props = list(load(root / "properties.json"))
    save(dest / "selection.json", {i: {"full": props} for i in ids})
    save(dest / "manifest.json", {**load(root / "manifest.json"), "sample": ids})


def collect(panel, run, bundle):
    records = {}
    for case in load(bundle / "sample.json")[panel]:
        i = case["id"]
        root = run / panel
        variant = "review-benchmark" if panel == "validation" else "source-fixes"
        product = load(root / variant / "luna/full" / (i + ".json"))
        if product["status"] != "ok":
            raise ValueError(f"{panel}/{i}: {product.get('error')}")
        r = {"ontolab_usage": product["usage"]}
        if panel == "validation":
            r["baseline"] = product["abox"]
            r["dates"] = load(root / "validate-dates/luna/full" / (i + ".json"))["abox"]
        else:
            r.update(
                {
                    "baseline": product["stages"]["beforeSourceFixes"],
                    "dates": product["stages"]["withDates"],
                    "fixed": product["abox"],
                    "direct": load(root / "direct-ranked/luna/full" / (i + ".json")),
                }
            )
        records[i] = r
    save(bundle / (panel + "-outputs.json.gz"), records)


def score(panel, root, bundle):
    docs = load(root / "test.json")
    assert digest(root / "test.json") == HASHES["test"]
    records = load(bundle / (panel + "-outputs.json.gz"))
    assert set(records) == {x["id"] for x in load(bundle / "sample.json")[panel]}
    arms = (
        ["baseline", "dates"]
        if panel == "validation"
        else ["baseline", "dates", "fixed", "direct"]
    )
    counts = {arm: [] for arm in arms}
    usages = {arm: Counter() for arm in arms}
    changes = []
    for i, record in records.items():
        doc = docs[int(i)]
        for arm in arms:
            if arm == "direct":
                rows = [
                    (f["subject"], f["property"], f["object"])
                    for f in record[arm]["facts"]
                ]
                usage = record[arm]["usage"]
            else:
                rows = graph_rows(record[arm]["individuals"])
                usage = record["ontolab_usage"]
            usages[arm].update(usage)
            pred, gold = fact_sets(doc, rows, "source")
            counts[arm].append([len(pred & gold), len(pred), len(gold)])
            current = {tuple(x) for x in rows}
            if arm in ("dates", "fixed"):
                previous_graph = record["baseline" if arm == "dates" else "dates"]
                previous = {tuple(x) for x in graph_rows(previous_graph["individuals"])}
                for kind, delta, graph in [
                    ("added", current - previous, record[arm]),
                    ("removed", previous - current, previous_graph),
                ]:
                    for s, r, o in sorted(delta):
                        (k,) = fact_sets(doc, [(s, r, o)], "source")[0]
                        quotes = []
                        nodes = {n["id"]: n for n in graph["individuals"]}
                        for n in nodes.values():
                            for e in n.get("objectProperties", []):
                                if e["propUri"].split("/")[-1] != r:
                                    continue
                                for ref in e.get("evidence", []):
                                    names = ref.get("mentions", {})
                                    if (
                                        names.get("subject", n.get("label")),
                                        names.get(
                                            "object", nodes[e["targetId"]].get("label")
                                        ),
                                    ) == (s, o):
                                        quotes.append(ref["quote"])
                        changes.append(
                            {
                                "arm": arm,
                                "change": kind,
                                "id": i,
                                "title": doc["title"],
                                "subject": s,
                                "property": r,
                                "object": o,
                                "reference_match": k in gold,
                                "quotes": list(dict.fromkeys(quotes)),
                            }
                        )
    summary = {
        a: {**prf(list(map(sum, zip(*counts[a])))), "tokens": dict(usages[a])}
        for a in arms
    }
    out = {
        "arms": summary,
        "changes": changes,
        "document_order": list(records),
        "per_document_counts": counts,
    }
    if panel == "comparison":
        rng = random.Random(4209)
        for a, b in [("fixed", "baseline"), ("fixed", "direct")]:
            boot = {m: [] for m in ("precision", "recall")}
            for _ in range(5000):
                ids = rng.choices(range(len(records)), k=len(records))
                scores = [
                    prf(list(map(sum, zip(*(counts[arm][j] for j in ids)))))
                    for arm in [a, b]
                ]
                for m, vals in boot.items():
                    vals.append(100 * (scores[0][m] - scores[1][m]))
            out[f"{a}_minus_{b}_points_95pct"] = {
                m: [sorted(v)[124], sorted(v)[4874]] for m, v in boot.items()
            }
    return out


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("panel", choices=("validation", "comparison"))
    p.add_argument("--collect", action="store_true")
    p.add_argument("--prepare", action="store_true")
    p.add_argument("--run", type=Path, default=RUN)
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--bundle", type=Path, default=BUNDLE)
    a = p.parse_args()
    if a.prepare:
        prepare_panel(a.panel, a.root, a.run, a.bundle)
        raise SystemExit(0)
    if a.collect:
        collect(a.panel, a.run, a.bundle)
    print(json.dumps(score(a.panel, a.root, a.bundle), indent=2, ensure_ascii=False))
