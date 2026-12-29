# What the Vercel credit is spent on (cc-487, 2026-12-26)

Each day's Vercel spend by service since 1 December, beside that day's builds
and traffic. Read from snapshots already stored on prod, from Vercel's list of
deployments and from its public docs. Nothing was changed.

## In short

- **The spend follows traffic.** Usage went from about $0.26 a day (12-01 to
  12-06) to about $1.01 a day (12-07 to 12-24). In the same days the requests
  that reach the site went from about 3,200 a day to 12,600.
- **It stepped on one day, Monday 12-07,** in every service that counts requests.
  Each 1,000 requests that reach the site cost about 7 cents.
- **They come from one crawler, Epochal-Search,** and it accounts for all of the
  growth. See [Who it is](#who-it-is), added later the same day (FIX-1557).
- **Over half the money is one line,** Observability Events: $0.53 of the $1.01.
- **Builds are not it.** The 134 production builds from 12-01 to 12-24 cost $0.99
  together.
- **The credit runs out around January 2,** and the cycle that ends on January 14
  comes to about $31 of usage: $11 over the credit. At the traffic of 12-25 it
  runs out on December 30 and comes to about $42.

## Dollars a day, by service

Days are Pacific, and each row is the day the money was spent. The plan's own fee
is left out. "Storage" is Deployment Storage plus Function Storage. "Other" is Web
Analytics, CDN CPU time and ISR reads.

| day | usage | Observability Events | ISR Writes | Fluid CPU | Fluid memory | builds | origin transfer | invocations | storage | other |
|---|---|---|---|---|---|---|---|---|---|---|
| 11-30 | **$0.35** | 0.125 | 0.031 | 0.029 | 0.049 | 0.098 | 0.007 | 0.006 | 0.000 | 0.001 |
| 12-01 | **$0.27** | 0.139 | 0.033 | 0.031 | 0.053 | 0.000 | 0.007 | 0.007 | 0.000 | 0.001 |
| 12-02 | **$0.29** | 0.124 | 0.030 | 0.030 | 0.049 | 0.042 | 0.007 | 0.006 | 0.000 | 0.002 |
| 12-03 | **$0.24** | 0.117 | 0.029 | 0.028 | 0.046 | 0.000 | 0.006 | 0.006 | 0.000 | 0.002 |
| 12-04 | **$0.30** | 0.129 | 0.031 | 0.031 | 0.049 | 0.042 | 0.007 | 0.006 | 0.000 | 0.002 |
| 12-05 | **$0.25** | 0.122 | 0.038 | 0.028 | 0.045 | 0.000 | 0.009 | 0.007 | 0.000 | 0.003 |
| 12-06 | **$0.19** | 0.075 | 0.016 | 0.022 | 0.041 | 0.028 | 0.005 | 0.005 | 0.000 | 0.002 |
| 12-07 | **$0.90** | 0.426 | 0.139 | 0.075 | 0.089 | 0.098 | 0.022 | 0.015 | 0.030 | 0.003 |
| 12-08 | **$1.13** | 0.578 | 0.168 | 0.100 | 0.109 | 0.098 | 0.027 | 0.018 | 0.031 | 0.004 |
| 12-09 | **$0.85** | 0.470 | 0.131 | 0.085 | 0.095 | 0.000 | 0.022 | 0.015 | 0.032 | 0.003 |
| 12-10 | **$0.86** | 0.357 | 0.120 | 0.074 | 0.083 | 0.154 | 0.020 | 0.013 | 0.033 | 0.004 |
| 12-11 | **$0.86** | 0.392 | 0.126 | 0.085 | 0.089 | 0.098 | 0.021 | 0.014 | 0.034 | 0.004 |
| 12-12 | **$1.21** | 0.547 | 0.176 | 0.110 | 0.104 | 0.182 | 0.027 | 0.018 | 0.037 | 0.005 |
| 12-13 | **$1.29** | 0.669 | 0.221 | 0.124 | 0.105 | 0.070 | 0.033 | 0.021 | 0.038 | 0.003 |
| 12-14 | **$1.26** | 0.689 | 0.230 | 0.134 | 0.076 | 0.028 | 0.036 | 0.022 | 0.037 | 0.006 |
| 12-15 | **$0.95** | 0.526 | 0.165 | 0.106 | 0.073 | 0.000 | 0.026 | 0.017 | 0.036 | 0.005 |
| 12-16 | **$1.09** | 0.607 | 0.195 | 0.120 | 0.078 | 0.000 | 0.031 | 0.020 | 0.036 | 0.007 |
| 12-17 | **$0.70** | 0.375 | 0.118 | 0.076 | 0.058 | 0.000 | 0.020 | 0.013 | 0.037 | 0.003 |
| 12-18 | **$0.89** | 0.443 | 0.168 | 0.092 | 0.064 | 0.042 | 0.027 | 0.016 | 0.036 | 0.002 |
| 12-19 | **$1.02** | 0.532 | 0.195 | 0.106 | 0.069 | 0.028 | 0.031 | 0.017 | 0.036 | 0.002 |
| 12-20 | **$0.97** | 0.525 | 0.159 | 0.102 | 0.070 | 0.028 | 0.026 | 0.017 | 0.036 | 0.003 |
| 12-21 | **$0.95** | 0.536 | 0.160 | 0.101 | 0.070 | 0.000 | 0.026 | 0.017 | 0.034 | 0.003 |
| 12-22 | **$1.03** | 0.591 | 0.174 | 0.110 | 0.070 | 0.000 | 0.028 | 0.019 | 0.036 | 0.003 |
| 12-23 | **$1.07** | 0.613 | 0.172 | 0.113 | 0.061 | 0.028 | 0.028 | 0.019 | 0.037 | 0.003 |
| 12-24 | **$1.19** | 0.689 | 0.192 | 0.121 | 0.063 | 0.028 | 0.031 | 0.021 | 0.038 | 0.004 |

11-30 is in the table because it is December's index 1. 12-25 is not posted yet.

## Builds and traffic on the same days

"Reached the site" and "at the edge" are Cloudflare's counts. The other columns are
Vercel's, except that builds are its production deployments that ended Ready.

| day | builds | build CPU minutes | invocations | reached the site | at the edge | origin transfer, GB | observability events | ISR writes |
|---|---|---|---|---|---|---|---|---|
| 12-01 | 2 | 24 | 11,154 | 3,393 | 11,758 | 0.12 | 116,193 | 8,345 |
| 12-02 | 8 | 76 | 10,547 | 3,365 | 11,878 | 0.11 | 103,426 | 7,443 |
| 12-03 | 1 | 12 | 10,491 | 3,289 | 13,121 | 0.11 | 97,900 | 7,174 |
| 12-04 | 6 | 68 | 10,803 | 3,446 | 11,261 | 0.12 | 107,181 | 7,868 |
| 12-05 | 2 | 16 | 10,888 | 3,537 | 9,284 | 0.14 | 101,557 | 9,393 |
| 12-06 | 3 | 24 | 8,618 | 2,158 | 8,071 | 0.08 | 62,725 | 3,949 |
| 12-07 | 10 | 100 | 24,528 | 10,390 | 16,086 | 0.37 | 354,905 | 34,773 |
| 12-08 | 7 | 64 | 29,896 | 12,986 | 17,990 | 0.44 | 481,316 | 42,025 |
| 12-09 | 4 | 40 | 24,965 | 10,545 | 14,994 | 0.36 | 391,721 | 32,793 |
| 12-10 | 10 | 104 | 21,828 | 9,085 | 14,692 | 0.33 | 297,241 | 29,908 |
| 12-11 | 7 | 76 | 23,445 | 9,826 | 14,711 | 0.34 | 326,862 | 31,522 |
| 12-12 | 16 | 140 | 30,216 | 13,700 | 18,647 | 0.46 | 455,528 | 44,055 |
| 12-13 | 5 | 48 | 35,636 | 16,016 | 27,408 | 0.56 | 557,488 | 55,368 |
| 12-14 | 7 | 68 | 36,316 | 16,582 | 25,900 | 0.60 | 574,451 | 57,426 |
| 12-15 | 2 | 20 | 28,956 | 12,683 | 20,196 | 0.44 | 437,954 | 41,125 |
| 12-16 | 3 | 24 | 32,764 | 15,050 | 22,839 | 0.52 | 505,782 | 48,699 |
| 12-17 | 4 | 36 | 22,230 | 9,227 | 14,543 | 0.33 | 312,529 | 29,384 |
| 12-18 | 5 | 44 | 25,848 | 10,806 | 16,344 | 0.45 | 369,278 | 41,885 |
| 12-19 | 4 | 32 | 29,005 | 12,361 | 17,600 | 0.52 | 443,172 | 48,733 |
| 12-20 | 4 | 36 | 28,014 | 12,162 | 18,574 | 0.44 | 437,892 | 39,695 |
| 12-21 | 2 | 20 | 28,524 | 12,012 | 21,414 | 0.43 | 446,535 | 39,890 |
| 12-22 | 8 | 84 | 30,881 | 13,527 | 19,602 | 0.47 | 492,451 | 43,609 |
| 12-23 | 8 | 84 | 31,767 | 14,003 | 20,674 | 0.46 | 510,997 | 43,008 |
| 12-24 | 6 | 56 | 35,166 | 15,621 | 22,538 | 0.51 | 574,498 | 47,882 |

12-25, 21 of its 24 hours: 17,579 reached the site, between 774 and 931 every hour.
That is a pace of about 20,100 a day, the highest of the month.

**Vercel's own count of edge requests is not held.** The snapshot has read 0 all
month. Vercel now calls the line "CDN Requests", and `mapChargeQuantity`
(`packages/db/src/vercel-usage.ts`) looks for "edge request". The dollars are not
affected: they are kept under Vercel's own service names.

## What grew

Averages, 12-01 to 12-06 against 12-07 to 12-24. Every line stepped on 12-07 except
builds, which rise and fall with the day's pushes.

| service | before, a day | after, a day | growth in 30 days |
|---|---|---|---|
| Observability Events | $0.118 | $0.531 | $12.41 |
| ISR Writes | $0.029 | $0.167 | $4.13 |
| Fluid CPU | $0.028 | $0.102 | $2.21 |
| storage, two lines | none | $0.035 | $1.05 |
| Fluid memory | $0.047 | $0.079 | $0.96 |
| builds | $0.019 | $0.049 | $0.91 |
| origin transfer | $0.007 | $0.027 | $0.60 |
| invocations | $0.006 | $0.017 | $0.33 |
| **all usage** | **$0.256** | **$1.011** | **$22.65** |

**Cost against traffic.** Over the 24 days from 12-01 to 12-24, usage without builds
and storage is $0.013 a day plus $0.0724 for each 1,000 requests that reach the site
(r² 0.995). The extra 9,400 requests a day are therefore about $20 a month on the
average since 12-07, and about $27 a month at 12-24's level.

**Why a request costs that much.** Vercel bills $1.20 per million observability
events, and a request makes one for each step: the CDN request, the middleware, the
function, each call to Supabase, each file written to the page cache. On 12-24 that
was 37 events for each request that reached the site. Its docs:
[tracked events](https://vercel.com/docs/observability#tracked-events).

## When the traffic began

Requests that reached the site, by hour. Before 12-07 the median hour was 104.

- **09:00Z and 10:00Z on 12-07** (01:00 to 03:00 Pacific): 445 and 536, then back to
  about 100.
- **17:00Z to 19:00Z:** 647, 593, 512, then about 200.
- **From 23:00Z it climbs,** to 1,451 in the 08:00Z hour of 12-08.
- **Since then it has not gone back.** From 10:00Z 12-08 to the end of 12-24 the
  median hour is 500 and the quietest 159. On 12-25 it is flat at about 840.

A rate this even, day and night, looks like a program and not people reading. The mitigation
loop does not act on it: its line is 3,000 an hour.

## The candidates

| candidate | verdict |
|---|---|
| ordinary traffic, meaning more requests | **This is the growth,** and it is one crawler: see [Who it is](#who-it-is) |
| the Under Attack exit | No. The crawler was already reading at 13:00Z on 12-05, ten hours before the exit. The mode was off for 34 minutes, to 00:21Z on 12-06. The day after was the quietest and cheapest of the month, and the traffic began 33 hours later |
| a deployment | Not shown. The last one before the first burst was at 04:14Z on 12-07, almost five hours earlier, a records push. The person page (`0f9a861b`) went live at about 02:59Z. No later build comes before 00:03Z on 12-08 |
| report commits, before they were tagged | Shown, and small. See the next section |
| the receipts bot | Shown, and small. See the next section |
| functions in `pdx1` since 12-13 | It **lowered** the bill. Memory per invocation fell by about a third from 12-14, the first full day: about $1 a month |
| the status half, hourly since the evening of 12-22 | It **lowered** the bill, by about 50 cents a month of memory |
| the two storage lines | Not known. Both first appear on 12-07, at about 4.5 GB each, and the tree shows no change that made them. About $1 a month |

## The builds, by what set them off

The 133 builds of 12-01 to 12-24 that could be placed, by the untagged commits since
the build before. One more could not be placed.

| what was untagged | builds | of those, only `packages/data` had changed |
|---|---|---|
| an app or package change | 22 | 0 |
| a `packages/data` change alone | 4 | 4 |
| only report commits, or reports and the bot | 66 | 42 |
| only the bot's commits | 4 | 4 |
| another docs commit | 1 | 1 |
| nothing: pushed while the last build was still running | 29 | 0 |
| nothing, for another reason | 7 | 4 |

- **55 built an app in which only `packages/data` had changed.** The app does not
  depend on that package.
- **29 built the same thing twice.** Vercel compares with the last build that
  *finished*, so a second push a minute later sees the first one's commits again.
- **Reports are tagged since 12-23** (cc-462), so the 66 have stopped. The bot's
  commits are still untagged.
- **It is worth under $1 a month.** A build costs about three quarters of a cent.

## The cycle

Vercel's cycle runs from December 14 to January 14. The newest snapshot (05:01Z on
12-26) counts 11 days, 12-14 to 12-24: **$11.11 used, $8.89 of the $20 left**.

| if each day costs | the credit runs out on | usage in the cycle | the bill with the $20 plan |
|---|---|---|---|
| $0.97, the 7-day median | January 3 | about $30 | about $30 |
| $1.01, the cycle's average | January 2 | about $31 | about $31 |
| $1.54, 12-25's traffic at 7 cents per 1,000 | December 30 | about $42 | about $42 |
| the early-December level from 12-26 on | it does not | about $18 | $20 |

The bill equals the usage once usage passes $20, because the plan's $20 pays for the
first $20 of it.

**The dashboard counts another month.** Its overage rows use the calendar month by
decision (FIX-1099). There December's usage passed $20 with 12-24's spend: $20.09,
9 cents "over". That is not a bill.

## What would bring it down

Nothing was turned off or down.

| change | worth | what it gives up |
|---|---|---|
| A Cloudflare rule for Epochal-Search | $21 a month on the average since 12-07, $37 at 12-25's pace | being found through Epochal, a search API for AI agents |
| `Crawl-delay` from 5 to 30 in `robots.txt` (done 12-26) | leaves the crawler at $6 a month at most, if it keeps to it | every other crawler that keeps to it is held to 120 requests an hour. None is near that |
| Turn Observability Plus off, or leave this project out of it, in Vercel's Billing settings | the whole line: $16 a month since 12-07, $21 at 12-24's level | history and runtime logs go from 30 days to 1, the breakdown by path, the query page and Vercel's own alerts. Data already collected is lost to view |
| Tag the bot's commits, and leave `packages/data` out of the build check | under $1 a month | nothing, but it is not worth a change for the money |

The first two overlap: with the traffic gone, the observability line falls to about
$3.50 a month by itself.

## Who it is

Added later on 12-26 (FIX-1557), from Cloudflare's analytics, which cc-487's prompt did
not allow. The 24 hours to 05:42Z on 12-26:

- **Its name:** `Epochal-Search/1.0`, at the end of an ordinary Chrome string:
  `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)
  Chrome/149.0.0.0 Safari/537.36 (compatible; Epochal-Search/1.0;
  +https://crawler.epochal.com)`. Its page says the index serves Epochal's search API
  for AI agents, and that the `Epochal-Search` token is the part that does not change.
- **How much:** 16,917 of the 20,225 requests that reached the site, from nine addresses,
  all in Oracle Cloud's network (AS31898). Four addresses to 12-20, eight on 12-22.
- **It is all of the growth.** It averaged about 9,700 a day from 12-07 to 12-24. All
  requests together grew by 9,400 a day.
- **What it reads:** 97 % donor pages and 3 % official pages. No scripts, no API calls.
- **Under Attack never challenges it:** 0 answers of 403. Its page says it signs its
  requests (Web Bot Auth), which is the likely reason; Cloudflare's own list was not read.
- **It appears to keep to `Crawl-delay`.** At 5 seconds that allows 720 requests an hour.
  It ran at about 706 an hour all day on 12-25, and never went more than a few over 720.

**What was done:** `Crawl-delay` went from 5 to 30, which allows 120 an hour. Its page
says a `robots.txt` change can take 24 hours or longer to apply. Craig is adding
`Epochal-Search` to the `SearchBot` rule in Cloudflare. To see either one work:

```bash
node scripts/cf-analytics.mjs --hours 24 --origin --ua-like "%Epochal-Search%"
node scripts/cf-analytics.mjs --hours 24 --ua-like "%Epochal-Search%" --by edgeResponseStatus
```

Counts for days before about 12-08 are Cloudflare's samples, rounded to tens.


## How it was read

- **One snapshot a Pacific day,** the last in each `fetched_at - 7 hours` bucket. Its
  figures are month to date, so a day is one reading less the one before.
- **The stored service dollars are projected, not raw:** `raw / max(window_days, 7) ×
  the days in the month`, unrounded. Each was multiplied back.
- **The check:** the services without the plan line add up to the day's gross less base
  within 0.04 % on every day (the prompt's limit was 5 %).
- **The date:** index N is the spend of Pacific day N − 1.
- **Cloudflare's hours** come from the same snapshots, which keep the last three full
  hours: one snapshot every three hours, no hour missing from 12-01 to 12-24.
- **Before and after** use 12-01 to 12-06 because 12-07 is the first day of the step.

## After the rule (cc-515)

Read 02:05Z to 02:09Z on Tuesday 12-29 (Monday evening PST). **The crawler no longer
reaches the site, and the spend is back at the early-December level.** FIX-1557 closes
on it.

| | the line it had to pass | read |
|---|---|---|
| requests from Epochal-Search that reached the site, the last 24 hours | under 500 | **0** |
| the same, the 24 hours before | under 500 | **0** |
| all requests that reached the site, Monday 12-28 UTC | under 6,000 | **2,576** |
| the spend of 12-26 and of 12-27 | under $0.50 each | **$0.30 and $0.17** |

- **It is turned away, and it has nearly stopped asking.** Cloudflare answered it 25 times in
  the 24 hours to 02:00Z 12-28 and 4 times in the 24 after. Every answer was a 403.
- **When it stopped:** 735 requests reached the site in the 06:00Z hour of 12-26 and 127 in
  the next. The days: 7,849 on 12-26, 1,869 on 12-27, 2,576 on 12-28.
- **Which change did it is not known.** The Cloudflare rule and the crawl delay (committed
  06:02Z 12-26) changed within a day of each other, so the drop is credited to neither
  alone. The 403s are the rule's.
- **The credit:** $13.07 of $20 used and **$6.93 left**, by the snapshot of 21:00Z 12-28,
  with 14 of the cycle's 31 days counted.
- **It no longer runs out in this cycle.** At 12-27's spend the cycle ends at about $16, at
  12-26's at about $18. The receipts still say January 4: their average is over seven
  days, five of them the crawler's.
- **One hour is corrected.** The newest snapshot holding 12-28's 15:00Z hour gives it 0, from a
  coarse Cloudflare sample (its counts are all multiples of 100). The five before it give 90 or
  96. The 2,576 counts it as 96.

The 24-hour reads are Cloudflare's; its free plan refuses a longer span, so 48 hours is two
reads. The days are summed from the hours in the stored usage snapshots, all 24 present, each hour as
its newest snapshot has it.
