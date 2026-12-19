"""Audit the embedding pilot per reference fact and replay its instrumented second generation."""
import argparse
from collections import Counter, defaultdict
import csv
from pathlib import Path
import re

from redocred import ROOT, MODELS, HASHES, digest, fact_sets, load, norm, save


BUNDLE = Path("research/benchmarks/releases/0.1.0-desktop.5-redocred-retrieval")
# Document-specific readings of surface forms in these outputs. Diagnostic only.
# Values are existing reference mentions. Never credit multiple clusters for one endpoint.
REVIEWED = {
    "426": {"tambon mae chan subdistrict": "Tambon Mae Chan", "mae chan subdistrict": "Tambon Mae Chan",
            "karen state": "Karen State of Burma", "burma (myanmar)": "Myanmar"},
    "350": {"laurence m. keitt": "Laurence Massillon Keitt"},
    "222": {"the legend of zelda series": "The Legend of Zelda"},
    "192": {"sir robert peel": "Robert Peel", "prime minister sir robert peel": "Robert Peel",
            "the honourable sir sidney cornwallis peel": "Sidney Cornwallis Peel",
            "charles spencer , 6th earl spencer": "Charles Spencer"},
    "208": {"commission for environmental cooperation ( cec )": "Commission for Environmental Cooperation",
            "north american agreement on environmental cooperation ( naaec )": "North American Agreement on Environmental Cooperation"},
}
STAGES = ("raw", "assembled", "conformed", "repaired", "final")


def surface_key(s):
    # Preserve punctuation but allow tokenizer spacing around it. Prefer the strict match.
    return re.sub(r"\s*([^\w\s])\s*", r"\1", norm(s).removeprefix("the "))


def resolver(doc, doc_id):
    aliases = defaultdict(set)
    for k, cluster in enumerate(doc["vertexSet"]):
        for m in cluster:
            a, b = m["pos"]
            span = " ".join(doc["sents"][m["sent_id"]][a:b])
            for s in (m["name"], span):
                aliases[norm(s)].add(k)
    tolerant = defaultdict(set)
    for s, clusters in aliases.items():
        tolerant[surface_key(s)].update(clusters)

    def entity(s, reviewed):
        key = norm(s)
        ids = aliases.get(key)
        if reviewed and not ids:
            ids = tolerant.get(surface_key(s))
            if not ids and key in REVIEWED.get(doc_id, {}):
                ids = aliases[norm(REVIEWED[doc_id][key])]
                assert len(ids) == 1
        return next(iter(ids)) if ids and len(ids) == 1 else key

    def triples(rows, reviewed=False):
        result = set()
        for h, r, t in rows:
            # This exact observed claim has an unambiguous antecedent in the preceding sentence.
            if reviewed and doc_id == "192" and (norm(h), r, norm(t)) == ("he", "P241", "british army"):
                h = "Sidney Cornwallis Peel"
            result.add((entity(h, reviewed), r, entity(t, reviewed)))
        return result

    return triples


def graph_rows(nodes, assembled=False):
    index = {n["id"]: n for n in nodes}
    rows = []
    for n in nodes:
        for edge in n.get("objectProperties", []):
            target = index[edge["targetId"]]
            evidence = [edge] if assembled else (edge.get("evidence") or [{}])
            for ref in evidence:
                names = ref.get("mentions", {})
                rows.append([names.get("subject") or n.get("label") or n["id"], edge["propUri"].rsplit("/", 1)[-1],
                             names.get("object") or target.get("label") or target["id"]])
    return rows


def inferred_family_edges(edges, properties):
    # Diagnostic using only direct converses, without transitive or sibling-of-sibling rules.
    converse = {"P22": "P40", "P25": "P40", "P26": "P26", "P3373": "P3373"}
    return {(t, converse[r], h) for h, r, t in edges if r in converse and converse[r] in properties} - edges


def collect(run, bundle):
    ids = load(bundle / "manifest.json")["sample"]
    snapshots = {}
    for model in MODELS:
        snapshots[model] = {}
        for i in ids:
            record = load(run / model / "embedding" / (i + ".json"))
            if record["status"] != "ok":
                raise ValueError(f"Incomplete trace for {model}/{i}")
            st = record["stages"]
            assert not any(n.get("objectProperties") for n in st["raw"]["individuals"])
            rows = st["raw"]["relations"]
            snapshots[model][i] = {
                "raw_records": rows,
                "assembled": graph_rows(st["assembled"], assembled=True),
                "conformed": graph_rows(st["conformed"]["individuals"]),
                "repaired": graph_rows(st["repaired"]["individuals"]),
                "final": record["triples"], "notes": record["notes"], "usage": record["usage"],
            }
    save(bundle / "loss-trace" / "snapshots.json.gz", snapshots)


