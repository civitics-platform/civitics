/**
 * The cities whose council we read from Legistar, and what each clerk calls a
 * member of it.
 */

export interface Metro {
  /** The API's client name: it is in the address, the cursor's key and metadata.legistar_client. Never rewrite it. */
  client: string;
  name: string;
  /** In the xsr source (`legistar:<slug>`), which resolveSource prints (FIX-411). */
  slug: string;
  /**
   * The BodyId of the council itself (FIX-471): BodyTypeName is too unreliable
   * to pick it by. webapi.legistar.com/v1/<client>/Bodies has it for a new city.
   */
  councilBodyId: number;
  /**
   * The council's own other sittings, for a member the clerk has on none of the
   * council's records (cc-508): in Austin two who serve and eight who left,
   * former mayor Steve Adler among them; in Seattle John Okamoto, of 2015. No
   * one who is not a member holds a titled record on one of these.
   */
  sittings: readonly number[];
  /** The clock its meetings are printed by: the feed gives a day and "2:00 PM", and no zone. */
  timeZone: string;
  /** Voting seats. */
  seats: number;
  /**
   * Every title a member's record carries, and the one the page shows. A title
   * that is not here is not a member's: Austin's one "Chairperson" is the
   * software vendor's own test account.
   *
   * Never a bare "President": the FEC matcher reads that as the White House
   * (fec-bulk/electable-role.ts).
   */
  titles: Readonly<Record<string, string>>;
}

export const METRO_CLIENTS: readonly Metro[] = [
  {
    client: "seattle", name: "Seattle", slug: "seattle", timeZone: "America/Los_Angeles", councilBodyId: 138, sittings: [211 /* Council Briefing */], seats: 9,
    titles: {
      "Councilmember": "Council Member", "Member": "Council Member", "Council President": "Council President",
      // The clerk's slip: Seattle's mayor has no seat on the council, and Nilu Jenks, whose record says so, has District 5's.
      "Mayor": "Council Member",
    },
  },
  {
    client: "sfgov", name: "San Francisco", slug: "san-francisco", timeZone: "America/Los_Angeles", councilBodyId: 1, sittings: [], seats: 11,
    titles: { "Supervisor": "Supervisor", "President": "Board President" },
  },
  {
    client: "austintexas", name: "Austin", slug: "austin", timeZone: "America/Chicago", councilBodyId: 138, sittings: [215 /* City Council Work Session */, 224 /* Budget Work Session */], seats: 11,
    titles: { "Council Member": "Council Member", "Mayor Pro Tem": "Mayor Pro Tem", "Mayor": "Mayor" },
  },
];
