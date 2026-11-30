# Ally directory cohorts

The directory accepts an optional accepted/declined decision filter applied
before totals and pagination in both PostgreSQL and local storage. Existing
queries without it are unchanged. Decision timestamps come from the current
recorded decision; absent values remain null, never inferred from creation time.
Rows include the existing chart workspace path and consistent nullable columns.
Planned admission dates remain plans, independent of confirmed arrival. This
change writes no records and alters no workflow or admission rules.

Validation: `scripts/ally-source.test.mjs` and
`scripts/workspace-multi-filter.test.mjs`, including disposable PostgreSQL parity.
