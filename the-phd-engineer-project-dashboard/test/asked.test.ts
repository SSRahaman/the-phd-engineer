import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  What a person asked, out of a prompt as they sent it (src/lib/asked.ts, #card1799).

  >>> WHY both copies of the rule run here: `phd` picks the words out before it sends them, and the dashboard does the same for an older
  `phd` and for the title of a conversation. A prompt that one of them reads in another way would be logged in another way.
*/

Object.assign(process.env, { PHD_DB_BACKEND: "memory", PHD_MODE: "local", PHD_SECRET: "test-secret-for-what-was-asked" });
delete process.env.PHD_AUTH;
const { askedIn, NOTHING_ASKED, requestPart, withoutPasteMarks } = await import("../src/lib/asked");
const agent = await import("../../the-phd-engineer/lib/asked.mjs") as { askedIn: typeof askedIn; NOTHING_ASKED: string };
const { getStore } = await import("../src/lib/store");
const { composePrompt } = await import("../src/lib/promptTemplate");
const { GET: template } = await import("../src/app/api/projects/[id]/template/route");
const { POST } = await import("../src/app/api/agent/prompt/route");
const { parseChunk } = await import("../src/lib/claude/transcript");
after(async () => { await (await getStore()).close?.(); });

const paste = (id: string, text: string) => `<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">`;
const RULES = "Read the code first. ".repeat(300).trim(), END = "Say what is left. ".repeat(200).trim();
/** As the page Prompt copies it. */
const whole = (request: string, after = `## 3 — Standard Instruction WHEN Work Is Done\n\n${END}`) => `# Shop - standing prompt\n# Path: /work/shop\n\n${RULES}\n\n${requestPart(request)}\n${after}\n`;
/** As a dashboard before this change wrote it for Claude. */
const older = (request: string) => `# Shop · till  ·  Standing Prompt\n\n${RULES}\n\n_____\n## 2 — Requirements / Query / Fix\n\n${request || "_(nothing specified yet)_"}\n\n_____\n${END}`;
const error = `Error: no such file\n${"  at line 3\n".repeat(300)}`.trim();

const CASES: [string, string, string][] = [
  ["a question", "Fix the rounding", "Fix the rounding"],
  ["a short paste stays where it is", `Why?\n${paste("1", "exit 1")}\nIt worked before`, "Why?\nexit 1\nIt worked before"],
  ["a long paste comes after the words", `${paste("1", error)}\nWhy does this fail?`, `Why does this fail?\n\n${error}`],
  ["words around a long paste", `Look:\n${paste("1", error)}\nWhy?`, `Look:\nWhy?\n\n${error}`],
  ["two pastes under one id", `${paste("7", error)}\nand\n${paste("7", "exit 1")}`, `and\n\n${error}\nexit 1`],
  ["only a long paste", paste("1", error), error],
  ["the whole prompt", paste("1", whole("Add a **Print** button")), "Add a **Print** button"],
  ["the whole prompt without the two lines around it, as an older phd sends it", whole("Add a **Print** button"), "Add a **Print** button"],
  ["the form of an older dashboard", older("Add a Print button"), "Add a Print button"],
  ["words before and after it", `Answer only.\n${paste("1", whole("Is this right?"))}\nIn two sentences.`, "Answer only.\nIs this right?\nIn two sentences."],
  ["words before it, without the two lines", `Answer only.\n\n${whole("Is this right?")}`, "Answer only.\n\nIs this right?"],
  ["a border in the request, and part 3 in words of their own", paste("1", whole("First\n_____\nSecond", "Tell me what you tried.")), "First\n______\nSecond"],
  ["a whole prompt quoted in the request", paste("1", whole(`This was sent:\n${whole("Old words")}\nWhy did nothing happen?`)).replaceAll(RULES, "Read."), `This was sent:\n${whole("Old words").replaceAll(RULES, "Read.").replace(/^_____$/gm, "______")}\nWhy did nothing happen?`],
  ["a border in the request, from an older dashboard", paste("1", whole("Two blocks").replace("Two blocks", "First\n_____\nSecond")), "First\n_____\nSecond"],
  ["part 3 in words of their own", paste("1", whole("Add a button", "Tell me what you tried.")), "Add a button"],
  ["the request beside a long error", `${paste("1", error)}\n${paste("2", whole("Mend this error"))}`, `Mend this error\n\n${error}`],
  ["no request in it", paste("1", whole("")), ""],
  ["the same as the window of Claude Code hands it over, with empty lines around it", `\n\n${paste("4b05", whole(""))}\n`, ""],
  ["a blank behind the heading of part 2", paste("1", whole("Add a **Print** button").replace("## 2. Request\n", "## 2. Request \n")), "Add a **Print** button"],
  ["a paste that lies in a file", `${paste("1", error).replace('id="1">', 'id="1" path="/tmp/paste.txt">')}\nWhy does this fail?`, `Why does this fail?\n\n${error}`],
  ["no request in it, and words below", `${paste("1", whole(""))}\nFix the login`, "Fix the login"],
  ["no request in it, and nobody can tell what follows", whole(""), whole("")],
  ["the whole prompt behind a command, where nothing marks a paste", `/till ${whole("Count the harbour")}`, "/till\n\nCount the harbour"],
  ["the whole prompt, copied on Windows", paste("1", whole("Add a **Print** button")).replaceAll("\n", "\r\n"), "Add a **Print** button"],
  ["the same without the two lines around it", whole("Add a **Print** button").replaceAll("\n", "\r\n"), "Add a **Print** button"],
  ["the request taken out with the line that stands for it", paste("1", whole("x").replace(requestPart("x"), "_____\n## 2. Request\n_____")), ""],
  ["words behind a command", "/till Count the harbour", "/till Count the harbour"],
  ["words about the prompt", "What does the standing prompt do?\n_____\n## 2. Request\nIs that part needed?", "What does the standing prompt do?\n_____\n## 2. Request\nIs that part needed?"],
  ["a mark without its partner", 'the line\n<pasted_content id="1">\nstands there alone', 'the line\n<pasted_content id="1">\nstands there alone'],
  ["a mark inside a paste", paste("1", `<pasted_content id="2">\nwords`), '<pasted_content id="2">\nwords'],
];

test("the words of the person come first, and a whole prompt counts as the request in it", () => {
  for (const [name, prompt, words] of CASES) {
    assert.equal(askedIn(prompt, 2000).trim(), words.trim(), name);
    assert.equal(agent.askedIn(prompt, 2000), askedIn(prompt, 2000), `phd: ${name}`);
  }
  for (const read of [askedIn, agent.askedIn]) {
    assert.equal(read(`\n\n${paste("1", whole(""))}\n`, 2000), "", "nothing at all: then the log says that nobody asked anything");
    assert.notEqual(read(paste("1", "   "), 2000), "", "a paste of blanks was no whole prompt");
  }
  assert.equal(agent.NOTHING_ASKED, NOTHING_ASKED);
  assert.equal(withoutPasteMarks(`Why?\n${paste("1", "exit 1")}\nNow`), "Why?\nexit 1\nNow");
});

test("a long prompt of open marks and headings takes no time", () => {
  for (const line of ['<pasted_content id="1">\n', '</pasted_content id="1">\n', "# standing prompt\n", "_____\n## 2. Request\n", `# ${"standing prompt ".repeat(20)}x\n`]) {
    const many = line.repeat(100_000), begun = performance.now();
    for (const read of [askedIn, agent.askedIn]) read(many, 2000);
    assert.ok(performance.now() - begun < 3000, line);
  }
});

test("every whole prompt that the dashboard writes gives its request back", async () => {
  const store = await getStore();
  for (const [name, facts] of [["Shop", {}], ["A bench", { framework: "frappe", frappeApp: "till", benchPath: "/home/asha/bench" }]] as const) {
    const project = await store.createProject({ name, slug: name.toLowerCase().replace(" ", "-") });
    await store.updateProject(project.id, facts);
    for (const app of [undefined, "till", "hr_tools"]) assert.equal(askedIn(await composePrompt(project.id, "Add a field", app), 2000).trim(), "Add a field", `${name}, ${app}`);
    const md = await (await template(new Request("http://localhost/x?format=md"), { params: Promise.resolve({ id: project.id }) })).text();
    assert.ok(md.includes(requestPart("")), "the empty form has the same part 2");
    assert.equal(askedIn(md.replace(requestPart(""), requestPart("Add a field")), 2000).trim(), "Add a field", "and what somebody writes into it is found");
  }
});

test("the log shows the request also when an older phd sends the first 8,000 characters", async () => {
  const store = await getStore(), project = await store.createProject({ name: "Till", slug: "till" });
  const log = async (prompt: string) => {
    const r = await POST(new Request("http://localhost/api/agent/prompt", { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify({ projectId: project.id, prompt }) }));
    assert.equal(r.status, 200);
    return (await store.listLog(project.id, 1))[0]?.action;
  };
  assert.equal(await log(whole("complete all the pending cards").slice(0, 8000)), "Asked Claude: complete all the pending cards");
  assert.equal(await log(`\n\n${paste("1", whole(""))}\n`), `Asked Claude: ${NOTHING_ASKED}`);
  assert.equal(await log(whole("x".repeat(3000))), `Asked Claude: ${"x".repeat(2000)}…`);
  assert.equal(await log(paste("1", "/work/shop/a.txt")), "Asked Claude: /work/shop/a.txt", "a pasted path is not a command");
  assert.equal(await log("/work/shop/a.txt is empty. Why?"), "Asked Claude: /work/shop/a.txt is empty. Why?");
  for (const request of ["/shop:till count the harbour", "/ship"]) assert.equal(await log(request), `Asked Claude: ${request}`, "what starts a skill is a request");
});

test("a conversation is called by what was asked, and shows no marks", () => {
  const user = (content: string) => `${JSON.stringify({ type: "user", timestamp: "2026-12-28T10:00:00Z", message: { role: "user", content } })}\n`;
  const read = (...prompts: string[]) => parseChunk(prompts.map(user).join(""));
  assert.equal(read(paste("1", whole("Add a\nPrint button"))).title, "Add a Print button");
  assert.equal(read(`${paste("1", error)}\nWhy does this fail?`).title?.slice(0, 26), "Why does this fail? Error:");
  assert.equal(read(paste("1", whole("")), "Fix the login").title, "Fix the login", "a prompt without a request does not name it");
  assert.equal(read(paste("1", whole(""))).title, null);
  assert.equal(read("<command-name>/model</command-name>\n<command-args>opus</command-args>", "Fix the login").title, "Fix the login", "nor does a command");
  const { turns } = read(`Why?\n${paste("1", "exit 1")}`, paste("2", whole("Add a button")));
  assert.deepEqual(turns.map((t) => t.text), ["Why?\nexit 1", whole("Add a button").trim()], "the conversation itself keeps every word");
});
