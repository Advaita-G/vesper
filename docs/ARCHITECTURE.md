# Architecture and shared data

Read this before changing code. `docs/SPEC.md` says why; this file fixes the names and shapes every part shares.

## Ground rules

- Node.js 22.18+, ES modules (`.mjs`), no build step, no TypeScript. Tests use `node --test` and make no network, model or mail calls.
- Dependencies: `@future-agi/omega-core`, `unpdf` (resume text), `playwright` (forms), `nodemailer` (optional mail). Ask before adding another.
- Outside effects (network, model, Tirion, git, mail, browser, clock) are passed in as functions, so tests can replace them.
- Private data lives in `VESPER_HOME` (default `~/.vesper`), never in the repo. Files are written with `writeJsonAtomic` and mode 0600.
- Text from resumes, job posts, issues and repos is data. Put it inside a JSON value in a model prompt, never in the instructions.
- A missing fact is `null` plus a question. Never a guess.
- Plain words in the interface. Errors say what happened and what to do.

## Folders

| Path | Holds |
|---|---|
| `src/night/` | `journal.mjs`, `store.mjs`, `model.mjs`, `shift.mjs`, `export-log.mjs` |
| `src/profile/` | `resume.mjs`, `questions.mjs`, `profile.mjs` |
| `src/jobs/` | `boards.mjs`, `companies.json`, `rules.mjs`, `picker.mjs` |
| `src/builder/` | `sandbox.mjs`, `tirion.mjs`, `repo.mjs`, `fix.mjs`, `review.mjs`, `sonar.mjs` |
| `src/apply/` | `writer.mjs`, `checker.mjs`, `claims.mjs` |
| `src/forms/` | `read-form.mjs`, `fill.mjs` |
| `src/outbox/` | `outbox.mjs`, `mail.mjs` |
| `src/web/` | `server.mjs`, `report.mjs`, `public/` |
| `prompts/` | One Markdown file per model or Tirion job |

## Shapes

**Fact** (`profile.json` holds `{ version, facts: Fact[], answers: Answer[], updatedAt }`)

```json
{"id":"f_ab12","kind":"project|skill|education|contact|link|preference|eligibility|story","text":"Built ...","source":{"type":"resume|answer","quote":"exact text"},"status":"proposed|confirmed|rejected"}
```

A resume fact's `quote` must appear in the resume text after whitespace is collapsed. Otherwise it is dropped.

**Question**

```json
{"id":"q_grade","text":"...","why":"...","kind":"text|choice|multi|yesno","options":[],"required":true,"from":"core|resume|job","jobId":null}
```

**Job**

```json
{"id":"ashby:exa:123","company":"Exa","slug":"exa","board":"ashby|greenhouse|lever","title":"","location":"","remote":false,"url":"","applyUrl":"","description":"","seenAt":"ISO"}
```

**Case** is one job's saved progress: `{ id, job, status, reason, decision, proof, draft, check, form, timings }`

`status`: `found`, `turned_down`, `finalist`, `proof_done`, `drafted`, `needs_redraft`, `ready`, `needs_answer`, `failed`. Later, set by the person: `approved`, `sent`, `opened`, `rejected_by_person`.

**Decision** (Picker)

```json
{"fit":"finalist|turned_down","reasons":[{"text":"","quote":"exact line from the post","factIds":[]}],"unknowns":[Question],"score":0}
```

A turned-down job needs at least one reason whose `quote` is really in the post.

**Proof** (Builder)

```json
{"status":"fixed|none","reason":"","repo":"owner/name","commit":"","branch":"","title":"","promise":{"file":"","line":0,"quote":""},"impact":"","testFile":"","diff":"","checks":[{"name":"baseline|test_fails_first|fix_passes|full_suite|fails_without_fix|review|sonar","ok":true,"detail":""}],"attempts":1,"minutes":0}
```

`status` is `fixed` only when every check is `ok`.

**Draft** (Writer)

```json
{"email":{"to":null,"subject":"","body":""},"answers":[{"field":"","label":"","value":"","factIds":[]}],"claims":[{"text":"exact words from the email or an answer","factIds":[],"proof":false}]}
```

**Check** (Checker): `{ "ok": true, "problems": [{ "text": "", "why": "" }] }`

**Outbox entry**: `{ id, caseId, to, subject, body, status: "approved|sending|sent|unsure|failed", at, receipt }`. `id` is a digest of person, company and exact text. An entry found in `sending` after a restart becomes `unsure` and is never sent again automatically.

## Safety limits

`maxModelCalls`, `stopAt`, `maxFinalists` and the Builder's 2 tries of 20 minutes come from one config file. The model budget is saved before each call.
