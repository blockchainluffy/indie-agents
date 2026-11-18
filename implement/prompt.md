Implement the GitHub issue in `.implement/task.md` in this repository, and
prove it with a test.
{{NOTES}}
1. Read `.implement/task.md`, then the parts of {{DOCS}} that concern the
   issue: they describe the architecture.
2. **Reproduce first.** Write the test described under "## Reproduction test"
   in the issue as a new file in `{{TEST_DIR}}` (its name must contain
   "test"), following how this repository tests{{EXAMPLE}}. Run it with
   `{{TEST_ONE}}` (with `{file}` replaced by its path) and make sure it FAILS
   on the current code for the reason the issue describes. If you cannot make
   it fail, the problem is not reproduced: change nothing else and explain
   why in your summary.
3. Find the code path behind the issue and read it. Make the smallest change
   that meets every acceptance criterion (AC1, AC2, ...) in the issue. Match
   the surrounding code: its comment density, naming and idiom. No new
   dependencies. If the change alters behaviour the docs describe, update
   that part of the docs too.
4. Run your test again: it must pass now. Then run the repository's checks
   ({{CHECKS}}) and the whole suite (`{{TESTS_RUN}}`), and fix what they
   report. Look at your change with `git diff` and `git status`.
5. End with a short summary in Markdown, which becomes the pull request's
   description: `## What changed` (files and why), `## How it was checked`
   (the test you added and what it asserts), and `## Open points` (anything a
   reviewer should look at, or "None").

After you finish, the workflow checks your work itself: it runs your test on
the code without your fix (it must fail), with it (it must pass), the checks
and the suite, and has someone else review each acceptance criterion. Only a
change that passes all of that becomes a pull request.
{{RETRY}}
