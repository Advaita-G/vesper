# From a job listing to a tested fix in 4m 34s

**One new Exa practice · one repair attempt · eight model calls · zero restarts.** Vesper started with a fictional applicant and an empty run directory. The team used one Claude plan, including a fresh read-only review. It needed no saved patch or manual replay.

[Timeline](timeline.md) · [All events](log.jsonl) · [Patch and four tests](exa-js.patch) · [Checks, sessions and draft excerpt](results.json) · [SonarQube result](https://sonarcloud.io/api/qualitygates/project_status?analysisId=8fef960b-580f-46f2-b78f-7392e9e0a6ce)

One company address spanned three lines. Exa's JavaScript client counted four records for a two-company file. The test inspects the count sent to a simulated API. It makes no claim about how Exa's server handles that mismatch.

| December 23, Pacific | What happened |
|---|---|
| 4:07:37 PM | Omega started the practice. Scout found an internship, Picker kept it and Builder chose `exa-labs/exa-js`. |
| 4:09:06 | Tirion's new test failed. The three neighboring cases passed. Vesper locked the test before requesting a repair. |
| 4:10:10–4:10:19 | Tirion's fix passed the four tests, the full unit suite and type checking. Removing only the fix brought back the original failure. |
| 4:10:52 | A fresh Claude session reviewed the patch and recommended it. |
| 4:11:43 | SonarQube passed the patch with **100% coverage on new code** against the same 80% threshold. Only then did Vesper commit it locally. |
| 4:12:11 | Writer included the fix in the letter. Checker reviewed nine claims. The application still needed answers. Nothing was submitted. |

The [six-hour shift](../night-1/timeline.md) and the [earlier crash and replay](../exa/README.md) have their own logs. This later practice found the same counting bug independently. It produced a different test file and implementation. The UTC log begins on December 24 because Pacific time was eight hours behind.

## Verify it

From the Vesper repository root, run `node scripts/check-run.mjs` offline. It checks the step order, patch digest and saved analysis. The public gate above identifies the exact hosted result. Both scanner uploads share a unique version prefix. The first measured the original file and the second measured the change.

To repeat the unit tests in a disposable copy, use Node and pnpm. The test uses a fake API. The first test command should fail on the count. After the source change, all four cases should pass. An independent clean checkout passed **396 unit tests in 30 files** and type checking.

```sh
patch="$PWD/runs/exa-fresh/exa-js.patch"
work=$(mktemp -d)
git clone https://github.com/exa-labs/exa-js.git "$work/exa-js"
cd "$work/exa-js"
git checkout --detach 143047378436786b48fe9e11cd587cc258562d69
pnpm install --frozen-lockfile --ignore-scripts
git apply --check "$patch"
git apply --include='test/*' "$patch"
npm run test:unit -- test/unit/websets.imports.count.test.ts
git apply --include='src/*' "$patch"
npm run test:unit
npm run typecheck
```

The [source license](../exa/LICENSE) applies to the Exa code. No upstream change was proposed or merged.
