/**
 * JMA 防災情報XML: 指定河川洪水予報 (designated river flood forecast) parser.
 *
 * Source: https://xml.kishou.go.jp/ (PULL feed https://www.data.jma.go.jp/developer/xml/feed/extra_l.xml).
 * The warning level is read from Head/Headline/Information[type=指定河川洪水予報（予報区域）]/Item/Kind.
 * Kind/Name carries "レベルN…" (or "…解除") and Kind/Code carries the level in its tens digit
 * (observed: 10 解除, 20/21 レベル2, 30 レベル3). Both are read and must agree.
 */
import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';

export type FloodLevel = 0 | 1 | 2 | 3 | 4 | 5;

export interface FloodForecastReport {
  /** 指定河川洪水予報（予報区域） code, e.g. 890904000100 = 六角川 */
  areaCode: string;
  areaName: string;
  /** 0 = 解除 (warning lifted); otherwise the 警戒レベル in force for the area. */
  level: FloodLevel;
  kindName: string;
  reportedAt: Date;
  eventId: string;
  sha256: string;
}

const AREA_INFO_TYPE = '指定河川洪水予報（予報区域）';
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, isArray: (name) => ['Information', 'Item', 'Area'].includes(name) });

export function parseFloodForecast(xml: string): FloodForecastReport[] {
  const report = parser.parse(xml)?.Report;
  if (report?.Control?.Title !== '指定河川洪水予報') throw new Error(`not a 指定河川洪水予報 message: ${report?.Control?.Title}`);
  const head = report.Head;
  const reportedAt = new Date(head.ReportDateTime);
  if (Number.isNaN(reportedAt.getTime())) throw new Error(`bad ReportDateTime: ${head.ReportDateTime}`);
  const info = (head.Headline?.Information ?? []).find((i: { '@type': string }) => i['@type'] === AREA_INFO_TYPE);
  if (!info) throw new Error(`message has no ${AREA_INFO_TYPE} block`);
  const sha256 = createHash('sha256').update(xml).digest('hex');

  return info.Item.flatMap((item: { Kind: { Name: string; Code: string }; Areas: { Area: { Name: string; Code: string }[] } }) => {
    const level = levelOf(item.Kind.Name, item.Kind.Code);
    return item.Areas.Area.map((a) => ({
      areaCode: String(a.Code),
      areaName: a.Name,
      level,
      kindName: item.Kind.Name,
      reportedAt,
      eventId: String(head.EventID),
      sha256,
    }));
  });
}

function levelOf(rawName: string, code: string): FloodLevel {
  const name = rawName.normalize('NFKC'); // JMA writes the level in full-width digits (レベル３)
  const fromCode = Number(code) === 10 ? 0 : Math.floor(Number(code) / 10);
  const named = /^レベル([1-5])/.exec(name);
  if (!named) throw new Error(`unrecognised flood forecast kind: ${name} (${code})`);
  const fromName = name.endsWith('解除') ? 0 : Number(named[1]);
  if (fromCode !== fromName || !Number.isInteger(fromCode) || fromCode < 0 || fromCode > 5) {
    throw new Error(`flood forecast kind name/code disagree: ${name} vs ${code}`);
  }
  return fromCode as FloodLevel;
}

/** Highest level reported for an area within [from, to]; 0 when nothing was issued for it. */
export function peakLevel(reports: FloodForecastReport[], areaCode: string, from: Date, to: Date) {
  const inWindow = reports.filter((r) => r.areaCode === areaCode && r.reportedAt >= from && r.reportedAt <= to);
  const peak = inWindow.reduce<FloodForecastReport | null>((best, r) => (!best || r.level > best.level ? r : best), null);
  return { level: peak?.level ?? 0, peak, reportCount: inWindow.length };
}
