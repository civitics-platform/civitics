/**
 * Census TIGER state-legislative-district pipeline.
 *
 * Downloads SLD-U + SLD-L shapefile zips from www2.census.gov, parses each
 * with the `shapefile` package, and seeds public.jurisdictions rows with
 * boundary_geometry populated. The geometry assignment goes through the
 * upsert_district_jurisdiction(...) RPC defined in
 * supabase/migrations/20260428061525_district_boundaries.sql — PostgREST
 * can't speak PostGIS literals directly, so the RPC accepts the GeoJSON
 * string and casts via ST_GeomFromGeoJSON inside the DB.
 *
 * Run cadence: annual (TIGER refresh). Not in the nightly orchestrator.
 *
 * Run standalone:  pnpm --filter @civitics/data data:districts
 *
 * With `--congress <n> --states <st,…>` the same command loads that Congress's
 * lines for those states and nothing else here runs: lines-load.ts (FIX-1568).
 * With `--chamber upper|lower --states <st,…>`, that chamber's TIGER 2026 lines
 * (FIX-1572).
 *
 * Source URL pattern:
 *   https://www2.census.gov/geo/tiger/TIGER2024/SLDU/tl_2024_{ss}_sldu.zip
 *   https://www2.census.gov/geo/tiger/TIGER2024/SLDL/tl_2024_{ss}_sldl.zip
 *
 * Notes:
 *   - Nebraska (NE) is unicameral — no SLDL file is published. Skipped.
 *   - DC has no state legislative districts — skipped.
 *   - "ZZZ" / "ZZZZZ" district numbers are TIGER placeholders for areas
 *     not assigned to any district. Skipped.
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as https from "https";
import * as unzipper from "unzipper";
import type { Feature, MultiPolygon, Polygon } from "geojson";
import { createAdminClient } from "@civitics/db";
import { startSync, completeSync, failSync, type PipelineResult } from "../sync-log";
import { linkOfficialsToDistricts } from "../../lib/district-link";
import { openCensusShapefile } from "../../lib/census-shapefile";
import { STATE_DATA, seedJurisdictions } from "../../jurisdictions/us-states";
import { ANNUAL_CONGRESS, linesFileName, linesOf, linesUrl, readCongressShapefile, type Chamber } from "./congress-lines";
import { runLinesCli } from "./lines-load";
import { claimForLines } from "../../scripts/district-lines-prod";

const TIGER_YEAR = "2024";
const TIGER_BASE = `https://www2.census.gov/geo/tiger/TIGER${TIGER_YEAR}`;
const TMP_DIR = path.join(os.tmpdir(), "tiger-sld");

// States with no SLDL (unicameral) or no SLD at all (DC)
const NO_SLDL = new Set(["NE"]);
const NO_SLD = new Set(["DC"]);

interface SldFeatureProps {
  STATEFP?:   string;
  SLDUST?:    string;
  SLDLST?:    string;
  GEOID?:     string;
  GEOID20?:   string;
  NAMELSAD?:  string;
  NAMELSAD20?: string;
  LSY?:       string;
}

function ensureTmpDir(): void {
  if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });
}

function safeUnlink(p: string): void {
  try { fs.unlinkSync(p); } catch { /* ignore */ }
}

function rmDir(dir: string): void {
  try {
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) safeUnlink(path.join(dir, f));
      fs.rmdirSync(dir);
    }
  } catch { /* ignore */ }
}

function downloadFile(url: string, destPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const follow = (target: string): void => {
      const file = fs.createWriteStream(destPath);
      https.get(target, (res) => {
        const { statusCode, headers } = res;
        if (statusCode === 301 || statusCode === 302) {
          res.resume();
          file.destroy();
          follow(headers.location ?? target);
          return;
        }
        if (statusCode !== 200) {
          res.resume();
          file.destroy();
          safeUnlink(destPath);
          reject(new Error(`HTTP ${statusCode} — ${target}`));
          return;
        }
        res.pipe(file);
        file.on("finish", () => file.close(() => resolve(file.bytesWritten)));
        file.on("error", (err) => { safeUnlink(destPath); reject(err); });
      }).on("error", (err) => { file.destroy(); reject(err); });
    };
    follow(url);
  });
}

