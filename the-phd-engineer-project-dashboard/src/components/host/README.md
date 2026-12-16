# components/host

The Machine screen (`/machine`): the machine this dashboard runs on, laid out for a phone.

| File | What it does |
| --- | --- |
| `MachineView.tsx` | Asks `GET /api/host` every 5 seconds while the tab is in view and draws the answer: Now (processor, memory, disks), History, Claude Code programs, Listening ports, Busiest programs. |

## Rules

- **The component only draws.** Every decision (when a figure is high, what a refusal does to the
  screen, when the timer stops, whether a body is the route's answer) is a pure function in
  `src/lib/host/view.ts`, tested in `test/hostView.test.ts`. A `.tsx` file cannot be loaded by the
  test runner, so a rule written here would be a rule nobody checks.
- **One request at a time, and only while the tab is in view.** A phone left in a pocket asks
  nothing. A slow answer is never overtaken by a second request.
- **A refusal clears the figures; a failed request keeps them and says they are old.** A person
  who signed out elsewhere must not keep reading the machine; a train tunnel must not blank it.
- **A warning is a word, never only a colour** (`Badge` beside the gauge).
- **No command line is shown.** The route does not send one; the screen says so under the list.

## Not checked

Nobody has looked at this screen in a browser: no test browser can be installed on the build
machine. It compiles, passes the design rules (`test/uiRules.test.ts`), is served by a real start
and its rules are tested. Its look on a phone is unverified.
