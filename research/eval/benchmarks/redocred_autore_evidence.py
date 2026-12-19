"""Audit filtered AutoRE predictions against the frozen Re-DocRED panel."""

import argparse
from collections import Counter
import random
from pathlib import Path

from redocred import ROOT, HASHES, digest, fact_sets, load, prf, save

PRIOR = Path("research/benchmarks/releases/luna-pair-retrieval")
BUNDLE = Path("research/benchmarks/releases/autore-evidence")
RUN = Path("research/eval/results/autore-evidence")
STAGES = ("autore", "located", "passes_review", "high_confidence")


def evaluate(root, bundle):
    ids = load(PRIOR / "manifest.json")["sample"]
    assert len(set(ids)) == len(ids) == 24
    assert all(
        digest(root / (name + ".json")) == value for name, value in HASHES.items()
    )
    corpus = load(root / "test.json")
    frozen = load(PRIOR / "outputs.json.gz")
    receipts = load(bundle / "evidence.json.gz")
    assert set(receipts) == set(ids)
    inputs, totals = Counter(), Counter()
    cases = {s: {} for s in STAGES}
    extras = Counter()
    for i in ids:
        doc = corpus[int(i)]
        text = "\n\n".join(" ".join(sent) for sent in doc["sents"]).encode("utf-16-le")
        receipt = receipts[i]
        rows = receipt["rows"]
        assert (
            receipt["id"] == i
            and [r["triple"] for r in rows] == frozen["autore"][i]["triples"]
        )
        (call,) = receipt["calls"]
        assert (
            call["tool"] == "repair_source_quotes" and call["usage"] == receipt["usage"]
        )
        inputs.update(receipt["usage"])
        totals["checker_calls"] += 1
        totals["verifier_ms"] += receipt["verifierMs"]
        totals["nli_nonpadding_input_tokens"] += receipt["localInputTokens"]
        totals["raw_triples"] += len(rows)
        located = []
        passed = []
        high = []
        for r in rows:
            e = r["evidence"]
            if e is None:
                continue
            assert e["status"] == "verified" and e["documentId"] == i
            start, end = r["exactSpan"]
            assert text[start * 2 : end * 2].decode("utf-16-le") == e["quote"]
            assert e["check"]["backend"] == "local-Xenova/nli-deberta-v3-xsmall"
            assert e["check"]["threshold"] == 0.35 and 0 <= e["confidence"] <= 1
            assert bool(e.get("review")) == (e["confidence"] < 0.35)
            located.append(r["triple"])
            if not e.get("review"):
                passed.append(r["triple"])
            if e["confidence"] >= 0.8:
                high.append(r["triple"])
        totals["raw_located_and_nli_scored"] += len(located)
        totals["raw_passed"] += len(passed)
        baseline, gold = fact_sets(doc, frozen["autore"][i]["triples"], "source")
        current, _ = fact_sets(doc, frozen["document_review"][i]["triples"], "source")
        extra = (baseline & gold) - current
        for stage, predictions in zip(
            STAGES, (frozen["autore"][i]["triples"], located, passed, high)
        ):
            pred, _ = fact_sets(doc, predictions, "source")
            assert pred <= baseline
            cases[stage][i] = [len(pred & gold), len(pred), len(gold)]
            extras[stage] += len(pred & extra)

    def metrics(arm, docs):
        return prf(list(map(sum, zip(*(cases[arm][i] for i in docs)))))

    results = {stage: metrics(stage, ids) for stage in STAGES}
    assert [results["autore"][k] for k in ("tp", "predicted", "gold")] == [
        346,
        578,
        895,
    ] and extras["autore"] == 300
    rng = random.Random(9217)
    intervals = {m: [] for m in ("precision", "recall")}
    for _ in range(5000):
        sampled = rng.choices(ids, k=len(ids))
        before, after = [metrics(arm, sampled) for arm in ("autore", "passes_review")]
        for m in intervals:
            intervals[m].append(100 * (after[m] - before[m]))
    prior_tokens = Counter()
    for row in frozen["autore"].values():
        prior_tokens.update(row["usage"])
    report = {
        "metrics": results,
        "extra_matches_retained": dict(extras),
        "cases": cases,
        "paired_delta_points": {
            m: {
                "delta": 100 * (results["passes_review"][m] - results["autore"][m]),
                "document_bootstrap_95pct": [sorted(v)[124], sorted(v)[4874]],
            }
            for m, v in intervals.items()
        },
        "luna_usage": dict(inputs),
        "luna_total_tokens": inputs["input_tokens"] + inputs["output_tokens"],
        "frozen_mistral_usage": dict(prior_tokens),
        "accounting": dict(totals),
    }
    save(bundle / "scores.json", report)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--collect", action="store_true")
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--run", type=Path, default=RUN)
    p.add_argument("--bundle", type=Path, default=BUNDLE)
    a = p.parse_args()
    if a.collect:
        save(
            a.bundle / "evidence.json.gz",
            {
                i: load(a.run / "verify" / (i + ".json"))
                for i in load(PRIOR / "manifest.json")["sample"]
            },
        )
    evaluate(a.root, a.bundle)