async function extractZip(zipPath: string, destDir: string): Promise<{ shp: string; dbf: string } | null> {
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
  const directory = await unzipper.Open.file(zipPath);
  let shp = "", dbf = "";
  for (const entry of directory.files) {
    if (entry.type !== "File") continue;
    const base = path.basename(entry.path);
    const out = path.join(destDir, base);
    fs.writeFileSync(out, await entry.buffer());
    const lower = base.toLowerCase();
    if (lower.endsWith(".shp")) shp = out;
    else if (lower.endsWith(".dbf")) dbf = out;
  }
  return shp && dbf ? { shp, dbf } : null;
}

function buildDistrictName(stateName: string, chamber: Chamber, namelsad: string): string {
  // NAMELSAD is e.g. "State Senate District 10" or "State House District 25"
  // Already human-readable; just prefix with state for global uniqueness.
  return `${stateName} ${namelsad}`;
}

function buildShortName(chamber: Chamber, districtNum: string): string {
  return chamber === "upper" ? `SD ${districtNum}` : `HD ${districtNum}`;
}

async function processShapefile(
  shpPath: string,
  dbfPath: string,
  chamber: Chamber,
  state: { abbr: string; name: string; fips: string },
  parentJurisdictionId: string,
  db: ReturnType<typeof createAdminClient>,
): Promise<{ inserted: number; failed: number; skipped: number }> {
  const out = { inserted: 0, failed: 0, skipped: 0 };
  const source = await openCensusShapefile(shpPath, dbfPath); // FIX-1510: the .cpg names the encoding
  for (;;) {
    const { done, value } = await source.read();
    if (done) break;
    const feature = value as Feature<Polygon | MultiPolygon, SldFeatureProps>;
    if (!feature.geometry) { out.skipped++; continue; }

    const props = feature.properties ?? {};
    const geoid = props.GEOID20 ?? props.GEOID ?? null;
    const districtNum = chamber === "upper" ? (props.SLDUST ?? "") : (props.SLDLST ?? "");
    const namelsad = props.NAMELSAD20 ?? props.NAMELSAD ?? `District ${districtNum}`;

    if (!geoid || !districtNum || districtNum.toUpperCase().startsWith("ZZ")) {
      out.skipped++;
      continue;
    }

    const name = buildDistrictName(state.name, chamber, namelsad);
    const shortName = buildShortName(chamber, districtNum);

    const metadata = {
      source:        "tiger",
      tiger_year:    TIGER_YEAR,
      state_fips:    state.fips,
      state_abbr:    state.abbr,
      chamber,
      district_id:   districtNum,
      legislative_session_year: props.LSY ?? null,
    };

    const { error } = await db.rpc("upsert_district_jurisdiction" as never, {
      p_parent_id:    parentJurisdictionId,
      p_name:         name,
      p_short_name:   shortName,
      p_fips_code:    state.fips,
      p_census_geoid: geoid,
      p_chamber:      chamber,
      p_metadata:     metadata,
      p_geojson:      JSON.stringify(feature.geometry),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    if (error) {
      console.warn(`    ${state.abbr} ${chamber} ${districtNum}: rpc error — ${error.message}`);
      out.failed++;
    } else {
      out.inserted++;
    }
  }
  return out;
}

// FIX-217: Congressional shapefiles are per-state, like SLDU/SLDL. The year, the
// layer and the property of a Congress's file are congress-lines.ts's table.
async function processCongressionalShapefile(
  shpPath: string,
  dbfPath: string,
  stateIds: Map<string, string>,
  db: ReturnType<typeof createAdminClient>,
): Promise<{ inserted: number; failed: number; skipped: number }> {
  const { districts, skipped } = await readCongressShapefile(shpPath, dbfPath, linesOf(ANNUAL_CONGRESS));
  const out = { inserted: 0, failed: 0, skipped };
  for (const d of districts) {
    const parentId = stateIds.get(d.state.name);
    if (!parentId) { out.skipped++; continue; }

    const { error } = await db.rpc("upsert_district_jurisdiction" as never, {
      p_parent_id:    parentId,
      p_name:         d.name,
      p_short_name:   d.shortName,
      p_fips_code:    d.state.fips,
      p_census_geoid: d.geoid,
      p_chamber:      "congressional",
      p_metadata:     d.metadata,
      p_geojson:      JSON.stringify(d.geometry),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    if (error) {
      console.warn(`    ${d.state.abbr} CD-${d.districtId}: rpc error — ${error.message}`);
      out.failed++;
    } else {
      out.inserted++;
    }
  }
  return out;
}

/** A state chamber's rows already on a later TIGER year's lines than the annual load reads (FIX-1572). */
export async function chamberRowsOnLaterLines(db: ReturnType<typeof createAdminClient>, state: string, chamber: Chamber): Promise<number> {
  const { count, error } = await db
    .from("jurisdictions")
    .select("id", { count: "exact", head: true })
    .eq("type", "district")
    .eq("metadata->>chamber", chamber)
    .eq("metadata->>state_abbr", state)
    .gt("metadata->>tiger_year", TIGER_YEAR);
  if (error) throw new Error(`${state} ${chamber} rows' tiger_year: ${error.message}`);
  return count ?? 0;
}

/** Congressional rows already on a later Congress's lines than the annual load reads (FIX-1568). */
async function rowsOnLaterLines(db: ReturnType<typeof createAdminClient>): Promise<number> {
  const { count, error } = await db
    .from("jurisdictions")
    .select("id", { count: "exact", head: true })
    .eq("type", "district")
    .eq("metadata->>chamber", "congressional")
    .gt("metadata->>cd_session", String(ANNUAL_CONGRESS));
  if (error) throw new Error(`congressional rows' cd_session: ${error.message}`);
  return count ?? 0;
}

export async function runTigerDistrictsPipeline(
  stateIds: Map<string, string>,
): Promise<PipelineResult> {
  console.info(`\n=== Census TIGER ${TIGER_YEAR} district boundaries pipeline ===`);
  const logId = await startSync("tiger_districts");
  const db = createAdminClient();

  let totalInserted = 0, totalFailed = 0, totalSkipped = 0, bytesDownloaded = 0;
  const results: Array<{ state: string; chamber: Chamber; n: number; failed: number }> = [];

  try {
    ensureTmpDir();

    for (const state of STATE_DATA) {
      if (NO_SLD.has(state.abbr)) {
        console.info(`  ${state.abbr}: no state legislative districts (skipped)`);
        continue;
      }
      const parentId = stateIds.get(state.name);
      if (!parentId) {
        console.warn(`  ${state.abbr}: no jurisdiction id, skipping`);
        continue;
      }

      const chambers: Chamber[] = NO_SLDL.has(state.abbr) ? ["upper"] : ["upper", "lower"];

      for (const chamber of chambers) {
        // FIX-1572: a chamber loaded from a later year (lines-load.ts) stays; this pass would put the old lines back.
        const later = await chamberRowsOnLaterLines(db, state.abbr, chamber);
        if (later > 0) {
          console.warn(`  ${state.abbr} ${chamber}: skipped, ${later} districts are on later lines than TIGER ${TIGER_YEAR} (lines-load.ts); move TIGER_YEAR first`);
          continue;
        }
        const suffix = chamber === "upper" ? "sldu" : "sldl";
        const url = `${TIGER_BASE}/${suffix.toUpperCase()}/tl_${TIGER_YEAR}_${state.fips}_${suffix}.zip`;
        const zipPath = path.join(TMP_DIR, `${state.abbr}_${suffix}.zip`);
        const extractDir = path.join(TMP_DIR, `${state.abbr}_${suffix}`);

        let bytes = 0;
        try {
          bytes = await downloadFile(url, zipPath);
        } catch (err) {
          console.warn(`  ${state.abbr} ${chamber}: download failed — ${err instanceof Error ? err.message : err}`);
          totalFailed++;
          continue;
        }
        bytesDownloaded += bytes;

        const paths = await extractZip(zipPath, extractDir).catch((err) => {
          console.warn(`  ${state.abbr} ${chamber}: unzip failed — ${err instanceof Error ? err.message : err}`);
          return null;
        });
        safeUnlink(zipPath);
        if (!paths) {
          rmDir(extractDir);
          totalFailed++;
          continue;
        }

        const { inserted, failed, skipped } = await processShapefile(
          paths.shp, paths.dbf, chamber, state, parentId, db,
        );
        totalInserted += inserted;
        totalFailed += failed;
        totalSkipped += skipped;
        results.push({ state: state.abbr, chamber, n: inserted, failed });
        console.info(`  ${state.abbr} ${chamber}: ${inserted} districts upserted${failed ? ` · ${failed} failed` : ""}${skipped ? ` · ${skipped} skipped` : ""} · ${(bytes / 1024).toFixed(0)}KB`);

        rmDir(extractDir);
      }
    }

    // FIX-914 — re-derive New Hampshire's 39 floterial districts.
    //
    // A floterial is the union of the base districts it spans, so its geometry
    // is only as current as theirs: the moment the SLD pass above rewrites New
    // Hampshire's lower chamber for a new TIGER_YEAR, the derived polygons
    // describe last year's boundaries until something re-unions them. Nothing
    // else would — this pipeline is annual and manual, and the derivation is not
    // in the nightly.
    //
    // HERE, specifically. After the whole SLD pass, not inside the per-state
    // loop: the base rows it reads must all be written (they are, New Hampshire
    // included), and it must come BEFORE link_officials_to_districts() below or
    // the 58 floterial representatives go unlinked for a whole year. The
    // congressional pass in between is irrelevant to it either way, so this sits
    // at the earliest point where both hold.
    //
    // Warn-and-continue rather than throw, matching the two RPC calls below: the
    // function refuses to build a partial union and raises if a base row is
    // missing, which is the right behaviour for it and the wrong reason to lose
    // an otherwise-complete national district refresh. An upsert-only pipeline
    // with no delete path leaves the previous derived rows in place meanwhile.
    const floterialRes = await db.rpc("derive_nh_floterials" as never).single();
    if (floterialRes.error) {
      console.warn(`  derive_nh_floterials error: ${floterialRes.error.message}`);
      totalFailed++;
    } else {
      const n = (floterialRes.data as unknown as number | null) ?? 0;
      console.info(`  NH floterials: ${n} derived district${n === 1 ? "" : "s"} written`);
    }

    // FIX-217: Pass 2 — Congressional districts, one shapefile per state (same
    // shape as the SLD files). PR and the territories aren't included.
    // FIX-1568: skipped once a state holds a later Congress's lines, which this
    // pass would put back.
    const congressLines = linesOf(ANNUAL_CONGRESS);
    const later = await rowsOnLaterLines(db);
    console.info(`\n  --- Congressional districts (${ANNUAL_CONGRESS}th Congress) ---`);
    if (later > 0) console.warn(`  skipped: ${later} districts are on a later Congress's lines (lines-load.ts); move ANNUAL_CONGRESS first`);
    for (const state of later > 0 ? [] : STATE_DATA) {
      const fileName = linesFileName(congressLines, state.fips);
      const url = linesUrl(congressLines, state.fips);
      const zipPath = path.join(TMP_DIR, fileName);
      const extractDir = path.join(TMP_DIR, `${state.abbr}_${congressLines.layer}`);

      let bytes = 0;
      try {
        bytes = await downloadFile(url, zipPath);
      } catch (err) {
        // Some territories don't have a CD file — skip silently rather
        // than spam the log. State_data shouldn't include those, but
        // be defensive.
        console.warn(`  ${state.abbr} cd: download failed — ${err instanceof Error ? err.message : err}`);
        totalFailed++;
        continue;
      }
      bytesDownloaded += bytes;

      const paths = await extractZip(zipPath, extractDir).catch((err) => {
        console.warn(`  ${state.abbr} cd: unzip failed — ${err instanceof Error ? err.message : err}`);
        return null;
      });
      safeUnlink(zipPath);
      if (!paths) {
        rmDir(extractDir);
        totalFailed++;
        continue;
      }

      const { inserted, failed, skipped } = await processCongressionalShapefile(
        paths.shp, paths.dbf, stateIds, db,
      );
      totalInserted += inserted;
      totalFailed += failed;
      totalSkipped += skipped;
      console.info(`  ${state.abbr} cd: ${inserted} districts upserted${failed ? ` · ${failed} failed` : ""}${skipped ? ` · ${skipped} skipped` : ""} · ${(bytes / 1024).toFixed(0)}KB`);

      rmDir(extractDir);
    }

    rmDir(TMP_DIR);

    // Cross-link officials to their district jurisdictions. Match on
    // state_abbr + chamber + district_id, normalising leading zeros (TIGER
    // pads "002", OpenStates says "2"). Done as a single SQL UPDATE via the
    // RPC link_officials_to_districts() defined in the same migration.
    // FIX-1181: direct pg with a 60 s bound, not PostgREST's 8 s, and the
    // outcome rides this run's data_sync_log row.
    const districtLink = await linkOfficialsToDistricts();
    const linked = districtLink.linked;
    if (!districtLink.ok) {
      console.warn(`  link_officials_to_districts error: ${districtLink.error}`);
    } else {
      console.info(`  Linked ${linked} officials to district jurisdictions (state legs)`);
    }

    // FIX-217: Federal House Reps don't have org_classification='lower'
    // (that's an OpenStates state-leg convention). Link them via a separate
    // RPC that matches role_title='Representative' to chamber='congressional'.
    const fedLinkRes = await db.rpc("link_federal_reps_to_districts" as never).single();
    const fedLinked = (fedLinkRes.data as unknown as number | null) ?? 0;
    if (fedLinkRes.error) {
      console.warn(`  link_federal_reps_to_districts error: ${fedLinkRes.error.message}`);
    } else {
      console.info(`  Linked ${fedLinked} House Reps to congressional districts`);
    }

    const estimatedMb = +(bytesDownloaded / 1024 / 1024).toFixed(2);
    const result: PipelineResult = {
      inserted: totalInserted,
      updated: linked,
      failed: totalFailed,
      estimatedMb,
      metadata: { district_link: districtLink },
    };

    console.info("\n  ──────────────────────────────────────────────────");
    console.info(`  TIGER ${TIGER_YEAR} districts report`);
    console.info("  ──────────────────────────────────────────────────");
    console.info(`  Districts upserted:   ${totalInserted}`);
    console.info(`  Officials linked:     ${linked}`);
    console.info(`  Failed:               ${totalFailed}`);
    console.info(`  Skipped (ZZ/null):    ${totalSkipped}`);
    console.info(`  Downloaded:           ${(bytesDownloaded / 1024 / 1024).toFixed(1)} MB`);

    await completeSync(logId, result);
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("  TIGER districts pipeline fatal error:", msg);
    await failSync(logId, msg);
    rmDir(TMP_DIR);
    return { inserted: totalInserted, updated: 0, failed: totalFailed + 1, estimatedMb: +(bytesDownloaded / 1024 / 1024).toFixed(2) };
  }
}

if (require.main === module && process.argv.some((a) => a === "--congress" || a === "--chamber")) {
  // FIX-1568, FIX-1572: one Congress's or one chamber's lines for named states, and nothing else.
  runLinesCli(process.argv.slice(2), claimForLines)
    .then((code) => { if (code !== 0) process.exitCode = code; })
    .catch((err) => { console.error(err); process.exitCode = 1; });
} else if (require.main === module) {
  const db = createAdminClient();
  (async () => {
    const { stateIds } = await seedJurisdictions(db);
    await runTigerDistrictsPipeline(stateIds);
  })()
    .then(() => setTimeout(() => process.exit(0), 500))
    .catch((err) => {
      console.error("Pipeline failed:", err);
      setTimeout(() => process.exit(1), 500);
    });
}
