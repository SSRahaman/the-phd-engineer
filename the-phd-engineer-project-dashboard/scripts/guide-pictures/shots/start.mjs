/* Start here: the pictures of the sections "What this app does", "Your first steps" and "Words you will see". */
export default {
  shots: [
    { name: "home", open: "/", size: [1040, 640] },
    {
      name: "new-project", open: "/projects", size: [900, 700],
      act: async (s) => { await s.click("New project"); await s.type({ field: "Name" }, "My website"); },
      marks: [{ target: { field: "Name" }, number: 2, side: "right" }, { target: "Create project", number: 3 }],
      crop: { of: { window: true }, by: 20 },
    },
    {
      name: "add-card", open: (w) => `/projects/${w.handbook.id}?tab=board`, size: [1040, 800],
      marks: [{ target: "Board", number: 1 }, { target: "Add card", number: 2 }],
    },
  ],
};
