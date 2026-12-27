"use client";
import { useMemo } from "react";
import { Dropdown } from "./Dropdown";
import { useFetched } from "./ui/useFetched";

/*
  The "which app am I looking at" control for a Frappe bench project.

  >>> WHY it lives here: a bench holds many apps, and SOP, prompts, cards, memory and docs are all
  scoped the same way (`?app=` / `app`). Every tab needing that choice would otherwise repeat the
  same fetch + state + dropdown, and they would drift apart (DRY — Pragmatic §7). One hook + one
  control keeps every tab asking the question identically.

  `app === ""` means the project/bench itself — never an app. Non-Frappe projects get an empty
  list, so callers simply render nothing.

  >>> The app list is DEVICE DATA: the server never opens a bench folder. A device that has the
  bench reports its apps (the `frappe` facet); until one has, the list is empty.
*/

/** The apps in this project's bench (empty for a non-Frappe project, or for no project at all). */
export function useBenchApps(projectId: string | null): string[] {
  const { data } = useFetched<{ facet: { apps?: { name: string }[] } | null }>(projectId ? `/api/projects/${projectId}/facets/frappe` : null);
  return useMemo(() => (data?.facet?.apps ?? []).map((a) => a.name).filter(Boolean), [data]);
}

/**
 * The bench and its apps, for every menu that asks which of them something belongs to.
 * >>> RULE: "The bench itself" is the one name of what belongs to no app. The menu of the board had another one (#card1658).
 * `none` is its value: "", and another one on the board, where "" shows all apps.
 */
export const appOptions = (apps: readonly string[], none = "") =>
  [{ value: none, label: "The bench itself" }, ...apps.map((a) => ({ value: a, label: a }))];

/** Renders nothing when the project has no bench — so a caller can drop it in unconditionally. */
export function AppScopePicker({ apps, value, onChange, noun }: {
  apps: string[];
  value: string;
  onChange: (v: string) => void;
  /** What is being scoped — names the control for a screen reader, e.g. "notes", "memory". */
  noun: string;
}) {
  if (apps.length === 0) return null;
  return (
    <div className="cluster app-scope">
      <span className="label">App</span>
      <Dropdown value={value} onChange={onChange} size="sm" width={200} ariaLabel={`Show the ${noun} of`}
        options={appOptions(apps)} />
    </div>
  );
}
