/** Plain-language labels for codes the API returns. Unknown codes are shown as-is so nothing is hidden. */

const CHECK: Record<string, string> = {
  identity_verified: '本人確認が済んでいる',
  resident_in_target_zone: '支援の対象地区に住んでいる',
  zone_assessed: '住んでいる地区の被害評価がある',
  min_damage_score: '地区の被害が基準以上',
  age_over_65: '65歳以上',
  house_damage_certified: '罹災証明の区分が基準以上',
};
export const checkLabel = (name: string) => CHECK[name] ?? name;

export function breakdownLabel(label: string): string {
  if (label === 'base amount') return '基本額';
  if (label.startsWith('severity tier')) return '被害の大きさに応じた額';
  if (label === 'elderly bonus') return '高齢者加算';
  if (label === 'repeat-hit bonus') return '再被災加算';
  if (label.startsWith('household cap')) return '世帯上限による調整';
  const cert = /^house damage certificate \((\w+)\)$/.exec(label);
  if (cert) return `罹災証明（${houseDamageLabel(cert[1]!)}）`;
  return label;
}

/** 罹災証明の区分（most severe first, as the API orders them). */
export const HOUSE_DAMAGE: Record<string, string> = {
  total: '全壊',
  large_half: '大規模半壊',
  medium_half: '中規模半壊',
  half: '半壊',
  quasi_half: '準半壊',
};
export const houseDamageLabel = (level: string) => HOUSE_DAMAGE[level] ?? level;

const APPLY: Record<string, string> = {
  allocated: '支援金を確保しました',
  not_eligible: '条件に当てはまりません',
  already_allocated: '申請済みです',
  household_cap_reached: '世帯の上限に達しています',
  budget_exhausted: '予算がなくなりました',
};
export const applyLabel = (status: string) => APPLY[status] ?? status;

export const SEVERITY: Record<string, { label: string; tone: string }> = {
  severe: { label: '甚大', tone: 'bad' },
  major: { label: '大', tone: 'warn' },
  moderate: { label: '中', tone: 'mild' },
  minor: { label: '軽微', tone: 'calm' },
};

/** An allocation's state, worded for the person receiving it. */
export const RECIPIENT_STATE: Record<string, { label: string; tone: string }> = {
  reserved: { label: '準備中', tone: 'wait' },
  locking: { label: '準備中', tone: 'wait' },
  locked: { label: '受け取れます', tone: 'go' },
  disbursing: { label: '送金中', tone: 'wait' },
  disbursed: { label: '受け取り済み', tone: 'done' },
  failed: { label: '失敗', tone: 'bad' },
  expired: { label: '期限切れ・返還中', tone: 'bad' },
  reverting: { label: '期限切れ・返還中', tone: 'bad' },
  reverted: { label: '期限切れ・ドナーに返還', tone: 'back' },
};

/** The same states, worded for donors and auditors who follow the money. */
export const FUNDER_STATE: Record<string, { label: string; tone: string }> = {
  reserved: { label: 'Escrow作成待ち', tone: 'wait' },
  locking: { label: 'Escrow作成中', tone: 'wait' },
  locked: { label: 'Escrowで拘束中', tone: 'go' },
  disbursing: { label: '給付処理中', tone: 'wait' },
  disbursed: { label: '給付済み', tone: 'done' },
  failed: { label: '失敗', tone: 'bad' },
  expired: { label: '期限切れ・返還待ち', tone: 'bad' },
  reverting: { label: '返還処理中', tone: 'bad' },
  reverted: { label: 'ドナーへ返還済み', tone: 'back' },
};
