import { EmptyState } from "../ui/EmptyState";

/*
  What every tab that shows indexed facts says before a device has sent an index.

  >>> RULE: the server cannot index — the code is on the user's machine. There is no button here
  on purpose: the only thing that can produce an index is `phd index`, run where the code is.
*/
export function NoIndex({ title = "No device has indexed this project yet." }: { title?: string }) {
  return (
    <div className="panel">
      <EmptyState title={title} body={<>Run <code className="code">{"phd\u00a0index"}</code> in the project folder.</>} />
    </div>
  );
}

/**
 * A new bench holds stock apps only, and `phd` never indexes those. Its index is there and empty, so another run changes nothing (#card1659).
 * "was found": an app that is a link into the bench is not in the report, and the page cannot know of it. `phd index` names it.
 */
export function NoOwnApp() {
  return (
    <div className="panel">
      <EmptyState title="No app of your own was found in this bench." body={<>Stock apps are not shown here. Make your first app with <code className="code">{"bench\u00a0new-app"}</code>, then run <code className="code">{"phd\u00a0index"}</code> in the bench folder.</>} />
    </div>
  );
}
