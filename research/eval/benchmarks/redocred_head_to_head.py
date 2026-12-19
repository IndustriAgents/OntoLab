"""Reproduce the direct-prompt comparison with the same model and schema per pair."""
import argparse
import json
from pathlib import Path

from redocred import ROOT, HASHES, digest, fact_sets, load, paired_f1, prf, save
from redocred_coverage import BUNDLE, RUN

OUT = BUNDLE / "direct-comparison"


def collect(run, out, model):
    meta = load(BUNDLE / "manifest.json")
    assert digest(BUNDLE / "predictions.json.gz") == meta["predictions_sha256"]
    saved = {r["doc"]: r for r in load(BUNDLE / "predictions.json.gz")
             if r["group"] == "fresh" and r["model"] == model}
    records = []
    selections = load(run / "selection.json")
    for mode in ("embedding", "full"):
        for i in meta["fresh"]:
            direct = load(run / "direct-v1" / model / mode / (i + ".json"))
            assert direct["id"] == i and direct["mode"] == mode and direct["model"] == meta["model_ids"][model].split("/")[-1]
            properties = selections[i][mode]
            assert len(properties) == (24 if mode == "embedding" else 96)
            if mode == "embedding":
                assert set(properties) == set(saved[i]["properties"])
                ontolab = saved[i]["final"]
                product_usage = saved[i]["usage"]
            else:
                product = load(run / model / mode / (i + ".json"))
                assert product["status"] == "ok"
                ontolab = product["triples"]
                product_usage = product["usage"]
            assert all(t[1] in properties for t in ontolab) and all(f["property"] in properties for f in direct["facts"])
            records.append({"id": i, "mode": mode, "properties": properties, "ontolab": ontolab, "direct_facts": direct["facts"],
                            "usage": {"ontolab": product_usage, "direct": direct["usage"]}})
    save(out / (model + ".json.gz"), records)


def score(root, out, model):
    assert digest(root / "test.json") == HASHES["test"]
    docs = load(root / "test.json")
    results = {}
    records = load(out / (model + ".json.gz"))
    ids = load(BUNDLE / "manifest.json")["fresh"]
    for mode in ("embedding", "full"):
        cases = {"direct": {}, "ontolab": {}}
        correct = {"direct": set(), "ontolab": set()}
        subset = [r for r in records if r["mode"] == mode]
        assert len(subset) == len(ids) and {r["id"] for r in subset} == set(ids)
        for r in subset:
            i = r["id"]
            direct = [(f["subject"], f["property"], f["object"]) for f in r["direct_facts"]]
            for arm, triples in (("ontolab", r["ontolab"]), ("direct", direct)):
                pred, gold = fact_sets(docs[int(i)], triples, "source")
                hits = pred & gold
                correct[arm].update((i, *t) for t in hits)
                cases[arm][i] = [len(hits), len(pred), len(gold)]
        result = {k: {**prf(list(map(sum, zip(*v.values())))), "cases": v} for k, v in cases.items()}
        for arm in cases:
            result[arm]["tokens"] = {k: sum(row["usage"][arm].get(k, 0) for row in subset)
                                     for k in ("input_tokens", "output_tokens", "cache_read_input_tokens")}
        result["ontolab_minus_direct_f1_points"] = paired_f1(result["ontolab"], result["direct"], ids)
        result["correct_only_in"] = {k: len(v - correct["direct" if k == "ontolab" else "ontolab"]) for k, v in correct.items()}
        results[mode] = result
    return results


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--collect", action="store_true")
    p.add_argument("--run", type=Path, default=RUN)
    p.add_argument("--out", type=Path, default=OUT)
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--model", default="luna", choices=("luna", "haiku"))
    a = p.parse_args()
    if a.collect:
        collect(a.run, a.out, a.model)
    print(json.dumps(score(a.root, a.out, a.model), indent=2))
