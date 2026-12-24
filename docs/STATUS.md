# What we verified

December 23, 2026. All applicant profiles used in these demonstrations were fictional. No real application, email, pull request or upstream merge was made.

| Run | Result | Limit |
|---|---|---|
| [Fresh Exa practice](../runs/exa-fresh/README.md) | 4m 34s. One repair attempt and one Claude plan. Review, gate, local commit and draft completed in the same run. 100% coverage on new code. | A separate practice after the video. The form still needed answers. |
| [Unattended shift](../runs/night-1/timeline.md) | 6h 10m, 140 real listings, 47 AI calls and 74 heartbeats. No restart. | The [morning review](MORNING.md) caught two false ready labels. Four other drafts needed answers. No fix qualified on this run. |
| [Crash practice](../runs/plug-test/timeline.md) | We killed the process during Tirion's Exa repair. Omega resumed the unfinished step with the failing test already locked. | The patch scanner was unconfigured. Vesper refused to credit the repair. |
| [Saved patch replay](../runs/exa/README.md) | The exact Exa diff passed 397 unit tests and type checking. With coverage supplied, SonarQube passed the changed file at 95% new coverage. | We started this replay manually after review. The local result changed neither original journal. |
| [Main project](https://sonarcloud.io/project/overview?id=Advaita-G_vesper) | [Revision `a52ba7e`](https://sonarcloud.io/api/qualitygates/project_status?analysisId=2f360e5e-7ff4-4174-881c-2d36d3f1fc5a) passed with zero open issues after the original 25 findings. | The live badge follows the latest push. Each new revision needs its own analysis. |
| [Form checks](../test/web/apply.test.mjs) | Two real Stripe pages checked read-only after the fix. Local tests exercise form submission, Undo, human checks, uncertain responses and restarts. | No live employer delivery or real SMTP delivery tested. |

## Limits that matter

- The Builder currently needs macOS. Unsupported runners, missing lockfiles and installation errors can leave a good draft without a patch. Automatic coverage collection for patch scans currently supports Vitest.
- One Builder at a time should use a given patch project. Two scans compare successive versions of the same files on its main branch.
- An earlier attempt ran into a plan limit. The later single-plan practice succeeded in eight calls. It still needs available quota on that plan.
- Job sites change. Check the destination, the actual employer form and every claim before approving. If Vesper cannot identify a single application button, finish manually. Avoid directing the app to a real submission during a demo.
- The long run was scheduled for daytime Pacific hours. Its [timestamps](../runs/night-1/log.jsonl) are UTC. The log includes time waiting between scans.
