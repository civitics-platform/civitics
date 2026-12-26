/**
 * What nh-house-districts-2022.test.ts and nh-house-districts-2022.clone.test.ts both read (FIX-1505).
 */

import * as fs from "fs";
import { type NhDistrict, type NhHouseDistricts } from "../../data/nh-house-districts";
import { JSON_PATH } from "../../scripts/parse-rsa-662-5";

export const transcription = JSON.parse(fs.readFileSync(JSON_PATH, "utf8")) as NhHouseDistricts;
export const districts = transcription.districts;
export const bases = districts.filter((d) => !d.floterial);
export const floterials = districts.filter((d) => d.floterial);

export const label = (d: NhDistrict): string => `${d.county} ${d.number}`;
