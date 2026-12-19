"""Fit on public training records only."""
from pathlib import Path
import json, re, hashlib, sys
from collections import Counter, defaultdict
import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier

specialist = "--specialist" in sys.argv
recovery = "--recovery" in sys.argv or specialist
holdout = recovery or "--holdout" in sys.argv
root = Path(
    "output/relations-recovery"
    if recovery
    else "output/relations-holdout"
    if holdout
    else "output/relations"
)
read = lambda f: json.loads((root / f).read_bytes())
test = read("sample.json")
props = list(
    json.loads(
        Path(
            "research/benchmarks/tracks/knowledge-graph-extraction/re-docred/candidate-review/schema.json"
        ).read_text()
    )
)
titles = {d["title"] for d in test}
train = [
    d
    for d in read("train.json")
    if d["title"] not in titles and len(d["vertexSet"]) <= 40
]


def normalized(d):
    return " ".join(sum(d["sents"], [])).casefold()


assert set(map(normalized, train)).isdisjoint(map(normalized, test))
train.sort(key=lambda d: hashlib.sha256(d["title"].encode()).digest())
fit, valid = train[:-300], train[-300:]


def kind(e):
    return e[0]["type"]


def name(e):
    return e[0]["name"].lower().strip()


types = ["PER", "ORG", "LOC", "TIME", "MISC", "NUM"]


def labels(d):
    return {(l["h"], l["r"], l["t"]) for l in d["labels"] if l["r"] in props}


# Learn allowed type pairs and country names from a disjoint vocabulary split.
pairs = defaultdict(Counter)
countries = Counter()
for doc in fit[:600]:
    ents = doc["vertexSet"]
    for h, r, t in labels(doc):
        pairs[kind(ents[h]), kind(ents[t])][r] += 1
        if r in ("P17", "P27", "P495"):
            countries[name(ents[t])] += 1
profile = [
    dict(
        head=a,
        tail=b,
        property=r,
        **({"frequency": n / sum(c.values())} if holdout else {})
    )
    for (a, b), c in pairs.items()
    for r, n in sorted(c.items())
    if n >= 2
]
(root / "profile.json").write_text(json.dumps(profile))
allowed = defaultdict(list)
for row in profile:
    allowed[row["head"], row["tail"]].append(row["property"])


