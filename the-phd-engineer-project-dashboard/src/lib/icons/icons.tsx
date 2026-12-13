"use client";
import {
  User, Users, Server, Box, Boxes, Zap, Cpu, Database, FileStack, Layers, HardDrive, ChartBar,
  Binary, ListOrdered, Webhook, Scale, Radio, Network, Globe, Wifi, Shield, Lock, KeyRound,
  EyeOff, Activity, Bell, GitBranch, GitFork, Clock, Brain, AppWindow, Laptop, Smartphone, Mail,
  Folder, File, Code, Settings, House, Cloud, type LucideIcon,
} from "lucide-react";
import { PRIMITIVE_ICONS } from "./iconKeys";

/**
 * Primitive code-name → a rendered glyph, for the icon picker's grid. We REUSE lucide
 * (the app's icon set) rather than hand-draw every glyph (DRY — Pragmatic §7): each
 * primitive maps to the closest lucide icon. `iconKeys.ts` is the string catalog
 * (server-safe); this is the client render map. Both derive their code list from the
 * same catalog.
 *
 * >>> Keep PRIM in step with MAP in scripts/gen-primitive-svg.mjs: that script turns the
 * same code→lucide pairing into `primitiveSvg.ts`, the markup an INSERTED icon is served
 * from. If the two disagree, the picker shows one glyph and the note renders another.
 */

// Primitive code → lucide component.
const PRIM: Record<string, LucideIcon> = {
  user: User, users: Users, server: Server, container: Box, kubernetes: Boxes, function: Zap, cpu: Cpu,
  database: Database, nosql: FileStack, cache: Layers, bucket: Box, storage: HardDrive, analytics: ChartBar, vector: Binary,
  queue: ListOrdered, webhook: Webhook, loadbalancer: Scale, cdn: Radio, gateway: Network, dns: Globe, network: Network,
  firewall: Shield, globe: Globe, wifi: Wifi, lock: Lock, shield: Shield, key: KeyRound, secret: EyeOff,
  monitoring: Activity, bell: Bell, pipeline: GitFork, git: GitBranch, scheduler: Clock, ai: Brain,
  browser: AppWindow, laptop: Laptop, smartphone: Smartphone, mail: Mail, folder: Folder, file: File,
  code: Code, settings: Settings, home: House, cloud: Cloud,
};
/* >>> The "gcp-*" lucide stand-ins were removed (user directive): Google Cloud
 * PRODUCTS render Google's REAL artwork from `gcpIcons.ts` via the `gcp:` codes
 * (see GcpGlyph.tsx), so a tinted generic glyph is no longer the GCP path. */
const LABEL = new Map(PRIMITIVE_ICONS.map((i) => [i.code, i.label]));

/** Resolve a primitive code → { Icon, label }. Unknown codes fall back to a box. */
export function primitiveIcon(code: string | undefined): { Icon: LucideIcon; label: string } {
  const c = code ?? "";
  if (c in PRIM) return { Icon: PRIM[c], label: LABEL.get(c) ?? c };
  return { Icon: Box, label: LABEL.get(c) ?? c };
}
