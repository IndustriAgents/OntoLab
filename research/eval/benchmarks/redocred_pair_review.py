"""Reproduce the fresh-document pair retrieval trial using frozen model outputs."""

import argparse
from collections import Counter
import hashlib
from pathlib import Path

from redocred import ROOT, HASHES, digest, fact_sets, load, save
from redocred_targeted_review import prepare
from redocred_token_audit import score
from redocred_trace import graph_rows

BUNDLE = Path("research/benchmarks/releases/luna-pair-retrieval")
RUN = Path("research/eval/results/luna-pair-retrieval")
ARMS = ("direct_review", "first_pass", "document_review", "pair_review")


def prepare_fresh(root, run, bundle):
    m = load(bundle / "manifest.json")
    previous = load(Path("research/benchmarks/releases/luna-targeted-review/manifest.json"))
    assert set(m["excluded_ids"]) == set(previous["excluded_ids"]) | set(
        previous["sample"]
    )
    docs = load(root / "inputs.json")
    corpus = load(root / "test.json")
    assert len(docs) == len(corpus)
    assert all(
        d
        == {
            "id": str(i),
            "title": c["title"],
            "text": "\n\n".join(" ".join(s) for s in c["sents"]),
        }
        for i, (d, c) in enumerate(zip(docs, corpus))
    )
    seen = {
        d[k].casefold()
        for d in docs
        if d["id"] in m["excluded_ids"]
        for k in ("title", "text")
    }
    panel = []
    for doc in sorted(
        docs,
        key=lambda d: hashlib.sha256((m["salt"] + "|" + d["title"]).encode()).digest(),
    ):
        if any(doc[k].casefold() in seen for k in ("title", "text")):
            continue
        panel.append(doc["id"])
        seen.update(doc[k].casefold() for k in ("title", "text"))
        if len(panel) == 24:
            break
    assert panel == m["sample"] and all(
        digest(root / (n + ".json")) == v for n, v in HASHES.items()
    )
    prepare(run, panel, root, m)


def combined_usage(first, second):
    total = Counter(first["usage"])
    total.update(second["usage"])
    return dict(total)


def collect(run, bundle, include_autore):
    manifest = load(bundle / "manifest.json")
    arms = {k: {} for k in ARMS}
    if include_autore:
        arms["autore"] = {}
    for i in manifest["sample"]:
        filename = i + ".json"
        first = load(run / "source-fixes/luna/full" / filename)
        assert first["status"] == "ok"
        arms["first_pass"][i] = {
            k: first[k] for k in ("triples", "abox", "calls", "usage")
        }
        direct = load(run / "direct-ranked/luna/full" / filename)
        edit = load(run / "direct-review" / filename)
        removed = set(edit["remove"])
        assert all(1 <= n <= len(direct["facts"]) for n in removed)
        facts = [
            f for n, f in enumerate(direct["facts"], 1) if n not in removed
        ] + edit["add"]
        arms["direct_review"][i] = {
            "triples": [[f["subject"], f["property"], f["object"]] for f in facts],
            "evidence": facts,
            "calls": direct["calls"] + edit["calls"],
            "usage": combined_usage(direct, edit),
            "draft": direct["facts"],
            "edits": {k: edit[k] for k in ("remove", "add")},
        }
        for arm, path in (
            ("document_review", "targeted-review"),
            ("pair_review", "pair-review"),
        ):
            result = load(run / path / "luna/full" / filename)
            arms[arm][i] = {
                "triples": graph_rows(result["abox"]["individuals"]),
                "abox": result["abox"],
                "calls": first["calls"] + result["calls"],
                "trace": result["trace"],
                "usage": combined_usage(first, result),
            }
        if include_autore:
            arms["autore"][i] = load(run / "autore" / filename)
    save(bundle / "outputs.json.gz", arms)


