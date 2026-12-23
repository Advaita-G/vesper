# What works today

Checked on Dec 23, 2026.

## Checked with real services

A trial with a made-up student, real job boards, real Claude and real Tirion. Nothing was sent.

- Scout and Picker read every company on the list and judged 141 internships. 123 were turned down.
- Letters for Ramp, Semgrep and Exa were written, passed the Checker, and were filled into the real forms without submitting.
- In `exa-labs/exa-js`, Tirion wrote a failing test and a fix for a wrong record count in CSV imports. The project's own tests passed, the test failed again without the fix, and Codex would merge it.
- That run was killed in the middle of the bug fix and started again with `--resume`. It went on from its checkpoint.
- The plug test was recorded again on Dec 23. The program was stopped with `kill -9` while Tirion wrote the fix, then started with `--resume`. The bug, the failing test and the locked test were not done twice. The fix passed Exa's full test suite. The log is in [`runs/plug-test`](../runs/plug-test/timeline.md).
- At the end of that run Vesper did not count the fix, because the project for the night's fixes was not connected. That is the rule working: no pass, no claim.
- SonarQube Cloud checks this repo. The first scan found 25 issues. Tirion fixed them, and the quality gate passes on `main` with 0 open issues.
- A real form from Semgrep had a question made to catch bots. Vesper left it open and asked the person.
- A resume PDF was uploaded in the browser and its facts were read.

## Checked with automatic tests only

- Pressing Apply on a real company form, and sending real email.
- The SonarQube step. It uploads the old files, then the fixed ones, to the main branch of a separate project, because the free plan reads only the main branch.
- The hourly look for new posts after every board was read.

## Not done yet

- The second SonarQube Cloud project, for the night's fixes. Until it is connected, Vesper counts no fix.
- The unattended night of 6 hours or more. A real one started on Dec 23 at 9:17 AM Pacific and has its stop time at 3:45 PM, which is after submissions close. [`runs/night-1`](../runs/night-1/timeline.md) holds the log so far. The full log replaces it when the night ends.
- The posts and the feedback form.

## Known limits

- The Builder skips projects without a lockfile or with a test runner it does not know.
- Many forms ask for things only the person can answer, so those applications wait for an answer.
- Vesper does not pass human checks. It opens the filled form instead.
