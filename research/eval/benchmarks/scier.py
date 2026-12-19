"""Prepare and score the SciER document graph task. Uses the Python standard library."""
import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import random
from statistics import median
import re
from urllib.request import urlopen

REVISION = "db347813de379eb200e0813bbfee350d67e7c701"
ROOT = Path("research/eval/results/scier")
SPLITS = ("test", "test_ood")
RELATIONS = ["Benchmark-For", "Compare-With", "Evaluated-With", "Part-Of", "SubClass-Of",
             "SubTask-Of", "Synonym-Of", "Trained-With", "Used-For"]
TYPES = ["Method", "Task", "Dataset"]


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    tmp.replace(path)


def load(path):
    return json.loads(path.read_text())


def norm(text):
    return " ".join(text.casefold().split())


def key(triple):
    if len(triple) != 3 or not all(isinstance(s, str) and s.strip() for s in triple):
        raise ValueError(f"Invalid typed triple {triple}")
    return tuple(map(norm, triple))


def prepare(root):
    checksums = {}
    learned = set()
    for split in ("train", *SPLITS):
        url = f"https://raw.githubusercontent.com/edzq/SciER/{REVISION}/SciER/LLM/{split}.jsonl"
        with urlopen(url, timeout=60) as response:
            raw = response.read()
        checksums[split] = sha256(raw).hexdigest()
        grouped = defaultdict(list)
        for line in raw.splitlines():
            row = json.loads(line)
            if split == "train":
                learned.update(tuple(t) for t in row["rel_plus"])
            else:
                grouped[str(row["doc_id"])].append(row)
        if split == "train":
            continue
        assert len(grouped) == (10 if split == "test" else 6)
        for doc, rows in grouped.items():
            if not re.fullmatch(r"[\w.-]+", doc) or doc in (".", ".."):
                raise ValueError(f"Unsafe document ID: {doc}")
            sentences = [r["sentence"] for r in rows]
            reference = [r["rel_plus"] for r in rows]
            save(root / "inputs" / split / f"{doc}.json", {"id": doc, "sentences": sentences})
            save(root / "reference" / split / f"{doc}.json", reference)
    save(root / "training-triples.json", sorted(learned))
    save(root / "dataset.json", {"revision": REVISION, "sha256": checksums,
                                  "types": TYPES, "relations": RELATIONS})


def dictionary(root):
    # Retrieve a known training triple only if both complete argument strings
    # occur in one source sentence. Test labels are unavailable to this baseline.
    index = defaultdict(list)
    for t in load(root / "training-triples.json"):
        subject, obj = [norm(t[i].rsplit(":", 1)[0]) for i in (0, 2)]
        if subject and obj:
            index[subject.split()[0]].append((subject, obj, t))
    for split in SPLITS:
        for path in sorted((root / "inputs" / split).glob("*.json")):
            pred = []
            for sent in load(path)["sentences"]:
                padded = f" {norm(sent)} "
                for tok in set(padded.split()):
                    for subject, obj, t in index[tok]:
                        if f" {subject} " in padded and f" {obj} " in padded:
                            pred.append({"triple": t, "quotes": [sent]})
            save(root / "dictionary" / split / path.name, {"status": "ok", "facts": pred})


def prf(counts):
    tp, predicted, gold = counts
    return {"tp": tp, "predicted": predicted, "gold": gold,
            "precision": tp / predicted if predicted else 0,
            "recall": tp / gold if gold else 0,
            "f1": 2 * tp / (predicted + gold) if predicted + gold else 0}


def score_doc(sentences, labels, output):
    if len(sentences) != len(labels):
        raise ValueError("Reference sentence count mismatch")
    gold = defaultdict(set)
    for i, rows in enumerate(labels):
        for row in rows:
            gold[key(row)].add(i)
    predicted = defaultdict(set)
    for fact in output["facts"]:
        found = predicted[key(fact["triple"])]
        for quote in fact["quotes"]:
            if not quote.strip():
                continue
            hits = [i for i, s in enumerate(sentences) if norm(quote) in norm(s)]
            if len(hits) == 1:
                found.add(hits[0])
    def counts(p, g):
        return [len(p & g), len(p), len(g)]
    p, g = set(predicted), set(gold)
    supported = sum(bool(gold[t] & predicted[t]) for t in p & g)
    return {"typed": counts(p, g), "source_sentence": [supported, len(p), len(g)],
            "by_relation": {r: counts({t for t in p if t[1] == norm(r)}, {t for t in g if t[1] == norm(r)}) for r in RELATIONS}}


