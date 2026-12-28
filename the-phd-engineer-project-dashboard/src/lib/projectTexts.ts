import { fail, notText, tooLong } from "./api";

/** An address, or a folder. The longest path that a computer can have is 4,096 characters. */
const ADDRESS = 2_000, FOLDER = 4_096;

/** The texts of a project: how the form names each, and how many characters it can have. */
const MOST = {
  name: ["The name", 200], description: ["The description", 20_000], rootPath: ["The folder", FOLDER], benchPath: ["The folder of the bench", FOLDER],
  repoUrl: ["The repository", ADDRESS], githubUrl: ["The GitHub page", ADDRESS], gitlabUrl: ["The GitLab page", ADDRESS], homepage: ["The website", ADDRESS],
  setupGuide: ["The text of the setup steps", 20_000], aiPhilosophy: ["The text about how Claude should work here", 20_000], uiPhilosophy: ["The text about the look and feel", 20_000],
  brandColor: ["The brand colour", 9], frappeApp: ["The name of the app", 120], forgeCredentialId: ["The id of the account", 200],
  groupId: ["The id of the group", 200], groupRole: ["The role", 200], groupAppRef: ["The name of the app in the group", 120],
} as const;
type Field = keyof typeof MOST;
/** Every one of them. `framework` can be a list too, and `frameworkInput` reads it. */
export const PROJECT_TEXTS = Object.keys(MOST) as Field[];

/** The names of all fields that an edit of a project takes, for `readJson`. */
export const PROJECT_FIELDS = Object.fromEntries([...PROJECT_TEXTS, "framework", "frameworks", "was"].map((name) => [name, 1 as const]));

/** The answer to a project with a text that cannot be stored as it is, or null. A new project and an edit both ask it. */
export function wrongProjectText(body: object): Response | null {
  const texts = body as Partial<Record<Field, string | null>>;
  const wrong = notText(texts, ...PROJECT_TEXTS); if (wrong) return wrong;
  for (const field of PROJECT_TEXTS) { const long = tooLong(MOST[field][0], texts[field]?.trim(), MOST[field][1]); if (long) return long; }
  return texts.brandColor?.trim() && !/^#[0-9a-f]{3,8}$/i.test(texts.brandColor.trim()) ? fail("The brand colour must be a hex value such as #2f5bd3. Nothing was saved.") : null;
}
