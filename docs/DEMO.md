# Setup and demo guide

Submissions close **Wed Dec 23, 10:29 AM Pacific**. The night must run 6 hours or more with nobody touching it, so start it by **12:30 AM** and set the wake time to **8:00 AM**.

## Rules that can lose everything

- Use only real recordings. Faked logs or staged demos mean disqualification. The sample morning is made up, so do not present it as a real night.
- During the night, do not touch the computer or answer Vesper's questions. That counts as touching it.
- **On a real night, Apply sends a real application to a real company.** With a made-up student, press **Undo** within 10 seconds. The countdown shows on the page.
- Do not weaken the SonarQube quality gate.
- Never commit a resume, a token, `vesper.config.json` or the `~/.vesper` folder.

## 1. Set up the Mac

```bash
git clone https://github.com/Advaita-G/vesper.git && cd vesper
npm install && npx playwright install chromium
npm install -g pnpm@10 yarn
brew install uv gh sonar-scanner
curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh
tirion auth login
cp vesper.config.example.json vesper.config.json
```

Sign in to Claude Code and the GitHub CLI too. Codex is optional.

## 2. SonarQube Cloud, two projects

Sign in at sonarcloud.io with GitHub.

1. **This repo.** Import `Advaita-G/vesper` as a public project and keep automatic analysis on. Under Administration, New Code, pick **Previous version**. The gate shows a result only after the second analysis, so push one more commit to `main`. Open the project and check that the gate says **Passed**.
2. **The night's fixes.** Create a second project by hand, for example `vesper-fixes`. Turn automatic analysis **off** and pick **Previous version** for new code. Use it for nothing else.

Make a token under My Account, Security. Put the project key and organization of project 2 in `vesper.config.json`. Then, in the terminal that will run Vesper:

```bash
export SONAR_TOKEN="your token"
npm run doctor
```

Go on only when no line says WRONG. The charger must be connected and the lid open.

## 3. Practice first

Run `npm start` in the same terminal. Add the resume, answer the questions, and press **Short practice**. It uses one company and tries every part, including SonarQube. A fix is not certain: it depends on finding a real bug.

The SonarQube step has not run against a real account yet. If it refuses every fix, read the reason in the newest `~/.vesper/runs/<id>/journal.jsonl`.

## 4. Record the plug test, then start the night

1. Start another short practice. While the Builder works, find it with `pgrep -fl shift.mjs` and stop it with `kill -9 <number>`.
2. Go on: `npm run night -- --config ~/.vesper/runs/<id>/config.json --run ~/.vesper/runs/<id> --practice --resume`
3. The log says `resumed from checkpoint`, and finished steps do not repeat.
4. Set the wake time to 8:00 AM and press **Start the night**. Then leave it alone.

After every board was read, Vesper looks for new posts once an hour. Quiet hours in the log are normal.

## 5. In the morning

```bash
node src/night/export-log.mjs --run ~/.vesper/runs/<id> --out runs/night-1
```

It prints the unattended hours. Check that they are 6 or more, read both files for private details, then commit `runs/night-1` to `main`.

## 6. The video, 3 minutes or less

| Time | Show | Say |
|---|---|---|
| 0:00 | The first page turning from night to morning | "Job bots send hundreds of guesses. Vesper sends a few, and one can carry a fix for the company's own code." |
| 0:15 | Upload the resume. The facts light up on the page | "It can only say what you confirm." |
| 0:35 | The night: jobs float in and bad ones sink | "Five agents on Omega. Each has one job." |
| 0:55 | A bug fix in the log: failing test, Tirion's fix, full tests, SonarQube | "Omega hands the code to Tirion. Nothing counts until SonarQube passes it." |
| 1:30 | Kill it. Start it again | "It goes on from the last saved step." |
| 1:55 | The real morning page and one letter with its proof | "Every sentence about you points to a fact." |
| 2:20 | Press Apply, show the countdown, press Undo | "It never sends without you." |
| 2:35 | `docs/BUILD_LOG.md` and a Tirion session | "This is how Tirion built it." |

Give the Builder the most time. Tirion, SonarQube, Omega and how they work together are 70 of the 100 points.

## 7. Submit

- [ ] Repo is public and the gate passes on `main`
- [ ] `runs/night-1` shows 6 hours or more
- [ ] `docs/STATUS.md` matches what really happened
- [ ] Video of 3 minutes or less
- [ ] Posts on X and LinkedIn that say Night Shift and tag Sonar, Future AGI and WeMakeDevs
- [ ] Feedback form on Tirion and Omega
- [ ] Everyone on the team is registered, and Omega is starred
- [ ] Everything is entered on the WeMakeDevs project page
