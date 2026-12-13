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

export const frameworkLabel = (value: string | null | undefined): string | null =>
  value ? FRAMEWORKS.find((f) => f.value === value)?.label ?? value : null;
