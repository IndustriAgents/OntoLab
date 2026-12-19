"""Pack or replay the paired relation-coverage experiment (run from repository root)."""
import argparse
import hashlib
import json
import re
import shutil
from pathlib import Path
import subprocess

from redocred import ROOT, HASHES, MODELS, digest, fact_sets, load, paired_f1, prf, save
from redocred_trace import BUNDLE as PILOT, graph_rows

BUNDLE = PILOT.parent / "0.1.0-desktop.5-relation-coverage-v15"
RUN = ROOT.parent / "redocred-coverage-v15"


def prepare_run(root, bundle, run):
    manifest = load(bundle / "manifest.json")
    assert digest(root / "test.json") == HASHES["test"] and digest(root / "properties.json") == HASHES["properties"]
    assert digest(bundle / "frozen-responses.json.gz") == manifest["frozen_sha256"]
    run.mkdir(parents=True, exist_ok=False)
    for name in ("inputs.json", "properties.json"):
        shutil.copyfile(root / name, run / name)
    save(run / "selection.json", load(PILOT / "selection.json.gz"))
    settings = load(root / "manifest.json")
    settings["sample"] = manifest["pilot"] + manifest["fresh"]
    save(run / "manifest.json", settings)
    frozen = load(bundle / "frozen-responses.json.gz")
    for model, records in frozen.items():
        for i, stages in records.items():
            save(run / "prior-trace" / model / "embedding" / (i + ".json"), {"stages": stages})


def collect(run, bundle, prior_trace):
    inputs = load(run / "inputs.json")
    ranked = sorted(inputs, key=lambda d: hashlib.sha256(("ontolab-properties-v1|" + d["title"]).encode()).hexdigest())
    ids = [d["id"] for d in ranked[:18]]
    assert load(run / "manifest.json")["sample"] == ids
    assert ids[:12] == load(PILOT / "manifest.json")["sample"]
    assert digest(run / "properties.json") == HASHES["properties"]
    selections = load(PILOT / "selection.json.gz")
    assert load(run / "selection.json") == selections
    prior = load(PILOT / "predictions.json.gz")
    records, reason_input = [], []
    frozen = {model: {} for model in MODELS}
    for model in MODELS:
        for i in ids:
            trial = load(run / "trace" / model / "embedding" / (i + ".json"))
            if trial["status"] != "ok":
                raise ValueError(f"{model}/{i} did not complete")
            first = graph_rows(trial["stages"]["firstAssembly"], assembled=True)
            after = graph_rows(trial["stages"]["assembled"], assembled=True)
            record = {"model": model, "doc": i, "group": "pilot" if i in ids[:12] else "fresh",
                      "properties": selections[i]["embedding"], "first": first, "after_review": after,
                      "final": trial["triples"], "usage": trial["usage"]}
            if i in ids[:12]:
                old = load(prior_trace / model / "embedding" / (i + ".json"))["stages"]
                frozen[model][i] = {k: old[k] for k in ("raw", "assembled")}
                spans = load(run / "span-replay" / model / "embedding" / (i + ".json"))
                record.update(original=prior[model]["embedding"][i]["triples"],
                              frozen_before=graph_rows(spans["before"], assembled=True),
                              frozen_after=graph_rows(spans["after"], assembled=True))
            records.append(record)
            reason_input.append({"triples": record["final"], "properties": record["properties"]})
    reasoned = json.loads(subprocess.check_output(["node", "--import", "tsx", "research/eval/benchmarks/redocred-reason.ts"],
                                                  input=json.dumps(reason_input), text=True))
    assert len(reasoned) == len(records)
    for record, derived in zip(records, reasoned):
        record["inferred"] = derived
    save(bundle / "predictions.json.gz", records)
    save(bundle / "frozen-responses.json.gz", frozen)
    sources = ["server/sourceRelations.ts", "research/eval/archived/relationCoverage.ts", "research/eval/archived/extract.ts",
               "server/prompts.ts", "server/schemas.ts", "server/validation.ts", "research/eval/archived/quoteRepair.ts",
               "research/eval/benchmarks/redocred-run.ts", "research/eval/benchmarks/redocred-reason.ts", "research/eval/benchmarks/redocred.py",
               "research/eval/benchmarks/redocred_coverage.py", "research/benchmarks/tracks/knowledge-graph-extraction/re-docred/family-rules.ttl"]
    save(bundle / "manifest.json", {"test_sha256": HASHES["test"], "properties_sha256": HASHES["properties"],
          "frozen_sha256": digest(bundle / "frozen-responses.json.gz"),
          "pilot": ids[:12], "fresh": ids[12:], "model_ids": load(PILOT / "manifest.json")["models"],
          "predictions_sha256": digest(bundle / "predictions.json.gz"), "source_sha256": {s: digest(Path(s)) for s in sources}})


