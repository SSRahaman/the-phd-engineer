/**
 * Stack → companion-skill registry. The dashboard indexes a project's tech, and
 * this maps that tech to the installed Claude skill(s) that carry deep expertise
 * for it — so both the human (Stack tab) and the AI (project context) know which
 * skill to consult. This is what "native support for these stacks" means: the
 * dashboard recognises the stack and routes to the right expert skill.
 *
 * >>> WHY a data table (not hard-coded UI): adding a stack is one row here.
 * Client-safe pure data (imported by StackTab and by the project API).
 *
 * NOTE: skill NAMES must match installed skills under ~/.claude/skills. Pinecone
 * has no installed skill yet — `chromadb` is the available vector-DB skill.
 */

export interface StackSkill {
  /** The installed skill's directory name (what Claude invokes). */
  skill: string;
  /** Human label + one line on what it gives you. */
  label: string;
  purpose: string;
  /** Lowercased substrings matched against detected tech + library names. */
  match: string[];
}

export const STACK_SKILLS: StackSkill[] = [
  { skill: "frappe-app-development-agent", label: "Frappe / ERPNext", purpose: "App dev, DocTypes, workflows, APIs, tests — the full Frappe toolkit (19 skills).", match: ["frappe", "erpnext", "bench"] },
  { skill: "typescript", label: "TypeScript", purpose: "Type-level craft: generics, narrowing, safe config, strictness.", match: ["typescript"] },
  { skill: "nodejs", label: "Node.js", purpose: "Server-side JS: streams, async, the standard library, performance.", match: ["node", "node.js", "nodejs", "express", "fastify", "nestjs"] },
  { skill: "react", label: "React", purpose: "Components, hooks, state, rendering — idiomatic modern React.", match: ["react"] },
  { skill: "nextjs", label: "Next.js", purpose: "App Router, Server Components, routing, data fetching, build.", match: ["next", "next.js", "nextjs"] },
  { skill: "mariadb-best-practices", label: "MariaDB", purpose: "Schema, indexing, safe migrations, logical dumps you can restore.", match: ["mariadb"] },
  { skill: "postgresql", label: "PostgreSQL", purpose: "Postgres schema, queries, indexing, extensions, tuning.", match: ["postgres", "postgresql", "pg", "pgvector"] },
  { skill: "chromadb", label: "Vector DB (Chroma)", purpose: "Embeddings + vector search. (No Pinecone skill installed — Chroma is the available one.)", match: ["chromadb", "chroma", "pinecone", "vector", "embedding", "pgvector", "qdrant", "weaviate"] },
  // GCP / DevOps — the closest single entry points; the full set is the gcp-*-devops family.
  { skill: "gcp-serverless-cloudrun-functions-devops", label: "Google Cloud", purpose: "GCP deploy & ops — Cloud Run/Functions, plus the gcp-*-devops family (GKE, IaC, IAM, storage).", match: ["gcp", "google cloud", "cloud run", "cloud sql", "gke", "bigquery", "firebase", "gcs"] },
  { skill: "gcp-gke-kubernetes-devops", label: "Kubernetes / GKE", purpose: "Container orchestration on GKE — deployments, scaling, gitops.", match: ["kubernetes", "k8s", "gke", "helm"] },
  { skill: "gcp-iac-terraform-config-connector-devops", label: "Terraform / IaC", purpose: "Infrastructure as code — Terraform + Config Connector on GCP.", match: ["terraform", "opentofu", "iac", "config connector"] },
];

/**
 * Recommend skills for a project's detected tech + library names.
 * >>> WHY token matching (not substring): a plain `includes` gives false hits —
 * "erpNEXT" would match the "next" needle, "reactive" would match "react". We
 * split each name into alphanumeric tokens and match a needle only against a
 * WHOLE token (or the full normalized name), so "next.js" → {next, js} matches
 * "next" but "erpnext" → {erpnext} does not.
 */
export function recommendSkills(names: string[]): StackSkill[] {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const tokens = new Set<string>();
  for (const raw of names) {
    const n = norm(raw);
    tokens.add(n); // keep the whole name (e.g. "google cloud", "next.js")
    for (const t of n.split(/[^a-z0-9+]+/).filter(Boolean)) tokens.add(t);
  }
  const hit = (m: string[]) => m.some((needle) => tokens.has(norm(needle)));
  return STACK_SKILLS.filter((s) => hit(s.match));
}
