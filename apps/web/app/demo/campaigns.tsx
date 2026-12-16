import { ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { number, total, type Campaign, type Period } from "./data";
import s from "./demo.module.css";

export function Channel({ name }: { name: Campaign["platform"] }) {
  return (
    <svg viewBox="0 0 28 28" className={s.channel} role="img" aria-label={name}>
      {name === "Google Ads" ? (
        <g strokeWidth="8.6" strokeLinecap="round">
          <path d="M5 22 14 6" stroke="#fbbc04" />
          <path d="m14 6 9 16" stroke="#4285f4" />
          <circle cx="5" cy="22" r="4.3" fill="#34a853" />
        </g>
      ) : name === "Meta" ? (
        <path d="M14 13C11 8 10 6 8 6 4 6 1.5 15 2 19S7 23 10 19l8-11c5-7 10 9 8 12-4 6-9-3-12-7Z"
          stroke="#1475f9" strokeWidth="3.2" fill="none" />
      ) : (
        <g>
          <rect x="1" y="1" width="26" height="26" rx="6" fill="#03c75a" />
          <path d="M7 7h4.5l5 7V7H21v14h-4.5l-5-7v7H7Z" fill="white" />
        </g>
      )}
    </svg>
  );
}

export function Status({ state }: Pick<Campaign, "state">) {
  return <span className={s.status} data-status={state}>{state}</span>;
}

export function Campaigns({ rows, period, onOpen, onAll }: {
  rows: Campaign[]; period: Period; onOpen: (campaign: Campaign) => void; onAll?: () => void;
}) {
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState("전체");
  const shown = rows.filter((row) =>
    (filter === "전체" || filter === row.state)
    && (row.name + " " + row.platform).toLowerCase().includes(term.trim().toLowerCase())
  );
  return (
    <section className={s.panel}>
      <div className={s.panelHead}>
        <h2>{onAll ? "운영 중인 캠페인" : "전체 캠페인"} <span>{shown.length}</span></h2>
        {onAll && <button type="button" className={s.textButton} onClick={onAll}>전체 보기<ChevronRight size={16} /></button>}
      </div>
      {!onAll && (
        <div className={s.filters}>
          <label className={s.search}><Search size={18} aria-hidden />
            <input type="search" aria-label="캠페인 이름 또는 매체 검색" placeholder="캠페인 이름 또는 매체 검색"
              value={term} onChange={(e) => setTerm(e.target.value)} />
          </label>
          <select aria-label="캠페인 상태" value={filter} onChange={(e) => setFilter(e.target.value)}>
            {["전체", "운영 중", "일시중지", "초안"].map((item) => (
              <option key={item} value={item}>{item === "전체" ? "모든 상태" : item}</option>
            ))}
          </select>
        </div>
      )}
      <div className={s.campaignList}>
        <div className={s.columns} aria-hidden>
          <span>캠페인 이름</span><span>상태</span><span>클릭 수</span><span>광고비</span><span>노출 수</span>
        </div>
        {shown.map((row, i) => {
          const days = row.days.slice(-period);
          return (
            <button type="button" key={i} className={s.campaignRow} onClick={() => onOpen(row)}>
              <span className={s.name}><Channel name={row.platform} /><span>{row.name}</span></span>
              <Status state={row.state} />
              <span><small>클릭 수 </small>{days.length ? number(total(days, "clicks")) : "—"}</span>
              <span><small>광고비 </small>{days.length ? number(total(days, "cost")) + "원" : "—"}</span>
              <span><small>노출 수 </small>{days.length ? number(total(days, "impressions")) : "—"}</span>
              <ChevronRight size={18} aria-hidden />
            </button>
          );
        })}
      </div>
      {!shown.length && <div className={s.noData}>
        <p>조건에 맞는 캠페인이 없어요.</p>
        <button type="button" className={s.textButton} onClick={() => { setTerm(""); setFilter("전체"); }}>필터 초기화</button>
      </div>}
    </section>
  );
}