def validate_source_variants(docs, excluded):
    # Use real annotated occurrences outside the experiment. Keep the expected cluster from
    # the occurrence, irrespective of how either scorer resolves the generated surface.
    counts = {"documents": 0, "strict_unresolved": 0, "source_correct": 0, "source_wrong": 0, "source_unresolved": 0}
    for i, doc in enumerate(docs):
        if str(i) in excluded:
            continue
        counts["documents"] += 1
        probes = set()
        for k, cluster in enumerate(doc["vertexSet"]):
            for m in cluster:
                a, b = m["pos"]
                sentence = doc["sents"][m["sent_id"]]
                span = " ".join(sentence[a:b])
                variants = {re.sub(r"\s+([,.:;!?])", r"\1", span)}
                if a and sentence[a - 1].casefold() == "the":
                    variants.add(sentence[a - 1] + " " + span)
                if sentence[a].casefold() == "the" and a + 1 < b:
                    variants.add(" ".join(sentence[a + 1:b]))
                probes.update((variant, k) for variant in variants if variant != span)
        keys = sorted(probes)
        triples = [(s, str(n), s) for n, (s, _) in enumerate(keys)]
        strict, _ = fact_sets(doc, triples)
        source, _ = fact_sets(doc, triples, "source")
        strict_ids = {n: h for h, n, _ in strict}
        for h, n, _ in source:
            if isinstance(strict_ids[n], int):
                continue
            counts["strict_unresolved"] += 1
            if isinstance(h, str):
                counts["source_unresolved"] += 1
            elif h == keys[int(n)][1]:
                counts["source_correct"] += 1
            else:
                counts["source_wrong"] += 1
    return counts


def score(root, bundle):
    meta = load(bundle / "manifest.json")
    assert digest(root / "test.json") == meta["test_sha256"] == HASHES["test"]
    assert digest(bundle / "predictions.json.gz") == meta["predictions_sha256"]
    docs = load(root / "test.json")
    results = {}
    records = load(bundle / "predictions.json.gz")
    for group in ("pilot", "fresh"):
        for model in MODELS:
            cases = [c for c in records if c["group"] == group and c["model"] == model]
            assert len(cases) == len(meta[group]) and {c["doc"] for c in cases} == set(meta[group])
            for matching in ("strict", "source"):
                scores = {}
                eligible = 0
                for c in cases:
                    doc = docs[int(c["doc"])]
                    stages = {"first": c["first"], "after_review": c["after_review"], "final": c["final"],
                              "with_inference": c["final"] + c["inferred"]}
                    if group == "pilot":
                        stages.update({k: c[k] for k in ("original", "frozen_before", "frozen_after")})
                    for name, rows in stages.items():
                        assert all(r in c["properties"] for _, r, _ in rows)
                        preds, gold = fact_sets(doc, rows, matching)
                        scores.setdefault(name, {})[c["doc"]] = [len(gold & preds), len(preds), len(gold)]
                    eligible += sum(r in c["properties"] for _, r, _ in gold)
                out = {k: {**prf(list(map(sum, zip(*v.values())))), "cases": v} for k, v in scores.items()}
                out["review_minus_first_f1_points"] = paired_f1(out["after_review"], out["first"], meta[group])
                out["eligible_gold"] = eligible
                results["/".join((group, model, matching))] = out
    results["scorer_variant_validation"] = validate_source_variants(docs, set(meta["pilot"] + meta["fresh"]))
    return results


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--prepare-run", type=Path, help="create a new run directory with the frozen sample and selections")
    p.add_argument("--prior-trace", type=Path, help="prior responses for frozen source-assembly replay")
    p.add_argument("--collect", type=Path, help="directory with the live run and frozen span replay")
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--bundle", type=Path, default=BUNDLE)
    args = p.parse_args()
    if args.prepare_run:
        prepare_run(args.root, args.bundle, args.prepare_run)
    elif args.collect:
        collect(args.collect, args.bundle, args.prior_trace or args.collect / "prior-trace")
        save(args.bundle / "scores.json", score(args.root, args.bundle))
    else:
        print(json.dumps(score(args.root, args.bundle), indent=2))
