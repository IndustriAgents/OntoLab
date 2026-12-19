"""Audit original direct-only hits and a separately generated instrumented repeat."""
import argparse
from datetime import datetime
from collections import Counter
import re
from pathlib import Path

from redocred import HASHES, ROOT, digest, fact_sets, load, prf, save
from redocred_domain_repeat import RELEASE, TOPICS
from redocred_trace import graph_rows

AUDIT = RELEASE / "luna" / "loss-trace"
STAGES = ("raw", "assembled", "conformed", "repaired", "final")
MONTH = "(?:January|February|March|April|May|June|July|August|September|October|November|December)"
DAY = r"(?:[12][0-9]|3[01]|0?[1-9])"
DATE = rf"(?:{DAY}\s+{MONTH}\s+[0-9]{{4}}|{MONTH}\s+{DAY}\s*,\s*[0-9]{{4}})\b"


def biography_candidates(text, nodes):
    """Diagnose a source-only rule for full dates attached to an existing named person."""
    lead = text.split("(", 1)[0].strip()
    people = [n for n in nodes if n["classUri"].endswith(":PER") and n.get("label") == lead]
    if len(people) != 1:
        return []
    # Only parentheticals immediately following the lead name qualify.
    # An initial parenthetical can supply a transliteration before the dates.
    header = re.match(r"(?:\s*\([^()\n]{1,200}\)){1,2}", text[len(lead):])
    if not header or not re.match(r"\s+(is|was)\s+(a|an|the)\b", text[len(lead) + header.end():], re.I):
        return []
    for group in re.findall(r"\(([^()]*)\)", header.group()):
        birth = re.match(rf"\s*[;,]?\s*(?:(born)\s+)?({DATE})", group, re.I)
        if not birth:
            continue
        death = re.search(rf"\s+[–—-]\s+(?:died\s+)?({DATE})", group[birth.end():], re.I)
        if not birth[1] and not death:
            continue
        def date_value(value):
            parts = " ".join(value.replace(",", " ").split())
            return datetime.strptime(parts, "%d %B %Y" if parts[0].isdigit() else "%B %d %Y")
        try:
            born = date_value(birth[2])
            if death and date_value(death[1]) < born:
                continue
        except ValueError:
            continue
        quote = text[:len(lead) + header.end()]
        rows = [(lead, "P569", birth[2], quote)]
        if death:
            rows.append((lead, "P570", death[1], quote))
        return rows
    return []


def prepare_trace(root, run):
    if digest(root / "test.json") != HASHES["test"] or digest(root / "properties.json") != HASHES["properties"]:
        raise ValueError("Unexpected corpus or property catalogue")
    docs = load(root / "test.json")
    for topic in TOPICS:
        panel = RELEASE / "luna" / topic
        manifest = load(panel / "manifest.json")
        records = load(panel / "candidates.json.gz")
        ids = []
        for i in manifest["sample"]:
            direct = records["direct"][i]["facts"]
            a, gold = fact_sets(docs[int(i)], [(f["subject"], f["property"], f["object"]) for f in direct], "source")
            b, _ = fact_sets(docs[int(i)], records["ontolab"][i]["triples"], "source")
            if (a & gold) - b:
                ids.append(i)
        target = run / topic
        target.mkdir(parents=True, exist_ok=False)
        for name in ("inputs.json", "properties.json"):
            if not (target / name).exists():
                (target / name).symlink_to((root / name).resolve())
        save(target / "selection.json", {i: {"full": list(load(root / "properties.json"))} for i in ids})
        save(target / "manifest.json", {"sample": ids, "k": 24, "sha256": HASHES})


def pack_traces(run, dest):
    traces = {}
    for topic in TOPICS:
        panel = run / topic
        for doc in load(panel / "manifest.json")["sample"]:
            result = load(panel / "review-benchmark/luna/full" / (doc + ".json"))
            if result["status"] != "ok":
                raise ValueError(f"{topic}/{doc}: {result.get('error')}")
            traces[doc] = {k: result[k] for k in ("stages", "triples", "notes", "usage", "elapsedMs")}
    save(dest / "instrumented.json.gz", traces)


def stage_rows(record):
    stages = record["stages"]
    raw = stages["raw"]
    if any(n.get("objectProperties") for n in raw["individuals"]):
        raise ValueError("Unexpected nested raw relations")
    return {"raw": [(r["subject"], r["propUri"].rsplit("/", 1)[-1], r["object"]) for r in raw["relations"]],
            "assembled": graph_rows(stages["assembled"], assembled=True),
            "conformed": graph_rows(stages["conformed"]["individuals"]),
            "repaired": graph_rows(stages["repaired"]["individuals"]), "final": record["triples"]}


