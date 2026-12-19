"""Prepare, package and score the fixed-schema Re-DocRED retrieval benchmark."""
import argparse
from collections import defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import random
import re
import subprocess
from urllib.request import urlopen

from scier import norm, prf

ROOT = Path("research/eval/results/redocred-retrieval")
REV = "ccfb54f5ddf5836027c87badda10f6dfc56efaac"
META = "170b27fc8b7500bb210a407fa8a667fa897da911"
URLS = {
    "test": f"https://raw.githubusercontent.com/tonytan48/Re-DocRED/{REV}/data/test_revised.json",
    "properties": f"https://raw.githubusercontent.com/LiUSemWeb/document-contextualization/{META}/data/re-docred/rel_info_full.json",
}
HASHES = {
    "test": "ea673b7ef91e16510d7eb88863d3903e47318dc5653ef361266f27ae3b84723c",
    "properties": "b539d060cdb2fd00bb19180af0e09d879aafac7d70c7374c14d9de8f442dfd28",
}
MODES = ("embedding", "name", "full")
MODELS = ("haiku", "luna")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load(path):
    data = path.read_bytes()
    return json.loads(gzip.decompress(data) if path.suffix == ".gz" else data)


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.suffix == ".gz":
        raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
        path.write_bytes(gzip.compress(raw, mtime=0))
    else:
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def prepare(root):
    root.mkdir(parents=True, exist_ok=True)
    for name, url in URLS.items():
        path = root / (name + ".json")
        if not path.exists():
            with urlopen(url, timeout=60) as response:
                raw = response.read()
            if hashlib.sha256(raw).hexdigest() != HASHES[name]:
                raise ValueError(f"Checksum mismatch for {url}")
            path.write_bytes(raw)
        if digest(path) != HASHES[name]:
            raise ValueError(f"Checksum mismatch for {path}")
    docs = load(root / "test.json")
    cases = [{"id": str(i), "title": d["title"], "text": "\n\n".join(" ".join(s) for s in d["sents"])}
             for i, d in enumerate(docs)]
    sample = sorted(cases, key=lambda c: hashlib.sha256(("ontolab-properties-v1|" + c["title"]).encode()).hexdigest())[:12]
    save(root / "inputs.json", cases)
    save(root / "manifest.json", {"sources": URLS, "sha256": HASHES, "sample": [c["id"] for c in sample], "k": 24})


def mention_tokens(surface):
    return tuple(re.findall(r"\w+|[^\w\s]", surface.casefold()))


def fact_sets(doc, triples, matching="strict"):
    # Reference aliases are used only here. Unknown or ambiguous names still cost precision.
    aliases = defaultdict(set)
    source_forms = defaultdict(set)
    for i, cluster in enumerate(doc["vertexSet"]):
        for m in cluster:
            start, end = m["pos"]
            span = " ".join(doc["sents"][m["sent_id"]][start:end])
            for surface in (m["name"], span):
                aliases[norm(surface)].add(i)
            if matching == "source":
                tokens = mention_tokens(span)
                source_forms[tokens].add(i)
                if tokens[:1] == ("the",) and len(tokens) > 1:
                    source_forms[tokens[1:]].add(i)
                if start > 0 and doc["sents"][m["sent_id"]][start - 1].casefold() == "the":
                    source_forms[("the",) + tokens].add(i)

    def entity(surface):
        name = norm(surface)
        ids = aliases.get(name, set())
        if matching == "source":
            ids = ids | source_forms.get(mention_tokens(surface), set())
        return next(iter(ids)) if len(ids) == 1 else name

    predicted = {(entity(s), r, entity(o)) for s, r, o in triples}
    gold = {(f["h"], f["r"], f["t"]) for f in doc["labels"]}
    return predicted, gold


def property_metrics(docs, selection, mode, ids):
    hits = retrieved = relevant = available = total = 0
    for i in ids:
        proposed = set(selection[i][mode])
        facts = {(r["h"], r["r"], r["t"]) for r in docs[int(i)]["labels"]}
        properties = {r for _, r, _ in facts}
        hits += len(proposed & properties)
        retrieved += len(proposed)
        relevant += len(properties)
        available += sum(r in proposed for _, r, _ in facts)
        total += len(facts)
    return {**prf([hits, retrieved, relevant]), "available_facts": available, "total_facts": total,
            "fact_coverage": available / total}


def paired_f1(a, b, sample):
    rng = random.Random(72)
    draws = []
    for _ in range(5000):
        ids = rng.choices(sample, k=len(sample))
        scores = [prf(list(map(sum, zip(*(r["cases"][i] for i in ids)))))["f1"] for r in (a, b)]
        draws.append(100 * (scores[0] - scores[1]))
    draws.sort()
    return [100 * (a["f1"] - b["f1"]), draws[124], draws[4874]]


