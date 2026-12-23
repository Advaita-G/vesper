# What works today

Checked on Dec 22, 2026.

## Checked with real services

A trial with a made-up student, real job boards, real Claude and real Tirion. Nothing was sent.

- Scout and Picker read every company on the list and judged 141 internships. 123 were turned down.
- Letters for Ramp, Semgrep and Exa were written, passed the Checker, and were filled into the real forms without submitting.
- In `exa-labs/exa-js`, Tirion wrote a failing test and a fix for a wrong record count in CSV imports. The project's own tests passed, the test failed again without the fix, and Codex would merge it.
- That run was killed in the middle of the bug fix and started again with `--resume`. It went on from its checkpoint.
- A resume PDF was uploaded in the browser and its facts were read.

## Checked with automatic tests only

- Pressing Apply on a real company form, and sending real email.
- The SonarQube step. It uploads the old files, then the fixed ones, to the main branch of a separate project, because the free plan reads only the main branch.
- The hourly look for new posts after every board was read.

## Not done yet

- SonarQube Cloud projects: one for this repo and one for the night's fixes.
- The unattended night of 6 hours or more, with its log in `runs/`.
- The video, the posts and the feedback form.

## Known limits

- The Builder skips projects without a lockfile or with a test runner it does not know.
- Many forms ask for things only the person can answer, so those applications wait for an answer.
- Vesper does not pass human checks. It opens the filled form instead.