def features(d):
    ents = d["vertexSet"]
    counts = Counter(map(kind, ents))

    def info(e):
        text = name(e)
        return [
            types.index(kind(e)),
            counts[kind(e)],
            len(e),
            e[0]["sent_id"],
            countries[text],
            len(text.split()),
            int(
                bool(
                    re.search(
                        r"county|province|district|state|region|oblast|city|municipality",
                        text,
                    )
                )
            ),
            int(bool(re.search(r"ian$|ese$|ish$|an$", text))),
        ]

    meta = list(map(info, ents))
    mentions = [{m["sent_id"] for m in e} for e in ents]
    country_count = sum(bool(countries[name(e)]) for e in ents)
    contexts = [" ".join(s).casefold() for s in d["sents"]]
    for h, a in enumerate(ents):
        for t, b in enumerate(ents):
            rs = allowed[kind(a), kind(b)]
            if h == t or not rs:
                continue
            if specialist and not any(r not in ("P17", "P131", "P150") for r in rs):
                continue
            dist, x, y = min(
                (
                    (
                        abs(i["sent_id"] - j["sent_id"]) * 1000
                        + abs(i["pos"][0] - j["pos"][0]),
                        i,
                        j,
                    )
                    for i in a
                    for j in b
                ),
                key=lambda z: z[0],
            )
            sent = d["sents"][x["sent_id"]]
            start, end = sorted([x["pos"][0], y["pos"][0]])
            between = " ".join(sent[start:end]).lower() if dist < 1000 else ""
            cues = [
                int(w in between)
                for w in [
                    " in ",
                    " of ",
                    " by ",
                    " and ",
                    ",",
                    "born",
                    "played",
                    "released",
                    "from",
                    "album",
                ]
            ]
            base = [h, t, t - h, dist, len(ents), *meta[h], *meta[t], *cues]
            if holdout:
                # The closest pair alone misses repeated mentions and intervening alternatives.
                shared = mentions[h] & mentions[t]
                context = contexts[x["sent_id"]] + " " + contexts[y["sent_id"]]
                base.extend(
                    [
                        len(shared),
                        len(mentions[h]),
                        len(mentions[t]),
                        country_count,
                        y["sent_id"] - x["sent_id"],
                        y["pos"][0] - x["pos"][0],
                        sum(
                            int(min(h, t) < k < max(h, t) and kind(e) == kind(b))
                            for k, e in enumerate(ents)
                        ),
                        int(name(b) in name(a)),
                        int(name(a) in name(b)),
                        *[
                            int(w in context)
                            for w in (
                                "born",
                                "died",
                                "located",
                                "released",
                                "film",
                                "album",
                                "band",
                                "singer",
                                "founded",
                                "university",
                                "district",
                                "province",
                                "government",
                                "capital",
                                "member",
                                "married",
                                "served",
                            )
                        ],
                    ]
                )
            if specialist:
                # Endpoint-local signals distinguish a nearby date, organization or
                # work from unrelated mentions sharing the same paragraph.
                for m in (x, y):
                    i, j = m["pos"]
                    words = d["sents"][m["sent_id"]]
                    window = " ".join(words[max(0, i - 5) : j + 3]).casefold()
                    base.extend(
                        int(cue in window)
                        for cue in (
                            "born",
                            "died",
                            "death",
                            "released",
                            "album",
                            "starring",
                            "film",
                            "by ",
                            "joined",
                            "member",
                            "played",
                            "owned",
                            "subsidiary",
                            "company",
                            "founded",
                            "established",
                            "team",
                            "club",
                            "part of",
                            "league",
                            "university",
                            "recorded",
                            "award",
                            "championship",
                            "olympic",
                            "served",
                            "elected",
                            "president",
                        )
                    )
                base.extend(
                    [
                        len(sent),
                        x["pos"][0],
                        y["pos"][0],
                        len(a[0]["name"]),
                        len(b[0]["name"]),
                        int("–" in between),
                        int("(" in between),
                        int(")" in between),
                        int("of " in between),
                        int("for " in between),
                        int("by " in between),
                    ]
                )
            for r in rs:
                if specialist and r in ("P17", "P131", "P150"):
                    continue
                yield (h, r, t), [props.index(r), *base]


def matrix(docs):
    X = []
    Y = []
    for d in docs:
        truth = labels(d)
        for link, row in features(d):
            X.append(np.asarray(row, dtype=np.float32))
            Y.append(link in truth)
    return np.asarray(X, dtype=np.float32), np.asarray(Y)


X, y = matrix(fit[600:])
print(X.shape, y.sum(), flush=True)
clf = HistGradientBoostingClassifier(
    max_iter=320 if specialist else 220,
    l2_regularization=3,
    learning_rate=0.05,
    max_leaf_nodes=54 if specialist else 40,
    categorical_features=[0, 5, 13],
    random_state=23,
).fit(X, y)
del X, y
X, y = matrix(valid)
scores = clf.predict_proba(X)[:, 1]
if recovery:
    np.savez(
        root / ("specialist-validation.npz" if specialist else "validation.npz"),
        scores=scores,
        truth=y,
        prop=X[:, 0],
    )
threshold = next(
    (
        v / 100
        for v in range(40, 100)
        if (scores >= v / 100).sum() >= 100
        and y[scores >= v / 100].mean() >= (0.77 if holdout else 0.82)
    ),
    None,
)
if threshold is None:
    raise ValueError("No validation threshold reached target precision")
print("validation cutoff", threshold, flush=True)
rows = []
for d in test:
    cases = list(features(d))
    scores = clf.predict_proba([x for _, x in cases])[:, 1] if cases else []
    rows.append([[*link, round(float(s), 6)] for (link, _), s in zip(cases, scores)])
(root / ("specialist.json" if specialist else "scores.json")).write_text(
    json.dumps(dict(threshold=threshold, rows=rows))
)
