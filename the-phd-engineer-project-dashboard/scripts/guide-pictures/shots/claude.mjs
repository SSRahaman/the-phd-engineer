/*
  Claude's rules, conversations and log: the pictures of the sections "Your rules, and how Claude remembers them", "Read and continue
  conversations" and "For Claude", and of the user pages 06 and 07.
*/
const RULES = ["Read the card first. Ask me when something is not clear.", "Explain your plan in plain words and wait for my approval.", "Never delete a file without asking me."];
const NEW_RULE = "Run the tests before you say it is finished.";

/** The starter list of a project is long. Three short rules leave room for the box below them. */
async function shortRules(app, project) {
  for (const step of await app.get(`/api/projects/${project.id}/sop`)) await app.remove(`/api/sop/${step.id}`);
  for (const text of RULES) await app.post(`/api/projects/${project.id}/sop`, { text });
}

const sop = (w) => `/projects/${w.site.id}?tab=sop`;

const claude = {
  async prepare(app, w) {
    await shortRules(app, w.site);
    return { addRule: () => app.post(`/api/projects/${w.site.id}/sop`, { text: NEW_RULE }) };
  },
  shots: [
    {
      name: "sop-add-step", open: sop, size: [1040, 900],
      act: async (s) => { await s.type({ field: "What to do in this step" }, NEW_RULE); },
      marks: [{ target: "SOP", number: 1, side: "right" }, { target: { field: "What to do in this step" }, number: 2, side: "right" }, { target: "Add step", number: 3 }],
      crop: { of: [{ css: "h1" }, "Share project", "Add step"], by: 14 },
    },
    {
      name: "sop-edit-step", open: sop, size: [1040, 900],
      act: async (s, w) => { await w.addRule(); await s.open(sop(w)); },
      marks: [{ target: "Edit step 4", number: 1, side: "above" }, { target: "Delete step 4", number: 3, side: "above" }],
      crop: { of: [{ css: "h1" }, "Share project", "Delete step 4"], by: 14 },
    },
  ],
};
export default claude;
