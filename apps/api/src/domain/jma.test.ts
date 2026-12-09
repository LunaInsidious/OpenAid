import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFloodForecast, peakLevel } from './jma.js';

const dir = join(import.meta.dirname, '../../fixtures/jma/2026-12-06-kyushu-north');
const read = (f: string) => readFileSync(join(dir, f), 'utf8');
const all = readdirSync(dir).flatMap((f) => parseFloodForecast(read(f)));
const RIKKAKU = '890904000100';
const USHIZU = '890904000300';

describe('parseFloodForecast (real JMA messages, 2026-12-06)', () => {
  it('reads the level-3 warning for 六角川', () => {
    expect(parseFloodForecast(read('20261206104017_0_VXKO53_410000.xml'))).toEqual([
      expect.objectContaining({ areaCode: RIKKAKU, areaName: '六角川', level: 3, kindName: 'レベル３氾濫警報', eventId: RIKKAKU }),
    ]);
  });

  it('reads a lifted warning as level 0', () => {
    expect(parseFloodForecast(read('20261206121102_0_VXKO53_410000.xml'))[0]).toMatchObject({ areaCode: RIKKAKU, level: 0 });
  });

  it('rejects other JMA message types', () => {
    expect(() => parseFloodForecast(read('20261206104017_0_VXKO53_410000.xml').replace('<Title>指定河川洪水予報</Title>', '<Title>大雨警報</Title>'))).toThrow(/not a 指定河川洪水予報/);
  });

  it('rejects a message whose kind name and code disagree', () => {
    const tampered = read('20261206104017_0_VXKO53_410000.xml').replaceAll('<Code>30</Code>', '<Code>20</Code>');
    expect(() => parseFloodForecast(tampered)).toThrow(/disagree/);
  });
});

describe('peakLevel', () => {
  const day = [new Date('2026-12-06T00:00:00Z'), new Date('2026-12-07T00:00:00Z')] as const;

  it('takes the highest level in the window, not the latest', () => {
    expect(peakLevel(all, RIKKAKU, ...day)).toMatchObject({ level: 3, reportCount: 2 });
    expect(peakLevel(all, USHIZU, ...day)).toMatchObject({ level: 2, reportCount: 2 });
  });

  it('is 0 when nothing was issued for the area in the window', () => {
    expect(peakLevel(all, RIKKAKU, new Date('2026-12-01T00:00:00Z'), new Date('2026-12-02T00:00:00Z'))).toMatchObject({ level: 0, peak: null, reportCount: 0 });
  });
});
