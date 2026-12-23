# A morning report

This is the page Vesper leaves for you. It comes from a real trial on Dec 22, 2026: real job boards, real Claude and real Tirion. The student is made up. The trial took 9 minutes, not a whole night, and nothing was sent.

![The morning page: two applications are ready, and 123 jobs at 22 companies did not float](images/morning.jpg)

## What it did

- Read 141 internships.
- Turned down 123 of them. Each one shows its reason and the line of the job post behind it.
- Got two applications ready, for Ramp and Semgrep.

![A letter, with the resume line and the job post line behind each claim](images/letter.jpg)

Every underlined sentence points to a confirmed fact. Click one to see it.

## What went wrong

- **No bug fix counts yet.** The Builder tried Semgrep three times and Ramp once.
- Semgrep, first try: the project uses a test runner Vesper does not know.
- Semgrep, second try: the project has no lockfile Vesper knows.
- Semgrep, last try: the fix reached the SonarQube step, but no SonarQube project was connected for fixes. Vesper did not count it.
- Ramp: the project could not be installed on this Mac.
- **A bot trap.** Semgrep's form has a question made to catch bots. Vesper left it open and asked the person. The picture above is from after the answer.
