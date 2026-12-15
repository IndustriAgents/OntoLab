# OntoLab benchmark release template

Replace this heading with the OntoLab version and record the commit and evaluation date. Summarize the task, dataset split, strongest comparable baseline, change from the previous release, and limitations.

- In [results.csv](results.csv), enter one row per run, benchmark, split and metric. Include the score unit and case count so readers can distinguish percentages from fractions.
- In [runs.json](runs.json), add a record for each run. Give it a unique `run_id` matching its CSV rows. Record the system and version, model, configuration, dataset and scorer revisions, budget, actual cost where available, and links to predictions or reproduction instructions.
