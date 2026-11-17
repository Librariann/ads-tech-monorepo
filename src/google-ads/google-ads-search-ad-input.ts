import stringWidth = require('string-width');

export type SearchAdInput = {
  adGroupName: string;
  cpcBidMicros: string;
  finalUrl: string;
  headlines: string[];
  descriptions: string[];
  keywords: string[];
  keywordMatchType: 'EXACT' | 'PHRASE' | 'BROAD';
};

const unsafe =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;
const keys = [
  'adGroupName',
  'cpcBidMicros',
  'finalUrl',
  'headlines',
  'descriptions',
  'keywords',
  'keywordMatchType',
];

function text(value: unknown, max: number) {
  return (
    typeof value === 'string' &&
    Boolean(value.trim()) &&
    value.length <= max &&
    !unsafe.test(value)
  );
}

export function publicAdUrl(value: unknown): value is string {
  if (!text(value, 2048)) return false;
  const raw = (value as string).trim();
  if (
    !/^https:\/\//i.test(raw) ||
    /[\s\\#]/u.test(raw) ||
    /[:@%]/.test(raw.slice(8).split(/[/?]/, 1)[0])
  )
    return false;
  try {
    const url = new URL((value as string).trim());
    const host = url.hostname.toLowerCase();
    const labels = host.split('.');
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.port &&
      labels.length >= 2 &&
      host.length <= 253 &&
      labels.every((label) =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label),
      ) &&
      /^[a-z][a-z0-9-]{1,62}$/i.test(labels[labels.length - 1]) &&
      !/(^|\.)(localhost|local|internal|test|invalid|lan)$/.test(host)
    );
  } catch {
    return false;
  }
}

function unique(values: string[]) {
  return (
    new Set(values.map((value) => value.normalize('NFKC').toLowerCase()))
      .size === values.length
  );
}

function assets(
  value: unknown,
  min: number,
  max: number,
  width: number,
): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= min &&
    value.length <= max &&
    value.every(
      (item) =>
        text(item, width) &&
        !/[{}]/.test(item) &&
        stringWidth(item.trim()) <= width,
    ) &&
    unique(value.map((item) => item.trim()))
  );
}

export function normalizeSearchAd(value: unknown): SearchAdInput | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).length !== keys.length ||
    !keys.every((key) => Object.prototype.hasOwnProperty.call(input, key)) ||
    !text(input.adGroupName, 128) ||
    typeof input.cpcBidMicros !== 'string' ||
    !/^(?:[1-9]\d{0,11}|1000000000000)$/.test(input.cpcBidMicros) ||
    !publicAdUrl(input.finalUrl) ||
    !assets(input.headlines, 3, 15, 30) ||
    !assets(input.descriptions, 2, 4, 90) ||
    !Array.isArray(input.keywords) ||
    input.keywords.length < 1 ||
    input.keywords.length > 20 ||
    !input.keywords.every(
      (item) =>
        text(item, 80) &&
        !/[\[\]"{}]/.test(item) &&
        item.trim().split(/\s+/).length <= 10,
    ) ||
    !unique(input.keywords.map((item) => item.trim())) ||
    !['EXACT', 'PHRASE', 'BROAD'].includes(String(input.keywordMatchType))
  )
    return null;
  return {
    adGroupName: (input.adGroupName as string).trim(),
    cpcBidMicros: input.cpcBidMicros,
    finalUrl: input.finalUrl.trim(),
    headlines: input.headlines.map((item) => item.trim()),
    descriptions: input.descriptions.map((item) => item.trim()),
    keywords: input.keywords.map((item) => item.trim()),
    keywordMatchType:
      input.keywordMatchType as SearchAdInput['keywordMatchType'],
  };
}
