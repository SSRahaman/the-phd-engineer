# Project tabs

`ProjectWithBoard` keeps a single board subscription while switching between project tabs. The Overview statistic, Board badge and lanes use the same open cards. Projects with no board render the empty state.

Memory, SOP, roadmap and the project form keep what is typed until the server has it ([Drafts](../../../docs/drafts.md)). The form remembers each field with what it was when the person began with it, and sends only those: what somebody else changes meanwhile in another field is shown and stays.
