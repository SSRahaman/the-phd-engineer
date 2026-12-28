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

/** The ones that a person writes as a text. The others are names, folders, addresses and ids. */
const WRITTEN: Field[] = ["description", "setupGuide", "aiPhilosophy", "uiPhilosophy"];
/** What is stored of one: null for only spaces. >>> WHY not the spaces around a name: with them a folder, an address or the id of a group is another one (#card1797). */
export const storedText = (field: Field, text: string | null): string | null => !text?.trim() ? null : WRITTEN.includes(field) ? text : text.trim();

/** The names of all fields that an edit of a project takes, for `readJson`. */
export const PROJECT_FIELDS = Object.fromEntries([...PROJECT_TEXTS, "framework", "frameworks", "was"].map((name) => [name, 1 as const]));

/** The answer to a project with a text that cannot be stored as it is, or null. A new project and an edit both ask it. */
export function wrongProjectText(body: object): Response | null {
  const texts = body as Partial<Record<Field, string | null>>;
  const wrong = notText(texts, ...PROJECT_TEXTS); if (wrong) return wrong;
  // First, because "cornflower blue" is not a colour that is too long.
  if (texts.brandColor?.trim() && !/^#[0-9a-f]{3,8}$/i.test(texts.brandColor.trim())) return fail("The brand colour must be a hex value such as #2f5bd3. Nothing was saved.");
  for (const field of PROJECT_TEXTS) { const long = tooLong(MOST[field][0], texts[field]?.trim(), MOST[field][1]); if (long) return long; }
  // An app is one folder in `apps`. >>> WHY not `isAppName`: `phd link` sends the name of the folder, also one that Frappe itself would not give.
  for (const field of ["frappeApp", "groupAppRef"] as const) if (/[\\/]|^\.+$/.test(texts[field]?.trim() ?? "")) return fail("That is not the name of an app. Nothing was saved.");
  return null;
}