def diagnose(root, bundle):
    manifest = load(bundle / "manifest.json")
    for filename, expected in manifest["artifacts"].items():
        assert digest(bundle / filename) == expected
    assert digest(root / "test.json") == HASHES["test"]
    docs = load(root / "test.json")
    shortlist = load(bundle / "selection.json.gz")
    original = load(bundle / "predictions.json.gz")
    audit = bundle / "loss-trace"
    snapshots = load(audit / "snapshots.json.gz")
    labels = load(root / "properties.json")
    assert digest(root / "properties.json") == HASHES["properties"]
    ledger = []
    totals = {m: {"original": Counter(), "rerun": Counter(), "strict_stages": Counter(), "reviewed_stages": Counter(),
                  "family_rule_original": Counter(), "family_rule_rerun": Counter()} for m in MODELS}
    for i in manifest["sample"]:
        doc = docs[int(i)]
        eligible = {(r["h"], r["r"], r["t"]) for r in doc["labels"] if r["r"] in shortlist[i]["embedding"]}
        match = resolver(doc, i)
        records = {}
        for h, r, t in sorted(eligible):
            records[h, r, t] = {
                "document": i, "title": doc["title"], "head_id": h, "subject": doc["vertexSet"][h][0]["name"],
                "property": r, "label": labels[r]["name"], "tail_id": t, "object": doc["vertexSet"][t][0]["name"],
            }
        for m in MODELS:
            first = original[m]["embedding"][i]["triples"]
            old_strict, old_reviewed = match(first), match(first, True)
            assert old_strict == fact_sets(doc, first)[0]
            s = snapshots[m][i]
            raw = [(r["subject"], r["propUri"].rsplit("/", 1)[-1], r["object"]) for r in s["raw_records"]]
            rows = {"raw": raw, **{stage: s[stage] for stage in STAGES[1:]}}
            strict = {k: match(v) for k, v in rows.items()}
            reviewed = {k: match(v, True) for k, v in rows.items()}
            for run_name, edges in (("original", old_reviewed), ("rerun", reviewed["final"])):
                added = inferred_family_edges(edges, shortlist[i]["embedding"])
                totals[m]["family_rule_" + run_name].update({"additional_edges": len(added), "reference_matches": len(added & eligible)})
            for k in STAGES:
                totals[m]["strict_stages"][k] += len(eligible & strict[k])
                totals[m]["reviewed_stages"][k] += len(eligible & reviewed[k])
            for fact, row in records.items():
                h, r, t = fact
                first_status = ("strict match" if fact in old_strict else "entity matching" if fact in old_reviewed
                                else "no final match")
                if fact in strict["final"]:
                    status = "strict match"
                elif fact in reviewed["final"]:
                    status = "entity matching"
                elif fact in reviewed["repaired"]:
                    status = "after quote repair"
                elif fact in reviewed["conformed"]:
                    status = "quote repair"
                elif fact in reviewed["assembled"]:
                    status = "graph conformance"
                elif fact in reviewed["raw"]:
                    status = "source assembly"
                elif any(p == r for _, p, _ in raw):
                    status = "other pairs proposed for property"
                else:
                    status = "property never proposed"
                row.update({m+"_original": first_status, m+"_rerun": status,
                            m+"_raw_reversed": (t, r, h) in reviewed["raw"],
                            m+"_raw_other_property_for_pair": any(x == h and z == t and p != r for x,p,z in reviewed["raw"])})
                totals[m]["original"][first_status] += 1
                totals[m]["rerun"][status] += 1
        ledger.extend(records.values())
    assert len(ledger) == 277
    for m in MODELS:
        assert totals[m]["original"]["strict match"] == load(bundle / "scores.json")["facts"][m+"/embedding"]["tp"]
        assert sum(totals[m]["rerun"].values()) == len(ledger)
    with (audit / "facts.csv").open("w", newline="") as out:
        writer = csv.DictWriter(out, fieldnames=ledger[0].keys(), lineterminator="\n")
        writer.writeheader()
        writer.writerows(ledger)
    save(audit / "counts.json", totals)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--collect", type=Path, help="directory with fresh per-model instrumented runs")
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--bundle", type=Path, default=BUNDLE)
    args = p.parse_args()
    if args.collect:
        collect(args.collect, args.bundle)
    diagnose(args.root, args.bundle)
