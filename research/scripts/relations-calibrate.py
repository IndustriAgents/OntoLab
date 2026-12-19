"""Combine specialist and general scores. Thresholds use the training validation partition only."""
from pathlib import Path
import json
import numpy as np

root = Path("output/relations-recovery")
props = list(
    json.loads(
        Path(
            "research/benchmarks/tracks/knowledge-graph-extraction/re-docred/candidate-review/schema.json"
        ).read_text()
    )
)
geo = {"P17", "P131", "P150"}
base = np.load(root / "validation.npz")
expert = np.load(root / "specialist-validation.npz")
subset = ~np.isin(base["prop"], [props.index(p) for p in geo])
for name in ["prop", "truth"]:
    assert np.array_equal(base[name][subset], expert[name])


def blend(a, b):
    return 0.35 * a + 0.65 * b


scores = base["scores"].copy()
scores[subset] = blend(scores[subset], expert["scores"])
policy = {}
for i, p in enumerate(props):
    mask = base["prop"] == i
    y = base["truth"][mask]
    s = scores[mask]
    # Require validation support before lowering automatic thresholds.
    cut = next(
        (
            v / 100
            for v in range(38, 81, 2)
            if (s >= v / 100).sum() >= 18 and y[s >= v / 100].mean() >= 0.80
        ),
        0.65,
    )
    rare = bool((s >= 0.4).sum() < 60)
    policy[p] = dict(
        threshold=cut,
        minimum=0.32 if p in geo else 0.16 if rare else 0.21,
        priority=rare and p not in geo,
    )
    print(p, int(y.sum()), cut, int((s >= cut).sum()))
rows = []
general = json.loads((root / "scores.json").read_bytes())["rows"]
special = json.loads((root / "specialist.json").read_bytes())["rows"]
assert len(general) == len(special) == 100
for group, other in zip(general, special):
    values = {(h, p, t): s for h, p, t, s in other}
    group_scores = []
    for h, p, t, s in group:
        score = s if p in geo else blend(s, values[h, p, t])
        if score >= 0.06:
            group_scores.append([h, p, t, round(score, 6)])
    rows.append(group_scores)
(root / "calibrated.json").write_text(json.dumps(dict(policy=policy, rows=rows)))
