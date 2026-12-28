import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { every, fresh, load, shown } from "./screen";

/** The Overview of a project: what its addresses open. */
const ui = await load({ OverviewTab: "@/components/project/OverviewTab" });
beforeEach(fresh);

test("the address of a repository opens its page on the web, also when it was copied for SSH, and one that no browser opens is only text (#card1795)", async () => {
  const project = { id: "p1", ref: "proj1", name: "Shop", framework: null, palette: [], features: [], libraries: [], techStack: [] };
  for (const [stored, opens, says] of [
    ["git@github.com:lotus/shop.git", "https://github.com/lotus/shop", "git@github.com:lotus/shop.git"],
    ["ssh://git@gitlab.example.com:2222/lotus/shop.git", "https://gitlab.example.com/lotus/shop", "ssh://git@gitlab.example.com:2222/lotus/shop.git"],
    ["https://github.com/lotus/shop", "https://github.com/lotus/shop", "github.com/lotus/shop"],
    ["../shop.git", null, "../shop.git"],
  ] as const) {
    const { get, leave } = await shown(ui.OverviewTab, { project: { ...project, repoUrl: stored }, index: null, openCards: 0, onChanged() {} });
    const out = get((el) => typeof el.type === "function" && el.type.name === "Out", "the address"), drawn = (out.type as (props: object) => unknown)(out.props);
    assert.equal(every(drawn).find((el) => el.type === "a")?.props.href ?? null, opens, stored);
    assert.equal(every(drawn).flatMap((el) => el.props.children).filter((c) => typeof c === "string").join("").trim(), says);
    await leave();
  }
});