def evaluate(root, bundle):
    manifest = load(bundle / "manifest.json")
    ids = manifest["sample"]
    outputs = load(bundle / "outputs.json.gz")
    report = score(root, bundle, tuple(outputs), ids=ids, candidate="pair_review")
    docs = load(root / "test.json")
    coverage = Counter()
    for i in ids:
        doc = docs[int(i)]
        before, gold = fact_sets(doc, outputs["first_pass"][i]["triples"], "source")
        missing = gold - before
        coverage["first_pass_misses"] += len(missing)
        for arm in ("pair_review", "document_review"):
            pred, _ = fact_sets(doc, outputs[arm][i]["triples"], "source")
            assert before <= pred
            for step in ("proposed", "located", "accepted"):
                coverage[arm + "_" + step] += outputs[arm][i]["trace"][step]
            coverage[arm + "_added"] += len(pred - before)
            coverage[arm + "_new_matches"] += len(pred & missing)
        if "autore" in outputs:
            specialist, _ = fact_sets(doc, outputs["autore"][i]["triples"], "source")
            current, _ = fact_sets(
                doc, outputs["document_review"][i]["triples"], "source"
            )
            coverage["matches_shared_by_autore_and_document_review"] += len(
                specialist & current & gold
            )
            coverage["autore_matches_absent_from_document_review"] += len(
                (specialist - current) & gold
            )
        shortlisted = {
            uri.rsplit("/", 1)[-1]
            for uri in outputs["document_review"][i]["trace"]["shortlist"]
        }
        coverage["document_missing_property_hits"] += sum(
            p in shortlisted for _, p, _ in missing
        )
        trace = outputs["pair_review"][i]["trace"]
        names = {e["id"]: e["names"] for e in trace["entities"]}
        probe = [
            [name, "entity", name] for aliases in names.values() for name in aliases
        ]
        found = {s for s, _, _ in fact_sets(doc, probe, "source")[0]}
        candidates = [
            [s, uri.rsplit("/", 1)[-1], o]
            for pair in trace["pairs"]
            for s in names[pair["subjectId"]]
            for o in names[pair["objectId"]]
            for uri in pair["properties"]
        ]
        retrieved = fact_sets(doc, candidates, "source")[0]
        pairs = {(s, o) for s, _, o in retrieved}
        coverage["missing_both_endpoints_found"] += sum(
            s in found and o in found for s, _, o in missing
        )
        coverage["missing_directed_pair_presented"] += sum(
            (s, o) in pairs for s, _, o in missing
        )
        coverage["missing_pair_and_property_presented"] += len(missing & retrieved)
    report["retrieval_and_yield"] = dict(coverage)
    report["luna_common_ceiling"] = manifest["ceiling"]
    report["finished_within_ceiling"] = {
        a: report["arms"][a]["total_tokens"] <= manifest["ceiling"] for a in ARMS
    }
    if "autore" in outputs:
        calls = [c for row in outputs["autore"].values() for c in row["calls"]]
        report["autore_compute"] = {
            "generation_wall_seconds": max(c["finished_unix"] for c in calls)
            - min(c["started_unix"] for c in calls),
            "output_limit_stops": sum(c["stop_type"] == "limit" for c in calls),
            "backend": "llama.cpp CPU, Q6_K Mistral plus three AutoRE adapters",
            "sum_request_seconds": sum(
                row["elapsed_seconds"] for row in outputs["autore"].values()
            ),
        }
    save(bundle / "scores.json", report)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--run", type=Path, default=RUN)
    p.add_argument("--bundle", type=Path, default=BUNDLE)
    p.add_argument("--prepare", action="store_true")
    p.add_argument("--collect", action="store_true")
    p.add_argument("--include-autore", action="store_true")
    args = p.parse_args()
    if args.prepare:
        prepare_fresh(args.root, args.run, args.bundle)
    else:
        if args.collect:
            collect(args.run, args.bundle, args.include_autore)
        evaluate(args.root, args.bundle)
