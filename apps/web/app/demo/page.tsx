import type { Metadata } from "next";

import { DemoWorkspace } from "./workspace";

export const metadata: Metadata = {
  title: "광고 관리 체험",
  description: "예시 데이터로 광고 성과와 캠페인 준비 과정을 살펴보세요.",
  robots: { index: false, follow: false },
};

export default function DemoPage() {
  return <DemoWorkspace />;
}
