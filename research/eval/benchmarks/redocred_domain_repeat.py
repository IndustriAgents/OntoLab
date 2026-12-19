"""Prepare, run and replay the fixed three-domain replication of the top-20 pilot."""
import argparse
from pathlib import Path
import hashlib
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor

from redocred import HASHES, digest, load, prepare, save
from redocred_top20 import ARMS, collect, reference_scores, review, score

RELEASE = Path("research/benchmarks/releases/top20-domain-replication")
BASE = Path("research/eval/results/redocred-retrieval")
RUN = Path("research/eval/results/redocred-domain-repeat")
TOPICS = ("geography", "music", "sport")


def prepare_panels(root, release, base, models):
    if not (base / "inputs.json").exists():
        prepare(base)
    if any(digest(base / (key + ".json")) != checksum for key, checksum in HASHES.items()):
        raise ValueError("Unexpected corpus or catalogue")
    docs = load(base / "inputs.json")
    ordered = sorted(docs, key=lambda d: hashlib.sha256(("ontolab-properties-v1|" + d["title"]).encode()).hexdigest())
    eligible = {d["id"]: d["title"] for d in ordered[28:]}
    sample = load(release / "sample.json")
    entries = [row for topic in TOPICS for row in sample[topic]]
    if any(len(sample[t]) != 10 for t in TOPICS) or len({d["id"] for d in entries}) != 30:
        raise ValueError("Expected 30 disjoint cases")
    if any(eligible.get(d["id"]) != d["title"] for d in entries):
        raise ValueError("Document title mismatch or overlap with the original pilot")
    for model in models:
        for topic in TOPICS:
            panel = root / model / topic
            panel.mkdir(parents=True, exist_ok=True)
            ids = [row["id"] for row in sample[topic]]
            manifest = {**load(base / "manifest.json"), "model": model, "sample": ids, "domain": topic}
            if (panel / "manifest.json").exists() and load(panel / "manifest.json") != manifest:
                raise ValueError(f"Different sample already exists in {panel}")
            save(panel / "manifest.json", manifest)
            for name in ("inputs.json", "properties.json"):
                dest = panel / name
                if not dest.exists():
                    dest.symlink_to((base / name).resolve())
            if not (panel / "selection.json").exists():
                save(panel / "selection.json", {d: {"full": list(load(base / "properties.json"))} for d in ids})


def node(script, *args):
    subprocess.run(["node", "--import", "tsx", f"research/eval/benchmarks/{script}.ts", *map(str, args)], check=True)


def extract(root, model):
    # Check provider access with the first real document. Successful output is reused.
    panel = root / model / TOPICS[0]
    first = load(panel / "manifest.json")["sample"][0]
    node("redocred-direct", panel, model, "full", "--rank", first)

    def lane(arm, offset):
        for topic in TOPICS:
            panel = root / model / topic
            ids = load(panel / "manifest.json")["sample"][offset::3]
            if arm == "direct":
                node("redocred-direct", panel, model, "full", "--rank", *ids)
            else:
                flags = [x for i in ids for x in ("--document", i)]
                node("redocred-run", "--root", panel, "--model", model, "--mode", "full", "--review-benchmark", "--yes", *flags)
                for i in ids:
                    output = load(panel / "review-benchmark" / model / "full" / (i + ".json"))
                    if output["status"] != "ok":
                        raise RuntimeError(f"Extraction failed for {topic}/{i}: {output.get('error')}")

    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = [pool.submit(lane, arm, n) for arm in ("direct", "ontolab") for n in range(3)]
        for job in jobs:
            job.result()


def judge(root, model):
    shared = root / "verdicts-gpt-6.1-sol"
    shared.mkdir(parents=True, exist_ok=True)
    for topic in TOPICS:
        panel = root / model / topic
        node("redocred-top20", "rank-audit" if (panel / "queues.json").exists() else "rank", panel)
        dest = panel / shared.name
        if not dest.exists():
            dest.symlink_to(shared.resolve(), target_is_directory=True)
        # A provider timeout is charged to its card by the runner. Resume once on
        # that transient error, retaining the completed verdicts and rankings.
        previous = {f.name: f.stat().st_mtime_ns for f in shared.glob("*.attempts")}
        try:
            node("redocred-top20", "judge", panel, "gpt-6.1-sol")
        except subprocess.CalledProcessError:
            changed = [f for f in shared.glob("*.attempts") if previous.get(f.name) != f.stat().st_mtime_ns]
            if len(changed) != 1 or load(changed[0])[-1]["status"] != 504:
                raise
            node("redocred-top20", "judge", panel, "gpt-6.1-sol")


