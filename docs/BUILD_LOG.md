# How Vesper was built

December 22 and 23, 2026. Times are Pacific. The first nine rows are December 22.

## Tirion sessions

| Time | Session | Built | Result |
|---|---|---|---|
| 10:26 | `sess_868466e85e0c872e` | First proof: a failing test for a real bug in `exa-js` | Test shows the bug |
| 10:27 | `sess_90a62a184deef18f` | The fix for that bug | Works |
| 10:36 | `sess_7d90de33b0d63f6f` | `src/profile/` | Completed |
| 10:41 | `sess_80516d9fa2f2e301` | `src/jobs/` | Completed |
| 10:43 | `sess_71a06a8459bed51d` | `src/builder/` | Completed |
| 10:43 | `sess_84d24fbb19a09661` | `src/apply/` | Completed |
| 10:50 | `sess_ac1414681c3c53a7` | `src/outbox/` and `src/forms/` | Completed |
| 10:52 | `sess_12859fa1aa7d2bd1` | `src/web/` | Failed. Finished with Claude Code |
| 11:11 | `sess_c010e8888354f750` | `src/night/` and the doctor | Completed |
| Dec 23, 9:04 | `sess_c44147ca98c77c7e` | Exa repair after restart | A usable diff remained despite an incomplete session result. [Validation and replay](../runs/exa/README.md) |
| Dec 23, 9:41 | `sess_6b7662de715bcfdd` | Fixes for the 25 issues of our first SonarQube Cloud scan | Completed. 320 tests pass |
| Dec 23, 9:49 | `sess_ed0220286b441689` | Fixes for the 5 issues of the second scan | Completed. The run id check in `prototypes/index.js` was finished with Claude Code |

Tirion also runs inside the product. It writes each proposed code change for the Builder.

## Fresh run on one plan

On December 23 at 4:07 PM, we started a [new Exa practice](../runs/exa-fresh/README.md) with one repair attempt available. Tirion found the defect and wrote the tests in `sess_0a201b7f7f644ae5`. It repaired the client in `sess_7f346cfe78b00477`. A fresh Claude session reviewed it. The scan of the new patch passed, Vesper committed the change locally and the draft used it. The six-hour journal and earlier replay are unchanged.

Codex changed the default reviewer, moved the scanner and project checks ahead of repair work, bound the gate to the exact patch analysis and added regression tests. The actual run used no Codex calls.

## Follow one change through the system

1. The [Omega workflow](../src/night/shift.mjs) records a receipt for a finished tool and saves checkpoints between steps. A crash inside a tool can cause that unfinished step to run again. The Builder also records the individual steps inside a repair.
2. In the [Exa practice](../runs/plug-test/timeline.md), the failing test was locked at 17:03:23 UTC. The [recording](../runs/plug-test/process.json) captured SIGKILL at 17:03:39 UTC. It lists the recorder's command and exit events in Unix milliseconds with local paths replaced. The workflow resumed at 17:03:44 UTC.
3. [Tirion](../src/builder/tirion.mjs) produced the repair. The [Builder](../src/builder/fix.mjs) verified the result, including a negative control with just the fix removed. Codex recommended it. The missing patch gate still blocked it.
4. In a separate checkout we resumed the saved proof after review. The [first scan](https://sonarcloud.io/api/qualitygates/project_status?analysisId=fb2ca029-c354-4be0-ae7e-a9627941fe01) exposed a defect in our scanner integration. For Vitest, Vesper now measures coverage inside its sandbox and sends only line and branch counts for patched files. The [second scan](https://sonarcloud.io/api/qualitygates/project_status?analysisId=c8dfa850-2974-4a06-bf0a-5349bb0059ca) passed. The original test, implementation and gate threshold stayed the same.
5. The [unattended shift](../runs/night-1/timeline.md) ran independently. We left its code and journal untouched. Its form results exposed a different problem. The [morning review](MORNING.md) documents the correction.

## Regression checks

All **328 test cases** in Vesper’s 24 `*.test.mjs` files passed. Running `npm test` reports 330 passes because Node also loads [fixtures.mjs](../test/apply/fixtures.mjs) and [helpers.mjs](../test/web/helpers.mjs) as two standalone files. Neither defines a test case.

A failed form read or fill now leaves an employer link for manual review. A stale thank-you message, an inert button and a blocked form no longer count as delivery. The browser checks use local test servers. No employer received a submission.

## Other AI tools

- Claude Code helped plan the project, design the site, complete the web server, integrate modules, test and produce the first demonstration. The crew uses Claude for reasoning.
- Codex reviewed the design and code, supplied independent patch reviews, repaired the coverage and form handling in an isolated copy, and verified the replay, tests, documentation and revised video.
- The narrated demo uses an ElevenLabs voice. The longer first version uses Kokoro. The terminal excerpts are drawn from the recorded sessions. The crash test, real shift, sample profile, earlier trial and later replay have separate labels.
