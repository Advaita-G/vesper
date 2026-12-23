# How Vesper was built

All work happened during the event, on Dec 22 and 23, 2026. Times are Pacific.

## Tirion sessions

| Time | Session | Built | Result |
|---|---|---|---|
| 10:26 | `sess_868466e85e0c872e` | First proof: a failing test for a real bug in `exa-js` | Test shows the bug |
| 10:27 | `sess_90a62a184deef18f` | The fix for that bug | Works |
| 10:36 | `sess_7d90de33b0d63f6f` | `src/profile/` | Completed |
| 10:41 | `sess_80516d9fa2f2e301` | `src/jobs/` | Completed |
| 10:43 | `sess_71a06a8459bed51d` | `src/builder/` | Completed |
| 10:43 | `sess_84d24fbb19a09661` | `src/apply/` | Completed |
| 10:50 | `sess_ac1414681c3c53a7` | `src/outbox/` and `src/forms/` | Completed |
| 10:52 | `sess_12859fa1aa7d2bd1` | `src/web/` | Failed. Finished with Claude Code |
| 11:11 | `sess_c010e8888354f750` | `src/night/` and the doctor | Completed |
| Dec 23, 9:41 | `sess_6b7662de715bcfdd` | Fixes for the 25 issues of our first SonarQube Cloud scan | Completed. 320 tests pass |
| Dec 23, 9:49 | `sess_ed0220286b441689` | Fixes for the 5 issues of the second scan | Completed. The run id check in `prototypes/index.js` was finished with Claude Code |

Tirion also runs inside the product: it makes every code change of the Builder.

## Other AI tools

- **Claude Code:** plan and spec, the website and its design, review, tests, and later fixes to the code above.
- **Codex:** design and code review, and the second opinion on the Builder's fixes.
