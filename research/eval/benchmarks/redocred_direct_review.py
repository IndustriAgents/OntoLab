"""Reproduce the budget-matched direct Luna self-review on the targeted-review panel."""

import argparse
from collections import Counter
from pathlib import Path

from redocred import ROOT, HASHES, digest, fact_sets, load, save
from redocred_token_audit import score

PRIOR = Path("research/benchmarks/releases/luna-targeted-review")
BUNDLE = Path("research/benchmarks/releases/luna-direct-second-pass")
RUN = Path("research/eval/results/luna-direct-second-pass")
ARMS = ("direct_once", "direct_twice", "ontolab_twice")
CAP = 719349


def collect(ids, run, bundle):
    prior = load(PRIOR / "outputs.json.gz")
    arms = {
        "ontolab_twice": prior["second_pass"],
        "direct_once": prior["direct"],
        "direct_twice": {},
    }
    for i in ids:
        edit = load(run / (i + ".json"))
        before = prior["direct"][i]
        removed = set(edit["remove"])
        assert edit["id"] == i and all(
            1 <= idx <= len(before["evidence"]) for idx in removed
        )
        facts = [
            f for idx, f in enumerate(before["evidence"], 1) if idx not in removed
        ] + edit["add"]
        usage = Counter(before["usage"])
        usage.update(edit["usage"])
        arms["direct_twice"][i] = {
            "triples": [[f["subject"], f["property"], f["object"]] for f in facts],
            "evidence": facts,
            "calls": before["calls"] + edit["calls"],
            "usage": dict(usage),
            "edits": {"remove": edit["remove"], "add": edit["add"]},
        }
    save(bundle / "outputs.json.gz", arms)


def evaluate(root, bundle):
    manifest = load(PRIOR / "manifest.json")
    assert manifest["sha256"] == HASHES and all(
        digest(root / (n + ".json")) == v for n, v in HASHES.items()
    )
    ids = manifest["sample"]
    assert len(set(ids)) == len(ids) == 24
    report = score(root, bundle, ARMS, ids=ids, candidate="ontolab_twice")
    rows = load(bundle / "outputs.json.gz")
    prior = load(PRIOR / "outputs.json.gz")
    assert (
        rows["direct_once"] == prior["direct"]
        and rows["ontolab_twice"] == prior["second_pass"]
    )
    docs = load(root / "test.json")
    changes = Counter()
    for i in ids:
        record = rows["direct_twice"][i]
        edits = record["edits"]
        draft = rows["direct_once"][i]["evidence"]
        removed = set(edits["remove"])
        assert all(type(index) is int and 1 <= index <= len(draft) for index in removed)
        recomputed = [f for n, f in enumerate(draft, 1) if n not in removed] + edits[
            "add"
        ]
        assert recomputed == record["evidence"]
        assert [
            [f["subject"], f["property"], f["object"]] for f in recomputed
        ] == record["triples"]
        before, gold = fact_sets(
            docs[int(i)], rows["direct_once"][i]["triples"], "source"
        )
        after, _ = fact_sets(docs[int(i)], rows["direct_twice"][i]["triples"], "source")
        onto, _ = fact_sets(docs[int(i)], rows["ontolab_twice"][i]["triples"], "source")
        changes.update(
            {
                "direct_new": len(after - before),
                "direct_new_matches": len((after - before) & gold),
                "direct_removed": len(before - after),
                "direct_removed_matches": len((before - after) & gold),
                "shared_matches": len(gold & onto & after),
                "only_ontolab": len((onto - after) & gold),
                "only_direct": len((after - onto) & gold),
                "documents_with_more_ontolab_matches": int(
                    len(gold & onto) > len(gold & after)
                ),
                "documents_with_more_direct_matches": int(
                    len(gold & onto) < len(gold & after)
                ),
                "documents_with_equal_match_counts": int(
                    len(gold & onto) == len(gold & after)
                ),
            }
        )
        assert [c["tool"] for c in rows["direct_twice"][i]["calls"]] == [
            "extract_facts",
            "review_direct_facts",
        ]
    arms = report["arms"]
    baseline = arms["direct_once"]["total_tokens"]
    cost = arms["direct_twice"]["total_tokens"]
    assert baseline == 359502 and arms["ontolab_twice"]["total_tokens"] == CAP
    report["budget"] = {
        "panel_ceiling": CAP,
        "direct_remaining_after_first": CAP - baseline,
        "direct_second_pass_tokens": cost - baseline,
        "direct_unused": CAP - cost,
        "direct_completed_within_ceiling": cost <= CAP,
    }
    report["fact_overlap_and_edits"] = dict(changes)
    save(bundle / "scores.json", report)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--collect", action="store_true")
    p.add_argument("--run", type=Path, default=RUN)
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--bundle", type=Path, default=BUNDLE)
    a = p.parse_args()
    if a.collect:
        collect(load(PRIOR / "manifest.json")["sample"], a.run, a.bundle)
    evaluate(a.root, a.bundle)