def audit(root, dest):
    for k, expected in HASHES.items():
        assert digest(root / (k + ".json")) == expected
    docs = load(root / "test.json")
    props = load(root / "properties.json")
    repeat = load(dest / "instrumented.json.gz")
    ledger, proposals = [], []
    reference_counts = {"original": [0, 0, 0], "biography_replay": [0, 0, 0]}
    overall, seen_ids = Counter(), set()
    for topic in TOPICS:
        panel = RELEASE / "luna" / topic
        manifest = load(panel / "manifest.json")
        for file in ("candidates.json.gz", "ranking-details.json.gz"):
            assert digest(panel / file) == manifest["artifact_sha256"][file]
        records = load(panel / "candidates.json.gz")
        rankings = load(panel / "ranking-details.json.gz")["ontolab"]
        for i, original in records["ontolab"].items():
            doc = docs[int(i)]
            def matches(rows):
                return fact_sets(doc, rows, "source")[0]
            direct = records["direct"][i]["facts"]
            edges, gold = fact_sets(doc, original["triples"], "source")
            cards = [r["card"] for r in rankings if r["card"]["doc"] == i]
            ranked = matches([(c["subject"], c["property"], c["object"]) for c in cards])
            direct_keys = {}
            for f in direct:
                key, = matches([(f["subject"], f["property"], f["object"])])
                direct_keys.setdefault(key, []).append(f)
            lost = sorted((gold & direct_keys.keys()) - edges)
            overall.update({"shared": len(gold & direct_keys.keys() & edges), "direct_only": len(lost),
                            "ontolab_only": len((gold & edges) - direct_keys.keys()),
                            "reference_edges_lost_at_ranking": len((gold & edges) - ranked)})
            nodes = original["abox"]["individuals"]
            keys_by_node = {n["id"]: n.get("label") or n["id"] for n in nodes}
            canonical = matches([(keys_by_node[n["id"]], e["propUri"].rsplit("/", 1)[-1], keys_by_node[e["targetId"]])
                                 for n in nodes for e in n.get("objectProperties", [])])
            text = "\n\n".join(" ".join(s) for s in doc["sents"])
            additional = set()
            for h, p, o, quote in biography_candidates(text, nodes):
                key, = matches([(h,p,o)])
                proposals.append({"domain": topic, "doc": i, "subject": h, "property": p, "object": o, "quote": quote,
                                  "already_matched": key in edges, "reference_match": key in gold,
                                  "original_direct_only": key in lost})
                # Abstain if the existing subject already has a different date for this role.
                if any(s == h and prop == p and value != o for s, prop, value in original["triples"]):
                    proposals[-1]["conflict_abstention"] = True
                    continue
                additional.add(key)
            for name, predicted in [("original", edges), ("biography_replay", edges | additional)]:
                reference_counts[name] = [a + b for a,b in zip(reference_counts[name], (len(predicted & gold),len(predicted),len(gold)))]
            if not lost:
                continue
            seen_ids.add(i)
            observed = stage_rows(repeat[i])
            rerun = {stage: matches(rows) for stage, rows in observed.items()}
            raw_properties = {p for _, p, _ in observed["raw"]}
            for h,r,o in lost:
                key = (h,r,o)
                present = [k for k in STAGES if key in rerun[k]]
                if "final" in present:
                    cause = "recovered_on_repeat"
                elif "raw" not in present:
                    cause = "absent_as_scored_in_raw" if not present else "appeared_later_then_lost"
                else:
                    cause = "lost_after_" + present[-1]
                ledger.append({"domain": topic, "doc": i, "title": doc["title"], "head_cluster": h, "tail_cluster": o,
                               "property": r, "label": props[r]["name"], "direct_claims": direct_keys[key],
                               "original_canonical_labels_match": key in canonical,
                               "original_reverse_same_property": (o,r,h) in edges,
                               "original_same_endpoints_other_properties": sorted(p for x,p,y in edges if x==h and y==o),
                               "original_reverse_endpoints_other_properties": sorted(p for x,p,y in edges if x==o and y==h and p!=r),
                               "repeat_property_in_raw": r in raw_properties, "repeat_stages_with_match": present, "repeat_outcome": cause})
    assert seen_ids == set(repeat)
    summary = {"documents_with_misses": len(seen_ids), **overall, "direct_only_by_domain": dict(Counter(x["domain"] for x in ledger)),
               "repeat_outcomes": dict(Counter(x["repeat_outcome"] for x in ledger)),
               "repeat_matches_by_stage": {k:sum(k in x["repeat_stages_with_match"] for x in ledger) for k in STAGES},
               "biography_replay": {name:prf(counts) for name,counts in reference_counts.items()},
               "new_biography_claims": sum(not p["already_matched"] and not p.get("conflict_abstention") for p in proposals),
               "recovered_direct_only_by_biography_rule":sum(p["original_direct_only"] and not p.get("conflict_abstention") for p in proposals)}
    summary["requested_property_not_emitted_anywhere_in_repeat_document"] = sum(not x["repeat_property_in_raw"] for x in ledger)
    summary["original_graph_signals"] = {
        "canonical_labels_match": sum(x["original_canonical_labels_match"] for x in ledger),
        "reversed_same_property": sum(x["original_reverse_same_property"] for x in ledger),
        "same_order_other_property": sum(bool(x["original_same_endpoints_other_properties"]) for x in ledger),
        "reversed_other_property": sum(bool(x["original_reverse_endpoints_other_properties"]) for x in ledger),
    }
    save(dest / "ledger.json", ledger)
    save(dest / "biography-candidates.json", proposals)
    save(dest / "summary.json", summary)
    return summary


if __name__ == "__main__":
    import json
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--collect", action="store_true")
    parser.add_argument("--prepare", action="store_true")
    parser.add_argument("--run", type=Path, default=Path("research/eval/results/redocred-domain-loss-trace"))
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--dest", type=Path, default=AUDIT)
    args = parser.parse_args()
    if args.prepare:
        prepare_trace(args.root, args.run)
        raise SystemExit(0)
    if args.collect:
        pack_traces(args.run, args.dest)
    print(json.dumps(audit(args.root, args.dest), indent=2))
