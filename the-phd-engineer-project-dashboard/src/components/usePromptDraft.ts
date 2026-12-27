"use client";
import { useEffect, useRef, useState } from "react";
import { openPromptDraft, type PromptView } from "@/lib/promptDraft";

/** The request of the Prompt tab (lib/promptDraft.ts). Mount once per account/project/app. */
export function usePromptDraft(url: string, owner: string) {
  const [view, setView] = useState<PromptView>();
  const open = useRef<ReturnType<typeof openPromptDraft> | null>(null);
  useEffect(() => {
    const request = openPromptDraft(url, owner, setView);
    const visible = () => { if (document.hidden) request.flush(); else void request.sync(); };
    open.current = request;
    window.addEventListener("online", request.sync);
    window.addEventListener("focus", request.sync);
    window.addEventListener("pagehide", request.flush);
    document.addEventListener("visibilitychange", visible);
    return () => {
      request.close();
      open.current = null;
      window.removeEventListener("online", request.sync);
      window.removeEventListener("focus", request.sync);
      window.removeEventListener("pagehide", request.flush);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [url, owner]);
  return { view, setRequest: (text: string) => open.current?.edit(text),
    resolve: (local: boolean) => open.current?.resolve(local), retry: () => void open.current?.sync() };
}
