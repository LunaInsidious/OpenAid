/**
 * Pulls 指定河川洪水予報 messages from the JMA long-term PULL feed (a few days of history) into
 * fixtures/jma/<dir>/, keeping JMA's file names. Files already archived are not downloaded again,
 * as JMA asks of PULL clients. Usage: pnpm jma:archive <dir-name>
 */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { parseFloodForecast } from './domain/jma.js';

const FEED = 'https://www.data.jma.go.jp/developer/xml/feed/extra_l.xml';
const dirName = process.argv[2];
if (!dirName) throw new Error('usage: jma-archive <dir-name>');
const outDir = join(import.meta.dirname, '../fixtures/jma', dirName);
await mkdir(outDir, { recursive: true });

const feedRes = await fetch(FEED);
if (!feedRes.ok) throw new Error(`${FEED}: HTTP ${feedRes.status}`);
const feed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', isArray: (n) => n === 'entry' }).parse(await feedRes.text());
const urls: string[] = feed.feed.entry.filter((e: { title: string }) => e.title === '指定河川洪水予報').map((e: { id: string }) => e.id);

let added = 0;
for (const url of urls) {
  const path = join(outDir, basename(new URL(url).pathname));
  if (existsSync(path)) continue;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const xml = await res.text();
  const reports = parseFloodForecast(xml); // refuse to archive anything the ingester cannot read
  await writeFile(path, xml);
  added++;
  console.log(`${basename(path)}  ${reports.map((r) => `${r.areaName}:L${r.level}`).join(' ')}`);
}
console.log(`${urls.length} flood forecasts in feed, ${added} newly archived → ${outDir}`);
