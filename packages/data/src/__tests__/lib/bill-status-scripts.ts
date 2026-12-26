/**
 * What bill-status-scripts.test.ts and bill-status-scripts.clone.test.ts both read (FIX-1505).
 */
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPO = path.join(__dirname, "..", "..", "..", "..", "..");

/** scripts/lib/bill-status-evidence.mjs: outside this package's rootDir, so imported by URL, untyped. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const evidenceLib = (): Promise<any> =>
  import(pathToFileURL(path.join(REPO, "scripts", "lib", "bill-status-evidence.mjs")).href);

/** Every result value the census saw (House Clerk + Senate LIS), plus the edge cases the suffix rule must get right. */
export const RESULTS = [
  "Passed", "Failed", "Agreed to",
  "Bill Passed", "Joint Resolution Passed", "Resolution Agreed to", "Concurrent Resolution Agreed to",
  "Amendment Agreed to", "Amendment Rejected", "Motion Agreed to", "Motion Rejected",
  "Cloture Motion Agreed to", "Cloture Motion Rejected", "Cloture on the Motion to Proceed Agreed to",
  "Nomination Confirmed", "Nomination Rejected", "Conference Report Agreed to",
  "Motion to Table Agreed to", "Motion to Table Failed", "Motion to Proceed Agreed to",
  "Veto Sustained", "Veto Overridden", "Point of Order Not Well Taken", "Point of Order Well Taken",
  "Decision of Chair Sustained", "Decision of Chair Not Sustained", "Motion Not Agreed to",
  "Bill Defeated", "Joint Resolution Defeated", "Guilty", "Not Guilty", "",
  "agreed to", "rejected", "amendment agreed to", "resolution agreed to", "motion rejected",
];
