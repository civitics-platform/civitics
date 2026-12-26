// The one rule for the suite's serial pass (FIX-1388): a file is clone-class when
// it names CIVITICS_CLONE_TESTS or, from FIX-1505, takes its client or its
// address from src/__tests__/lib/clone-db.ts, which reads the variable for it.
export const isCloneClass = (text) =>
  text.includes("CIVITICS_CLONE_TESTS") || /from "[^"]*\/clone-db"/.test(text);
