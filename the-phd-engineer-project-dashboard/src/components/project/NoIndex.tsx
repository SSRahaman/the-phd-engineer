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
