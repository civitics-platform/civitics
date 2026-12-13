import { createAdminClient, noStoreFetch, fetchIndustryTagsByEntityId, fetchEntityIdsByIndustryTag, currentGoverningBodyMembers, afterKey, fetchChunkedByIds } from "@civitics/db";
import { withPublicCdnCache } from "@/lib/cdn-cache";
import { supabaseUnavailable, unavailableResponse } from "@/lib/supabase-check";
import { fetchAllRows, ID_CHUNK_SIZE } from "@/lib/paginate";
import { OFFICIAL_STATE_EMBED, legacyStateOrFilter, officialChamber, officialState, readStateJurisdictionIds, type OfficialStateRow } from "@/lib/official-state";

export const dynamic = "force-dynamic";

interface TreemapRow {
  official_id: string;
  official_name: string;
  party: string;
  state: string;
  chamber: string;
  total_donated_cents: number;
  connection_count: number;
  vote_count: number;
}

export interface DonorRow {
  donor_id: string;
  donor_name: string;
  industry_category: string;
  amount_usd: number;
  entity_type: string;
}

// FIX-848/FIX-862 — individual-donor size brackets for the treemap "Individual
// donors" group. Boundaries + the small=catch-all(<$500) convention MATCH the
// treemap_individual_brackets_for_official RPC and the sibling
// chord_donor_brackets_for_official, so the chord and treemap donor-size views
// agree. `ceilingUsd` drives the donation-floor "hide a whole bracket when the
// floor clears its ceiling" rule. Order high→low.
const INDIV_BRACKETS = [
  { id: "mega",  label: "Mega donors ($10k+)",       ceilingUsd: Infinity },
  { id: "major", label: "Major donors ($2.5k–$10k)", ceilingUsd: 10_000 },
  { id: "mid",   label: "Mid donors ($500–$2.5k)",   ceilingUsd: 2_500 },
  { id: "small", label: "Small donors (<$500)",      ceilingUsd: 500 },
] as const;

/** Bucket a per-donor total (cents) into a bracket id — mirrors the RPC CASE. */
function bracketIdForCents(cents: number): string {
  if (cents >= 1_000_000) return "mega";  // $10k+
  if (cents >=   250_000) return "major"; // $2.5k–$10k
  if (cents >=    50_000) return "mid";   // $500–$2.5k
  return "small";                          // < $500
}