def aggregate(rows):
    return prf([sum(values) for values in zip(*rows)])


def compare(root, arms):
    result = {}
    if len(set(arms)) != len(arms):
        raise ValueError("Duplicate comparison arm")
    for split in SPLITS:
        inputs = sorted((root / "inputs" / split).glob("*.json"))
        if len(inputs) != (10 if split == "test" else 6):
            raise ValueError(f"Prepare the complete {split} split first")
        arm_results = {}
        for arm in arms:
            cases = {}
            failed = []
            elapsed = []
            tokens = []
            for path in inputs:
                pred = load(root / arm / split / path.name)
                if "id" in pred and pred["id"] != path.stem:
                    raise ValueError(f"Prediction belongs to another paper: {path}")
                if "elapsedMs" in pred:
                    elapsed.append(pred["elapsedMs"] / 1000)
                if "usage" in pred:
                    tokens.append(pred["usage"]["inputTokens"] + pred["usage"]["outputTokens"])
                if pred["status"] not in ("ok", "failed"):
                    raise ValueError(f"Unexpected run status {pred['status']}")
                if pred["status"] == "failed":
                    failed.append(path.stem)
                    pred = {"facts": []}
                cases[path.stem] = score_doc(load(path)["sentences"], load(root / "reference" / split / path.name), pred)
            arm_results[arm] = {"completed": len(inputs) - len(failed), "failed": failed,
                                "median_seconds_per_doc": median(elapsed) if elapsed else None,
                                "reported_input_plus_output_tokens": sum(tokens) if tokens else None,
                                **{k: aggregate([v[k] for v in cases.values()]) for k in ("typed", "source_sentence")},
                                "by_relation": {r: aggregate([v["by_relation"][r] for v in cases.values()]) for r in RELATIONS},
                                "cases": cases}
        deltas = {}
        # Always compare each product configuration with its own direct-model arm.
        pairs = [(arms[0], baseline) for baseline in arms[1:]]
        for candidate in arms[1:]:
            if candidate.endswith("/ontolab"):
                baseline = candidate.rsplit("/", 1)[0] + "/direct"
                if baseline in arms:
                    pairs.append((candidate, baseline))
        for candidate, baseline in pairs:
            rng = random.Random(72)
            first, second = [list(arm_results[a]["cases"].values()) for a in (candidate, baseline)]
            diffs = []
            for _ in range(5000):
                idx = rng.choices(range(len(inputs)), k=len(inputs))
                diffs.append(aggregate([first[i]["typed"] for i in idx])["f1"] - aggregate([second[i]["typed"] for i in idx])["f1"])
            diffs.sort()
            deltas[f"{candidate} minus {baseline}"] = {"f1_delta": arm_results[candidate]["typed"]["f1"] - arm_results[baseline]["typed"]["f1"],
                                                     "paired_document_bootstrap_95": [diffs[124], diffs[4874]]}
        result[split] = {"arms": arm_results, "differences": deltas}
    return result


