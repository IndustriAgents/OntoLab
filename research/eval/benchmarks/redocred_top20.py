"""Reproduce the Luna fixed-time review pilot. Only the prepare action downloads inputs."""
import argparse
import hashlib
import json
from pathlib import Path
from statistics import median

from redocred import HASHES, digest, fact_sets, load, paired_f1, prepare, prf, save

BUNDLE = Path("research/benchmarks/releases/luna-top20-source-review")
RUN = Path("research/eval/results/redocred-top20-v1")
ARMS = ("direct", "ontolab", "direct_nli")


def prepare_inputs(root, bundle):
    # Use a fresh directory to protect completed reviews from accidental overwrite.
    if root.exists() and any(root.iterdir()):
        raise ValueError("Choose an empty run directory")
    prepare(root)
    manifest = load(bundle / "manifest.json")
    ordered = sorted(load(root / "inputs.json"), key=lambda d: hashlib.sha256(
        ("ontolab-properties-v1|" + d["title"]).encode()).hexdigest())
    if manifest["sample"] != [d["id"] for d in ordered[18:28]]:
        raise ValueError("The fixed evaluation sample has changed")
    save(root / "manifest.json", manifest)
    full = list(load(root / "properties.json"))
    save(root / "selection.json", {doc: {"full": full} for doc in manifest["sample"]})


def collect(root, bundle):
    queues = load(root / "queues.json")
    verdicts = {key: load(root / "verdicts-gpt-6.1-sol" / (key + ".json")) for key in queues["cards"]}
    manifest = load(root / "manifest.json")
    model = manifest.get("model", "luna")
    models = {"luna": "codex-cli/gpt-6-luna", "haiku": "claude-cli/haiku"}
    manifest.update({
        "extraction_model": models[model], "judge": "codex-cli/gpt-6.1-sol",
        "judge_effort": "low", "nli": queues["nli"], "schema_mode": "full", "property_count": 96,
        "reviewRelationPairs": False, "verifyEvidence": True, "promptStyle": "tree",
        "primary_budget_seconds": 180, "top_k_claims": 20, "protocol_sha256": digest(bundle / "protocol.md"),
    })
    manifest["implementation_sha256"] = {name: digest(Path(name)) for name in [
        "research/eval/benchmarks/redocred-run.ts", "research/eval/benchmarks/redocred-direct.ts", "research/eval/benchmarks/redocred-top20.ts",
        "research/eval/archived/extract.ts", "server/sourceRelations.ts", "server/prompts.ts", "server/schemas.ts",
        "server/services/evidence.ts", "server/services/verification.ts", "server/ml/nli.ts"]}
    candidates = {}
    for arm, path in [("direct", f"direct-ranked/{model}/full"), ("ontolab", f"review-benchmark/{model}/full")]:
        candidates[arm] = {doc: load(root / path / (doc + ".json")) for doc in manifest["sample"]}
    save(bundle / "candidates.json.gz", candidates)
    save(bundle / "review.json.gz", {**queues, "verdicts": verdicts})
    save(bundle / "ranking-details.json.gz", load(root / "ranking-details.json"))
    files = ["candidates.json.gz", "review.json.gz", "ranking-details.json.gz"]
    if (bundle / "reviewer-amendment.md").exists():
        files.append("reviewer-amendment.md")
    partial = root / "verdicts"
    if partial.is_dir():
        save(bundle / "interrupted-review.json.gz", {p.stem: load(p) for p in sorted(partial.glob("*.json"))})
        files.append("interrupted-review.json.gz")
    manifest["artifact_sha256"] = {name: digest(bundle / name) for name in files}
    save(bundle / "manifest.json", manifest)
    save(bundle / "scores.json", score(bundle))


def normalize(entity):
    return " ".join(entity.casefold().split())


def review(bundle, arm, budget):
    facts = set()
    seen_docs = set()
    completed = supported = 0
    elapsed = 0
    for card_id in bundle["queues"][arm]:
        card, judgment = bundle["cards"][card_id], bundle["verdicts"][card_id]
        end = elapsed + judgment["elapsedMs"]
        if budget is not None and end > budget * 1000:
            break
        elapsed = end
        completed += 1
        seen_docs.add(card["doc"])
        if judgment["verified"]:
            supported += 1
            facts.add((card["doc"], card["property"], normalize(judgment["canonicalSubject"]),
                       normalize(judgment["canonicalObject"])))
    return facts, {"completed": completed, "unique_supported": len(facts), "duplicates": supported - len(facts),
                   "unverified": completed - supported, "documents_reviewed": len(seen_docs),
                   "documents_with_verified_facts": len({f[0] for f in facts}), "elapsed_s": round(elapsed / 1000, 3)}


