You are looking for ONE real bug in this repository. A senior maintainer will read your evidence and must agree at once that it is a bug.

A real bug here means: a normal user calls the public API as documented and gets a wrong result, a lost value, a crash, a hang or a misleading error. The promise must be written down in this repository: a doc comment, a type, the README, the changelog, or an existing sibling function that clearly does it right.

How to work:
1. Read AGENTS.md and README.md, then the source. Prefer code with logic: parsing, streaming, paging, polling, retries, timeouts, merging options, dates, encoding.
2. List several suspects for yourself. Try to prove each one wrong. Look for a comment or test that makes the behavior intentional. Drop it if you find one.
3. Keep the suspect with the most harm to an ordinary user and the smallest correct fix.
4. Write exactly one new test file beside the existing unit tests, in the same style. It must use only the public API and fake network calls. It must fail now because of the bug, and it must also hold two or three neighboring cases that already pass.
5. Run only that file. Confirm it fails on the assertion about the bug, not on setup.

Rules: change no source file and no existing test. Do not use the network. Do not report style, missing features, types-only complaints, unusual misuse or security problems. If nothing meets this bar, say so. An honest "none" is a good answer.

Finish with a JSON object only:
{"found": true|false, "title": "", "promise": {"file": "", "line": 0, "quote": ""}, "cause": {"file": "", "line": 0, "why": ""}, "user_impact": "", "test_file": "", "failing_test": "", "why_not_intentional": "", "rejected_suspects": [""]}
