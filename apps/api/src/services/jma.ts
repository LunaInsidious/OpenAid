import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseFloodForecast, peakLevel, type FloodForecastReport } from '../domain/jma.js';
import type { Sql } from '../db/client.js';

/**
 * Turns archived JMA 指定河川洪水予報 messages into one `jma_flood_forecast` observation per linked zone:
 * the peak 警戒レベル issued for the zone's forecast area between the disaster's onset and `until`.
 */
export async function ingestFloodForecasts(
  sql: Sql,
  opts: { disasterId: string; archiveDir: string; zoneAreas: Record<string, string>; until: Date },
) {
  const files = (await readdir(opts.archiveDir)).filter((f) => f.endsWith('.xml')).sort();
  if (files.length === 0) throw new Error(`no JMA XML messages in ${opts.archiveDir}`);
  const reports: (FloodForecastReport & { file: string })[] = [];
  for (const file of files) {
    for (const r of parseFloodForecast(await readFile(join(opts.archiveDir, file), 'utf8'))) reports.push({ ...r, file });
  }
  const [disaster] = await sql<{ occurred_at: Date }[]>`SELECT occurred_at FROM disasters WHERE id = ${opts.disasterId}`;
  if (!disaster) throw new Error(`unknown disaster ${opts.disasterId}`);

  for (const [zoneCode, areaCode] of Object.entries(opts.zoneAreas)) {
    const { level, peak, reportCount } = peakLevel(reports, areaCode, disaster.occurred_at, opts.until);
    const p = peak as (typeof reports)[number] | null;
    const provenance = p
      ? `JMA 指定河川洪水予報 ${p.areaName} (${areaCode}): ${p.kindName} @ ${p.reportedAt.toISOString()} — ${p.file} sha256:${p.sha256}`
      : `JMA 指定河川洪水予報 ${areaCode}: no forecast issued in window (${files.length} messages scanned)`;
    await sql`INSERT INTO zone_observations (disaster_id, zone_code, source, observed_at, payload, provenance)
              VALUES (${opts.disasterId}, ${zoneCode}, 'jma_flood_forecast', ${p?.reportedAt ?? opts.until},
                      ${sql.json({ peak_level: level, report_count: reportCount })}, ${provenance})`;
  }
}
