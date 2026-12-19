"""Trace the quote-repair run's direct-only reference hits and score the coverage experiment."""

import argparse
from collections import Counter
from pathlib import Path

from redocred import ROOT, HASHES, digest, fact_sets, load, save
from redocred_domain_loss import stage_rows
from redocred_token_audit import pack, score
from redocred_trace import graph_rows

BUNDLE = Path("research/benchmarks/releases/luna-extraction-recall")
ORIGINAL = Path("research/benchmarks/releases/luna-quote-repair")
RUN = Path("research/eval/results/luna-extraction-recall")
PREVIOUS_RUN = Path("research/eval/results/luna-quote-repair/compact")
ARMS = ("direct", "control", "compact")


def canonical_rows(graph):
    nodes = {n["id"]: n.get("label") or n["id"] for n in graph["individuals"]}
    return [
        (nodes[n["id"]], e["propUri"].rsplit("/", 1)[-1], nodes[e["targetId"]])
        for n in graph["individuals"]
        for e in n.get("objectProperties", [])
    ]


def collect(run, bundle):
    pack(run, bundle, ARMS)
    cases = load(bundle / "outputs.json.gz")["compact"]
    stages = {"original": {}, "control": {}, "compact": {}}
    for arm in stages:
        for i in cases:
            base = PREVIOUS_RUN if arm == "original" else run / arm
            r = load(base / "source-fixes/luna/full" / (i + ".json"))
            if arm == "original":
                stages[arm][i] = {
                    k: graph_rows(g["individuals"]) for k, g in r["stages"].items()
                }
            else:
                stages[arm][i] = stage_rows(r)
                stages[arm][i]["raw_records"] = r["stages"]["raw"]["relations"]
                stages[arm][i]["repaired_canonical"] = canonical_rows(
                    r["stages"]["repaired"]
                )
    save(bundle / "stages.json.gz", stages)


def audit(root, bundle):
    assert digest(root / "properties.json") == HASHES["properties"]
    scores = score(root, bundle, ARMS)
    save(bundle / "scores.json", scores)
    original = load(ORIGINAL / "outputs.json.gz")
    fresh = load(bundle / "outputs.json.gz")
    stages = load(bundle / "stages.json.gz")
    docs, props = load(root / "test.json"), load(root / "properties.json")
    ledger = []
    overlap = Counter()
    sequence = ("raw", "assembled", "conformed", "repaired", "final")
    transitions = {arm: Counter() for arm in ("control", "compact")}
    for i, original_direct in original["direct"].items():
        doc = docs[int(i)]

        def keys(rows):
            return fact_sets(doc, rows, "source")[0]

        direct, gold = fact_sets(doc, original_direct["triples"], "source")
        product = original["compact"][i]
        final = keys(product["triples"])
        canonical = keys(canonical_rows(product["evidence"]))
        lost = (direct & gold) - final
        overlap.update(
            {
                "shared": len(final & direct & gold),
                "direct_only": len(lost),
                "ontolab_only": len((final & gold) - direct),
            }
        )
        posted = {stage: keys(rows) for stage, rows in stages["original"][i].items()}
        observed = {
            arm: {
                k: keys(rows)
                for k, rows in stages[arm][i].items()
                if k != "raw_records"
            }
            for arm in ("control", "compact")
        }
        for arm, values in observed.items():
            assert values["final"] == keys(fresh[arm][i]["triples"])
            for left, right in zip(sequence, sequence[1:]):
                transitions[arm][f"{left}_to_{right}_lost"] += len(
                    (values[left] - values[right]) & gold
                )
                transitions[arm][f"{left}_to_{right}_gained"] += len(
                    (values[right] - values[left]) & gold
                )
        for h, p, t in sorted(lost):
            key = (h, p, t)
            others = sorted(
                {r for a, r, b in final | canonical if a == h and b == t and r != p}
            )
            row = {
                "document": i,
                "title": doc["title"],
                "gold": [h, p, t],
                "property": props[p]["name"],
                "direct_claims": [
                    f
                    for f in original_direct["evidence"]
                    if key in keys([(f["subject"], f["property"], f["object"])])
                ],
                "original_graph_signal": "named endpoints match"
                if key in canonical
                else "same endpoints with different property"
                if others
                else "missing directed pair",
                "other_properties": others,
                "original_stages_with_match": [
                    k for k, v in posted.items() if key in v
                ],
                "fresh_direct_match": key in keys(fresh["direct"][i]["triples"]),
            }
            for arm, values in observed.items():
                present = [k for k in sequence if key in values[k]]
                outcome = (
                    "recovered"
                    if "final" in present
                    else "lost after " + present[-1]
                    if present
                    else "named endpoints match"
                    if key in values["repaired_canonical"]
                    else "absent as scored in raw and downstream"
                )
                row[arm] = {
                    "stages_with_match": present,
                    "outcome": outcome,
                    "same_property_in_raw": any(r == p for _, r, _ in values["raw"]),
                    "same_pair_other_properties_in_raw": sorted(
                        {r for a, r, b in values["raw"] if a == h and b == t and r != p}
                    ),
                }
            ledger.append(row)
    summary = {
        "original_overlap": dict(overlap),
        "reference_matches_by_transition": transitions,
        "documents_with_misses": len({r["document"] for r in ledger}),
        "original_graph_signals": dict(
            Counter(r["original_graph_signal"] for r in ledger)
        ),
        "original_post_review_hits": sum(
            bool(r["original_stages_with_match"]) for r in ledger
        ),
        "fresh_direct_repeats": sum(r["fresh_direct_match"] for r in ledger),
        "repeat_outcomes": {
            arm: dict(Counter(r[arm]["outcome"] for r in ledger))
            for arm in ("control", "compact")
        },
    }
    save(bundle / "misses.json", ledger)
    save(bundle / "diagnosis.json", summary)
    return summary


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--collect", action="store_true")
    p.add_argument("--run", type=Path, default=RUN)
    p.add_argument("--bundle", type=Path, default=BUNDLE)
    p.add_argument("--root", type=Path, default=ROOT)
    args = p.parse_args()
    if args.collect:
        collect(args.run, args.bundle)
    print(audit(args.root, args.bundle))
