# Domain docs

This is a single-context repository. Before changing an area:

1. Read `CONTEXT.md` for domain vocabulary.
2. Read relevant ADRs in `docs/adr/`.
3. If a root `CONTEXT-MAP.md` ever exists, follow it to the relevant context docs instead.

Use glossary terms consistently in code, tests, issues, and proposals. If a needed concept is missing, resolve the language rather than inventing a synonym.

Surface any contradiction with an ADR explicitly; do not silently override a decision. Update the relevant context, spec, or ADR when accepted behavior changes.

Missing optional docs are not an error. Create additional domain documentation only when a real concept or decision needs recording.
