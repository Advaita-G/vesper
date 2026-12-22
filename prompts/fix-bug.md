A new test in this repository shows a real bug. Fix the bug in the source code.

The test file is locked. Do not edit it, any other test, any config, any lockfile or the changelog. Change source files only.

A senior maintainer will read your change. They want:
- the cause fixed, not the test satisfied. Handle the whole class of inputs the documented promise covers, including ones the test does not try;
- the smallest change that is fully correct, in the style of the code around it;
- no new dependency, no public API change, no unrelated edit;
- a short comment only where the reason is not obvious.

Before you edit, think through the inputs that could break your fix. After you edit, run the locked test, then the unit tests, then the type check if the project has one. If you cannot make a correct fix, undo your edits and say so.

Finish with one short paragraph: what was wrong, what you changed, and any input you know is still not handled.
