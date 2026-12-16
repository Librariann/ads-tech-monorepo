"use client";

import { ArrowLeft, ChartNoAxesCombined, CheckCircle2, ChevronDown, ChevronRight, Coffee, House, IdCard, Megaphone, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { CampaignEditor } from "./campaign-editor";
import { Campaigns, Channel, Status } from "./campaigns";
import { combinedDays, number, platforms, samples, type Campaign, type Draft, type Period } from "./data";
import { Performance, PeriodControl } from "./performance";
import s from "./demo.module.css";

const nav = [
  { key: "home", icon: House, label: "홈" },
  { key: "campaigns", icon: Megaphone, label: "캠페인" },
  { key: "reports", icon: ChartNoAxesCombined, label: "성과 분석" },
  { key: "accounts", icon: IdCard, label: "광고 계정" },
] as const;
type Tab = (typeof nav)[number]["key"];
type View = Tab | "editor" | "detail";
const headings = { home: "광고 현황", campaigns: "캠페인", reports: "성과 분석", accounts: "광고 계정", editor: "새 캠페인", detail: "캠페인 상세" };
const running = samples.filter((c) => c.state === "운영 중");
const overview = combinedDays(running);

export function DemoWorkspace() {
  const [view, setView] = useState<View>("home");
  const [origin, setOrigin] = useState<Tab>("home");
  const [period, setPeriod] = useState<Period>(7);
  const [selected, setSelected] = useState<Campaign | null>(null);
  const [drafts, setDrafts] = useState<Campaign[]>([]);
  const [platform, setPlatform] = useState("전체");
  const [saved, setSaved] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  const periodProps = { period, onPeriod: setPeriod };
  const filtered = samples.filter((c) => platform === "전체" || c.platform === platform);
  const editing = view === "editor";
  const active = editing || view === "detail" ? "campaigns" : view;
  const title = editing && selected?.draft ? "초안 수정" : headings[view];

  function navigate(next: View) {
    setSaved(false);
    setView(next);
    window.scrollTo({ top: 0, behavior: "instant" });
    requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
  }

  function open(row: Campaign | null) {
    setOrigin(active);
    setSelected(row);
    navigate(!row || row.draft ? "editor" : "detail");
  }

  function save(draft: Draft) {
    const row: Campaign = {
      name: draft.name, budget: Number(draft.budget), platform: "Google Ads",
      state: "초안", draft, days: [],
    };
    setDrafts([row, ...drafts.filter((item) => item !== selected)]);
    navigate("campaigns");
    setSaved(true);
  }

  return (
    <div className={s.shell} data-dev={process.env.NODE_ENV === "development" ? "" : undefined}>
      <aside className={s.rail}>
        <button type="button" className={s.brand} onClick={() => navigate("home")} aria-label="GrowdoAds 홈">
          <svg aria-hidden width="33" height="32" viewBox="0 0 34 32">
            <g fill="currentColor" transform="skewX(-13)">
              <rect x="7" y="18" width="7" height="12" rx="2" />
              <rect x="17" y="10" width="7" height="20" rx="2" />
              <rect x="27" y="2" width="7" height="28" rx="2" />
            </g>
          </svg>GrowdoAds
        </button>
        <button type="button" className={s.shop} onClick={() => navigate("accounts")} aria-label="오후 커피 광고 계정 보기">
          <span><Coffee size={18} /></span>오후 커피<ChevronRight size={16} />
        </button>
        <nav aria-label="체험 메뉴" className={s.nav}>
          {nav.map(({ key, icon: Icon, label }) => (
            <button key={key} type="button" aria-current={active === key ? "page" : undefined}
              onClick={() => { setPlatform("전체"); navigate(key); }}>
              <Icon size={20} strokeWidth={1.9} aria-hidden />{label}
            </button>
          ))}
        </nav>
        <div className={s.user}><span>김</span><div>김지우<small>체험용 계정</small></div></div>
      </aside>

      <main className={s.main}>
        {(editing || view === "detail") && (
          <button className={s.back} type="button" onClick={() => navigate(origin)}>
            <ArrowLeft size={17} />{nav.find((tab) => tab.key === origin)?.label}으로 돌아가기
          </button>
        )}
        <header className={s.header}>
          <div className={s.title}>
            <h1 ref={heading} tabIndex={-1}>{title}</h1>
            <span>체험용 데이터</span>
          </div>
          {!editing && view !== "detail" && (
            <button type="button" className={s.primary} onClick={() => open(null)}>
              <Plus size={20} aria-hidden />새 캠페인
            </button>
          )}
        </header>

        {view === "home" && <>
          <Performance days={overview} {...periodProps} />
          <Campaigns rows={running} period={period} onOpen={open} onAll={() => navigate("campaigns")} />
        </>}
        {view === "campaigns" && <>
          {saved && <p className={s.success} role="status"><CheckCircle2 size={19} />초안을 저장했어요. 새로고침하면 사라지며 실제 광고는 게시되지 않아요.</p>}
          <div className={s.tools}><PeriodControl {...periodProps} /></div>
          <Campaigns rows={[...drafts, ...samples]} period={period} onOpen={open} />
        </>}
        {view === "reports" && <>
          <div className={s.tools}>
            <label className={s.period}>
              <select aria-label="광고 매체" value={platform} onChange={(e) => setPlatform(e.target.value)}>
                <option value="전체">모든 매체</option>
                {platforms.map((item) => <option key={item}>{item}</option>)}
              </select>
              <ChevronDown size={16} />
            </label>
          </div>
          <Performance key={platform} days={combinedDays(filtered)} {...periodProps} />
          <Campaigns rows={filtered} period={period} onOpen={open} />
        </>}
        {view === "accounts" && (
          <section className={s.panel}>
            <h2>오후 커피의 광고 계정</h2>
            <p className={s.hint}>연결된 예시 계정을 선택하면 해당 매체의 성과를 확인할 수 있어요.</p>
            {platforms.map((name) => (
              <button key={name} type="button" className={s.account}
                onClick={() => { setPlatform(name); navigate("reports"); }}>
                <Channel name={name} />{name}
                <span>성과 보기</span><ChevronRight size={17} />
              </button>
            ))}
          </section>
        )}
        {view === "detail" && selected && <>
          <section className={s.panel}>
            <div className={s.detailTitle}><Channel name={selected.platform} /><h2>{selected.name}</h2><Status state={selected.state} /></div>
            <p className={s.hint}>{selected.platform} · 하루 예산 {number(selected.budget)}원</p>
          </section>
          <Performance days={selected.days} {...periodProps} />
        </>}
        {editing && <CampaignEditor initial={selected?.draft} onSave={save} onCancel={() => navigate(origin)} />}
      </main>
    </div>
  );
}
