export const platforms = ["Google Ads", "Meta", "네이버 검색광고"] as const;
export const metrics = { clicks: "클릭 수", cost: "광고비", impressions: "노출 수" };
export type Metric = keyof typeof metrics;
export type Day = Record<Metric, number>;
export type Period = 7 | 14 | 30;
export type Campaign = {
  name: string;
  platform: (typeof platforms)[number];
  state: "운영 중" | "일시중지" | "초안";
  budget: number;
  days: Day[];
  draft?: Draft;
};
export type Draft = {
  name: string;
  budget: string;
  url: string;
  keyword: string;
  headline: string;
  description: string;
};

export const number = (n: number) => n.toLocaleString("ko-KR");
export const valueLabel = (metric: Metric, n: number) =>
  number(n) + (metric === "cost" ? "원" : "회");

export function dateLabel(daysAgo: number) {
  const date = new Date(Date.UTC(2026, 11, 16 - daysAgo));
  return `${date.getUTCMonth() + 1}.${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function total(days: Day[], key: Metric) {
  return days.reduce((sum, day) => sum + day[key], 0);
}

// The chart, period comparisons and campaign rows use the same synthetic series.
function history(clicks: number[], costs: number[], views: number[]): Day[] {
  const recent = clicks.map((count, index) => ({
    clicks: count, cost: costs[index] * 100, impressions: views[index],
  }));
  const earlier = Array.from({ length: 46 }, (_, index) => {
    const sample = recent[(index * 3) % 13];
    const factor = 0.7 + ((index * 19) % 43) / 100;
    return {
      clicks: Math.round(sample.clicks * factor),
      cost: Math.round((sample.cost * factor) / 100) * 100,
      impressions: Math.round(sample.impressions * factor),
    };
  });
  return [...earlier, ...recent];
}

export const samples: Campaign[] = [
  {
    name: "겨울 한정 원두 검색광고", platform: "Google Ads", state: "운영 중", budget: 30000,
    days: history(
      [129, 104, 147, 112, 137, 121, 180, 92, 155, 113, 196, 150, 232, 214],
      [180, 165, 210, 172, 225, 191, 242, 134, 186, 149, 221, 166, 236, 192],
      [3260, 2821, 3645, 2679, 3562, 3120, 3853, 2130, 3650, 2400, 4310, 3750, 5180, 4720],
    ),
  },
  {
    name: "드립백 선물 세트 프로모션", platform: "Meta", state: "운영 중", budget: 20000,
    days: history(
      [80, 97, 128, 64, 106, 89, 151, 68, 101, 85, 137, 113, 176, 146],
      [148, 115, 149, 83, 147, 94, 168, 93, 125, 116, 145, 121, 186, 174],
      [2381, 2210, 3459, 2131, 3092, 2622, 3345, 2250, 2970, 2440, 3240, 2830, 4260, 3580],
    ),
  },
  {
    name: "성수동 카페 방문 유도", platform: "네이버 검색광고", state: "운영 중", budget: 15000,
    days: history(
      [71, 39, 78, 52, 65, 41, 109, 50, 55, 50, 92, 73, 104, 78],
      [86, 80, 115, 70, 77, 80, 162, 61, 83, 66, 105, 81, 121, 103],
      [1259, 1258, 1416, 950, 1346, 1268, 2243, 1120, 1210, 1330, 1950, 1410, 2280, 1910],
    ),
  },
  {
    name: "가을 블렌드 사전 예약", platform: "Google Ads", state: "일시중지", budget: 15000,
    days: Array.from({ length: 60 }, () => ({ clicks: 0, cost: 0, impressions: 0 })),
  },
];

export function combinedDays(list: Campaign[]) {
  return Array.from({ length: 60 }, (_, index) => {
    const days = list.map((row) => row.days[index]).filter(Boolean);
    return {
      clicks: total(days, "clicks"),
      cost: total(days, "cost"),
      impressions: total(days, "impressions"),
    };
  });
}
