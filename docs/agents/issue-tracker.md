# Issue tracker: GitHub

Issues and specs live in GitHub. Use `gh` inside the clone; it infers `ben-me/shopping-list` from the remote.

## Common operations

- Create: `gh issue create --title "..." --body "..."` (use a heredoc for multiline bodies).
- Read: `gh issue view <n> --comments`; list with `gh issue list --state open` and JSON filters as needed.
- Comment: `gh issue comment <n> --body "..."`; close with `gh issue close <n> --comment "..."`.
- Labels: `gh issue edit <n> --add-label "..."` or `--remove-label "..."`.

“Publish to the issue tracker” means create an issue. “Fetch the relevant ticket” means read it with `gh issue view`.

## Worktrees and review-gated PRs

- Do all work in `./.worktrees/<feature>`; never implement in the main checkout.
- Create it from main with `git worktree add ./.worktrees/<feature> -b <branch>`.
- Commit on that branch and open a PR with `gh pr create --fill` or an explicit title/body.
- **ben-me must review and approve every PR before merge. Never self-merge or push directly to main.**

PRs are also a triage surface and use the same labels. Use `gh pr view <n> --comments`, `gh pr diff <n>`, and the corresponding `gh pr` comment/edit/close commands. For external triage, retain only authors whose association is `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, or `NONE`.

Issues and PRs share GitHub's number space. Resolve a bare number with `gh pr view <n>`, falling back to `gh issue view <n>`.

## Wayfinder

A **map** is one issue labelled `wayfinder:map`; child tickets use `wayfinder:research`, `prototype`, `grilling`, or `task`.

- Create children as native sub-issues through GitHub's sub-issues API. If unavailable, use a map task list and put `Part of #<map>` at the top of each child.
- Add native blocking dependencies with `POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-database-id>`. The database id comes from `gh api repos/<owner>/<repo>/issues/<n> --jq .id`, not the issue number or node id. If unavailable, use `Blocked by: #<n>` at the top.
- The frontier is the first unassigned open child in map order with no open blockers. Claim it with `gh issue edit <n> --add-assignee @me` before other writes.
- Resolve with an issue comment, close the child, and append the resulting context pointer to the map's decisions.
