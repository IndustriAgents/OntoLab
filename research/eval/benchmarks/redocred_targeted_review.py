"""Replay or collect the paired, held-out targeted ontology review."""

import argparse
from collections import Counter
import hashlib
from pathlib import Path

from redocred import ROOT, HASHES, digest, fact_sets, load, save
from redocred_trace import graph_rows
from redocred_token_audit import score

BUNDLE = Path("research/benchmarks/releases/luna-targeted-review")
PRIOR = Path("research/benchmarks/releases/luna-extraction-recall")
RUN = Path("research/eval/results/luna-targeted-review")
ARMS = ("direct", "first_pass", "second_pass")


def misses():
    return [
        r
        for r in load(PRIOR / "misses.json")
        if "raw" not in r["compact"]["stages_with_match"]
    ]


def prepare(panel, ids, root, manifest):
    panel.mkdir(parents=True, exist_ok=True)
    for name in ("inputs", "properties"):
        target = panel / (name + ".json")
        if not target.exists():
            target.symlink_to((root / (name + ".json")).resolve())
    save(panel / "manifest.json", {**manifest, "sample": ids, "k": 12})
    save(
        panel / "selection.json",
        {i: {"full": list(load(root / "properties.json"))} for i in ids},
    )


def prepare_panels(root, run, bundle):
    manifest = load(bundle / "manifest.json")
    docs = load(root / "inputs.json")
    seen = {
        d[k].casefold()
        for d in docs
        if d["id"] in manifest["excluded_ids"]
        for k in ("title", "text")
    }
    order = sorted(
        docs,
        key=lambda d: hashlib.sha256(
            (manifest["salt"] + "|" + d["title"]).encode()
        ).hexdigest(),
    )
    ids = []
    for doc in order:
        if any(doc[k].casefold() in seen for k in ("title", "text")):
            continue
        ids.append(doc["id"])
        seen.update(doc[k].casefold() for k in ("title", "text"))
        if len(ids) == 24:
            break
    assert ids == manifest["sample"] and not set(ids).intersection(
        manifest["excluded_ids"]
    )
    prepare(run, ids, root, manifest)
    dev = sorted({r["document"] for r in misses()})
    prepare(run / "development", dev, root, manifest)
    graphs = load(PRIOR / "outputs.json.gz")["compact"]
    for i in dev:
        path = run / "development/source-fixes/luna/full" / (i + ".json")
        if not path.exists():
            save(path, {"status": "ok", "abox": graphs[i]["evidence"]})


def collect(run, bundle):
    archive = {a: {} for a in ARMS}
    for i in load(bundle / "manifest.json")["sample"]:
        filename = i + ".json"
        direct = load(run / "direct-ranked/luna/full" / filename)
        first = load(run / "source-fixes/luna/full" / filename)
        second = load(run / "targeted-review/luna/full" / filename)
        assert first["status"] == "ok"
        archive["direct"][i] = {
            "triples": [
                [f["subject"], f["property"], f["object"]] for f in direct["facts"]
            ],
            "evidence": direct["facts"],
            "usage": direct["usage"],
            "calls": direct["calls"],
        }
        archive["first_pass"][i] = {
            k: first[k] for k in ("triples", "abox", "calls", "usage")
        }
        total = Counter(first["usage"])
        total.update(second["usage"])
        archive["second_pass"][i] = {
            "triples": graph_rows(second["abox"]["individuals"]),
            "abox": second["abox"],
            "trace": second["trace"],
            "calls": first["calls"] + second["calls"],
            "usage": dict(total),
        }
    save(bundle / "outputs.json.gz", archive)
    save(
        bundle / "development.json.gz",
        {
            i: load(run / "development/targeted-review/luna/full" / (i + ".json"))
            for i in {r["document"] for r in misses()}
        },
    )


def evaluate(root, bundle):
    manifest = load(bundle / "manifest.json")
    assert manifest["sha256"] == HASHES and all(
        digest(root / (n + ".json")) == h for n, h in HASHES.items()
    )
    ids = manifest["sample"]
    assert len(set(ids)) == len(ids) == 24 and not set(ids).intersection(
        manifest["excluded_ids"]
    )
    docs = load(root / "test.json")
    fresh = load(bundle / "outputs.json.gz")
    report = score(root, bundle, ARMS, ids=ids, candidate="second_pass")
    delta = Counter()
    changes = []
    for i in ids:
        doc = docs[int(i)]
        first, gold = fact_sets(doc, fresh["first_pass"][i]["triples"], "source")
        second, _ = fact_sets(doc, fresh["second_pass"][i]["triples"], "source")
        assert first <= second
        trace = fresh["second_pass"][i]["trace"]
        shortlist = {p.rsplit("/", 1)[-1] for p in trace["shortlist"]}
        assert len(shortlist) == len(trace["shortlist"]) == 12
        delta.update({k: trace[k] for k in ("proposed", "located", "accepted")})
        delta["documents_with_additional_matches"] += bool((second - first) & gold)
        delta["additional_predictions"] += len(second - first)
        delta["additional_matches"] += len((second - first) & gold)
        delta["missing_gold_in_shortlist"] += sum(
            p in shortlist for _, p, _ in gold - first
        )
        delta["missing_gold"] += len(gold - first)
        seen = set(first)
        for t in fresh["second_pass"][i]["triples"]:
            (k,) = fact_sets(doc, [t], "source")[0]
            if k not in seen:
                seen.add(k)
                changes.append(
                    {"document": i, "triple": t, "reference_match": k in gold}
                )
    assert len(changes) == delta["additional_predictions"]
    assert sum(row["reference_match"] for row in changes) == delta["additional_matches"]
    report["increment"] = dict(delta)
    previous = load(PRIOR / "outputs.json.gz")["compact"]
    dev = load(bundle / "development.json.gz")
    ledger = []
    for r in misses():
        i = r["document"]
        k = tuple(r["gold"])
        result = dev[i]
        after, _ = fact_sets(
            docs[int(i)], graph_rows(result["abox"]["individuals"]), "source"
        )
        before, _ = fact_sets(docs[int(i)], previous[i]["triples"], "source")
        assert k not in before
        ledger.append(
            {
                "doc": i,
                "title": r["title"],
                "gold": k,
                "property": r["property"],
                "direct_evidence": r["direct_claims"][0],
                "other_properties_for_pair_in_raw": r["compact"][
                    "same_pair_other_properties_in_raw"
                ],
                "property_present_in_raw": r["compact"]["same_property_in_raw"],
                "shortlisted": k[1]
                in {u.rsplit("/", 1)[-1] for u in result["trace"]["shortlist"]},
                "recovered": k in after,
            }
        )
    assert len(ledger) == 15
    report["development"] = {
        "misses": len(ledger),
        "shortlisted": sum(r["shortlisted"] for r in ledger),
        "recovered": sum(r["recovered"] for r in ledger),
    }
    save(bundle / "scores.json", report)
    save(bundle / "misses.json", ledger)
    save(bundle / "additions.json", changes)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--run", type=Path, default=RUN)
    p.add_argument("--bundle", type=Path, default=BUNDLE)
    p.add_argument("--prepare", action="store_true")
    p.add_argument("--collect", action="store_true")
    a = p.parse_args()
    if a.prepare:
        prepare_panels(a.root, a.run, a.bundle)
    else:
        if a.collect:
            collect(a.run, a.bundle)
        evaluate(a.root, a.bundle)
