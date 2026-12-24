# Try Vesper without sending anything

## Read the evidence

From the root of the repository, with Node.js 22.18 or later, run this offline check.

```sh
node scripts/check-run.mjs
```

It reads the [shift](../runs/night-1/log.jsonl), [separate crash test](../runs/plug-test/process.json) and [Exa replay](../runs/exa/README.md). It checks the unrounded interval, gaps, later scans, checkpoint order and patch digest. A local consistency check cannot certify who was at the keyboard. The dated SonarQube results in the replay come from the public service.

The [fresh practice](../runs/exa-fresh/README.md) demonstrates the current default. One Claude account covers the crew, Tirion and a separate read-only review session. Set `builder.reviewer` to `"codex"` only if you want to use Codex for review. The usual model limits still apply.

## Open the sample

```sh
git clone https://github.com/Advaita-G/vesper.git
cd vesper
npm ci
VESPER_HOME="$(mktemp -d)" npm start
```

Open the local address it prints. Choose **Look around a sample morning**, then Exa, **Read the letter**, **See the code**. Switch to Semgrep and select an underlined claim to see its source. These are examples. The actual shift is in the [morning report](MORNING.md).

## Repeat the crash test

After `npm ci`, run this from the repository root. The [test](../test/night/shift.test.mjs) kills its own child process during three different steps. It also leaves a partial line in the journal to simulate an interrupted write. Each restart must finish once, repeat only the interrupted step and preserve the call count. The processes and Omega checkpoints are real. The model and employer responses are fixtures.

```sh
node --test --test-name-pattern SIGKILL test/night/shift.test.mjs
```

Expect four passes. Three cover the Tirion repair, Writer and Checker. The fourth checks that Vesper refuses duplicate starts and invalid resumes. Compare the result with the [recorded Exa interruption](../runs/plug-test/timeline.md).

## Try Apply and Undo safely

These tests use local servers, a test inbox and simulated external services.

```sh
npx playwright install chromium
node --test test/web/website.test.mjs test/web/apply.test.mjs
```

**Do not press Apply on a live listing for a demonstration.** Approval can send a real application after ten seconds. An unrecognized form or human check needs a person. A local app still uses external AI services when you give it a profile and start work.

## Run your own shift

The full Builder uses the macOS sandbox. Install Node, Chromium as above, Git, the GitHub CLI, [Tirion](https://github.com/tirioncode/tirion), Claude Code and SonarScanner. Sign in to the tools you use. Vesper may need pnpm, Yarn or uv for a particular repository. Check your model plan and set a call limit before starting.

1. Copy `vesper.config.example.json` to `vesper.config.json` once. Keep the configuration, résumé and private home outside version control.
2. Use separate SonarQube Cloud projects. The first checks your Vesper repository on its main branch. The second is dedicated to one Builder at a time. It uses manual analysis with **Previous version** for new code. The scanner uploads only the changed source files, first at the base revision and again with the patch. Set the second project's key and organization in the local configuration. Keep the quality gate unchanged.
3. Create a token in [SonarQube Cloud](https://sonarcloud.io/account/access-tokens). In a private zsh terminal use the following. Input stays hidden.

```sh
read -rs 'SONAR_TOKEN?SonarQube token '
export SONAR_TOKEN
npm start
```

4. Add a résumé you have permission to use, confirm the facts, and answer the required questions. Stop that local server with Ctrl+C, run `npm run doctor` in the same terminal and resolve any setup failures. Restart with `npm start`. Choose **Short practice** first. A job may have no suitable patch.
5. Set the stop time and budget. Start a shift with the Mac awake and plugged in. Leave the agents alone. They reread the boards and can finish before the stop time when the next read would fall outside the window.

With the setup above, one command starts a new practice using your configured company and profile.

```sh
npm run night -- --config vesper.config.json --run "runs/practice-$(date +%Y%m%d%H%M%S)" --practice
```

Use a future stop time with room for tests and writing. The Builder checks the scanner, token and project before looking for a fix. If setup is missing, it records the reason and continues the draft without a repair. A valid setup still needs upload permission and a passing scan. Vesper checks the matched before and after versions, reads the gate by analysis ID and saves the evidence in the same run. A separate manual replay is unnecessary.

## Recover or export

Replace the value of `run` with the actual run directory. Use resume only for a stopped run. Add `--practice` when resuming a practice.

```sh
run="$HOME/.vesper/runs/REPLACE_WITH_RUN_ID"
npm run night -- --config "$run/config.json" --run "$run" --resume
```

For a completed run, export into a new folder and review both files before publishing. Never upload the private run directory.

```sh
node src/night/export-log.mjs --run "$run" --out "$(mktemp -d)"
unset SONAR_TOKEN
```
