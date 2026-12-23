# Vesper

**Apply in your sleep.** Vesper works through the night on a chore developers repeat for months: internship applications. It reads public job boards, turns down the jobs that do not fit, fixes a real bug in a company's open source code as proof of skill, and drafts each application. In the morning you read one page and press Apply.

> Do not tell them you can code. Send the fix.

**[Watch the demo, 2 minutes](https://youtu.be/coWrS2A8PJo)**

[![The morning page: two applications are ready, and 123 jobs did not float](docs/images/morning.jpg)](https://youtu.be/coWrS2A8PJo)

Built for [Night Shift](https://www.wemakedevs.org/hackathons/nightshift).

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=Advaita-G_vesper&metric=alert_status)](https://sonarcloud.io/project/overview?id=Advaita-G_vesper)

## What the agents do

Five agents run on [Omega](https://github.com/future-agi/omega). Each has one job.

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

On the team? Start with [SMARAN.md](SMARAN.md). The website is in `prototypes/`.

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

Other AI tools used: Claude Code (planning, the website, review, testing) and Codex (review).

[MIT license](LICENSE)
