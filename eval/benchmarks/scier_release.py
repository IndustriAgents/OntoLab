"""Pack or replay a scored SciER trial using predictions and source sentence IDs."""
import argparse
import csv
import gzip
from hashlib import sha256
import json
from pathlib import Path

from scier import SPLITS, ROOT, compare, load, norm, save


def pack(root, dest, trials, include_mentions=False):
    arms = [f"{trial}/{arm}" for trial in trials for arm in ("ontolab", "direct")] + ["dictionary"]
    if include_mentions:
        arms += [f"{trial}/mentions" for trial in trials]
    scores = compare(root, arms)  # Requires every paper, including explicit failures.
    dest.mkdir(parents=True, exist_ok=True)
    records, runs = [], []
    systems = {}
    for arm in arms:
        source_run = arm.removesuffix("/mentions") + "/ontolab" if arm.endswith("/mentions") else arm
        manifest = load(root / source_run / "run.json") if arm != "dictionary" else {"model": None, "method": "training dictionary"}
        if arm.endswith("/mentions"):
            manifest = {**manifest, "projection": "source mentions", "from_run": source_run}
        system = "Training dictionary"
        if arm != "dictionary":
            model = manifest.get("model", "unspecified")
            system = ("Direct " if arm.endswith("/direct") else "OntoLab + ") + model
            if arm.endswith("/mentions"):
                system += " (source mentions)"
        systems[arm] = system
        runs.append({"run_id": arm, "system": system, **manifest})
        for split in SPLITS:
            for path in sorted((root / "inputs" / split).glob("*.json")):
                output = load(root / arm / split / path.name)
                sentences = [norm(s) for s in load(path)["sentences"]]
                predicted = {}
                for fact in output["facts"]:
                    citations = predicted.setdefault(tuple(fact["triple"]), set())
                    for quote in fact["quotes"]:
                        q = norm(quote)
                        if q:
                            matches = [i for i, s in enumerate(sentences) if q in s]
                            if len(matches) == 1:
                                citations.add(matches[0])
                # Keep the source sentence IDs so a reader can inspect the citations
                # using the upstream text without shipping copies of the papers.
                record = {k: v for k, v in output.items() if k != "facts"}
                record.update(arm=arm, split=split, id=path.stem,
                              predictions=[[list(t), sorted(idx)] for t, idx in sorted(predicted.items())])
                records.append(record)
    bundle = gzip.compress(b"".join((json.dumps(r, separators=(",", ":"), sort_keys=True) + "\n").encode() for r in records), mtime=0)
    (dest / "predictions.jsonl.gz").write_bytes(bundle)
    save(dest / "runs.json", {"trials": trials, "arms": arms, "dataset": load(root / "dataset.json"), "runs": runs,
                              "predictions_sha256": sha256(bundle).hexdigest(),
                              "scorer_sha256": sha256(Path(__file__).with_name("scier.py").read_bytes()).hexdigest()})
    save(dest / "scores.json", scores)
    with (dest / "results.csv").open("w", newline="") as f:
        csvout = csv.writer(f)
        csvout.writerow(["run_id", "system", "benchmark", "split", "metric", "value", "unit", "case_count"])
        for split, result in scores.items():
            for arm, metrics in result["arms"].items():
                n = len(metrics["cases"])
                system = systems[arm]
                for category in ("typed", "source_sentence"):
                    for metric, value in metrics[category].items():
                        unit = "count" if metric in ("tp", "predicted", "gold") else "fraction"
                        csvout.writerow([arm, system, "scier-document-graph", split, category + "." + metric, value, unit, n])
                for metric, unit in (("completed", "papers"), ("median_seconds_per_doc", "seconds"),
                                     ("reported_input_plus_output_tokens", "tokens")):
                    if metrics[metric] is not None:
                        csvout.writerow([arm, system, "scier-document-graph", split, metric, metrics[metric], unit, n])


def replay(root, dest):
    meta = load(dest / "runs.json")
    bundle = (dest / "predictions.jsonl.gz").read_bytes()
    if sha256(bundle).hexdigest() != meta["predictions_sha256"] or load(root / "dataset.json") != meta["dataset"]:
        raise ValueError("Prediction archive or upstream dataset mismatch")
    # Use a fresh directory so a replay cannot replace a live prediction file.
    from tempfile import TemporaryDirectory
    with TemporaryDirectory() as tmp:
        work = Path(tmp)
        for folder in ("inputs", "reference"):
            (work / folder).symlink_to((root / folder).resolve(), target_is_directory=True)
        for line in gzip.decompress(bundle).splitlines():
            r = json.loads(line)
            arm, split, doc = r.pop("arm"), r.pop("split"), r["id"]
            if arm not in meta["arms"] or Path(arm).is_absolute() or ".." in Path(arm).parts or split not in SPLITS or Path(doc).name != doc:
                raise ValueError("Invalid prediction record")
            sentences = load(work / "inputs" / split / (doc + ".json"))["sentences"]
            r["facts"] = [{"triple": t, "quotes": [sentences[i] for i in indices]} for t, indices in r.pop("predictions")]
            save(work / arm / split / (doc + ".json"), r)
        results = compare(work, meta["arms"])
        if results != load(dest / "scores.json"):
            raise ValueError("Replayed scores differ from the release")
    print("Verified both splits, every paper and relation, and all paired intervals.")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=["pack", "replay"])
    p.add_argument("release", type=Path)
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--trials", nargs="+", default=["live-haiku-1", "live-luna-1"])
    p.add_argument("--include-mentions", action="store_true", help="Include the second projection saved by --save-mentions")
    a = p.parse_args()
    if a.action == "pack":
        pack(a.root, a.release, a.trials, a.include_mentions)
    else:
        replay(a.root, a.release)
