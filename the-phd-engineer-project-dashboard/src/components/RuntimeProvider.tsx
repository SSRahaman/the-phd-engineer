"use client";
import { createContext, useContext } from "react";

/*
  What the browser is allowed to know about the server it is talking to — and who is signed in.
  The root layout fills it from `publicRuntime()` and the current principal. Nothing secret, and
  nothing that names a connection: backend NAMES only.
*/
export interface ClientRuntime {
  revision: string | null;
  mode: "local" | "hosted";
  authRequired: boolean;
  /** Do open pages change by themselves? (`liveUpdatesOn` in lib/runtime.ts) */
  live: boolean;
  db: string;
  objects: string;
  /** Is there a Machine screen on this server? (`machineViewOn` in lib/runtime.ts) */
  machine: boolean;
  user: { id: string | null; name: string; email: string | null; role: "owner" | "member" | null } | null;
}

const fallback: ClientRuntime = { mode: "local", revision: null, authRequired: false, live: false, db: "firestore", objects: "gcs", machine: false, user: null };
const Ctx = createContext<ClientRuntime>(fallback);

export function RuntimeProvider({ value, children }: { value: ClientRuntime; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useRuntime(): ClientRuntime {
  return useContext(Ctx);
}
