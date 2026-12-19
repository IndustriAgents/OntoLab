import json, re, hashlib, subprocess, sys
from pathlib import Path

recovery = "--recovery" in sys.argv
holdout = recovery or "--holdout" in sys.argv
root = Path(
    "output/relations-recovery"
    if recovery
    else "output/relations-holdout"
    if holdout
    else "output/relations"
)
root.mkdir(parents=True, exist_ok=True)
path = root / "dev.json"
if not path.exists():
    path.write_bytes(
        subprocess.check_output(
            [
                "curl",
                "-fsSL",
                "https://raw.githubusercontent.com/tonytan48/Re-DocRED/main/data/dev_revised.json",
            ]
        )
    )
sha = lambda s: hashlib.sha256(s.encode()).hexdigest()
assert (
    hashlib.sha256(path.read_bytes()).hexdigest()
    == "051ee1d057204a5d08ef5502beacdadf191245b5eaf0e29ec2c607cf002c016f"
)


documents = json.loads(path.read_bytes())


def select(seed, previous, sports, education=False):
    pool = sorted(documents, key=lambda d: sha(seed + d["title"]))
    rows = []
    seen = {d["title"] for d in previous}
    topics = [
        ("sports", r"football|league|team|sport|olympic|championship|racer" + sports),
        ("arts", r"film|album|song|band\b|musical|novel"),
        ("geography", r"district|province|municipality|county|village|river|town"),
        (
            "public affairs",
            r"politic|minister|president|election|government|military|\bwar\b",
        ),
    ]
    if education:
        topics[0] = (
            "science and education",
            r"university|research|scientist|engineer|school|professor|science|college|institute|technology",
        )
        topics[0], topics[2] = topics[2], topics[0]
    for domain, pattern in topics:
        n = 0
        for d in pool:
            if (
                d["title"] in seen
                or not re.search(pattern, " ".join(sum(d["sents"][:3], [])), re.I)
                or len(d["vertexSet"]) > 32
            ):
                continue
            rows.append(dict(domain=domain, **d))
            seen.add(d["title"])
            n += 1
            if n == 25:
                break
        assert n == 25, domain
    assert len(rows) == 100

    return rows


previous = select("edges1", [], "")
rows = select("coverage23", previous, r"|player|season|athlete|tournament")


def normalized(d):
    return " ".join(sum(d["sents"], [])).casefold()


if holdout:
    previous += rows
    rows = select("holdout23", previous, "", education=True)
if recovery:
    previous += rows
    seen = {d["title"] for d in previous}
    pool = sorted(documents, key=lambda d: sha("recovery24" + d["title"]))
    rows = []
    for d in pool:
        if d["title"] in seen or len(d["vertexSet"]) > 32:
            continue
        text = " ".join(sum(d["sents"][:3], []))
        topic = next(
            (
                group
                for group, pattern in [
                    ("arts", "film|album|song|band\b|musical|novel|actor|music|artist"),
                    (
                        "public affairs",
                        "politic|minister|president|election|government|military|war",
                    ),
                    (
                        "sports",
                        "football|league|team|sport|olympic|championship|racer|player|season|athlete|tournament",
                    ),
                    (
                        "science and education",
                        "university|research|scientist|engineer|school|professor|science|college|institute|technology",
                    ),
                    (
                        "geography",
                        "district|province|municipality|county|village|river|town",
                    ),
                ]
                if re.search(pattern, text, re.I)
            ),
            "other",
        )
        seen.add(d["title"])
        rows.append(dict(domain=topic, **d))
        if len(rows) == 100:
            break
texts = set(map(normalized, rows))
assert len(texts) == 100 and texts.isdisjoint(map(normalized, previous))
(root / "sample.json").write_text(json.dumps(rows))
if "--train" not in sys.argv:
    sys.exit(0)
train = root / "train.json"
if not train.exists():
    train.write_bytes(
        subprocess.check_output(
            [
                "curl",
                "-fsSL",
                "https://raw.githubusercontent.com/tonytan48/Re-DocRED/main/data/train_revised.json",
            ]
        )
    )
assert (
    hashlib.sha256(train.read_bytes()).hexdigest()
    == "c40a137a1c57f3e2daaf5ebf511eaa1518f9305ffaa3052d46271921a91826f2"
)