def import_pure(root, directory):
    """Project PURE-format document-offset predictions to the common graph task."""
    for split in SPLITS:
        cases = {p.stem: load(p)["sentences"] for p in (root / "inputs" / split).glob("*.json")}
        seen = set()
        batch = {}
        for line in (directory / f"{split}.jsonl").read_text().splitlines():
            row = json.loads(line)
            doc = str(row["doc_id"] if "doc_id" in row else row["doc_key"])
            # The PLM and LLM releases use different IDs for two OOD papers.
            # Resolve them only when the entire ordered sentence sequence matches.
            source = [norm(" ".join(tokens)) for tokens in row["sentences"]]
            if doc not in cases:
                matches = [k for k, texts in cases.items() if [norm(s) for s in texts] == source]
                if len(matches) == 1:
                    doc = matches[0]
            if doc not in cases or doc in seen:
                raise ValueError(f"Unknown or duplicate prediction document {doc}")
            seen.add(doc)
            sentences = cases[doc]
            if source != [norm(s) for s in sentences]:
                raise ValueError(f"Source text mismatch for {doc}")
            if len(row["predicted_ner"]) != len(sentences) or len(row["predicted_relations"]) != len(sentences):
                raise ValueError(f"Expected a prediction list for each sentence of {doc}")
            offset = 0
            facts = []
            for sent, tokens, ents, rels in zip(sentences, row["sentences"], row["predicted_ner"], row["predicted_relations"]):
                types = {(a, b): label for a, b, label in ents}
                def endpoint(a, b):
                    if not offset <= a <= b < offset + len(tokens):
                        raise ValueError(f"Invalid document-token span in {doc}: {a}, {b}")
                    return " ".join(tokens[a-offset:b-offset+1]) + ":" + types.get((a, b), "UNKNOWN")
                for a, b, c, d, relation in rels:
                    facts.append({"triple": [endpoint(a, b), relation, endpoint(c, d)], "quotes": [sent]})
                offset += len(tokens)
            batch[doc] = {"id": doc, "status": "ok", "facts": facts}
        if seen != set(cases):
            raise ValueError(f"Missing prediction documents in {split}: {sorted(set(cases) - seen)}")
        for doc, data in batch.items():
            save(root / "pure" / split / f"{doc}.json", data)


def check(root):
    # A perfect extractor, abstention and a wrong-direction relation have known scores.
    for split in SPLITS:
        paths = sorted((root / "reference" / split).glob("*.json"))
        if len(paths) != (10 if split == "test" else 6):
            raise ValueError(f"Missing references for {split}")
        for path in paths:
            sentences = load(root / "inputs" / split / path.name)["sentences"]
            labels = load(path)
            oracle = [{"triple": t, "quotes": [sentences[i]]} for i, rows in enumerate(labels) for t in rows]
            tp, predicted, gold = score_doc(sentences, labels, {"facts": oracle})["typed"]
            assert tp == predicted == gold > 0
            assert score_doc(sentences, labels, {"facts": []})["typed"] == [0, 0, gold]
    fact = ["A:Method", "Used-For", "B:Task"]
    sentences = ["A performs B.", "A performs C."]
    labels = [[fact], []]
    def score(f, q):
        return score_doc(sentences, labels, {"facts": [{"triple": f, "quotes": [q]}]})
    assert score(fact[::-1], sentences[0])["typed"] == [0, 1, 1]
    assert score(fact, sentences[1])["source_sentence"] == [0, 1, 1]
    assert score(fact, "A performs")["source_sentence"] == [0, 1, 1]
    assert score(fact, sentences[0])["source_sentence"] == [1, 1, 1]
    print("Validated both complete reference splits and known scorer outcomes.")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=["prepare", "dictionary", "score", "check", "import-pure"])
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--arms", nargs="+", default=["ontolab", "direct", "dictionary"])
    p.add_argument("--predictions", type=Path, help="PURE-format test.jsonl and test_ood.jsonl")
    args = p.parse_args()
    if args.action == "prepare":
        prepare(args.root)
    elif args.action == "import-pure":
        if not args.predictions:
            p.error("--predictions is required for import-pure")
        import_pure(args.root, args.predictions)
    elif args.action == "check":
        check(args.root)
    elif args.action == "dictionary":
        dictionary(args.root)
    else:
        results = compare(args.root, args.arms)
        save(args.root / ("scores-" + "-".join(a.replace("/", "_") for a in args.arms) + ".json"), results)
        for split, result in results.items():
            for arm, metrics in result["arms"].items():
                print(split, arm, metrics["typed"], "completed", metrics["completed"])
