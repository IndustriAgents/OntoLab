"""Prepare and score the timed AutoRE evidence review pilot."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import unicodedata

from redocred import ROOT, HASHES, digest, load, save

BUNDLE = Path("research/benchmarks/releases/autore-review-pilot")
RUN = Path("research/eval/results/autore-review-pilot")
PRIOR = Path("research/benchmarks/releases/luna-pair-retrieval/manifest.json")
TEMPLATE = Path(__file__).with_name("timed-review.html")
ARMS = ("document", "sentence", "ontolab")
SECONDS = 600
MAX_CITATION_LENGTH = 4
DECISIONS = ("supported", "unsupported", "unclear", "skip")


def hashed(salt, *values):
    return hashlib.sha256("\0".join((salt, *values)).encode()).hexdigest()


def utf16len(text):
    return len(text.encode("utf-16-le")) // 2


def select_claims(run, root):
    manifest = load(BUNDLE / "manifest.json")
    assert manifest == load(run / "manifest.json")
    assert all(
        digest(root / (name + ".json")) == checksum for name, checksum in HASHES.items()
    )
    corpus = load(root / "test.json")
    inputs = {d["id"]: d for d in load(root / "inputs.json")}
    prior = load(PRIOR)
    excluded = set(prior["sample"]) | set(prior["excluded_ids"])
    assert excluded == set(manifest["excluded_ids"])
    seen_titles = {inputs[i]["title"].strip().casefold() for i in excluded}
    seen_texts = {inputs[i]["text"].strip().casefold() for i in excluded}
    selected = []
    for i, d in sorted(
        inputs.items(),
        key=lambda item: hashlib.sha256(
            (manifest["salt"] + "|" + item[0]).encode()
        ).hexdigest(),
    ):
        title, text = d["title"].strip().casefold(), d["text"].strip().casefold()
        if title in seen_titles or text in seen_texts:
            continue
        selected.append(i)
        seen_titles.add(title)
        seen_texts.add(text)
        if len(selected) == 6:
            break
    assert selected == manifest["sample"]
    files = {}
    for i in selected:
        doc = corpus[int(i)]
        assert inputs[i]["title"] == doc["title"] and inputs[i]["text"] == "\n\n".join(
            " ".join(s) for s in doc["sents"]
        )
        autore = load(run / "autore" / (i + ".json"))
        triples = sorted(
            {tuple(t) for t in autore["triples"]},
            key=lambda t: hashed(manifest["salt"], i, *t),
        )
        if not triples:
            raise ValueError(f"No AutoRE predictions for {i}")
        files[i] = {"triples": triples[:10]}
    save(run / "claims.json", files)


def tokens(text):
    return " ".join(
        re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", text).casefold())
    )


def sentence_match(sentences, subject, obj):
    names = [tokens(name) for name in (subject, obj)]
    if not all(names):
        return None
    for width in (1, 2, 3):
        for start in range(len(sentences) - width + 1):
            window = " " + tokens(" ".join(sentences[start : start + width])) + " "
            if all(" " + name + " " in window for name in names):
                return [start + 1, start + width]
    return None


def located_span(quote, sentences):
    # Quote repair copies a contiguous range in the exact inference source.
    offset = 0
    starts = []
    for sentence in sentences:
        starts.append(offset)
        offset += utf16len(sentence) + 2
    raw = "\n\n".join(sentences)
    start = raw.find(quote)
    if start < 0:
        raise ValueError("Locator returned a quote outside the source")
    first = utf16len(raw[:start])
    last = first + utf16len(quote)
    matching = [
        i + 1
        for i, (s, sentence) in enumerate(zip(starts, sentences))
        if s < last and s + utf16len(sentence) > first
    ]
    if not matching:
        raise ValueError("Empty quote window")
    return [matching[0], matching[-1]]


def build_packets(run, root, replay=False):
    manifest = load(BUNDLE / "manifest.json")
    ids = manifest["sample"]
    assert all(
        digest(root / (name + ".json")) == checksum
        for name, checksum in manifest["sha256"].items()
    )
    archive_path = BUNDLE / "packet-inputs.json.gz"
    if replay:
        archive = load(archive_path)
        claims, locations = archive["claims"], archive["locations"]
    else:
        assert manifest == load(run / "manifest.json")
        claims = load(run / "claims.json")
        locations = {i: load(run / "locate" / (i + ".json")) for i in ids}
    corpus = load(root / "test.json")
    docs = {
        i: {
            "title": corpus[int(i)]["title"],
            "sentences": [" ".join(s) for s in corpus[int(i)]["sents"]],
        }
        for i in ids
    }
    props = load(root / "properties.json")
    metering = {}
    for i, doc in docs.items():
        receipt = locations[i]
        triples = claims[i]["triples"]
        (call,) = receipt["calls"]
        if (
            receipt["id"] != i
            or receipt["triples"] != triples
            or call["tool"] != "repair_source_quotes"
            or call["usage"] != receipt["usage"]
        ):
            raise ValueError(f"Stale quote receipt for {i}")
        metering[i] = receipt["usage"]
        doc["cards"] = []
        for n, (s, p, o) in enumerate(triples):
            prop = props[p]
            refs = receipt["graph"]["individuals"][2 * n]["objectProperties"][0].get(
                "evidence", []
            )
            doc["cards"].append(
                {
                    "id": f"{i}-{n + 1}",
                    "subject": s,
                    "relation": prop["name"],
                    "definition": prop["desc"],
                    "object": o,
                    "sentence": sentence_match(doc["sentences"], s, o),
                    "ontolab": located_span(refs[0]["quote"], doc["sentences"])
                    if refs
                    else None,
                }
            )
    blocks = [ids[n : n + 2] for n in range(0, len(ids), 2)]
    study = {
        "protocol": digest(BUNDLE / "protocol.md"),
        "docs": docs,
        "blocks": blocks,
        "metering": metering,
    }
    study["fingerprint"] = hashed(
        study["protocol"],
        digest(TEMPLATE),
        repr((docs, blocks, SECONDS, MAX_CITATION_LENGTH)),
    )
    save(run / "study.json", study)
    template = TEMPLATE.read_text()

    def write_packet(slot, sessions, assessment=False):
        packet = {
            "fingerprint": study["fingerprint"],
            "slot": slot,
            "assessment": assessment,
            "seconds": SECONDS,
            "maxCitation": MAX_CITATION_LENGTH,
            "sessions": [],
        }
        for block, arm in sessions:
            packet["sessions"].append(
                [
                    {
                        "title": docs[i]["title"],
                        "sentences": docs[i]["sentences"],
                        "cards": [
                            {k: v for k, v in card.items() if k not in ARMS}
                            | {"cue": card.get(arm)}
                            for card in docs[i]["cards"]
                        ],
                    }
                    for i in blocks[block]
                ]
            )
        data = json.dumps(packet, ensure_ascii=False).replace("<", "\\u003c")
        path = run / "packets" / (slot + ".html")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(template.replace("/* PACKET */", data))

    for reviewer in range(6):
        write_packet(f"reviewer-{reviewer + 1}", schedule(reviewer))
    for judge in (1, 2):
        write_packet(
            f"assessor-{judge}",
            [(block, "document") for block in range(3)],
            assessment=True,
        )
    if not replay:
        save(archive_path, {"claims": claims, "locations": locations})


def schedule(reviewer):
    order = range(3) if reviewer < 3 else range(2, -1, -1)
    return [((p + 2 * reviewer) % 3, ARMS[(p + reviewer) % 3]) for p in order]


def read_export(path, study, tracks, slot, assessment=False):
    data = load(path)
    if (
        data["fingerprint"] != study["fingerprint"]
        or data["slot"] != slot
        or len(data["sessions"]) != 3
    ):
        raise ValueError(f"Incorrect packet or incomplete session in {path}")
    docs = study["docs"]
    for session, block in zip(data["sessions"], tracks):
        cards = {
            c["id"]: len(docs[d]["sentences"])
            for d in study["blocks"][block]
            for c in docs[d]["cards"]
        }
        decisions = session["decisions"]
        elapsed = session["elapsedMs"]
        if (
            not session["finished"]
            or set(decisions) - cards.keys()
            or not isinstance(elapsed, int)
            or elapsed < 0
            or (
                not assessment
                and (
                    elapsed > SECONDS * 1000
                    or (elapsed < SECONDS * 1000 and set(decisions) != cards.keys())
                )
            )
        ):
            raise ValueError(f"Unfinished session or unknown card in {path}")
        if assessment and (
            set(decisions) != cards.keys()
            or any(v["decision"] == "skip" for v in decisions.values())
        ):
            raise ValueError(f"Missing assessment in {path}")
        for key, row in decisions.items():
            decision = row["decision"]
            if (
                decision not in DECISIONS
                or not isinstance(row["ms"], int)
                or not 0 <= row["ms"] <= elapsed
                or (not assessment and row["ms"] >= SECONDS * 1000)
            ):
                raise ValueError(f"Invalid decision in {path}")
            citation = row["citation"]
            if decision == "supported":
                if not valid_span(citation, cards[key]):
                    raise ValueError(f"Invalid citation in {path}")
            elif citation is not None:
                raise ValueError(f"Unexpected citation in {path}")
    return data["sessions"]


def valid_span(span, length):
    return (
        isinstance(span, list)
        and len(span) == 2
        and all(type(n) is int for n in span)
        and 1 <= span[0] <= span[1] <= length
        and span[1] - span[0] < MAX_CITATION_LENGTH
    )


def check_submissions(run, submissions):
    study = load(run / "study.json")
    pending = []
    invalid = []
    slots = [
        (f"reviewer-{n + 1}", [block for block, _ in schedule(n)], False)
        for n in range(6)
    ] + [(f"assessor-{n}", range(3), True) for n in (1, 2)]
    for slot, blocks, assessment in slots:
        path = submissions / (slot + ".json")
        try:
            read_export(path, study, blocks, slot, assessment=assessment)
        except FileNotFoundError:
            pending.append(slot)
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            invalid.append(slot)
            print(f"{slot} needs attention: {error}")
    print(
        f"{len(slots) - len(pending) - len(invalid)}/{len(slots)} submissions validated"
    )
    if pending:
        print("Awaiting " + ", ".join(pending))
    return not invalid


def score(run, submissions, resolutions):
    study = load(run / "study.json")
    judges = [
        read_export(
            submissions / f"assessor-{j}.json",
            study,
            range(3),
            f"assessor-{j}",
            assessment=True,
        )
        for j in (1, 2)
    ]
    assessed = {}
    resolutions = load(resolutions) if resolutions else {}
    lengths = {
        c["id"]: len(d["sentences"]) for d in study["docs"].values() for c in d["cards"]
    }
    if resolutions.keys() - lengths.keys():
        raise ValueError("Unknown adjudication card")
    disputes = []
    for left, right in zip(*judges):
        for card, a in left["decisions"].items():
            b = right["decisions"][card]
            if card in resolutions:
                label = resolutions[card]["decision"]
                spans = resolutions[card]["citations"]
                if (
                    label not in DECISIONS[:3]
                    or bool(spans) != (label == "supported")
                    or not all(valid_span(s, lengths[card]) for s in spans)
                ):
                    raise ValueError(f"Invalid adjudication override for {card}")
                assessed[card] = (label, spans)
            elif a["decision"] == b["decision"]:
                assessed[card] = (
                    a["decision"],
                    [a["citation"], b["citation"]]
                    if a["decision"] == "supported"
                    else [],
                )
            else:
                disputes.append(card)
    if disputes:
        raise ValueError(
            "Resolve assessor disagreement for " + ", ".join(sorted(disputes))
        )
    results = {
        arm: Counter(reviewed=0, correct=0, incorrect=0, unresolved=0, sessions=0)
        for arm in ARMS
    }
    per_session = []
    for n in range(6):
        slot = f"reviewer-{n + 1}"
        plan = schedule(n)
        sessions = read_export(
            submissions / (slot + ".json"), study, [block for block, _ in plan], slot
        )
        for session, (block, arm) in zip(sessions, plan):
            counts = Counter(
                reviewed=0,
                correct=0,
                incorrect=0,
                unresolved=0,
                sessions=1,
                elapsed_ms=session["elapsedMs"],
            )
            for card, row in session["decisions"].items():
                counts["reviewed"] += row["decision"] != "skip"
                if row["decision"] != "supported":
                    continue
                label, spans = assessed[card]
                start, end = row["citation"]
                right = label == "supported" and any(
                    start <= a <= b <= end for a, b in spans
                )
                counts[
                    "unresolved"
                    if label == "unclear"
                    else "correct"
                    if right
                    else "incorrect"
                ] += 1
            results[arm].update(counts)
            per_session.append(
                {"slot": slot, "block": block + 1, "condition": arm, **counts}
            )
    usage = sum(
        v["input_tokens"] + v["output_tokens"] for v in study["metering"].values()
    )
    output = {"sessions": per_session, "conditions": {}}
    for arm, totals in results.items():
        tokens_used = usage if arm == "ontolab" else 0
        output["conditions"][arm] = {
            **totals,
            "correct_per_10_minutes": totals["correct"] / totals["sessions"],
            "mean_elapsed_seconds": totals["elapsed_ms"] / totals["sessions"] / 1000,
            "incremental_luna_tokens": tokens_used,
            "luna_tokens_per_correct_approval": tokens_used / totals["correct"]
            if totals["correct"]
            else None,
        }
    save(run / "human-results.json", output)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=("select", "pack", "replay", "intake", "score"))
    p.add_argument("--root", type=Path, default=ROOT)
    p.add_argument("--run", type=Path, default=RUN)
    p.add_argument("--submissions", type=Path)
    p.add_argument("--resolutions", type=Path)
    a = p.parse_args()
    if a.action == "select":
        select_claims(a.run, a.root)
    elif a.action in ("pack", "replay"):
        build_packets(a.run, a.root, replay=a.action == "replay")
    elif a.action == "intake":
        if not check_submissions(a.run, a.submissions or a.run / "submissions"):
            p.exit(1)
    else:
        score(a.run, a.submissions or a.run / "submissions", a.resolutions)
