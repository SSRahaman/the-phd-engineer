"use client";
import {
  User, Users, Server, Box, Boxes, Zap, Cpu, Database, FileStack, Layers, HardDrive, ChartBar,
  Binary, ListOrdered, Webhook, Scale, Radio, Network, Globe, Wifi, Shield, Lock, KeyRound,
  EyeOff, Activity, Bell, GitBranch, GitFork, Clock, Brain, AppWindow, Laptop, Smartphone, Mail,
  Folder, File, Code, Settings, House, Cloud, type LucideIcon,
} from "lucide-react";
import { FLOW_ICONS_META, GCP_BLUE } from "./iconKeys";

/**
 * code-name → a rendered glyph, for the flow canvas. We REUSE lucide (the app's
 * icon set) rather than hand-draw 60 SVGs (DRY — Pragmatic §7): each primitive
 * maps to the closest lucide icon; each GCP product maps to its category glyph
 * tinted GCP blue. `iconKeys.ts` is the string catalog (server-safe); this is the
 * client render map. Both derive their code list from the same catalog.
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
 * PRODUCTS now render Google's REAL artwork from `gcpIcons.ts` via the `gcp:` codes
 * (see GcpGlyph below), so a tinted generic glyph is no longer the GCP path. */
const LABEL = new Map(FLOW_ICONS_META.map((i) => [i.code, i.label]));

/** Resolve a primitive code → { Icon, label }. Unknown codes fall back to a box. */
export function flowIcon(code: string | undefined): { Icon: LucideIcon; label: string; tint?: string } {
  const c = code ?? "";
  if (c in PRIM) return { Icon: PRIM[c], label: LABEL.get(c) ?? c };
  return { Icon: Box, label: LABEL.get(c) ?? c };
}