def score(path):
    manifest = load(path / "manifest.json")
    if digest(path / "protocol.md") != manifest["protocol_sha256"]:
        raise ValueError("Protocol checksum mismatch")
    for name, checksum in manifest["artifact_sha256"].items():
        if digest(path / name) != checksum:
            raise ValueError(f"Checksum mismatch for {name}")
    bundle = load(path / "review.json.gz")
    if set(bundle["cards"]) != set(bundle["verdicts"]):
        raise ValueError("Missing or unexpected review")
    for arm in ARMS:
        if len(set(bundle["queues"][arm])) != 20:
            raise ValueError(f"{arm} requires 20 different cards")
    scores = {"candidates": bundle["counts"], "total_blind_reviews": len(bundle["cards"]), "budgets": {}, "extraction": {}}
    for budget in (60, 120, 180, 300, None):
        result, facts = {}, {}
        for arm in ARMS:
            facts[arm], result[arm] = review(bundle, arm, budget)
        result["compared_to_direct"] = {
            arm: {"both": len(facts["direct"] & facts[arm]), "direct_only": len(facts["direct"] - facts[arm]),
                  "other_only": len(facts[arm] - facts["direct"])} for arm in ("ontolab", "direct_nli")}
        scores["budgets"][str(budget) if budget else "all_20"] = result
    for arm in ARMS:
        runs = [r["direct" if arm == "direct_nli" else arm] for r in bundle["runs"]]
        durations = [r["elapsedMs"] / 1000 for r in runs]
        usage = {k: sum(r["usage"].get(k, 0) for r in runs) for k in ("input_tokens", "output_tokens", "cache_read_input_tokens")}
        scores["extraction"][arm] = {**usage, "total_document_seconds": round(sum(durations), 3),
                                     "median_document_seconds": round(median(durations), 3),
                                     "ranking_seconds": round(bundle["rankingMs"][arm] / 1000, 3)}
    return scores


def reference_scores(bundle, root):
    """Secondary analysis of the entire candidate pool using held-out annotations."""
    if digest(root / "test.json") != HASHES["test"]:
        raise ValueError("Unexpected Re-DocRED test file")
    docs = load(root / "test.json")
    candidates = load(bundle / "candidates.json.gz")
    correct = {}
    pools = {}
    out = {}
    for arm, runs in candidates.items():
        correct[arm] = set()
        pools[arm] = {}
        cases = {}
        for doc, run in runs.items():
            triples = run["triples"] if arm == "ontolab" else [
                (f["subject"], f["property"], f["object"]) for f in run["facts"]]
            pred, gold = fact_sets(docs[int(doc)], triples, "source")
            pools[arm][doc] = pred
            hits = pred & gold
            correct[arm].update((doc, *t) for t in hits)
            cases[doc] = [len(hits), len(pred), len(gold)]
        out[arm] = {**prf(list(map(sum, zip(*cases.values())))), "cases": cases}
    out["common_reference_matches"] = len(correct["direct"] & correct["ontolab"])
    out["exclusive_reference_matches"] = {arm: len(correct[arm] - correct[other])
                                           for arm, other in [("direct", "ontolab"), ("ontolab", "direct")]}
    out["paired_f1_delta_points_95pct_bootstrap"] = paired_f1(out["ontolab"], out["direct"], list(candidates["direct"]))
    # Cross-check queue-exclusive claims against all candidates of the opposite workflow.
    records = load(bundle / "review.json.gz")
    comparison = {}
    for arm, other in [("ontolab", "direct"), ("direct", "ontolab")]:
        n = review(records, arm, 180)[1]["completed"]
        rows = []
        for k in records["queues"][arm][:n]:
            if not records["verdicts"][k]["verified"]:
                continue
            c = records["cards"][k]
            triple = (c["subject"], c["property"], c["object"])
            matches, _ = fact_sets(docs[int(c["doc"])], [triple], "source")
            if not matches & pools[other][c["doc"]]:
                rows.append(k)
        comparison[arm] = rows
    out["verified_cards_at_180s_without_alias_match_in_other_full_pool"] = comparison
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "pack", "score", "reference"])
    parser.add_argument("--root", type=Path, default=RUN)
    parser.add_argument("--bundle", type=Path, default=BUNDLE)
    args = parser.parse_args()
    if args.action == "prepare":
        prepare_inputs(args.root, args.bundle)
    elif args.action == "pack":
        collect(args.root, args.bundle)
    elif args.action == "reference":
        print(json.dumps(reference_scores(args.bundle, args.root), indent=2))
    else:
        print(json.dumps(score(args.bundle), indent=2))
