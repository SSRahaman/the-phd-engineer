# Short command output

Agent 0.3.2 handles `EPIPE` on stdout in `bin/cli.mjs` for human commands. A downstream reader such as `head` may close the pipe while Node drains queued writes. Let the command finish so cleanup and any existing failure code survive. Other output errors use the redacting stderr logger and set a failure code. Hook and MCP streams have their own lifecycle.

## Where a line goes

| Stream | What | Example |
| --- | --- | --- |
| stdout | The result, for a person, a script or Claude | The JSON of `phd context show`, the list of files a sync did not finish |
| stderr | Progress (only in a terminal), warnings and errors | `This is the copy on this computer, from 3 h ago.` |

`phd context show` begins its JSON with `asOf`, the time of the last check. A reader that keeps only stdout knows the age as well.

## A run that could not finish

It ends with exit code 1, says what is done, and names what is not (#card1410):

```text
  Not done (6)
    dev documentation/page 4.md
    …
    The next run goes on from here.
  ✗ The dashboard stopped answering after 6 of 12 files. Done: 6 uploaded
    fix: check your connection, then run the same command again. Finished files are not sent twice
```

Never write "failed" for a request whose answer is missing: the dashboard may have carried it out. `ApiError.neverLeft` says when it surely has not.

## Tests

Run `node --test test/cli.test.mjs` from the agent directory. The test closes a real child process pipe and then checks full output with a second reader. The words of a run that breaks off are in `test/documentation-size.test.mjs` and `test/bad-line.test.mjs`.
