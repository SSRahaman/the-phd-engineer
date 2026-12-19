"use client";
import { FileDown } from "lucide-react";
import { skillTemplate, TEMPLATE_NAME } from "@/lib/skills/layout";
import { writeZip } from "@/lib/skills/zip";

/*
  "Download template": a .zip of a new skill in the recommended layout — SKILL.md, index.md,
  topics/, learn/ — to fill in and add back with Add skill.

  >>> WHY it is built in the browser and not served: the template is a pure function of
  lib/skills/layout.ts (the same text Claude gets from the write_skill prompt), and a route under
  /api/skills/ would take a name a skill could have (`APP_SKILL_NAMES`). Nothing is sent anywhere.
  >>> The files are stored, not compressed: six small text files, and the browser has no deflate
  the zip writer could be given without a dependency.
*/
export function SkillTemplate({ className = "btn" }: { className?: string }) {
  function download() {
    const enc = new TextEncoder();
    const zip = writeZip(skillTemplate().map((f) => ({ name: `${TEMPLATE_NAME}/${f.path}`, data: enc.encode(f.content) })));
    const url = URL.createObjectURL(new Blob([zip.slice().buffer], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${TEMPLATE_NAME}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return (
    <button type="button" className={className} onClick={download}
      title="A new skill in the recommended layout: SKILL.md, index.md, topics/ and learn/">
      <FileDown size={14} aria-hidden /> Download template
    </button>
  );
}