def archive(root, release, base, model):
    for topic in TOPICS:
        dest = release / model / topic
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(release / "protocol.md", dest / "protocol.md")
        collect(root / model / topic, dest)
        save(dest / "reference-scores.json", reference_scores(dest, base))


def summarize(release, model):
    summary = {}
    for topic in TOPICS:
        panel = release / model / topic
        if digest(release / "protocol.md") != digest(panel / "protocol.md"):
            raise ValueError("Panel protocol mismatch")
        if load(panel / "manifest.json")["sample"] != [d["id"] for d in load(release / "sample.json")[topic]]:
            raise ValueError("Panel sample mismatch")
        result = score(panel)
        summary[topic] = {arm: {**result["budgets"]["180"][arm],
                                "verified_all20": result["budgets"]["all_20"][arm]["unique_supported"],
                                **result["extraction"][arm]} for arm in ARMS}
        records = load(panel / "review.json.gz")
        for arm in ARMS:
            row = summary[topic][arm]
            completed = records["queues"][arm][:row["completed"]]
            for key in ("input_tokens", "output_tokens", "cache_read_input_tokens"):
                row["review_" + key] = sum(records["verdicts"][k]["usage"].get(key, 0) for k in completed)
        # Operational sensitivity only. Primary timings always include failed attempts.
        successful = {**records, "verdicts": {
            k: {**v, "elapsedMs": v["elapsedMs"] - sum(a["elapsedMs"] for a in v.get("failedAttempts", []))}
            for k, v in records["verdicts"].items()}}
        for arm in ARMS:
            summary[topic][arm]["verified_successful_attempt_only_180s"] = review(successful, arm, 180)[1]["unique_supported"]
    summary["total"] = {arm: {k: sum(summary[t][arm][k] for t in TOPICS) for k in (
        "completed", "unique_supported", "verified_all20", "input_tokens", "output_tokens", "cache_read_input_tokens",
        "review_input_tokens", "review_output_tokens", "review_cache_read_input_tokens", "verified_successful_attempt_only_180s")}
        for arm in ARMS}
    return summary


def write_report(release, model, summary):
    names = {"direct": "Direct", "ontolab": "OntoLab", "direct_nli": "Direct + verifier"}
    lines = [f"# {model.title()} source review across three domains", "",
             "Every row uses ten fresh documents, twenty ranked claims, and a 180-second automated review budget. "
             "Input includes reported cache reads. Reranking reuses the direct extraction.", "",
             "| Domain | Workflow | Reviewed in 180 s | Verified in 180 s | Verified in all 20 | All-20 review time | Input tokens | Output tokens | Cached input | Median extraction per doc |",
             "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"]
    notes = []
    for topic in TOPICS:
        panel = release / model / topic
        result = load(panel / "scores.json")
        for arm in ARMS:
            r = summary[topic][arm]
            elapsed = result["budgets"]["all_20"][arm]["elapsed_s"]
            lines.append(f"| {topic.title()} | {names[arm]} | {r['completed']} | {r['unique_supported']} | "
                         f"{r['verified_all20']} | {elapsed:.1f} s | {r['input_tokens']:,} | {r['output_tokens']:,} | "
                         f"{r['cache_read_input_tokens']:,} | {r['median_document_seconds']:.1f} s |")
        overlap = result["budgets"]["180"]["compared_to_direct"]["ontolab"]
        notes.append(f"- Verified fact counts for {topic.lower()} were {overlap['both']} shared, "
                     f"{overlap['other_only']} exclusive to OntoLab’s reviewed prefix and "
                     f"{overlap['direct_only']} exclusive to the direct prefix. "
                     f"[Review scores]({topic}/scores.json) · [Reference scores]({topic}/reference-scores.json) · "
                     f"[Blinded decisions and timings]({topic}/review.json.gz) · [All candidates]({topic}/candidates.json.gz)")
    lines += ["", "## Totals across three separate budgets", "",
              "| Workflow | Verified in 3 × 180 s | Verified in all 60 | Extraction tokens | Reviewer tokens in budget |",
              "| --- | ---: | ---: | ---: | ---: |"]
    for arm in ARMS:
        r = summary["total"][arm]
        lines.append(f"| {names[arm]} | {r['unique_supported']} | {r['verified_all20']} | "
                     f"{r['input_tokens'] + r['output_tokens']:,} | {r['review_input_tokens'] + r['review_output_tokens']:,} |")
    lines += ["", "## All-candidate reference precision and recall", "",
              "Each match requires both endpoint entities and the directed property to match the dataset annotation. "
              "A source-supported claim can be absent from these annotations.", "",
              "| Domain | Workflow | Reference matches | Predictions | Reference facts | Precision | Recall |",
              "| --- | --- | ---: | ---: | ---: | ---: | ---: |"]
    totals = {arm: [0, 0, 0] for arm in ("direct", "ontolab")}
    for topic in (*TOPICS, "total"):
        reference = load(release / model / topic / "reference-scores.json") if topic != "total" else {}
        for arm in totals:
            if topic == "total":
                hits, predictions, gold = totals[arm]
            else:
                hits, predictions, gold = (reference[arm][k] for k in ("tp", "predicted", "gold"))
                totals[arm] = [a + b for a, b in zip(totals[arm], (hits, predictions, gold))]
            lines.append(f"| {topic.title()} | {names[arm]} | {hits} | {predictions} | {gold} | "
                         f"{hits / predictions:.1%} | {hits / gold:.1%} |")
    lines += ["", *notes, "", "[Protocol](../protocol.md) · [Document list](../sample.json) · [Machine-readable summary](summary.json)"]
    (release / model / "README.md").write_text("\n".join(lines) + "\n")


