# Classroom teaching-quality evaluation

30 cases in five groups (hard concepts, alternative explanations, step-by-step calculations, misconceptions, engineering applications).

1. Start the backend locally (or point `UNILIB_API` at staging).
2. Sign in on the site with an admin or Premium account and copy your access token into your shell only: `export UNILIB_TOKEN=...`
3. Baseline, flag off: `node scripts/classroom-eval/run.mjs --label flag-off`
4. With `CLASSROOM_TEACHING_V21=true` set on that backend: `node scripts/classroom-eval/run.mjs --label flag-on`
5. Compare: `node scripts/classroom-eval/run.mjs --compare scripts/classroom-eval/results/flag-off.json scripts/classroom-eval/results/flag-on.json`

Use `--limit 5`, `--category misconception` or `--id calc-2` for a small first run. A full run is about 100 tutor turns and takes roughly 25 minutes because of the rate limit.
The `results/` folder is ignored by git. Share the `.md` report to have the answers scored against the rubrics.
