# Project tabs

`ProjectWithBoard` keeps a single board subscription while switching between project tabs. The Overview statistic, Board badge and lanes use the same open cards. Projects with no board render the empty state.

Memory, SOP, roadmap and the project form keep what is typed until the server has it ([Drafts](../../../docs/drafts.md)). The form remembers each field with what it was when the person began with it, and sends only those: what somebody else changes meanwhile in another field is shown and stays.

`DisconnectDialog.tsx` takes projects out of their group and says what is left to do on the computers. Its requests and its words are in `disconnect.ts`, so `test/disconnect.test.ts` can send them without a browser ([Table of services](<../../../../phd documentation/dev documentation/Table of services.md>)).

Activity, Memory, Roadmap and SOP follow what Claude changes: at once with live updates, and without them when the reader comes back to the page after more than 30 seconds. The SOP waits while one of its steps is in the editor, because a step that Claude deletes would go away with the words in it (#card1721). Words in the form below the list do not hold it back.
