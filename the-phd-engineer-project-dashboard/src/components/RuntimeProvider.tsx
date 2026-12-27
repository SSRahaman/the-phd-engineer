"use client";
import { createContext, useContext, useMemo, useState } from "react";

/*
  What the browser is allowed to know about the server it is talking to — and who is signed in.
  The root layout fills it from `publicRuntime()` and the current principal. Nothing secret, and
  nothing that names a connection: backend NAMES only.
  The layout is drawn once per tab. Who is signed in is renewed with each page that is read (ui/LiveRefresh.tsx).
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
const Renew = createContext<(user: ClientRuntime["user"]) => void>(() => {});

export function RuntimeProvider({ value, children }: { value: ClientRuntime; children: React.ReactNode }) {
  const [user, setUser] = useState(value.user);
  const runtime = useMemo(() => ({ ...value, user }), [value, user]);
  return <Renew.Provider value={setUser}><Ctx.Provider value={runtime}>{children}</Ctx.Provider></Renew.Provider>;
}

/** Tells the frame who is signed in, as the newest answer of the server says. */
export const useRenewUser = () => useContext(Renew);

export function useRuntime(): ClientRuntime {
  return useContext(Ctx);
}
