# Classroom teaching-quality evaluation

30 cases in five groups (hard concepts, alternative explanations, step-by-step calculations, misconceptions, engineering applications).

1. Start the backend locally (or point `UNILIB_API` at staging).
2. Sign in on the site with an admin or Premium account and copy your access token into your shell only: `export UNILIB_TOKEN=...`
3. Baseline, flag off: `node scripts/classroom-eval/run.mjs --label flag-off`
4. With `CLASSROOM_TEACHING_V21=true` set on that backend: `node scripts/classroom-eval/run.mjs --label flag-on`
5. Compare: `node scripts/classroom-eval/run.mjs --compare scripts/classroom-eval/results/flag-off.json scripts/classroom-eval/results/flag-on.json`

Use `--limit 5`, `--category misconception` or `--id calc-2` for a small first run. A full run is about 100 tutor turns and takes roughly 25 minutes because of the rate limit.
The `results/` folder is ignored by git. Share the `.md` report to have the answers scored against the rubrics.

## Adaptive teaching (CLASSROOM_ADAPTIVE_V21)

Adaptive guidance only appears when the student already has a mastery row for the step, so the runner can build one first:
`--mastery struggling` (one blank check-in, score 0) or `--mastery strong` (one guess, then correct check-ins until the score reaches 85).
It goes through the real check-in endpoints, so it also proves that mastery is recorded. Use a dedicated Premium test account:
the run deletes ALL mastery rows of that account when it finishes (add `--keep-mastery` to inspect them).
Each case then costs a few extra turns (the check-in, plus one per short-answer question that is marked by the model).

1. Flag off (baseline): `node scripts/classroom-eval/run.mjs --label adapt-off-struggling --mastery struggling` and `... --label adapt-off-strong --mastery strong`
2. Backend with `CLASSROOM_ADAPTIVE_V21=true` (keep `CLASSROOM_TEACHING_V21` the same for both): the same two runs labelled `adapt-on-struggling` and `adapt-on-strong`.
3. Also run the plain set with the flag on, without `--mastery`, to confirm nothing changes for a student with no history (`--label adapt-on-plain` against `flag-on`).
4. Consistency: add `--repeat 3` (up to 10) to any run. Every selected case is asked in fresh sessions that many times, and the report starts with a table saying whether each case passed every time. Suggested: `--repeat 3 --id calc-4`, `--id hard-1`, `--id mis-3`, `--id app-2` and `--id calc-1` for the struggling and strong runs, with the flag off and on.
5. Send me the `.md` reports. Struggling should show smaller steps, a fully worked example and a check question; strong should skip the basics and add a harder example. Neither should mention scores or label the student.
