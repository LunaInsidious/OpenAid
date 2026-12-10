import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseFloodForecast, peakLevel, type FloodForecastReport } from '../domain/jma.js';
import type { Sql, Tx } from '../db/client.js';

/** Archived JMA messages (see jma-archive.ts), one subdirectory per fetch. */
export const JMA_ARCHIVE_ROOT = new URL('../../fixtures/jma', import.meta.url).pathname;

/** Every 指定河川洪水予報 report under `dir` (recursive), each message once even if archived twice. */
export async function loadFloodForecasts(dir: string) {
  const files = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith('.xml')).sort();
  if (files.length === 0) throw new Error(`no JMA XML messages in ${dir}`);
  const seen = new Set<string>();
  const reports: (FloodForecastReport & { file: string })[] = [];
  for (const file of files) {
    for (const r of parseFloodForecast(await readFile(join(dir, file), 'utf8'))) {
      if (seen.has(`${r.sha256}/${r.areaCode}`)) continue;
      seen.add(`${r.sha256}/${r.areaCode}`);
      reports.push({ ...r, file });
    }
  }
  return { reports, fileCount: files.length };
}

/**
 * Turns archived JMA 指定河川洪水予報 messages into one `jma_flood_forecast` observation per linked zone:
 * the peak 警戒レベル issued for the zone's forecast area between the disaster's onset and `until`.
 */
export async function ingestFloodForecasts(
  sql: Sql | Tx,
  opts: { disasterId: string; archiveDir: string; zoneAreas: Record<string, string>; until: Date },
) {
  const { reports, fileCount } = await loadFloodForecasts(opts.archiveDir);
  const [disaster] = await sql<{ occurred_at: Date }[]>`SELECT occurred_at FROM disasters WHERE id = ${opts.disasterId}`;
  if (!disaster) throw new Error(`unknown disaster ${opts.disasterId}`);

  for (const [zoneCode, areaCode] of Object.entries(opts.zoneAreas)) {
    const { level, peak, reportCount } = peakLevel(reports, areaCode, disaster.occurred_at, opts.until);
    const p = peak as (typeof reports)[number] | null;
    const provenance = p
      ? `JMA 指定河川洪水予報 ${p.areaName} (${areaCode}): ${p.kindName} @ ${p.reportedAt.toISOString()} — ${p.file} sha256:${p.sha256}`
      : `JMA 指定河川洪水予報 ${areaCode}: no forecast issued in window (${fileCount} messages scanned)`;
    await sql`INSERT INTO zone_observations (disaster_id, zone_code, source, observed_at, payload, provenance)
              VALUES (${opts.disasterId}, ${zoneCode}, 'jma_flood_forecast', ${p?.reportedAt ?? opts.until},
                      ${sql.json({ peak_level: level, report_count: reportCount, area_code: areaCode })}, ${provenance})`;
  }
}
