# Vesper: product and build spec

Vesper gets to know a developer, then spends the night on the chore they keep putting off: applying for internships. It finds openings, turns down the bad ones, fixes a real bug as proof of skill, writes the email and fills in the form. In the morning the person reads one report and approves what goes out.

Built for [Night Shift](https://www.wemakedevs.org/hackathons/nightshift). Submissions close **Wed Dec 23, 2026, 11:59 PM IST (10:29 AM Pacific)**.

Status words used here: **must** is needed to submit, **should** is next, **later** is out of scope for the event. This document describes the plan. `docs/STATUS.md` says what works today.

## 1. The idea

Job bots compete on volume. They send hundreds of applications, guess at answers and get ignored. Vesper sends few, and each one carries work the company can check.

> Do not tell them you can code. Send the fix.

Three rules hold everywhere:

1. **No invented facts.** Every claim points to a fact the person confirmed. An unknown answer becomes a question.
2. **Nothing leaves without approval.** At night Vesper only prepares. Sending happens after a person approves that exact version.
3. **Failures are reported.** Skipped, blocked and broken work appears in the report next to the wins.

## 2. Who it is for

A student or early developer who wants an internship, has some projects and has no time for the paperwork. They install Vesper on their own computer and use their own AI plan.

## 3. What the person does

### 3.1 First visit (about 5 minutes)

1. Upload a resume (PDF).
2. Vesper extracts facts. Each one shows the line of the resume it came from.
3. Vesper asks only about what is missing and matters: grade or year, age range for eligibility, work permission, location and remote, dates and weekly hours, paid or unpaid, fields wanted, fields refused, links, and one thing they are proud of building.
4. Follow-up questions depend on the resume. Example: "You built the simulation backend for a two-person project. Which part did you write yourself?"
5. The person confirms, edits or deletes each fact. Only confirmed facts can be used.

### 3.2 Before bed

Pick a stop time and a limit on AI calls. Press **Start the night shift**. Vesper first checks the logins, disk space, power and required tools, and says plainly what is missing.

### 3.3 In the morning

Open the report. For each finalist: read the email, the form answers and the bug fix. Approve, edit or reject. Answer the questions that blocked other applications.

- **Email:** sent once after approval, or opened as a ready draft if no mail account is connected.
- **Form:** opened in a visible browser with the answers filled in. The person presses the site's own submit button and does any human check.
- **Bug fix:** stays on a branch in the person's own fork. Opening a pull request on the company's repo is the person's choice.

## 4. The night crew

Five agents run on Omega. Each has one job, a fixed output format and only the tools it needs.

| Agent | Job | Hands over | Cannot do |
|---|---|---|---|
| **Scout** | Read public job boards and keep real, open internships | Job post, link, time seen | Judge fit |
| **Picker** | Compare each job with confirmed facts; choose finalists | A decision plus the exact line of the post behind it | Reject without a quoted reason |
| **Builder** | Find a small, real bug in the company's open source code and get it fixed | Branch, failing test, fix, test results, SonarQube result | Edit code itself. Tirion makes every change |
| **Writer** | Draft the email and the form answers | Text where every claim names its fact | Use an unconfirmed fact |
| **Checker** | Try to prove the application wrong | Pass, or a list of false or weak claims | Rewrite the text |

The morning report is made by ordinary code from saved records. No model writes its numbers, so it cannot exaggerate them.

### 4.1 Path of one application

```text
found -> eligible -> finalist -> proof (or "no proof") -> drafted -> checked -> ready
              \-> turned down (with the reason)
any step -> needs an answer | failed (with the reason)
ready -> approved -> sent | opened for submit
```

One failed check sends the draft back to the Writer once. A second failure holds the application for the person.

## 5. The bug fixer

This is the hardest part and is built and tested first.

### 5.1 Choosing a bug

The repo must be public, have an open source license, install cleanly and have tests that pass before any change. The issue must be open, unassigned, have no linked pull request, describe wrong behavior that can be reproduced, and look small. Skip security reports, feature requests, design debates and any project whose contribution rules refuse AI-assisted work.

If nothing qualifies, the application continues and says nothing about a fix.

### 5.2 Making the fix

1. Verify the scanner, token and patch project. Copy the repo at a recorded commit into its own folder. Run its tests. Stop if they already fail.
2. Tirion writes one test that shows the bug. No other file may change.
3. Vesper runs that test. It must fail for the reason in the issue.
4. Lock the test. Tirion fixes the source code.
5. Vesper runs the new test and the full test suite. Both must pass.
6. Vesper removes the fix and runs the new test again. It must fail. This proves the test and the fix belong together.
7. A fresh read-only session reviews the issue, the test and the change. It looks for shortcuts, missed cases and unrelated edits.
8. SonarQube checks the change. Vesper matches the two scans and reads the gate by analysis ID. Only a pass allows a local commit. A failed check with actionable findings goes back to Tirion if a try remains.

The limit is 2 tries and 20 minutes each. After that Vesper drops the fix and reports why.

The default model inside Tirion is Claude Opus 5.6. A fresh read-only Claude session reviews the change on the same plan. Setting `builder.reviewer` to `"codex"` opts into Codex review.

### 5.3 Running strangers' code safely

A project's install scripts and tests are untrusted. They run with no access to the profile, resume, logins, mail or home folder, and with no network during tests. Install scripts are off by default. Vesper uses a container when one is available and the macOS sandbox otherwise. If neither works, the Builder is skipped.

Text in job posts, issues and code is data. Agents that read it have no send tool and no access to secrets.

## 6. Forms and email

**Reading jobs:** use the public listing endpoints of common job boards, with a pause between requests. Stop on a refusal. No logged-in scraping.

**Filling forms:** employers hold the keys to the official submit APIs, so Vesper fills the public form in a browser. It maps each field to a confirmed fact, saves the answers and a screenshot, and stops before submit. It does not try to pass human checks. Age, work permission, demographic and legal questions are answered only from an explicit confirmed answer.

**Finding an address:** use an address the company publishes for jobs or contact. Never guess one.

**Sending once:** each approved message has an ID made from the person, the company and the exact text. Vesper records the intent before sending and the receipt after. If it is killed between the two, it marks the message "check your Sent folder" and does not send again by itself.

## 7. Surviving a crash

- Each application moves in small steps. Omega saves a checkpoint after every step, written to disk before the next one starts.
- After a restart, finished steps are read from disk and not repeated. A step that was running starts again.
- AI calls are counted before they start, so a restart cannot reset the limit.
- One lock stops two shifts from using the same run.
- The log is append-only and records restarts. Personal details are removed before a log is published.

**Test:** kill the process during a fix, during drafting and during sending to a test mailbox. Restart each time. No finished step repeats and the mailbox holds one message.

## 8. The morning report

The usual report is a dashboard about a bot. Ours turns the job hunt around: **you reject the companies.**

1. **The opening.** "You rejected 41 companies last night. 3 made the final round." The numbers come from the run.
2. **The finalists.** The largest part of the page. Each shows why it fits, the email, the form answers, the bug before and after, the test and SonarQube results, and **Approve**.
3. **The rejection letters.** Short, polite and funny, each based on a real line from the post and linked to it. "Dear hiring team, after careful review we will not be moving forward. You asked an intern for three years of experience." Jokes are about the requirement, never about a person or a protected group.
4. **The apology.** The crew's own letter about what went wrong, with what it cost and what happens next.
5. **Questions for you.** Only the ones blocking an application. An answer is saved for next time.

**Look:** real letters on a desk in early light, one calm opening movement, one strong headline. It must work on a phone, with a keyboard and with reduced motion. No grid of statistic boxes. The public sample uses a made-up applicant and is labelled as a sample.

## 9. Earning the 100 points

| Points | What the judges ask | What we show |
|---|---|---|
| 25 | How well we used Tirion and SonarQube | Tirion build sessions listed in `docs/BUILD_LOG.md`; real tested code on `main`; unchanged quality gate passing |
| 25 | How well we used Omega | Five clear roles, saved steps, a kill test, and a readable log of 6+ hours |
| 20 | How well both work together | Their "Best" level: Omega hands every code change to Tirion, and nothing merges until SonarQube passes |
| 20 | Would a real team leave it running | Confirmed facts only, approval before sending, sandboxed code, limits, honest failures |
| 10 | Demo video | Clear in under 3 minutes |

Ties go to the higher "work together" score, so the Builder gets the most care.

**The fit risk.** The event asks for a developer chore. Job hunting is one that developers repeat for months, and the center of our version is code: finding, fixing and proving a bug. The README and video open with that.

**The judges.** The page lists 27, mostly software engineers plus several founders. It does not say who scores what. For engineers we show the failing test, the fix and the crash recovery. For founders we show an application they would want to receive.

**Bonus prizes.** The report targets Best Morning Report. Posts on X and LinkedIn go up before the deadline and tag Sonar, Future AGI and WeMakeDevs. Every member stars Omega.

### 9.1 Submission checklist

- [ ] Public repo started during the event, open source license, README, no secrets
- [ ] SonarQube Cloud project public, unchanged gate passing on `main`
- [ ] Log of 6+ unattended hours in `runs/`
- [ ] Pull-the-plug test recorded
- [ ] Video of 3 minutes or less: Tirion building, agents working, plug test, report
- [ ] README lists every other AI tool used
- [ ] Feedback form on Tirion and Omega
- [ ] X and LinkedIn links
- [ ] Both members registered, on one team and Omega starred

### 9.2 Video

| Time | Shot |
|---|---|
| 0:00 | A generic cold email, then one that contains a working fix |
| 0:15 | Resume upload, a smart follow-up question, confirm the facts |
| 0:40 | The night: crew at work, Tirion fixing, SonarQube passing |
| 1:20 | Kill the process. Restart. It carries on |
| 1:50 | Morning report: finalists, a rejection letter, the apology |
| 2:35 | Approve one. How Tirion built Vesper |

## 10. How it is built

Node.js 22.18+, plain JavaScript modules, a small local web server and Omega. No cloud account or database. Data stays in a private folder outside the repo (`~/.vesper`).

| Part | Place | Notes |
|---|---|---|
| Runner, checkpoints, log, call limit | `src/night/` | Starts from code we wrote for CutProof on Dec 21, during the event |
| Resume and questions | `src/profile/` | Facts with source lines and confirmed state |
| Job boards and picking | `src/jobs/` | Fixed rules first, then the model |
| Bug fixer | `src/builder/` | Tirion, tests, sandbox, review, SonarQube |
| Email, answers and checking | `src/apply/` | Claims linked to facts |
| Browser form filling | `src/forms/` | Stops before submit |
| Approval and sending | `src/outbox/` | Send once |
| App and report | `src/web/` | Local pages plus an exported public sample |

Tirion is the main tool used to write this code. Claude Code plans, reviews and runs tests. Both are listed in the README.

### 10.1 Order of work

1. **Bug fixer on one real issue.** Limit: 90 minutes. If it cannot work, Tirion instead repairs Vesper's own form filler when it meets a new form, behind the same tests and SonarQube check.
2. Resume, questions and confirmed facts.
3. Jobs, picking, writing and checking.
4. Night runner joins the parts. Kill test.
5. Report.
6. Form filling and send-once.
7. SonarQube on `main`, setup guide, one start command.
8. Practice run on the second Mac, then the real night.

If time runs short, cut in this order: extra job boards, automatic email sending (keep ready drafts), extra report motion. Never cut confirmed facts, approval, the kill test or the 6-hour run.

### 10.2 Who does what

- **Advaita:** product, code, tests, report, setup guide.
- **Smaran (`smaranz`):** runs the practice and the 6-hour night on a MacBook, saves the log, helps record the video.

The night Mac needs power, a setting that stops sleep, Tirion, Node, a signed-in Claude plan and a configured SonarQube patch project. A small group of settings goes in one file. `npm run doctor` checks all of it.

## 11. Done means

1. A new person can go from resume to confirmed facts without help.
2. Every sentence about the person in an application traces to a confirmed fact. A planted false claim is caught.
3. One real bug is reproduced, fixed by Tirion, tested, reviewed and passed by SonarQube.
4. Killing the run at three points repeats no finished work and sends no duplicate.
5. A 6+ hour run finishes with nobody touching it.
6. The report shows true totals, at least one honest failure if there was one, and works on a phone.
7. Nothing private is in the repo, the public log or the video.

## 12. Not doing

Mass applying, sending without approval, passing human checks, scraping behind a login, guessing email addresses, opening pull requests on company repos automatically, accounts, payments or a hosted version.
