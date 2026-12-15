"""Score the blinded AI review experiment on the frozen AutoRE pilot."""

import argparse
from collections import Counter
import random
from statistics import median
from pathlib import Path

from redocred import ROOT, HASHES, digest, fact_sets, load, save
from redocred_timed_review import ARMS, BUNDLE, RUN, valid_span

ASSESSORS = ("assess-61", "assess-62")
MODES = (*ARMS, *ASSESSORS)
VERDICTS = ("supported", "unsupported", "unclear")


def check_receipt(receipt, mode, study, doc_id, cards, variant):
    if (receipt["fingerprint"], receipt["mode"], receipt["id"]) != (
        study["fingerprint"],
        mode,
        doc_id,
    ) or [r["id"] for r in receipt["rows"]] != cards:
        raise ValueError(f"Stale or incomplete receipt for {mode}/{doc_id}")
    (call,) = receipt["calls"]
    expected_tool = "review_claims" if mode in ARMS else "adjudicate_claims"
    expected_model = {
        "assess-61": "gpt-6.1-sol",
        "assess-62": "gpt-6.2-sol",
    }.get(mode, "gpt-6.2-sol" if variant else "gpt-6-luna")
    expected_effort = "xhigh" if variant and mode in ARMS else "low"
    assert receipt["model"] == expected_model
    assert receipt.get("reasoningEffort", "low") == expected_effort
    assert call["tool"] == expected_tool and call["usage"] == receipt["usage"]
    assert all(r["verdict"] in VERDICTS for r in receipt["rows"])


def total_tokens(usage):
    return usage["input_tokens"] + usage["output_tokens"]


def evaluate(root, run, bundle, collect, variant=None):
    study = load(run / "study.json")
    manifest = load(bundle / "manifest.json")
    frozen = load(bundle / "packet-inputs.json.gz")
    ids = manifest["sample"]
    assert len(set(ids)) == 6 and set(ids) == set(study["docs"])
    assert all(
        digest(root / (name + ".json")) == checksum for name, checksum in HASHES.items()
    )
    corpus = load(root / "test.json")
    suffix = "-" + variant if variant else ""
    output = bundle / ("ai-receipts" + suffix + ".json.gz")
    if collect:
        receipts = {
            mode: {
                i: load(run / ("ai-review" + suffix) / mode / (i + ".json"))
                for i in ids
            }
            for mode in MODES
        }
        save(output, receipts)
    else:
        receipts = load(output)
    counts = {arm: {} for arm in ARMS}
    agreement = Counter()
    by_mode_usage = {mode: Counter() for mode in MODES}
    article_rows = {}
    for i in ids:
        doc = study["docs"][i]
        cards = [c["id"] for c in doc["cards"]]
        for mode, group in receipts.items():
            check_receipt(group[i], mode, study, i, cards, variant)
            by_mode_usage[mode].update(group[i]["usage"])
        article_rows[i] = {
            arm: Counter(confirmed=0, incorrect=0, unresolved=0) for arm in ARMS
        }
        assessor_1, assessor_2 = (receipts[m][i] for m in ASSESSORS)
        reference_tri = frozen["claims"][i]["triples"]
        assert len(cards) == len(reference_tri)
        for n, card in enumerate(cards):
            judgements = [r["rows"][n] for r in (assessor_1, assessor_2)]
            labels = {row["verdict"] for row in judgements}
            agreement[next(iter(labels)) if len(labels) == 1 else "disagreement"] += 1
            proposals = [receipts[a][i]["rows"][n] for a in ARMS]
            ranges = sorted(
                {
                    (r["first"], r["last"])
                    for r in proposals
                    if r["verdict"] == "supported"
                }
            )
            assert all(valid_span(list(s), len(doc["sentences"])) for s in ranges)
            for assessment in (assessor_1, assessor_2):
                assert assessment["ranges"][card] == [list(s) for s in ranges]
                assert set(assessment["rows"][n]["sufficient"]) <= set(
                    range(1, len(ranges) + 1)
                )
            pred, gold = fact_sets(corpus[int(i)], [reference_tri[n]], "source")
            in_reference = bool(pred & gold)
            if in_reference:
                agreement["annotated_cards"] += 1
            for arm, review in zip(ARMS, proposals):
                c = article_rows[i][arm]
                c[review["verdict"]] += 1
                if review["verdict"] != "supported":
                    continue
                span = (review["first"], review["last"])
                span_id = ranges.index(span) + 1
                sufficiency = {span_id in row["sufficient"] for row in judgements}
                if labels == {"supported"} and sufficiency == {True}:
                    c["confirmed"] += 1
                    c["confirmed_annotated"] += in_reference
                elif labels == {"unsupported"} or (
                    labels == {"supported"} and sufficiency == {False}
                ):
                    c["incorrect"] += 1
                else:
                    c["unresolved"] += 1
                c["approved_annotated"] += in_reference
                if arm in ("sentence", "ontolab") and doc["cards"][n][arm] == list(
                    span
                ):
                    c["same_as_suggestion"] += 1

    common_card_count = sum(len(d["cards"]) for d in study["docs"].values())
    prep = sum(total_tokens(row["usage"]) for row in frozen["locations"].values())
    assert prep == sum(total_tokens(row) for row in study["metering"].values())
    for arm in ARMS:
        totals = Counter(confirmed=0, incorrect=0, unresolved=0)
        for articles in article_rows.values():
            totals.update(articles[arm])
        assert (
            totals["supported"]
            == totals["confirmed"] + totals["incorrect"] + totals["unresolved"]
        )
        review = total_tokens(by_mode_usage[arm])
        cost = review + (prep if arm == "ontolab" else 0)
        resolved = totals["confirmed"] + totals["incorrect"]
        counts[arm] = {
            **totals,
            "cards": common_card_count,
            "resolved_approval_precision": totals["confirmed"] / resolved
            if resolved
            else None,
            "review_usage": dict(by_mode_usage[arm]),
            "review_tokens": review,
            "tokens_with_prep": cost,
            "confirmed_per_100k_tokens": 100000 * totals["confirmed"] / cost,
            "confirmed_per_100k_review_tokens": 100000 * totals["confirmed"] / review,
            "median_call_seconds": median(
                row["elapsedMs"] for row in receipts[arm].values()
            )
            / 1000,
        }
    deltas = {}
    for control in ("document", "sentence"):
        diffs = [
            article_rows[i]["ontolab"]["confirmed"]
            - article_rows[i][control]["confirmed"]
            for i in ids
        ]
        rng = random.Random(9217)
        draws = sorted(sum(rng.choices(diffs, k=len(ids))) for _ in range(5000))
        deltas[control] = {
            "confirmed_delta": sum(diffs),
            "bootstrap_95_percent": [draws[124], draws[4874]],
        }
    save(
        bundle / ("ai-scores" + suffix + ".json"),
        {
            "conditions": counts,
            "by_document": article_rows,
            "assessor_agreement": dict(agreement),
            "ontolab_minus": deltas,
            "ontolab_quote_prep_tokens": prep,
            "evaluation_only_usage": {
                mode: dict(by_mode_usage[mode]) for mode in ASSESSORS
            },
        },
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--collect", action="store_true")
    p.add_argument("--variant", choices=("sol-xhigh",))
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--run", type=Path, default=RUN)
    p.add_argument("--bundle", type=Path, default=BUNDLE)
    a = p.parse_args()
    evaluate(a.root, a.run, a.bundle, a.collect, a.variant)
