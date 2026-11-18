# The issue format

A valid report becomes an issue with exactly these sections. The judge's
answer is checked against them (`issueProblems` in judge/report.js): a valid
verdict whose issue lacks one is kept as `unclear` and not filed. The
implementation workflow relies on them: it writes the reproduction test from
"Reproduction test" and has every ACn checked.

| Section | What it holds |
|---|---|
| `## Problem` | What goes wrong, for whom, how often if known. |
| `## Steps to reproduce` | Numbered, concrete. |
| `## Expected / Actual` | |
| `## Cause` | The code path, files as `path:line` at the judged commit. No code blocks. |
| `## Acceptance criteria` | `AC1` ... at most `AC5`, each checkable by an automated test. |
| `## Reproduction test` | Where in the repo's `tests.dir`, what it sets up (stand-ins only: no secrets, no real external services), the call it makes, the assertion that FAILS today. |
| `## Scope` | The files likely to change; what is out of scope. |
| `## Evidence` | Added by the judge service: links at the judged commits. |

Then a footer the service writes: the app, report id, deployment and commit,
who reported it, when it was judged and with what confidence. Never fix code.
