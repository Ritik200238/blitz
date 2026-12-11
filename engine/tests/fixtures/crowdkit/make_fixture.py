"""Makes crowdkit-reference.json: numbers from Toloka's crowd-kit that engine/tests/accounts/confidence-crowdkit.test.ts
checks our own maths (engine/src/checks/confidence.ts) against.

    pip install crowd-kit==1.4.2
    python make_fixture.py

For made-up answers (fixed seed) it fits crowd-kit's OneCoinDawidSkene, takes the skills and priors it found, and
asks crowd-kit's own E-step for the chance of every label on every task, given exactly those skills and priors.
Our TypeScript gets the same votes, skills and priors and must give the same chances.
"""
import json
import random
import sys

import pandas as pd
import crowdkit
from crowdkit.aggregation import OneCoinDawidSkene
from crowdkit.aggregation.classification.dawid_skene import DawidSkene


def dataset(seed: int, classes: int, tasks: int, workers: int):
    rng = random.Random(seed)
    true_skill = {f"w{i}": 0.55 + 0.4 * rng.random() for i in range(workers)}
    rows = []
    for t in range(tasks):
        truth = rng.randrange(classes)
        for w in rng.sample(sorted(true_skill), rng.randint(1, 5)):
            if rng.random() < true_skill[w]:
                label = truth
            else:
                label = rng.choice([c for c in range(classes) if c != truth])
            rows.append({"task": f"t{t}", "worker": w, "label": label})
    data = pd.DataFrame(rows)
    model = OneCoinDawidSkene(n_iter=50).fit(data)
    skills = model.skills_
    priors = model.priors_
    errors = OneCoinDawidSkene._process_skills_to_errors(data, model.probas_, skills)
    probas = DawidSkene._e_step(data, priors.copy(), errors)
    out_tasks = []
    for task, group in data.groupby("task", sort=False):
        out_tasks.append({
            "votes": [{"worker": r.worker, "label": int(r.label)} for r in group.itertuples()],
            "probas": {str(int(k)): float(v) for k, v in probas.loc[task].items()},
        })
    return {
        "classes": classes,
        "skills": {w: float(s) for w, s in skills.items()},
        "priors": {str(int(k)): float(v) for k, v in priors.items()},
        "tasks": out_tasks,
    }


out = {
    "madeWith": f"crowd-kit {crowdkit.__version__}, OneCoinDawidSkene(n_iter=50), DawidSkene._e_step",
    "datasets": [dataset(1, 2, 80, 12), dataset(2, 4, 80, 12), dataset(3, 6, 60, 9)],
}
json.dump(out, open(sys.argv[1] if len(sys.argv) > 1 else "crowdkit-reference.json", "w"), indent=1)
print(sum(len(d["tasks"]) for d in out["datasets"]), "tasks")
