// Plain, short US English labels for the pod panel. Keys follow schema/facets.
export const LABELS = {
  plans: {
    title: "Plan",
    // "Your Cloudflare AI may read it": DRAFT words (Jonah, at the freeze)
    lists: Object.fromEntries([["alcohol", "Alcohol"], ["doomscrolling", "Doomscrolling"], ["tobacco", "Tobacco"], ["vaping", "Vaping"]].map(([thing, title]) => [thing, { title, fields: { text: "Your plan", ai_may_read: "Your Cloudflare AI may read it" } }])),
  },
  journal: {
    title: "Journal",
    lists: {
      entries: {
        title: "Entries",
        add_label: "Write an entry",
        fields: { thing: "About", day: "Date", prompt: "Question", text: "What I want to remember" },
      },
    },
  },
  health: {
    title: "Health notes",
    lists: {
      allergies: {
        title: "Allergies",
        add_label: "Add an allergy",
        fields: { substance: "Allergic to", reaction: "Reaction", severity: "Severity" },
      },
      medications: {
        title: "Medications",
        add_label: "Add a medication",
        fields: { name: "Medication", dose: "Dose", when: "When I take it" },
      },
      history: {
        title: "Health history",
        add_label: "Add to my history",
        fields: { what: "What", when: "When", note: "Note" },
      },
      providers: {
        title: "My providers",
        add_label: "Add a provider",
        fields: { role: "Type", name: "Name", contact: "Phone or email", next_visit: "Next visit", notes: "Notes" },
      },
      insurance: {
        title: "Insurance",
        add_label: "Add a plan",
        fields: { plan_name: "Plan name", renewal_date: "Renewal date", notes: "Notes" },
      },
    },
  },
};
