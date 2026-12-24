# Two companies went in. The client reported four.

**Update** · [A fresh run now completes the repair in one pass](../exa-fresh/README.md). It uses one Claude plan and includes a new test, patch, SonarQube analysis and draft. The earlier replay shown in the video is documented below.

One address in a CSV spanned three lines. Exa's JavaScript client counted those lines as separate records. The upload still contained two companies. We tested the count the client sends, using a fake API. We never uploaded the CSV to Exa.

| Step | What happened | Evidence |
|---|---|---|
| 09:03 Pacific | A new test failed on the original code. The Builder locked the test. | [Practice log](../plug-test/timeline.md) |
| 09:03 | We killed Vesper while Tirion worked. Omega resumed from the saved checkpoint. | [Process events](../plug-test/process.json) |
| 09:04 to 09:08 | The fix passed the unit suite and type check. Removing it brought the failure back. Codex recommended the change. Vesper still rejected it because the patch scanner was unconfigured. | [Full event stream](../plug-test/log.jsonl) |
| 11:59 | We ran the saved patch through the Builder's final check in a separate checkout. Vesper had omitted coverage. SonarQube measured 0% against an 80% minimum. | [Failed analysis](https://sonarcloud.io/api/qualitygates/project_status?analysisId=fb2ca029-c354-4be0-ae7e-a9627941fe01) |
| 12:06 | We fixed Vesper's coverage upload. The **same patch** passed with 95% coverage on new code. The threshold stayed at 80%. Vesper committed the patch locally. | [Passing analysis](https://sonarcloud.io/api/qualitygates/project_status?analysisId=c8dfa850-2974-4a06-bf0a-5349bb0059ca) |

All times are December 23, 2026. The separate replay started at the saved Builder checkpoint after review. It did not repeat the search or change either original run. No pull request, merge or application went to Exa.

[Patch and five tests](exa-js.patch) · [Scanner input](imports.lcov) · [Builder checks, patch digest and gate responses](results.json) · [Source license](LICENSE)

## Reproduce it

Use a disposable checkout. The commands below install Exa's locked packages and run its unit tests locally. They use no credentials or live API calls. Start in the root of Vesper.

```sh
patch="$PWD/runs/exa/exa-js.patch"
work=$(mktemp -d)
git clone https://github.com/exa-labs/exa-js.git "$work/exa-js"
cd "$work/exa-js"
git checkout --detach 143047378436786b48fe9e11cd587cc258562d69
pnpm install --frozen-lockfile --ignore-scripts
git apply --check "$patch"
git apply --include='test/*' "$patch"
npm run test:unit -- test/unit/websets.imports-csv-count.test.ts
```

Expect one failure. The assertion reports `expected 4 to be 2`. Now apply just the implementation.

```sh
git apply --include='src/*' "$patch"
npm run test:unit
npm run typecheck
```

All **397 unit tests** across 30 files passed on the replay. To verify causality, leave the five tests in place and remove only the source change.

```sh
git apply --reverse --include='src/*' "$patch"
npm run test:unit -- test/unit/websets.imports-csv-count.test.ts
```

The same assertion should fail again. The hosted [patch dashboard](https://sonarcloud.io/project/overview?id=advaita-g_vesper-fixes) can change with later scans. The analysis links above identify the two scans of this patch.
