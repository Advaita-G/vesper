<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo-light.svg" alt="" height="52">
</picture>

# Vesper

**Apply in your sleep.**

AI agents that read job boards all night, fix a real bug in a company's code<br>and draft each internship application. In the morning you press Apply.

[Watch the demo](https://youtu.be/coWrS2A8PJo) · [Run it](#run-it) · [Read a real log](runs/plug-test/timeline.md) · [Morning report](docs/MORNING.md)

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=Advaita-G_vesper&metric=alert_status)](https://sonarcloud.io/project/overview?id=Advaita-G_vesper)
[![License: MIT](https://img.shields.io/badge/license-MIT-0a1230)](LICENSE)
[![Node 22.18 or newer](https://img.shields.io/badge/node-22.18%2B-0a1230)](package.json)

<a href="https://youtu.be/coWrS2A8PJo"><img src="docs/images/night.webp" width="100%" alt="Vesper at work. Jobs float on a dark sea. One that does not fit sinks, with the reason under its name. Semgrep and Ramp stay afloat."></a>

<sub>Vesper reading real job boards for a made-up student. A job that does not fit sinks, and the page says why.</sub>

</div>

## Do not tell them you can code. Send the fix.

Job bots send hundreds of guesses. Vesper sends a few applications, and one can carry a fix for the company's own code.

For a job that fits, it looks for a small real bug in the company's open source project. It writes a test that fails, then the fix. In a trial on `exa-labs/exa-js`, a file with 2 companies was counted as 4 records. Vesper found it, and Tirion fixed it.

## We killed it in the middle of a fix

We ran `kill -9` while Tirion was writing that fix, then started Vesper again. It went on from the last saved step. Nothing that was finished ran twice. [Read the log](runs/plug-test/timeline.md).

![The run after the kill. It resumes from the checkpoint, Tirion writes the fix and the full test suite passes.](docs/images/kill.webp)

Vesper still did not count this fix. The SonarQube project for the night's fixes was not connected, and without that pass there is no claim.

## In the morning

![The morning page: two applications are ready, and 123 jobs did not float](docs/images/morning.jpg)

You read one page. Each sentence about you in a letter points to a fact you confirmed. You press Apply, and you get 10 seconds to undo.

## Five agents, one job each

They run on [Omega](https://github.com/future-agi/omega), which saves every step.

| Agent | Job |
|---|---|
| Scout | Reads public job boards and keeps open internships |
| Picker | Compares each job with facts you confirmed, and quotes the line behind every decision |
| Builder | Finds a small real bug. [Tirion](https://github.com/tirioncode/tirion) writes the failing test and the fix |
| Writer | Drafts the letter. Every claim points to a confirmed fact |
| Checker | Tries to prove the letter wrong |

**A fix counts only when all of this is true:** the project's own tests passed before; the new test fails without the fix; the new test and the full suite pass with it; a second AI would merge it; and [SonarQube Cloud](https://sonarcloud.io) passes it.

## Why you can leave it alone

- **It never sends at night.** You approve each application, and you get 10 seconds to undo.
- **It does not invent facts.** What it does not know becomes a question for you.
- **It survives a crash.** Omega saves every step. `--resume` goes on from the last saved step. [See the log of a real kill and restart](runs/plug-test/timeline.md).
- **It has limits.** A stop time, a maximum number of AI calls, and a sandbox for other people's code.
- **It says what failed.** Failures are in the log and on the page.

## The quality gate

Our first [SonarQube Cloud](https://sonarcloud.io/project/overview?id=Advaita-G_vesper) scan of this repo found 25 issues, one of them a path traversal blocker. Tirion fixed them in two sessions. The scan now shows 0 open issues and the gate passes on `main`.

## Run it

You need a Mac, Node.js 22.18 or newer, Tirion, the GitHub CLI and a signed-in Claude Code.

```bash
npm install
npx playwright install chromium
cp vesper.config.example.json vesper.config.json   # then fill in the "sonar" part
npm run doctor                                     # says what is missing and how to fix it
npm start                                          # opens the site on this computer only
```

Open the address it prints. Add a resume, answer the questions, then press **Start the night**. Before a first run, the page shows a sample night with a made-up student.

Go on after a crash: `npm run night -- --config <run folder>/config.json --run <run folder> --resume`

Make the public log, with private details removed: `node src/night/export-log.mjs --run <run folder> --out runs/<name>`

## More

- [What works today](docs/STATUS.md)
- [A morning report, with what went wrong](docs/MORNING.md)
- [How it was built, and with which AI tools](docs/BUILD_LOG.md)
- [Setup and demo guide](docs/DEMO.md)
- [Architecture](docs/ARCHITECTURE.md) and [spec](docs/SPEC.md)

Built for [Night Shift](https://www.wemakedevs.org/hackathons/nightshift) with [Tirion](https://github.com/tirioncode/tirion), [Omega](https://github.com/future-agi/omega) and [SonarQube Cloud](https://sonarcloud.io). Other AI tools used: Claude Code (planning, the website, review, testing) and Codex (review).

[MIT license](LICENSE)
