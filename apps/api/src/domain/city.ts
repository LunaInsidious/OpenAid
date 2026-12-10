/** 南川市's zones (fictional). Codes are stable across disasters so a zone hit twice is detectable. */
export const CITY_ZONES = [
  { code: 'MK-01', name: '川辺町（河川沿い）' },
  { code: 'MK-02', name: '低地町' },
  { code: 'MK-03', name: '丘町' },
] as const;

/**
 * The designated river whose 指定河川洪水予報 forecast area covers each zone: fictional zones linked to real JMA
 * forecast areas (D-02). MK-03 (丘町, uphill) has no designated river. Used to watch the JMA feed (D-20).
 */
export const ZONE_RIVER_AREAS: Record<string, string> = {
  'MK-01': '890904000100', // 六角川
  'MK-02': '890904000300', // 牛津川
};
