/*
  What a project is built on — ONE list, used by the new-project form, the project settings and
  the agent (`phd link --framework`).

  >>> WHY it matters beyond a label: the framework decides which extra tabs a project gets
  (Frappe → apps; Rust → workspace), which steps its SOP is seeded with (lib/sopSeed) and how the
  device agent indexes it (Cargo workspaces, bench apps). An unknown value is harmless — the
  project simply gets no framework-specific extras — so the list can grow without a migration.
*/
export interface FrameworkOption { value: string; label: string }

export const FRAMEWORKS: readonly FrameworkOption[] = [
  { value: "nextjs", label: "Next.js" },
  { value: "react", label: "React" },
  { value: "react-native", label: "React Native" },
  { value: "nodejs", label: "Node.js" },
  { value: "rust", label: "Rust" },
  { value: "python", label: "Python" },
  { value: "django", label: "Django" },
  { value: "frappe", label: "Frappe" },
  { value: "go", label: "Go" },
  { value: "zig", label: "Zig" },
  { value: "javascript", label: "JavaScript" },
  { value: "vanilla", label: "HTML / CSS / JS" },
  { value: "other", label: "Other" },
];

// Keep single selections byte-for-byte compatible with existing projects and agents.
// Multiple IDs share the existing text column. Match complete IDs (react ≠ react-native).
export function frameworkIds(value: string | null | undefined): string[] {
  return [...new Set((value ?? "").split(",").map(id => id.trim()).filter(Boolean))];
}

export function hasFramework(value: string | null | undefined, id: string): boolean {
  return frameworkIds(value).includes(id);
}

export function frameworkLabel(value: string | null | undefined): string | null {
  return frameworkIds(value).map(id => FRAMEWORKS.find(f => f.value === id)?.label ?? id).join(", ") || null;
}

/** Accept form arrays and existing single or comma-separated command line values. */
export function frameworkInput(input: unknown): string | null | undefined {
  if (input == null) return null;
  const parts = Array.isArray(input) ? input : [input];
  if (parts.some(v => typeof v !== "string")) return undefined;
  const ids = frameworkIds(parts.join(","));
  if (ids.some(id => id.length > 40) || ids.length > 100) return undefined;
  return ids.join(",") || null;
}