def score(root, bundle, matching=None):
    manifest = load(bundle / "manifest.json")
    matching = matching or manifest.get("primary_entity_matching", "strict")
    if matching not in ("strict", "source"):
        raise ValueError(f"Unknown entity matching policy: {matching}")
    for name, expected in HASHES.items():
        if digest(root / (name + ".json")) != expected or manifest["sha256"][name] != expected:
            raise ValueError(f"Checksum mismatch for {name}")
    for name, expected in manifest["artifacts"].items():
        if digest(bundle / name) != expected:
            raise ValueError(f"Checksum mismatch for {name}")
    docs = load(root / "test.json")
    properties = set(load(root / "properties.json"))
    selection = load(bundle / "selection.json.gz")
    predictions = load(bundle / "predictions.json.gz")
    sample = manifest["sample"]
    assert len(sample) == len(set(sample)) == 12 and set(sample) <= set(selection)
    assert len(docs) == 500 and len(properties) == 96
    assert set(selection) == {str(i) for i in range(len(docs))}
    results = {"properties": {}, "sample_properties": {}, "facts": {}, "paired_f1_points": {}, "correct_fact_overlap": {}}
    for mode in ("embedding", "name", "full", "cosine", "production"):
        for record in selection.values():
            selected = record[mode]
            assert len(set(selected)) == len(selected) and set(selected) <= properties
            if mode != "production":
                assert len(selected) == (len(properties) if mode == "full" else manifest["k"])
        results["properties"][mode] = property_metrics(docs, selection, mode, selection.keys())
        results["sample_properties"][mode] = property_metrics(docs, selection, mode, sample)
    # Keep both selectors on the same resampled documents when estimating the recall gain.
    paired = []
    for i, doc in enumerate(docs):
        gold = {r["r"] for r in doc["labels"]}
        selected = selection[str(i)]
        gain = len(gold.intersection(selected["embedding"])) - len(gold.intersection(selected["name"]))
        paired.append((gain, len(gold)))
    rng = random.Random(72)
    recall_draws = []
    for _ in range(5000):
        gains, denominators = zip(*rng.choices(paired, k=len(paired)))
        recall_draws.append(100 * sum(gains) / sum(denominators))
    recall_draws.sort()
    results["property_recall_gain_points"] = {
        "embedding minus name": [100 * sum(row[0] for row in paired) / sum(row[1] for row in paired),
                                 recall_draws[124], recall_draws[4874]]
    }
    for model in MODELS:
        correct = {}
        for mode in MODES:
            records = predictions[model][mode]
            assert set(records) == set(sample)
            cases, failed, matched = {}, [], set()
            for i, record in records.items():
                assert record["status"] in ("failed", "ok")
                if record["status"] != "ok":
                    failed.append(i)
                triples = record["triples"]
                assert all(t[1] in selection[i][mode] for t in triples)
                assert record["status"] == "ok" or not triples
                proposed, gold = fact_sets(docs[int(i)], triples, matching)
                hits = proposed & gold
                matched.update((i, *fact) for fact in hits)
                cases[i] = [len(hits), len(proposed), len(gold)]
            correct[mode] = matched
            results["facts"][model + "/" + mode] = {**prf(list(map(sum, zip(*cases.values())))), "failed": failed, "cases": cases}
        for baseline in ("name", "full"):
            key = model + "/embedding minus " + baseline
            a, b = (results["facts"][model + "/" + m] for m in ("embedding", baseline))
            results["paired_f1_points"][key] = paired_f1(a, b, sample)
            left, right = correct["embedding"], correct[baseline]
            results["correct_fact_overlap"][key] = {"shared": len(left & right), "embedding_only": len(left - right),
                                                   "baseline_only": len(right - left)}
    return results


def pack(root, bundle):
    manifest = load(root / "manifest.json")
    predictions = {}
    for model in MODELS:
        predictions[model] = {}
        for mode in MODES:
            records = {}
            for i in manifest["sample"]:
                path = Path(model) / mode / (i + ".json")
                first = load(root / path)
                retry = root / "retry" / path
                if first["status"] == "failed" and "timed out" in first["error"] and retry.exists():
                    records[i] = {**load(retry), "previous_attempts": [first]}
                else:
                    records[i] = first
            predictions[model][mode] = records
    save(bundle / "predictions.json.gz", predictions)
    save(bundle / "selection.json.gz", load(root / "selection.json"))
    manifest["artifacts"] = {name: digest(bundle / name) for name in ("selection.json.gz", "predictions.json.gz")}
    sources = ["research/eval/benchmarks/redocred.py", "research/eval/benchmarks/scier.py", "research/eval/benchmarks/redocred-run.ts",
               "server/services/schemaRetrieval.ts", "server/ml/embeddings.ts", "research/eval/archived/extract.ts",
               "server/prompts.ts", "server/schemas.ts", "server/sourceRelations.ts", "research/eval/archived/quoteRepair.ts",
               "server/cli/invoke.ts"]
    manifest.update({"git_base": subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip(),
                     "version": load(Path("package.json"))["version"],
                     "source_sha256": {s: digest(Path(s)) for s in sources},
                     "models": {"haiku": "claude-cli/haiku", "luna": "codex-cli/gpt-6-luna"},
                     "embedder": load(root / "selection-meta.json")["embedder"],
                     "extractor": {"style": "tree", "proposeTerms": False, "requireEvidence": True, "reviewAssertions": True}})
    manifest["primary_entity_matching"] = "source"
    save(bundle / "manifest.json", manifest)
    save(bundle / "scores.json", score(root, bundle))
    save(bundle / "scores-strict.json", score(root, bundle, "strict"))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=["prepare", "pack", "score"])
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--bundle", type=Path, default=ROOT)
    p.add_argument("--matching", choices=["strict", "source"], help="override the bundle’s recorded entity matching policy")
    args = p.parse_args()
    if args.action == "prepare":
        prepare(args.root)
    elif args.action == "pack":
        pack(args.root, args.bundle)
    else:
        print(json.dumps(score(args.root, args.bundle, args.matching), indent=2))
