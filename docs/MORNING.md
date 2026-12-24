# Two drafts looked ready. Both needed us.

**December 23, 2026** · 6h 10m unattended · 140 internships · 0 sent

[Watch the six-hour shift at 0:47](https://youtu.be/pOPQUJzVTew?t=47) · [Six-hour timeline](../runs/night-1/timeline.md) · [Exa repair replay](../runs/exa/README.md)

Start with Stripe's **Software Engineer, Intern (Summer)**. The role lists San Francisco and accepts computer science students. Read the draft, then check the application yourself. Put the Product Design internship second. The degree fits, but the posting also asks for product design experience.

## What I would do first

| Opening | What Vesper found | Your next move |
|---|---|---|
| Stripe · [Engineering](https://stripe.com/jobs/search?gh_jid=8128745) and [Product Design](https://stripe.com/jobs/search?gh_jid=8332681) | The Checker cleared both letters. The form reader saw just one field on each listing. | Disregard both ready labels. Open the actual applications and check the missing answers. |
| Ramp · Backend and Frontend | The two forms raised three and two questions, respectively. | Confirm your phone number and the requested dates. |
| Semgrep · Engineering | Six questions remained, including a request for a LinkedIn profile. | Supply only details you want to share. Finish the human check yourself. |
| Figma · Engineering | Eight questions remained. The code change passed its tests but failed independent review. | Leave the patch out. Check the phone and country fields. |

The student is fictional. No employer received an application. The [earlier trial screenshots](../README.md#what-you-control) illustrate the interface.

## How a newsletter looked like an application

At [17:23 and 17:24 UTC](../runs/night-1/timeline.md), Vesper recorded one field filled out of one for each Stripe job. That was the newsletter signup in the footer. The application lived on a separate Greenhouse page. The journal preserves both mistakes.

We changed the reader in a separate checkout. It now follows the matching Greenhouse job ID, ignores footer controls, and requires one identifiable application button inside the relevant form. We compared each destination with the page Stripe embeds. Both had **34 fields, 21 marked required**. Rechecking the same fictional profile offline raised **20 questions per application**. We entered nothing on either live form during that check. [Regression tests](../test/forms/browser.test.mjs) · [Submission checks](../test/web/apply.test.mjs)

## What we skipped

123 jobs were ruled out. For example, Datadog's Research Science internship requires a PhD student. Our applicant is an undergraduate. 11 more postings stayed in reserve. Four applications were already waiting for answers. The remaining two were the Stripe drafts above.

The Builder accepted **zero fixes** on this shift. Figma's test failed without its fix at 17:34:49 UTC, but at 17:38:23 the reviewer declined the change. Other projects hit installation failures or unsupported test tooling. A passing [Exa replay](../runs/exa/README.md) came from a separate practice.

## Follow-up after the shift

We [started from scratch with Exa](../runs/exa-fresh/README.md). This time one practice covered the job search, repair, review, SonarQube check and draft in 4m 34s. The fix passed on its first try. The form still needed answers, so nothing went out. That later result leaves the six-hour totals above unchanged.

## Check the clock

The shift ran from 17:17:06 to 23:27:21 UTC. It made 47 AI calls. After the initial search, the agents spent most of the interval waiting for new listings, rereading boards and checking whether the shortlisted roles were still open. 74 heartbeats appear in the [full log](../runs/night-1/log.jsonl). The longest gap between events was just over five minutes. [Readable timeline](../runs/night-1/timeline.md) · [Check it locally](DEMO.md#read-the-evidence)
