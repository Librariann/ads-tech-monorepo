import { ArrowDownRight, ArrowUpRight, CalendarDays, ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { dateLabel, metrics, number, total, valueLabel, type Day, type Metric, type Period } from "./data";
import s from "./demo.module.css";

type PeriodControlProps = { period: Period; onPeriod: (value: Period) => void };

export function PeriodControl({ period, onPeriod }: PeriodControlProps) {
  return (
    <label className={s.period}>
      <CalendarDays size={17} aria-hidden />
      <select aria-label="조회 기간" value={period} onChange={(e) => onPeriod(Number(e.target.value) as Period)}>
        {[7, 14, 30].map((days) => <option key={days} value={days}>최근 {days}일</option>)}
      </select>
      <ChevronDown size={16} aria-hidden />
    </label>
  );
}

function curve(values: number[], max: number) {
  const step = 1000 / (values.length - 1);
  const y = (value: number) => 200 * (1 - value / max);
  return values.map((value, i) => {
    if (!i) return `M0 ${y(value)}`;
    const mid = step * (i - 0.5);
    return `C${mid} ${y(values[i - 1])} ${mid} ${y(value)} ${i * step} ${y(value)}`;
  }).join(" ");
}

function Trend({ current, previous, metric }: {
  current: number[]; previous: number[]; metric: Metric;
}) {
  const id = useId();
  const [point, setPoint] = useState(() => current.indexOf(Math.max(...current)));
  const last = current.length - 1;
  const peak = Math.max(...current, ...previous);
  if (!peak) return <p className={s.noData}>이 기간에는 기록된 {metrics[metric]} 데이터가 없어요.</p>;
  const unit = 10 ** Math.floor(Math.log10(peak / 3));
  const max = Math.ceil(peak / 3 / unit) * unit * 3;
  const x = point / last * 100;
  const y = (1 - current[point] / max) * 100;
  const path = curve(current, max);
  const date = dateLabel(last - point);
  const label = valueLabel(metric, current[point]);

  return (
    <div className={s.trend}>
      <div className={s.scale} aria-hidden>
        {[3, 2, 1, 0].map((n) => <span key={n}>{number(Math.round(n * max / 3))}</span>)}
      </div>
      <div className={s.plot}>
        <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden>
          <defs>
            <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="#4478ff" stopOpacity=".23" />
              <stop offset="1" stopColor="#4478ff" stopOpacity=".02" />
            </linearGradient>
          </defs>
          {[0, 1, 2, 3].map((n) => (
            <path key={n} d={`M0 ${n * 200 / 3}H1000`} stroke="#dde5f1" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          ))}
          <path d={path + "L1000 200H0Z"} fill={`url(#${id})`} />
          <path d={curve(previous, max)} fill="none" stroke="#99acc9" strokeWidth="2.2" strokeDasharray="5 6" vectorEffect="non-scaling-stroke" />
          <path d={path} fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className={s.cursor} style={{ left: x + "%", top: y + "%" }} />
        <output className={s.bubble} style={{ left: `clamp(40px, ${x}%, 100% - 40px)`, top: y + "%" }}>
          {label}
        </output>
        <div className={s.axis} aria-hidden>
          {Array.from({ length: 7 }, (_, i) => {
            const index = Math.round(last * i / 6);
            return <span key={i} style={{ left: index / last * 100 + "%" }}>{dateLabel(last - index)}</span>;
          })}
        </div>
        <input className={s.scrub} type="range" min="0" max={last} value={point}
          aria-label={`날짜별 ${metrics[metric]}`}
          aria-valuetext={`${date} · ${label}, 이전 기간 ${valueLabel(metric, previous[point])}`}
          onChange={(e) => setPoint(e.target.valueAsNumber)}
          onPointerMove={(e) => {
            if (e.pointerType !== "mouse") return;
            const rect = e.currentTarget.getBoundingClientRect();
            setPoint(Math.max(0, Math.min(last, Math.round((e.clientX - rect.left) / rect.width * last))));
          }}
        />
        <span className={s.hoverValue} style={{ left: `clamp(62px, ${x}%, 100% - 62px)` }}>
          {date} · 이전 {valueLabel(metric, previous[point])}
        </span>
      </div>
    </div>
  );
}

export function Performance({ days, period, onPeriod }: PeriodControlProps & { days: Day[] }) {
  const [metric, setMetric] = useState<Metric>("clicks");
  const current = days.slice(-period);
  const previous = days.slice(-period * 2, -period);
  return (
    <section className={s.panel} aria-label="광고 성과">
      <div className={s.panelHead}>
        <h2>광고 성과</h2>
        <div className={s.legend}><span>이번 기간</span><span>이전 기간</span></div>
        <PeriodControl period={period} onPeriod={onPeriod} />
      </div>
      <div className={s.metrics} role="group" aria-label="그래프 지표">
        {(Object.keys(metrics) as Metric[]).map((key) => {
          const value = total(current, key);
          const before = total(previous, key);
          const change = before ? (value - before) * 100 / before : null;
          const minus = change !== null && change < 0;
          const Arrow = minus ? ArrowDownRight : ArrowUpRight;
          return (
            <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}>
              <span>{metrics[key]}</span>
              <div className={s.figure}>
                <strong>{key === "cost" && "₩"}{number(value)}</strong>
                {change !== null && (
                  <span className={minus ? s.fall : s.rise}>
                    {change !== 0 && <Arrow size={15} strokeWidth={2.5} aria-hidden />}
                    <span className="sr-only">이전 기간 대비 {minus ? "감소" : "증가"}</span>
                    {Math.abs(change).toFixed(1)}%
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
      <Trend key={metric + period} current={current.map((day) => day[metric])}
        previous={previous.map((day) => day[metric])} metric={metric} />
    </section>
  );
}
