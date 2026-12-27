/**
 * Loaded into the CLI before anything else (`talkToCli` in fixtures.mjs): with it a pipe passes for a terminal, so the program
 * asks its questions. Real terminals differ from one computer to the next, and there is no module here that makes one.
 */
process.stdin.isTTY = true;
process.stdout.isTTY = true;
