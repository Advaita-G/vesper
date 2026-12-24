<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo-light.svg" alt="" height="52">
</picture>

# Vesper

**Apply in your sleep.**

Wake up to a shortlist and drafts you can check.<br>For some jobs, you can include a tested fix for the company’s own code.

[Try Vesper online](https://advaita-g.github.io/vesper/) · [Watch the demo · 82 seconds](https://youtu.be/pOPQUJzVTew) · [Read the morning report](docs/MORNING.md) · [Inspect the run](runs/night-1/timeline.md) · [Run locally](#try-the-sample)

<sub><a href="https://youtu.be/pOPQUJzVTew?t=24">0:24 crash</a> · <a href="https://youtu.be/pOPQUJzVTew?t=36">0:36 SonarQube replay</a> · <a href="https://youtu.be/pOPQUJzVTew?t=47">0:47 six-hour shift</a> · <a href="https://youtu.be/pOPQUJzVTew?t=65">1:05 Undo</a> · <a href="https://github.com/Advaita-G/vesper/releases/download/night-shift-2026/Vesper-Night-Shift.mp4">Download MP4 · 62 MB</a></sub>

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=Advaita-G_vesper&metric=alert_status)](https://sonarcloud.io/project/overview?id=Advaita-G_vesper)
[![License: MIT](https://img.shields.io/badge/license-MIT-0a1230)](LICENSE)
[![Node 22.18 or newer](https://img.shields.io/badge/node-22.18%2B-0a1230)](package.json)

<a href="https://youtu.be/pOPQUJzVTew"><img src="docs/images/night.webp" width="100%" alt="Vesper at work. Jobs float on a dark sea. One that does not fit sinks, with the reason under its name. Semgrep and Ramp stay afloat."></a>

<sub>Earlier trial with real job boards and a fictional applicant. You decide what leaves your computer.</sub>

</div>

## One run from listing to fix

**[Read the run log](runs/exa-fresh/timeline.md) · [See the patch and draft evidence](runs/exa-fresh/README.md) · [Check the SonarQube result](https://sonarcloud.io/api/qualitygates/project_status?analysisId=8fef960b-580f-46f2-b78f-7392e9e0a6ce)**

In a fresh **4m 34s** Exa practice after the demo, Vesper found the CSV counting bug again. Tirion wrote a failing test and a new repair. A fresh Claude session reviewed it on the same plan. SonarQube passed the patch with **100% coverage on new code**. Vesper committed it locally and included the fix in the draft. One attempt, no replay. The application stayed on hold for answers.

## The six-hour shift and crash test

**December 23, 09:17:06 to 15:27:21 Pacific.** All five agents ran on Omega. The project used a fictional applicant and public postings.

| Evidence | What to look for |
|---|---|
| [Unattended shift](runs/night-1/timeline.md) · [All events](runs/night-1/log.jsonl) | **6h 10m**, 74 heartbeats, 6 hourly rechecks, no restarts. Each recheck reached 70 of 76 companies. Of 140 listings, 123 were ruled out. [Two drafts needed a closer look.](docs/MORNING.md) |
| [Crash test](runs/plug-test/timeline.md) · [Process exits](runs/plug-test/process.json) | In a separate practice, we killed Vesper during a repair. Omega recovered the locked failing test and retried the interrupted work. |
| [Exa patch and replay](runs/exa/README.md) | Two companies in a CSV counted as four. Tirion's patch fixed it. 397 unit tests passed. SonarQube rejected the patch until Vesper supplied coverage. **95% of new code covered.** |

No application was submitted to an employer. The unattended shift accepted zero patches. The 95% result in the video came from a manual replay of the crash practice. The later 100% result above used a new run and a different patch. Check the timing and patch digest offline with `node scripts/check-run.mjs`. [Run the crash test yourself](docs/DEMO.md#repeat-the-crash-test).

## The bug that survived a crash

A street address inside quotes took three lines. The Exa client counted each line as a new company. The Builder wrote a failing test, saved it, and handed the repair to Tirion. Then we ran `kill -9`.

![The practice resumes from a checkpoint. Tirion completes the repair and the unit tests pass.](docs/images/kill.webp)

The test failed again when we removed the fix. A second reviewer accepted it. Vesper still kept it out of the letter because the patch scanner was disconnected.

When we connected the scanner and replayed the patch, [SonarQube rejected it](https://sonarcloud.io/api/qualitygates/project_status?analysisId=fb2ca029-c354-4be0-ae7e-a9627941fe01). Vesper had left out the coverage report. We repaired the upload, kept the same 80% threshold and [the identical patch passed](https://sonarcloud.io/api/qualitygates/project_status?analysisId=c8dfa850-2974-4a06-bf0a-5349bb0059ca). The Exa commit stayed in a local copy. [Reproduce the failure and fix](runs/exa/README.md).

## Five agents on Omega

| Agent | Job |
|---|---|
| Scout | Reads public job boards and keeps open internships |
| Picker | Compares each job with facts you confirmed, and quotes the line behind every decision |
| Builder | Finds a small real bug. [Tirion](https://github.com/tirioncode/tirion) writes the failing test and the fix |
| Writer | Drafts the letter. Every claim points to a confirmed fact |
| Checker | Tries to prove the letter wrong |

[Omega](https://github.com/future-agi/omega) runs the [workflows](src/night/shift.mjs). Each handoff saves a result on disk. The [Builder](src/builder/fix.mjs) gives code changes to Tirion, runs tests in a macOS sandbox, checks the diff, asks for independent review and reads the [quality gate](src/builder/sonar.mjs) before making a local commit. It can send findings back to Tirion for one more attempt. It never merges into an employer's repository.

## What you control

![An earlier trial's morning page showing two drafts for review](docs/images/morning.jpg)

Select a claim in the letter to see which confirmed fact supports it. Missing answers and human checks stay with you. A draft can still be wrong. Read the job and the form before approving. On a live run **Apply can send a real application** after ten seconds. Undo cancels it during that window.

## Try the sample

[Open Vesper in your browser](https://advaita-g.github.io/vesper/). Choose **Exa → Read the letter → See the code** to inspect the fix. The online sample uses a fictional applicant and can’t upload a résumé or send an application.

Use Node.js 22.18 or newer. These commands start a local preview with an empty profile.

```sh
git clone https://github.com/Advaita-G/vesper.git
cd vesper
npm ci
VESPER_HOME="$(mktemp -d)" npm start
```

Open the printed address and select **Look around a sample morning**. The [demo guide](docs/DEMO.md) covers the test inbox, restart tests and full macOS setup.

## How we built it

[Tirion](https://github.com/tirioncode/tirion) built the core modules. We used it to address 25 findings from the first [SonarQube scan of Vesper](https://sonarcloud.io/project/overview?id=Advaita-G_vesper). That project checks Vesper's main branch. The [second project](https://sonarcloud.io/project/overview?id=advaita-g_vesper-fixes) checks proposed repairs separately.

Claude Code helped with planning, the site, integration, tests and the demo. Codex reviewed fixes, repaired coverage reporting and application handling, reproduced the Exa result, and helped prepare the evidence and video. [Build log and session IDs](docs/BUILD_LOG.md) · [Limits](docs/STATUS.md) · [Architecture](docs/ARCHITECTURE.md) · [Spec](docs/SPEC.md)

[Longer demo, 2m 33s](https://youtu.be/TtpiX27nm_E) · Built for [Night Shift](https://www.wemakedevs.org/hackathons/nightshift) · [MIT license](LICENSE)
