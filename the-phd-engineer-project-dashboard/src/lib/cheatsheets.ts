/**
 * Bundled, version-agnostic cheatsheets for common libraries — the default a
 * project shows for a detected dependency. A project can override any of these
 * with a version-specific custom cheatsheet (`project_cheatsheets`), which the AI
 * writes via `phd_set_cheatsheet`. Keyed by the package name (scope-aware).
 * Keep entries concise: the highest-leverage methods, not full docs.
 */

const CHEATSHEETS: Record<string, string> = {
  react: `## React — core hooks
- \`useState(init)\` → \`[value, setValue]\`. \`setValue(next)\` or \`setValue(v => ...)\`.
- \`useEffect(fn, deps)\` — run after render; return a cleanup. \`[]\` = once.
- \`useRef(init)\` → \`.current\` (mutable, no re-render).
- \`useMemo(fn, deps)\` / \`useCallback(fn, deps)\` — memoize value / function.
- \`useContext(Ctx)\` — read a provided context.
- Rules: hooks at the top level only; never in conditions/loops.`,

  next: `## Next.js — App Router
- \`app/page.tsx\` = a route; \`app/layout.tsx\` = shared shell; \`app/loading.tsx\` = suspense fallback.
- **Server Components** by default (async, fetch on the server). Add \`"use client"\` for interactivity.
- **Route Handlers**: \`app/api/x/route.ts\` → export \`GET/POST/...\`; \`params\` is a **Promise** (await it).
- **Server Actions**: \`"use server"\` fn; call from a form/handler.
- \`export const dynamic = "force-dynamic"\` disables caching; \`generateMetadata\` for \`<head>\`.
- \`next/link\`, \`next/navigation\` (\`useRouter\`, \`usePathname\`), \`next/image\`.`,

  zod: `## Zod — schema validation
- \`z.object({ a: z.string(), n: z.number().optional() })\`.
- \`.parse(x)\` (throws) · \`.safeParse(x)\` → \`{success, data|error}\`.
- Types: \`z.string().min(1).email()\`, \`z.enum([...])\`, \`z.array(T)\`, \`z.union([...])\`.
- \`type T = z.infer<typeof schema>\`.`,

  tailwindcss: `## Tailwind CSS — utilities
- Layout: \`flex\`/\`grid\`, \`gap-2\`, \`items-center\`, \`justify-between\`.
- Spacing: \`p-4\` \`px-2\` \`m-auto\`; Size: \`w-full\` \`max-w-md\` \`h-screen\`.
- Text: \`text-sm\` \`font-semibold\` \`text-center\`; Color: \`text-*\` \`bg-*\` \`border-*\`.
- State/responsive: \`hover:\` \`focus:\` \`dark:\` \`md:\` prefixes.
- v4: config is CSS-first via \`@theme\` + \`@import "tailwindcss"\`.`,

  typescript: `## TypeScript — essentials
- \`type\` vs \`interface\` (interfaces merge/extend; types compose with unions).
- Generics: \`function f<T>(x: T): T\`. Utility: \`Partial<T>\`, \`Pick<T,K>\`, \`Omit<T,K>\`, \`Record<K,V>\`.
- Narrowing: \`typeof\`, \`in\`, \`instanceof\`, discriminated unions.
- \`as const\`, \`satisfies\`, \`unknown\` (safe) over \`any\`.`,

  express: `## Express — routing
- \`const app = express(); app.use(express.json())\`.
- \`app.get("/x", (req, res) => res.json(...))\`; also post/put/delete.
- Middleware: \`(req, res, next) => { ...; next() }\`.
- \`req.params\` / \`req.query\` / \`req.body\`; \`res.status(201).send(...)\`.`,

  "@dnd-kit/core": `## dnd-kit — drag & drop
- \`<DndContext sensors onDragEnd={...}>\`; \`useSensor(PointerSensor, {activationConstraint})\`.
- \`useDraggable({id})\` → \`{attributes, listeners, setNodeRef, transform}\`.
- \`useDroppable({id})\` → \`{setNodeRef, isOver}\`.
- Sortable: \`@dnd-kit/sortable\` \`SortableContext\` + \`useSortable\`.`,

  "@tiptap/react": `## Tiptap (React)
- \`const editor = useEditor({ extensions:[StarterKit], content, onUpdate })\`; render \`<EditorContent editor={editor} />\`.
- Next SSR: pass \`immediatelyRender: false\`.
- Commands: \`editor.chain().focus().toggleBold().run()\`; queries: \`editor.isActive("bold")\`.
- Output: \`editor.getHTML()\` / \`getJSON()\`.`,

  nanoid: `## nanoid
- \`import { nanoid } from "nanoid"\`; \`nanoid()\` → 21-char id; \`nanoid(12)\` → shorter.
- URL-safe alphabet; collision-resistant. \`customAlphabet(alphabet, size)\` for custom ids.`,

  "lucide-react": `## lucide-react — icons
- \`import { Check, X } from "lucide-react"\`; \`<Check size={16} color="..." strokeWidth={2} />\`.
- Tree-shaken per-icon. v1 removed brand icons (Github/Gitlab) — use GitBranch etc.`,
};

/** Normalise a package name for lookup (keep scope; lowercase). */
function norm(name: string): string { return name.trim().toLowerCase(); }

/** The bundled cheatsheet for a library, or null. Tries the exact name then a scope-stripped base. */
export function getBundledCheatsheet(name: string): string | null {
  const n = norm(name);
  if (CHEATSHEETS[n]) return CHEATSHEETS[n];
  const base = n.includes("/") ? n.split("/").pop()! : n;   // @scope/x → x
  return CHEATSHEETS[base] || null;
}

export function hasBundledCheatsheet(name: string): boolean { return getBundledCheatsheet(name) !== null; }
