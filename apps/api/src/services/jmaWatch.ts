/**
 * Automatic intake of JMA 指定河川洪水予報 (D-20). Each poll reads the feed, archives every new message verbatim
 * next to the earlier ones (same rule as jma-archive: a file already archived is never fetched again), then:
 *  - raises a flood alert for the coordinator when a river linked to a city zone reaches 警戒レベル 3 or above;
 *  - for disasters still in progress, records the new peak level of each linked zone and re-runs its assessment.
 * The feed is the JMA PULL feed, or a directory of archived messages to replay one (demo and tests).
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import type { Sql } from '../db/client.js';
import { ZONE_RIVER_AREAS } from '../domain/city.js';
import { parseFloodForecast, peakLevel, type FloodForecastReport } from '../domain/jma.js';
import { runAssessment } from './assessments.js';
import { audit } from './audit.js';
import { JMA_ARCHIVE_ROOT, loadFloodForecasts } from './jma.js';

export const JMA_FEED_TITLE = '指定河川洪水予報';
/** 警戒レベル 3 (氾濫警戒情報) and above: the municipality should consider evacuation, so the coordinator is told. */
export const ALERT_LEVEL = 3;
/** A disaster is still in progress, and takes new river data, for this long after its onset. */
const OPEN_DAYS = 14;

export interface PollResult {
  feedEntries: number;
  archived: string[];
  alerts: number;
  reassessed: string[];
}

export async function pollFeed(
  sql: Sql,
  opts: { feed: string; archiveRoot?: string; liveDir?: string; fetchText?: (url: string) => Promise<string>; now?: Date },
): Promise<PollResult> {
  const archiveRoot = opts.archiveRoot ?? JMA_ARCHIVE_ROOT;
  const liveDir = opts.liveDir ?? join(archiveRoot, 'live');
  const fetchText = opts.fetchText ?? httpText;
  const now = opts.now ?? new Date();

  const entries = await feedEntries(opts.feed, fetchText);
  await mkdir(archiveRoot, { recursive: true });
  const known = new Set((await readdir(archiveRoot, { recursive: true })).map((f) => basename(String(f))));
  await mkdir(liveDir, { recursive: true });
  const archived: string[] = [];
  const fresh: (FloodForecastReport & { file: string })[] = [];
  for (const e of entries) {
    const name = basename(e);
    if (known.has(name)) continue;
    const xml = await (isUrl(e) ? fetchText(e) : readFile(e, 'utf8'));
    let reports: FloodForecastReport[];
    try {
      reports = parseFloodForecast(xml); // never archive what the ingester cannot read
    } catch (err) {
      console.error(`jma-watch: skipped ${name}: ${(err as Error).message}`);
      continue;
    }
    await writeFile(join(liveDir, name), xml);
    known.add(name);
    archived.push(name);
    fresh.push(...reports.map((r) => ({ ...r, file: name })));
  }

  const linked = fresh.filter((r) => zonesOf(r.areaCode).length > 0);
  let alerts = 0;
  for (const r of linked.filter((x) => x.level >= ALERT_LEVEL)) {
    const rows = await sql`
      INSERT INTO flood_alerts (area_code, area_name, zone_codes, level, kind_name, reported_at, file, sha256)
      VALUES (${r.areaCode}, ${r.areaName}, ${zonesOf(r.areaCode)}, ${r.level}, ${r.kindName}, ${r.reportedAt}, ${r.file}, ${r.sha256})
      ON CONFLICT (sha256, area_code) DO NOTHING RETURNING id`;
    if (rows.length) {
      alerts++;
      await audit(sql, 'jma-watch', 'flood_alert.raised', r.areaCode, { level: r.level, file: r.file });
    }
  }
  const reassessed = linked.length ? await refreshOpenDisasters(sql, archiveRoot, now) : [];
  return { feedEntries: entries.length, archived, alerts, reassessed };
}

/** New river data for disasters in progress: a zone whose peak level changed gets a new observation and assessment. */
async function refreshOpenDisasters(sql: Sql, archiveRoot: string, now: Date): Promise<string[]> {
  const { reports, fileCount } = await loadFloodForecasts(archiveRoot);
  const zones = await sql<{ disaster_id: string; zone_code: string; occurred_at: Date; payload: { peak_level: number; report_count: number; area_code?: string } }[]>`
    SELECT DISTINCT ON (o.disaster_id, o.zone_code) o.disaster_id, o.zone_code, d.occurred_at, o.payload
    FROM zone_observations o JOIN disasters d ON d.id = o.disaster_id
    WHERE o.source = 'jma_flood_forecast' AND d.occurred_at > ${now}::timestamptz - make_interval(days => ${OPEN_DAYS})
    ORDER BY o.disaster_id, o.zone_code, o.id DESC`;
  const out: string[] = [];
  for (const z of zones) {
    const areaCode = z.payload.area_code;
    if (!areaCode) continue;
    const { level, peak, reportCount } = peakLevel(reports, areaCode, z.occurred_at, now);
    if (level === z.payload.peak_level && reportCount === z.payload.report_count) continue;
    const p = peak as (typeof reports)[number] | null;
    const provenance = p
      ? `JMA 指定河川洪水予報 ${p.areaName} (${areaCode}): ${p.kindName} @ ${p.reportedAt.toISOString()} — ${p.file} sha256:${p.sha256} (jma-watch)`
      : `JMA 指定河川洪水予報 ${areaCode}: no forecast issued in window (${fileCount} messages scanned, jma-watch)`;
    await sql.begin(async (tx) => {
      await tx`INSERT INTO zone_observations (disaster_id, zone_code, source, observed_at, payload, provenance)
               VALUES (${z.disaster_id}, ${z.zone_code}, 'jma_flood_forecast', ${p?.reportedAt ?? now},
                       ${tx.json({ peak_level: level, report_count: reportCount, area_code: areaCode })}, ${provenance})`;
      const [count] = await tx<{ sources: number }[]>`
        SELECT count(DISTINCT source)::int AS sources FROM zone_observations WHERE disaster_id = ${z.disaster_id} AND zone_code = ${z.zone_code}`;
      if (count!.sources >= 2) await runAssessment(tx, z.disaster_id, z.zone_code, 'jma-watch');
    });
    out.push(`${z.disaster_id}/${z.zone_code}`);
  }
  return out;
}

function zonesOf(areaCode: string): string[] {
  return Object.entries(ZONE_RIVER_AREAS)
    .filter(([, a]) => a === areaCode)
    .map(([zone]) => zone);
}

/** The feed's 指定河川洪水予報 message URLs, or the XML files of a replay directory. */
async function feedEntries(feed: string, fetchText: (url: string) => Promise<string>): Promise<string[]> {
  if (!isUrl(feed)) {
    if (!existsSync(feed)) throw new Error(`replay directory not found: ${feed}`);
    return (await readdir(feed)).filter((f) => f.endsWith('.xml')).sort().map((f) => join(feed, f));
  }
  const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', isArray: (n) => n === 'entry' }).parse(await fetchText(feed));
  return (parsed.feed?.entry ?? []).filter((e: { title: string }) => e.title === JMA_FEED_TITLE).map((e: { id: string }) => String(e.id));
}

const isUrl = (s: string) => /^https?:\/\//.test(s);

async function httpText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}
