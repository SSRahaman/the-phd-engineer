# Live stream

The signed-in dashboard receives one release identifier when the event stream connects. It identifies the serving Cloud Run revision, including after a reconnect. Staged revisions never broadcast a release through the cross-instance relay. The stream closes after nine minutes and reconnects automatically while visible.