export async function GET(request: Request) {
  if (supabaseUnavailable()) return unavailableResponse();
  const supabase = createAdminClient({ fetch: noStoreFetch });

  const { searchParams } = new URL(request.url);
  const entityId = searchParams.get("entityId");
  // FIX-185 — Cohort × Filter: when an industry filter is supplied alongside
  // the cohort filters, restrict donation aggregation to donors tagged with
  // that industry. Answers questions like "which Senate Democrats got the
  // most money from Finance PACs?" Falls through to the current behavior
  // when unset — no breaking change.
  const industryFilter = searchParams.get("industry_filter");

  // FIX-220 — user-controlled donation floor. Filters donor leaves
  // (entity mode) and official cohort rows (aggregate mode) by total ≥ floor.
  // Default 0 (show all). Forwarded by TreemapGraph from
  // view.connections.donation.minAmount.
  const minAmountUsd = Math.max(0, parseFloat(searchParams.get("minAmountUsd") ?? "0") || 0);
  const minAmountCents = minAmountUsd * 100;

  // Resolve filter PAC ids once. Used in both entity mode and aggregate mode.
  let filterPacIds: string[] | null = null;
  if (industryFilter) {
    filterPacIds = await fetchEntityIdsByIndustryTag(supabase, industryFilter);
    if (filterPacIds.length === 0) {
      // No PACs tagged with this industry — return empty result rather than
      // running a query against an empty .in() filter (which PostgREST may
      // mis-interpret as "match anything").
      return withPublicCdnCache(Response.json([], {
        headers: { "Cache-Control": "public, max-age=0, s-maxage=86400, stale-while-revalidate=172800" },
      }));
    }
  }

  // Validate UUID format — reject group IDs like 'group-pac-finance'
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const validEntityId = entityId && UUID_RE.test(entityId) ? entityId : null;

  // ── Entity mode: donors for one official ─────────────────────────────────
  // FIX-518 — common case (no industry filter): read official_donor_rollup_mv
  // (relationship_type='donation') — ranked top-1000 donors already ordered by
  // rank + one tail-bucket row — instead of the FIX-510 interim .range()
  // pagination (~309 sequential pages for the whale, latent heap-order risk).
  // The tail row (donor_id NULL) becomes a single "Other (N donors)" leaf so
  // the displayed total stays the TRUE total. donor_name / entity_type /
  // industry_label are denormalized in the MV → no donorInfo loop, no
  // per-render industry fetch.
  if (validEntityId && !filterPacIds) {
    // Paginated: 200 ranked rows + a rank-201 tail row per relationship_type,
    // over the 1000-row PostgREST cap once BOTH types are read — an unpaginated
    // read would silently drop the tail (where most of a small-dollar official's
    // money lives). rank is a stable unique total order per (official, type).
    //
    // FIX-848/FIX-862 — read BOTH donation and ie_support (ie_oppose stays
    // excluded from Top Donors). donation → named donor cells + individual
    // size-bracket cells (replacing the FIX-845 single "Individual donors (N)"
    // tail cell). ie_support → a separate "Independent support" group: super-PAC
    // independent-expenditure money does NOT merge into donor cells (Craig
    // decision 2b) — the treemap is the honest per-recipient receipts view.
    const { rows: rollup, error: rollupErr } = await fetchAllRows<{
      relationship_type: string;
      rank: number;
      donor_id: string | null;
      donor_name: string | null;
      entity_type: string | null;
      industry_label: string | null;
      total_cents: number;
      tail_donor_count: number | null;
    }>((f, t) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (supabase as any)
        .from("official_donor_rollup_mv")
        .select("relationship_type, rank, donor_id, donor_name, entity_type, industry_label, total_cents, tail_donor_count")
        .eq("official_id", validEntityId)
        .in("relationship_type", ["donation", "ie_support"])
        // OFFSET (FIX-984 exception): official_donor_rollup_mv is keyed on
        // (official_id, relationship_type, rank). `official_id` is pinned, but
        // `relationship_type` is an .in() over TWO values, so `rank` repeats
        // across them and there is no single unique column to seek on. Capped
        // at maxRows 5000 (5 pages), so OFFSET depth never gets interesting.
        // `relationship_type` is added below purely as the tiebreaker that makes
        // the order total -- rank alone was not, so pages could overlap.
        .order("rank", { ascending: true })
        .order("relationship_type", { ascending: true })
        .range(f, t),
      { maxRows: 5000 },
    );
    if (rollupErr) {
      console.error("[graph/treemap/entity] rollup error:", rollupErr.message);
      return Response.json({ error: rollupErr.message }, { status: 500 });
    }

    const rows: DonorRow[] = [];
    // Named individual donation rows are ALSO in the RPC's per-tier totals, so
    // collect their amounts to subtract each from its bracket (no double count).
    const namedIndividuals: number[] = [];
    let donationTailCents = 0;
    let donationTailCount = 0;
    let ieTailCents = 0;
    let ieTailCount = 0;

    for (const r of rollup) {
      const cents = Number(r.total_cents ?? 0);
      const isIe = r.relationship_type === "ie_support";

      if (r.donor_id === null) {
        // rank-201 tail bucket for this relationship_type.
        if (isIe) { ieTailCents += cents; ieTailCount += Number(r.tail_donor_count ?? 0); }
        else      { donationTailCents += cents; donationTailCount += Number(r.tail_donor_count ?? 0); }
        continue;
      }

      if (isIe) {
        // Named independent-expenditure spender (super-PAC / org) — own group.
        if (cents < minAmountCents) continue;
        rows.push({
          donor_id: r.donor_id,
          donor_name: r.donor_name ?? "Unknown",
          industry_category: "Independent support",
          amount_usd: cents / 100,
          entity_type: r.entity_type ?? "super_pac",
        });
        continue;
      }

      // Named donation donor.
      if (cents < minAmountCents) continue;
      if (r.entity_type === "individual") namedIndividuals.push(cents);
      rows.push({
        donor_id: r.donor_id,
        donor_name: r.donor_name ?? "Unknown",
        // FIX-845 — every named individual has industry_label NULL, so an
        // untagged individual is "Individual donors", not the catch-all "Other".
        industry_category:
          r.industry_label ??
          (r.entity_type === "individual" ? "Individual donors" : "Other"),
        amount_usd: cents / 100,
        entity_type: r.entity_type ?? "financial",
      });
    }

    // ── Individual size-bracket cells (FIX-848/FIX-862) ────────────────────────
    // Replace the single donation tail cell with per-tier bracket cells inside
    // the "Individual donors" group. The RPC's per-tier totals cover ALL
    // individuals (named + unnamed); subtract the named individuals (rendered as
    // their own cells above) so the SUM invariant holds:
    //   named individuals + bracket cells       = RPC individual total, and
    //   (that group) + "Other unnamed donors"   = named individuals + donation
    //   tail  == the PRE-CHANGE "Individual donors" group total, EXACTLY (the
    //   bracketSum term cancels, so conservation holds regardless of MV/RPC
    //   drift, and the OVERALL treemap total is unchanged).
    // Only when there IS a donation tail (official has >200 donors). A per-donor
    // floor keeps the pre-change behavior of hiding the aggregate: emit only
    // brackets whose ceiling clears the floor, and no residual.
    if (donationTailCents > 0) {
      const { data: brData, error: brErr } = await supabase.rpc(
        "treemap_individual_brackets_for_official",
        { p_official: validEntityId },
      );
      if (brErr || !brData) {
        console.warn("[graph/treemap/entity] brackets RPC failed — single tail cell fallback:", brErr?.message);
        // Fallback to the FIX-845 single aggregate cell (only when no floor).
        if (minAmountCents === 0) {
          rows.push({
            donor_id: `tail:${validEntityId}`,
            donor_name: `Individual donors (${donationTailCount.toLocaleString()})`,
            industry_category: "Individual donors",
            amount_usd: donationTailCents / 100,
            entity_type: "individual_aggregate",
          });
        }
      } else {
        const brackets = brData as { tiers?: Array<{ tier: string; total_cents: number; donor_count: number }> };
        const tierMap = new Map<string, { cents: number; count: number }>();
        for (const t of (brackets.tiers ?? [])) {
          tierMap.set(t.tier, { cents: Number(t.total_cents) || 0, count: Number(t.donor_count) || 0 });
        }
        // Subtract each named individual from its bracket (no double count).
        for (const c of namedIndividuals) {
          const t = tierMap.get(bracketIdForCents(c));
          if (t) { t.cents = Math.max(0, t.cents - c); t.count = Math.max(0, t.count - 1); }
        }
        let bracketCents = 0;
        let bracketCount = 0;
        for (const tier of INDIV_BRACKETS) {   // mega → small
          const t = tierMap.get(tier.id);
          if (!t || t.cents <= 0) continue;
          // Floor hides a whole bracket only when it clears the bracket ceiling.
          if (minAmountUsd > 0 && minAmountUsd >= tier.ceilingUsd) continue;
          rows.push({
            donor_id: `bracket:${validEntityId}:${tier.id}`,
            donor_name: `${tier.label} · ${t.count.toLocaleString()}`,
            industry_category: "Individual donors",
            amount_usd: t.cents / 100,
            entity_type: "individual_bracket",
          });
          bracketCents += t.cents;
          bracketCount += t.count;
        }
        // Residual = the non-individual money past rank-200 (unnamed
        // institutions). Kept as an honest "Other unnamed donors" cell so the
        // OVERALL treemap total is conserved exactly. Suppressed under a floor.
        if (minAmountCents === 0) {
          const residualCents = donationTailCents - bracketCents;
          const residualCount = Math.max(0, donationTailCount - bracketCount);
          if (residualCents > 0) {
            rows.push({
              donor_id: `tail:other:${validEntityId}`,
              donor_name: `${residualCount.toLocaleString()} other unnamed donors`,
              industry_category: "Other",
              amount_usd: residualCents / 100,
              entity_type: "individual_aggregate",
            });
          }
        }
      }
    }

    // ── Independent-support tail (FIX-862) ─────────────────────────────────────
    if (ieTailCents > 0 && minAmountCents === 0) {
      rows.push({
        donor_id: `tail:ie:${validEntityId}`,
        donor_name: `${ieTailCount.toLocaleString()} more independent spenders`,
        industry_category: "Independent support",
        amount_usd: ieTailCents / 100,
        entity_type: "individual_aggregate",
      });
    }

    return withPublicCdnCache(Response.json(rows, {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=86400, stale-while-revalidate=172800" },
    }));
  }

  // FIX-185 cohort×filter (industry_filter + entityId): the rollup MV ranks /
  // tail-buckets across ALL donors and can't reconstruct an industry-filtered
  // top-N (the tail can't be decomposed by industry), so this rarer path stays
  // live. It is NOT the unbounded whale scan the MV replaces — the
  // .in("from_id", filterPacIds) selectivity bounds it to the tagged PAC set.
  if (validEntityId) {
    const PAGE = 1000;
    const byDonor = new Map<string, number>();
    // FIX-902: `filterPacIds` rides the request URL exactly like an id list,
    // because it IS one — every financial_entity carrying the requested
    // industry tag, straight out of `fetchEntityIdsByIndustryTag` with no cap
    // but PostgREST's 1,000-row ceiling. One tag covers 8,908 entities on the
    // local clone, so this filter was routinely 1,000 uuids ≈ 37 KB on the
    // request line: a guaranteed 414, swallowed by `?? []` into an empty
    // industry-filtered treemap. Chunk the FILTER at the URL bound and run the
    // pagination loop per chunk; the per-donor sums merge across chunks
    // because each pac id appears in exactly one chunk.
    for (let p = 0; p < filterPacIds!.length; p += ID_CHUNK_SIZE) {
      const pacChunk = filterPacIds!.slice(p, p + ID_CHUNK_SIZE);
      let afterId: string | null = null; // FIX-984: keyset cursor, not an OFFSET
      let scanned = 0;
      // eslint-disable-next-line no-constant-condition
      while (true) {
        // FIX-984: keyset on the pkey. This walk had NO `.order()` at all, so
        // `.range()` was paging an unordered result -- a donation row could be
        // summed on two pages and another dropped entirely, silently skewing
        // the industry-filtered treemap.
        type PacDonationRow = { id: string; from_id: string; amount_cents: number | null };
        const donationsQuery: PromiseLike<{ data: PacDonationRow[] | null; error: { message: string } | null }> = afterKey(supabase
          .from("financial_relationships")
          .select("id, from_id, amount_cents")
          .eq("relationship_type", "donation")
          .eq("to_type", "official")
          .eq("to_id", validEntityId)
          .eq("from_type", "financial_entity")
          .in("from_id", pacChunk)
          .order("id", { ascending: true })
          .limit(PAGE), "id", afterId);

        const { data: donations, error: donationsErr } = await donationsQuery;
        if (donationsErr) {
          console.error("[graph/treemap/entity] donations error:", donationsErr.message);
          return Response.json({ error: donationsErr.message }, { status: 500 });
        }
        if (!donations || donations.length === 0) break;
        for (const d of donations) {
          byDonor.set(d.from_id, (byDonor.get(d.from_id) ?? 0) + (d.amount_cents ?? 0));
        }
        scanned += donations.length;
        if (donations.length < PAGE) break;
        afterId = donations[donations.length - 1]!.id;
        if (scanned > 500_000) break; // safety guard
      }
    }

    const LEAF_CAP = 1000;
    const rankedDonors = [...byDonor.entries()]
      .filter(([, cents]) => cents >= minAmountCents)
      .sort((a, b) => b[1] - a[1])
      .slice(0, LEAF_CAP);

    const donorIds = rankedDonors.map(([id]) => id);
    const donorInfo = new Map<string, { name: string; entity_type: string | null }>();
    if (donorIds.length > 0) {
      // Keep .in() id batches <=200 so the PostgREST request URL stays well
      // under Kong's ~13 KB header limit (356 UUIDs ≈ 13 KB → 400).
      const BATCH = 200;
      for (let i = 0; i < donorIds.length; i += BATCH) {
        const batch = donorIds.slice(i, i + BATCH);
        const { data: entities } = await supabase
          .from("financial_entities")
          .select("id, display_name, entity_type")
          .in("id", batch);
        for (const e of entities ?? []) {
          donorInfo.set(e.id, { name: e.display_name, entity_type: e.entity_type });
        }
      }
    }

    const industryByEntityId = await fetchIndustryTagsByEntityId(supabase, donorIds);

    const rows: DonorRow[] = [];
    for (const [donorId, cents] of rankedDonors) {
      const info = donorInfo.get(donorId);
      if (!info) continue;
      const industry = industryByEntityId.get(donorId);
      rows.push({
        donor_id: donorId,
        donor_name: info.name,
        industry_category: industry?.display_label ?? "Other",
        amount_usd: cents / 100,
        entity_type: info.entity_type ?? "financial",
      });
    }

    return withPublicCdnCache(Response.json(rows, {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=86400, stale-while-revalidate=172800" },
    }));
  }

  // ── Aggregate mode: all officials by party / chamber ─────────────────────
  // groupBy and sizeBy are accepted for API compatibility and passed to the client.
  // Actual grouping is done client-side in TreemapGraph; chamber data is always returned.
  void searchParams.get("groupBy");  // accepted, used client-side
  void searchParams.get("sizeBy");   // accepted, used client-side

  const chamber = searchParams.get("chamber");
  const party   = searchParams.get("party");
  const state   = searchParams.get("state");
  // FIX-853 — gb cohort scoping. `governingBody` (slug canonical, UUID fallback)
  // resolves the cohort via officials.governing_body_id — the FIX-470 roster
  // predicate the group route uses — NOT role_title, which is polluted: state
  // legislators carry role.title "Representative"/"Senator" verbatim from
  // openstates and FEC candidates are parked on the body they run for (FIX-495).
  // `chamber=senate|house` is a legacy alias for the federal gb slugs of the same
  // name (mirrors the group route), so old share URLs / custom groups resolve to
  // the same governing_body_id cohort instead of the polluted title predicate
  // that once counted Arizona state rep David Marshall as the 437th US House member.
  const governingBody = searchParams.get("governingBody");

  let gbId: string | null = null;
  const gbKey = governingBody ?? ((chamber === "senate" || chamber === "house") ? chamber : null);
  if (gbKey) {
    const isUuid = UUID_RE.test(gbKey);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let gbq = (supabase as any).from("governing_bodies").select("id");
    gbq = isUuid ? gbq.eq("id", gbKey) : gbq.eq("slug", gbKey);
    const { data: gb, error: gbErr } = await gbq.maybeSingle();
    if (gbErr) {
      console.error("[graph/treemap] gb lookup error:", gbErr.message);
      return Response.json({ error: gbErr.message }, { status: 500 });
    }
    if (!gb) {
      // Unknown gb slug — explicit empty, never the silent global top-500.
      return withPublicCdnCache(Response.json([], {
        headers: { "Cache-Control": "public, max-age=0, s-maxage=86400, stale-while-revalidate=172800" },
      }));
    }
    gbId = gb.id as string;
  }

  // treemap_officials_by_donations RPC was retired in the shadow→public promotion.
  // Query the filtered officials + aggregate their donations app-side.
  // FIX-124: select source_ids + the jurisdiction so we can derive state.
  // Pure metadata lookups missed every federal Senator/Rep before the
  // state_abbr backfill. cc-404: the embed carries the type, for officialState().
  // cc-409: is_active, for officialChamber() (a sitting member is is_active with
  // a congress_gov id).
  // FIX-219: skip the 1000-row-capped per-batch financial_relationships scan
  // unless an industry_filter is active, by reading a precomputed per-official
  // total. FIX-942 moved that total from officials.total_received_cents to
  // official_donor_totals.total_cents — see the read below.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let officialsQuery = (supabase as any)
    .from("officials")
    .select(`id, full_name, party, role_title, metadata, source_ids, is_active, ${OFFICIAL_STATE_EMBED}`);

  if (gbId) {
    // FIX-853 — governing_body_id cohort + current-member predicate (is_active +
    // tier='elected', excluding FEC-candidate pollution). party composes as it
    // does in the group route. state is intentionally NOT composed here: no
    // built-in gb group combines gb+state, and federal officials carry empty
    // metadata (FIX-550), so the metadata state filter below would silently drop
    // the whole federal cohort — the gb cohort is the correct, complete answer.
    officialsQuery = currentGoverningBodyMembers(officialsQuery.eq("governing_body_id", gbId));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (party) officialsQuery = officialsQuery.eq("party", party as any);
  } else {
    officialsQuery = officialsQuery.eq("is_active", true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (party) officialsQuery = officialsQuery.eq("party", party as any);
    if (state) {
      // cc-396 (FIX-1498) — either metadata field, as before, OR the row sits on
      // one of the state's jurisdictions (src/lib/official-state.ts): the
      // cohort widens, never narrows. The keys alone missed every member whose
      // metadata is {} (FIX-550's trap; 248 of the clone's 537 sitting members).
      const { ids: stateJurIds, error: jurErr } = await readStateJurisdictionIds(supabase, state);
      if (jurErr) {
        console.error("[graph/treemap] state jurisdictions error:", jurErr);
        return Response.json({ error: jurErr }, { status: 500 });
      }
      officialsQuery = officialsQuery.or(legacyStateOrFilter(state, stateJurIds));
    }
  }

  const { data: officials, error: officialsErr } = await officialsQuery.limit(1000);
  if (officialsErr) {
    console.error("[graph/treemap] officials error:", officialsErr.message);
    return Response.json({ error: officialsErr.message }, { status: 500 });
  }

  const VALID_STATES = new Set([
    "AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN","IA",
    "KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ",
    "NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT",
    "VA","WA","WV","WI","WY","DC","PR","GU","VI","AS","MP",
  ]);
  // cc-404 — the rule first (src/lib/official-state.ts: the state-type
  // jurisdiction's short_name, then metadata.state, then state_abbr), then the
  // FEC candidate id, which VALID_STATES still checks. The old chain read the
  // two metadata keys before the jurisdiction. On the clone (2026-12-12) 0 rows
  // differ for TX, CA and WA, and 11 of 33,238 active officials differ in all:
  // the synthetic Franklin officials, whose state jurisdiction reads FR (as
  // they do on every other surface) where the old chain read "". The rule's answer is not checked against
  // VALID_STATES: that would turn the 3,335 presidential candidates' "US" into "".
  function deriveState(row: OfficialStateRow, sourceIds: Record<string, unknown> | null): string {
    const ruled = officialState(row);
    if (ruled) return ruled;
    const cand = (sourceIds?.["fec_candidate_id"] as string | undefined) ?? "";
    if (/^[SH][0-9][A-Z]{2}/.test(cand)) {
      const code = cand.substring(2, 4);
      if (VALID_STATES.has(code)) return code;
    }
    return "";
  }

  const officialById = new Map<string, {
    full_name: string;
    party: string | null;
    state: string;
    chamber: string;
  }>();
  for (const o of officials ?? []) {
    officialById.set(o.id, {
      full_name: o.full_name,
      party: o.party,
      state: deriveState(o as OfficialStateRow, o.source_ids as Record<string, unknown> | null),
      // cc-409 — the helper (src/lib/official-state.ts): a sitting member
      // titled exactly Senator or Representative reads senate or house. The
      // exact titles alone also named 8 active openstates legislators, who now
      // read their title, as every other non-member row does.
      chamber: officialChamber(o) ?? (o.role_title ?? ""),
    });
  }

  // FIX-172/177: aggregate donation totals + entity_connections counts per official.
  // We iterate officialById (the full filtered set) to build rows so officials with
  // $0 donations still appear — required for "Full Senate" to render all 100
  // senators when most have no FEC seed yet. sizeBy controls (connection_count,
  // vote_count) need real data so users can pick a meaningful size when donations
  // are sparse. FIX-509: counts now read from entity_connection_stats_mv (below)
  // instead of paging entity_connections; the MV folds in the 5-type vote set.
  const totalByOfficial = new Map<string, number>();
  const connByOfficial  = new Map<string, number>();
  const votesByOfficial = new Map<string, number>();

  const officialIds = [...officialById.keys()];

  // FIX-219 / FIX-942: default donations source is the precomputed per-official
  // total. That total used to be officials.total_received_cents, written by
  // rebuild_official_donation_totals_full(); FIX-942 retired both, because the
  // column lost its writer when the nightly moved to the FIX-836 bulk regime
  // and has been frozen ever since. official_donor_totals.total_cents sums the
  // SAME quantity (FR rows, to_type='official', relationship_type='donation')
  // and is maintained incrementally on every rollup cycle. Prod 2026-09-05:
  // 4,131 officials disagreed, $2,745,805,506 of |gap|; the whole 2020 Senate
  // and presidential cohort rendered a fraction of its real money — Joseph
  // Biden $0.88M against $340.3M.
  //
  // A second keyed read, not a PostgREST embed: officials carries no FK to
  // official_donor_totals, so `official_donor_totals(...)` cannot resolve, and
  // adding one for a read path is not worth a migration. Missing row = 0, the
  // honest answer for an official with no donations — and the same value the
  // frozen column reported for most of them.
  //
  // Only run a real financial_relationships scan when an industry_filter is
  // set, since that requires donor-side filtering not encoded in the
  // precomputed total.
  if (!filterPacIds) {
    if (officialIds.length > 0) {
      const { rows: totalRows, complete } = await fetchChunkedByIds<{
        official_id: string; total_cents: number | null;
      }>(
        officialIds,
        (ids) => supabase
          .from("official_donor_totals")
          .select("official_id, total_cents")
          .in("official_id", ids)
          .limit(ids.length),
        { label: "treemap-donor-totals" },
      );
      if (!complete) {
        console.error("[treemap] official_donor_totals read incomplete — totals understated");
      }
      for (const r of totalRows) {
        totalByOfficial.set(r.official_id, Number(r.total_cents ?? 0));
      }
    }
    // Officials with no rollup row keep the map's implicit 0.
  } else if (officialIds.length > 0) {
    const PAGE = 1000;
    // FIX-902 (FIX-802 shape): BOTH id lists ride the request URL, so chunking
    // one of them is not enough. `officialIds` was already chunked at 200 while
    // `filterPacIds` — up to PostgREST's 1,000-row ceiling out of
    // `fetchEntityIdsByIndustryTag` — went in whole, making the real request
    // ~1,200 uuids (≈44 KB) and a certain 414. `?? []` via `!data` then read
    // that as "this official received nothing from the industry", i.e. an
    // industry-filtered treemap of zeroes. Half the bound per side keeps the
    // combined list ≤ ID_CHUNK_SIZE; the pair (official, pac) appears in
    // exactly one chunk combination, so the per-official sums stay exact.
    const HALF = Math.floor(ID_CHUNK_SIZE / 2);
    for (let i = 0; i < officialIds.length; i += HALF) {
      const batch = officialIds.slice(i, i + HALF);
      for (let p = 0; p < filterPacIds.length; p += HALF) {
        const pacChunk = filterPacIds.slice(p, p + HALF);
        let afterId: string | null = null; // FIX-984: keyset cursor, not an OFFSET
        let scanned = 0;
        // eslint-disable-next-line no-constant-condition
        while (true) {
          // FIX-984: keyset on the pkey; this walk also carried no `.order()`.
          const { data }: { data: Array<{ id: string; to_id: string; amount_cents: number | null }> | null } =
            await afterKey(supabase
              .from("financial_relationships")
              .select("id, to_id, amount_cents")
              .eq("relationship_type", "donation")
              .eq("to_type", "official")
              .in("to_id", batch)
              .in("from_id", pacChunk)
              .order("id", { ascending: true })
              .limit(PAGE), "id", afterId);
          if (!data || data.length === 0) break;
          for (const d of data) {
            totalByOfficial.set(d.to_id, (totalByOfficial.get(d.to_id) ?? 0) + (d.amount_cents ?? 0));
          }
          scanned += data.length;
          if (data.length < PAGE) break;
          afterId = data[data.length - 1]!.id;
          if (scanned > 200_000) break; // safety guard
        }
      }
    }
  }

  // FIX-509 — connection + vote counts now come from entity_connection_stats_mv
  // (one row per entity, both edge directions already folded in; refreshed after
  // each entity_connections rebuild). This replaces the from/to pagination loops
  // that issued ~2k sequential edge-row round-trips for the full filtered set
  // (2026-06-06 buffer-churn audit). The MV's vote_count uses the same 5-type
  // VOTE_CONN_TYPES set, so the values are identical to the old in-JS tally.
  // Batch at 200 ids: each id maps to at most one MV row so the 1000-row
  // PostgREST response cap is never the binding limit, but supabase-js encodes
  // .in() filters in the request URL — 1000 UUIDs (~37KB) trips PostgREST's
  // 414 URI-too-long (verified: 356 ids = 13KB → 414, 200 ids → 200 OK). 200
  // matches the batch size the prior edge-row loop used here. .limit() is
  // explicit per the read-batching convention.
  if (officialIds.length > 0) {
    const BATCH = 200;
    for (let i = 0; i < officialIds.length; i += BATCH) {
      const batch = officialIds.slice(i, i + BATCH);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase as any)
        .from("entity_connection_stats_mv")
        .select("entity_id, connection_count, vote_count")
        .in("entity_id", batch)
        .limit(batch.length);
      for (const r of (data ?? []) as Array<{
        entity_id: string;
        connection_count: number;
        vote_count: number;
      }>) {
        connByOfficial.set(r.entity_id, Number(r.connection_count));
        votesByOfficial.set(r.entity_id, Number(r.vote_count));
      }
    }
  }

  const rows: TreemapRow[] = [];
  for (const [officialId, o] of officialById) {
    const total = totalByOfficial.get(officialId) ?? 0;
    // FIX-220 — apply user donation floor against per-official aggregate.
    if (total < minAmountCents) continue;
    rows.push({
      official_id: officialId,
      official_name: o.full_name,
      party: o.party ?? "Unknown",
      state: o.state,
      chamber: o.chamber,
      total_donated_cents: total,
      connection_count:    connByOfficial.get(officialId)  ?? 0,
      vote_count:          votesByOfficial.get(officialId) ?? 0,
    });
  }
  rows.sort((a, b) => b.total_donated_cents - a.total_donated_cents);

  // Cap unfiltered "all officials" view (local dev has 9k+ officials per FIX-113);
  // a scoped cohort (chamber alias or gb) is already bounded (100 senators, 435
  // reps, a state chamber's roster) so no implicit cap there.
  const top = (gbId || chamber) ? rows : rows.slice(0, 500);

  return withPublicCdnCache(Response.json(top, {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=86400, stale-while-revalidate=172800" },
  }));
}
