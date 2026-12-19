"""Run the released AutoRE RHF Mistral adapters via a local llama.cpp server."""

import argparse
import ast
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import runpy
import time
from urllib.request import Request, urlopen

from redocred import load, save


def upstream(directory):
    # The published code evaluates generated triple strings. Accept only literals
    # and point it to the authors' distributed 96-relation definition file.
    path = directory / "utils/basic.py"
    source = path.read_bytes()
    if (
        hashlib.sha256(source).hexdigest()
        != "6ce8da1d0e8de6093675bc8253c40e120ba49a493df43cb69b1b530566d2d6e2"
    ):
        raise ValueError("Unexpected AutoRE parser revision")
    helpers = {
        "__file__": str(path),
        "literal_eval": ast.literal_eval,
        "__name__": "autore_helpers",
    }
    source = (
        source.decode()
        .replace("eval(fact)", "literal_eval(fact)")
        .replace("relation_description_all.json", "relation_description_redocred.json")
    )
    exec(compile(source, str(path), "exec"), helpers)
    templates = runpy.run_path(str(directory / "utils/template.py"))["templates"][
        "D_R_H_F_desc"
    ]
    return helpers, templates


def run(panel, sources, endpoint, slots, shard, shards):
    helpers, templates = upstream(sources)
    defs = helpers["relations_description"]
    if not 0 <= shard < shards or slots < 1:
        raise ValueError("Invalid shard or slot count")
    ids = load(panel / "manifest.json")["sample"][shard::shards]
    terms = load(panel / "properties.json")
    names = {helpers["pid_name"][p]: p for p in terms}
    assert set(defs) == set(names) and len(names) == 96
    stages = ("relation", "subject", "fact")
    with urlopen(endpoint + "/lora-adapters", timeout=10) as response:
        adapters = json.load(response)
    assert [Path(a["path"]).stem for a in adapters] == list(stages)
    docs = {
        d["id"]: d["text"].replace("\n\n", " ")
        for d in load(panel / "inputs.json")
        if d["id"] in ids
    }
    folder = panel / "autore-calls"
    folder.mkdir(exist_ok=True)
    records = {i: [] for i in ids}
    triples = {i: set() for i in ids}

    def generate(job, slot):
        i, stage, relation, subject = job
        template = (
            "relation_list_template",
            "entity_list_template",
            "fact_list_template",
        )[stage]
        prompt = (
            "[INST] "
            + templates[template].format(
                sentences=docs[i],
                relation=relation,
                description=defs.get(relation),
                subject=subject,
            )
            + " [/INST]"
        )
        key = hashlib.sha256(
            json.dumps([i, stage, prompt], ensure_ascii=False).encode()
        ).hexdigest()
        path = folder / (key + ".json")
        if path.exists():
            return load(path)
        # Match the authors' sampling settings. Store one draw per prompt.
        payload = {
            "prompt": prompt,
            "seed": int(key[:7], 16),
            "n_predict": 1024,
            "temperature": 0.95,
            "top_p": 0.6,
            "top_k": 50,
            "repeat_penalty": 1.0,
            "min_p": 0,
            "samplers": ["top_k", "top_p", "temperature"],
            "id_slot": slot,
            "cache_prompt": True,
            "lora": [{"id": stage, "scale": 1.0}],
        }
        started_unix = time.time()
        start = time.monotonic()
        req = Request(
            endpoint + "/completion",
            json.dumps(payload).encode(),
            {"Content-Type": "application/json"},
        )
        with urlopen(req, timeout=3600) as response:
            result = json.load(response)
        if result["truncated"]:
            raise ValueError("AutoRE source truncated")
        row = {
            "tool": "autore_" + stages[stage],
            "estimated": {},
            "usage": {
                "input_tokens": result["tokens_evaluated"],
                "output_tokens": result["tokens_predicted"],
            },
            "response": result["content"],
            "relation": relation,
            "subject": subject,
            "elapsed_seconds": time.monotonic() - start,
            "stop_type": result["stop_type"],
            "started_unix": started_unix,
            "finished_unix": time.time(),
        }
        tmp = path.with_suffix(".tmp")
        save(tmp, row)
        tmp.replace(path)
        return row

    jobs = [(i, 0, None, None) for i in ids]
    for stage in range(3):
        # Keep each document/relation together in one slot for prefix reuse.
        groups = {}
        for job in jobs:
            groups.setdefault((job[0], job[2]) if stage == 2 else (job[0],), []).append(
                job
            )
        lanes = [[] for _ in range(slots)]
        for group in sorted(groups.values(), key=len, reverse=True):
            min(lanes, key=len).extend(group)

        def lane(item):
            slot, work = item
            return [(job, generate(job, slot)) for job in work]

        with ThreadPoolExecutor(slots) as pool:
            responses = [
                item for batch in pool.map(lane, enumerate(lanes)) for item in batch
            ]
        jobs = []
        for (i, _, relation, _), row in responses:
            records[i].append(row)
            output = row["response"]
            if stage == 0:
                jobs.extend(
                    (i, 1, r, None)
                    for r in sorted(helpers["get_fixed_relation"](output))
                )
            elif stage == 1:
                jobs.extend(
                    (i, 2, relation, s)
                    for s in sorted(
                        helpers["get_fixed_entity"](set(output.splitlines()), docs[i])
                    )
                )
            else:
                triples[i].update(
                    (s, names[r], o)
                    for s, r, o in helpers["get_fixed_facts"](output, docs[i])
                )
        print(
            stages[stage],
            len(responses),
            "completed;",
            len(jobs),
            "next-stage prompts",
            flush=True,
        )
    for i in ids:
        cost = Counter()
        for row in records[i]:
            cost.update(row["usage"])
        save(
            panel / "autore" / (i + ".json"),
            {
                "triples": sorted(triples[i]),
                "usage": dict(cost),
                "calls": records[i],
                "elapsed_seconds": sum(r["elapsed_seconds"] for r in records[i]),
            },
        )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--panel", type=Path, default=Path("research/eval/results/luna-pair-retrieval")
    )
    p.add_argument(
        "--upstream",
        type=Path,
        default=Path("research/eval/results/autore-runtime/upstream/AutoRE"),
    )
    p.add_argument("--endpoint", default="http://127.0.0.1:18547")
    p.add_argument("--slots", type=int, default=8)
    p.add_argument("--shards", type=int, default=1)
    p.add_argument("--shard", type=int, default=0)
    a = p.parse_args()
    run(a.panel, a.upstream, a.endpoint, a.slots, a.shard, a.shards)
