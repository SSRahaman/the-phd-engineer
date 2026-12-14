import { redirect } from "next/navigation";

// >>> Abbreviations are a setting, so they live under Settings. The old address still works.
export default function AbbreviationsPage() {
  redirect("/settings?tab=abbreviations");
}
