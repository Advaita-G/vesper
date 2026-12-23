# Smaran: start here

Open Claude Code or Codex in this folder and paste this:

> Read SMARAN.md and docs/DEMO.md. Do every step you can, in order. Stop and tell me when a step needs me. Follow the rules for the AI.

The website is in this repo, in `prototypes/`. To see it, run `npm install`, then `npm start`, and open the address it prints. Without a resume it shows a sample morning with a made-up student.

**Submissions close Wed Dec 23, 10:29 AM Pacific. Start the night by 12:30 AM.**

## Report

**Score now: about 70 of 100.** This is Claude's own guess, not a judge's score. It assumes that steps 2, 5 and 6 get done, because without them the project does not qualify. The goal of 95 needs every step to work. It is not a promise.

| Part | Now | Goal | Steps |
|---|---|---|---|
| Tirion and SonarQube | 17/25 | 24 | 2, 3 |
| Omega | 21/25 | 24 | 4, 5 |
| Both working together | 15/20 | 19 | 3 |
| Would a team leave it running | 17/20 | 19 | 5, 6 |
| Video | 0/10 | 9 | 7 |
| **Total** | **70** | **95** | |

**Works:** all 317 tests pass. In real trials it judged 141 jobs and wrote 3 letters. Nothing was sent. One trial was killed during a bug fix and restarted. Tirion then fixed a real bug in Exa's code.

**Not tested yet:** SonarQube with a real account, a real Apply, a real email, and a full 6-hour night.

## Steps

The commands are in [docs/DEMO.md](docs/DEMO.md).

| # | Do this | Who | Done when |
|---|---|---|---|
| 1 | Set up the Mac (part 1) | AI. You do the sign-ins | `npm run doctor` has only Profile and SonarQube left |
| 2 | Make the two SonarQube projects (part 2). Fix problems in this repo with **Tirion**, and add each session to `docs/BUILD_LOG.md` | You make the projects and token. AI does the rest | The gate says Passed on `main` |
| 3 | Add a resume, confirm the facts, and run **Short practice** (part 3) | You, with AI reading the log | One bug fix passes SonarQube. This matters most |
| 4 | Record the plug test (part 4) | You record, AI gives the commands | The log says `resumed from checkpoint` |
| 5 | Set the wake time to 8:00 AM and press **Start the night** | You | It runs. Keep the charger in and the lid open. Nobody touches the Mac, and the AI does nothing |
| 6 | Export the log (part 5), check it for private details, and update `docs/STATUS.md` with what really happened | AI, then you read it | The log shows 6 hours or more and is on `main` |
| 7 | Record the video, 3 minutes or less (part 6) | You | It shows Tirion, SonarQube, the plug test and the morning |
| 8 | Post on X and LinkedIn, send the feedback form, and submit (part 7) | You | Submitted by 10:00 AM |

If a practice finds no bug to fix, run it again. If SonarQube refuses a fix, read the reason in the log and solve it before the night. If time runs short, skip extra design work.

## Rules for the AI

- Never press Apply, send an email, post, or submit the project. Smaran does those.
- **On a real night, Apply sends a real application to a real company.** With a made-up student, Smaran presses Undo within 10 seconds.
- Never fake a log or stage a demo. The sample morning is made up, so never call it a real night. Faking means disqualification.
- Never change or weaken the SonarQube quality gate, and do not remove a test to make it pass.
- Never commit a token, a resume, `vesper.config.json` or `~/.vesper`. Smaran types the token in the terminal, not in the chat.
- Do not change code or run anything on the Mac while the night runs.
- Make code changes with Tirion. The rules want it as the main tool. List every other AI tool in the README.
- Run `npm test` before each push to `main`.
