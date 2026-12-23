# Live stream

Live updates are off unless the server has `PHD_LIVE_UPDATES=1`.

| Setting | What a request gets |
| --- | --- |
| Off (default) | One release identifier, then the end of the answer. A browser that reconnects by itself (`Last-Event-ID: off`) gets a 204 and stops |
| On | The same identifier, then a change event for each change. The stream closes after nine minutes and the browser reconnects while the tab is visible |

The identifier names the serving Cloud Run revision. Staged revisions never broadcast a release through the cross-instance relay.

The reasons, and how to turn it on: `phd documentation/dev documentation/Releases.md`.
