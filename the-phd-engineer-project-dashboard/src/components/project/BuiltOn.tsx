"use client";
import { FRAMEWORKS, frameworkIds, frameworkLabel } from "@/lib/frameworks";
import { MultiSelect } from "../MultiSelect";
import { Field } from "../ui/Field";

export function BuiltOn({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const ids = frameworkIds(value);
  const legacy = ids.filter(id => !FRAMEWORKS.some(option => option.value === id));
  const options = [...FRAMEWORKS, ...legacy.map(id => ({ value: id, label: frameworkLabel(id) ?? id }))];
  return (
    <div className="built-on">
      <Field label="Built on" hint={ids.length > 3 ? frameworkLabel(value) : "Choose one or more technologies. You can change these later."}>
        <MultiSelect values={ids} options={options} onChange={next => onChange(next.join(","))} placeholder="Not set" width="100%" />
      </Field>
    </div>
  );
}