def write_comparison(release):
    lines = ["# Paired source-review results", "",
             "Every domain gets a fresh 180-second review budget and a maximum of 20 claims per workflow.", "",
             "| Extractor | Domain | Direct in budget | OntoLab in budget | Direct in all slots | OntoLab in all slots | Direct extraction tokens | OntoLab extraction tokens |",
             "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |"]
    links = []
    sensitivity = []
    for model in ("luna", "haiku"):
        path = release / model / "summary.json"
        if not path.exists():
            lines.append(f"| {model.title()} | Pending | — | — | — | — | — | — |")
            continue
        data = load(path)
        for topic in (*TOPICS, "total"):
            direct, product = (data[topic][arm] for arm in ("direct", "ontolab"))
            tokens = [r["input_tokens"] + r["output_tokens"] for r in (direct, product)]
            lines.append(f"| {model.title()} | {topic.title()} | {direct['unique_supported']} | {product['unique_supported']} "
                         f"| {direct['verified_all20']} | {product['verified_all20']} | {tokens[0]:,} | {tokens[1]:,} |")
            if topic != "total" and any(r["verified_successful_attempt_only_180s"] != r["unique_supported"] for r in (direct, product)):
                sensitivity.append(f"{model.title()} {topic} is sensitive to a reviewer service failure. Counting only the successful "
                                   f"attempt gives {direct['verified_successful_attempt_only_180s']} direct and "
                                   f"{product['verified_successful_attempt_only_180s']} OntoLab facts in 180 seconds. "
                                   f"Without a time cutoff, direct had {direct['verified_all20']} and OntoLab had "
                                   f"{product['verified_all20']} source-supported facts in their top 20.")
        links.append(f"[{model.title()} detailed scorecard]({model}/README.md)")
    lines += ["", *sensitivity, "", " · ".join(links)]
    (release / "results.md").write_text("\n".join(lines) + "\n")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=["prepare", "extract", "judge", "pack", "score"])
    p.add_argument("--model", choices=["luna", "haiku"], required=True)
    p.add_argument("--root", type=Path, default=RUN)
    p.add_argument("--release", type=Path, default=RELEASE)
    p.add_argument("--base", type=Path, default=BASE)
    a = p.parse_args()
    if a.action == "prepare":
        prepare_panels(a.root, a.release, a.base, [a.model])
    elif a.action == "extract":
        extract(a.root, a.model)
    elif a.action == "judge":
        judge(a.root, a.model)
    elif a.action == "pack":
        archive(a.root, a.release, a.base, a.model)
        result = summarize(a.release, a.model)
        save(a.release / a.model / "summary.json", result)
        write_report(a.release, a.model, result)
        write_comparison(a.release)
    else:
        import json
        print(json.dumps(summarize(a.release, a.model), indent=2))
