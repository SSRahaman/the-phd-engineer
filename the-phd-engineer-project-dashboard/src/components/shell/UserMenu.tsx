"use client";
import { useState } from "react";
import { LogOut, Pencil } from "lucide-react";
import { useRefresh } from "@/lib/useRefresh";
import { NameDialog } from "../access/NameDialog";
import { MenuButton } from "../ui/Menu";
import { toast } from "../Toaster";
import { clearRecents } from "./CommandPalette";

/**
 * Who is signed in, their name to change, and the way out. Access → People is only for owners, so this is where a member does it.
 *
 * >>> After signing out the browser does a FULL navigation to /login, not a client-side one: the
 * root layout read the signed-in user when it rendered and is not rendered again by a soft
 * navigation, so the shell would keep showing the account that just left.
 */
export function UserMenu({ id, name, email }: { id: string | null; name: string; email: string | null }) {
  const [naming, setNaming] = useState(false);
  const refresh = useRefresh();
  async function signOut() {
    const res = await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
    if (!res || (!res.ok && res.status !== 401)) { toast("Could not sign out. Check the connection and try again.", "error"); return; }
    // >>> The palette's recent list holds the TITLES of what this person opened. It must not greet
    // the next person who signs in on this browser.
    clearRecents();
    window.location.assign("/login");
  }
  return (
    <>
      <MenuButton
        label={`Account: ${name}`} className="user-btn" align="start"
        header={email && email !== name ? <>{name}<br />{email}</> : name}
        items={[
          ...(id ? [{ id: "name", label: "Change name", icon: <Pencil size={14} aria-hidden />, onSelect: () => setNaming(true) }] : []),
          { id: "signout", label: "Sign out", icon: <LogOut size={14} aria-hidden />, onSelect: () => void signOut() },
        ]}
      >
        <span className="avatar" aria-hidden>{name.trim().charAt(0).toUpperCase() || "?"}</span>
        <span className="user-name truncate">{name}</span>
      </MenuButton>
      <NameDialog person={naming && id ? { id, name } : null} self onClose={() => setNaming(false)} onSaved={refresh} />
    </>
  );
}
