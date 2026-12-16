import { ArrowLeft, ArrowRight, Check, CheckCircle2, Info } from "lucide-react";
import { useRef, useState } from "react";
import { publicHttpsUrl } from "@/lib/integrations/google-ads-search-ad";
import { number, type Draft } from "./data";
import s from "./demo.module.css";

const example: Draft = {
  name: "새해 원두 정기구독",
  budget: "20000",
  url: "https://example.com/coffee",
  keyword: "원두 정기구독",
  headline: "오후 커피 원두 정기구독",
  description: "매달 다른 산지의 원두를 골라 집으로 보내드려요.",
};
const steps = ["기본 설정", "광고 내용", "최종 확인"];

export function CampaignEditor({ initial, onSave, onCancel }: {
  initial?: Draft;
  onSave: (draft: Draft) => void;
  onCancel: () => void;
}) {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState(initial ?? example);
  const [error, setError] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const budget = Number(draft.budget);
  const stepFields: (keyof Draft)[][] = [["name", "budget"], ["keyword", "headline", "description", "url"], []];

  function field(key: keyof Draft, label: string, maxLength: number) {
    return (
      <label className={s.field}>
        {label}
        <input required maxLength={maxLength} value={draft[key]} name={key}
          inputMode={key === "budget" ? "numeric" : key === "url" ? "url" : "text"}
          autoComplete="off"
          onChange={(e) => {
            setDraft({ ...draft, [key]: e.target.value });
            setError("");
          }} />
      </label>
    );
  }

  function goTo(next: number) {
    setError("");
    setStep(next);
    requestAnimationFrame(() => {
      title.current?.focus({ preventScroll: true });
      title.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  }

  function advance() {
    if (stepFields[step].some((key) => !draft[key].trim())) {
      setError("빈칸에 내용을 입력해 주세요.");
    } else if (step === 0 && (!/^\d+$/.test(draft.budget) || budget < 1 || budget > 1000000)) {
      setError("하루 예산은 1원부터 1,000,000원까지 숫자로 입력해 주세요.");
    } else if (step === 1 && !publicHttpsUrl(draft.url)) {
      setError("연결할 페이지 주소를 https://로 시작하는 공개 주소로 입력해 주세요.");
    } else if (step < 2) {
      goTo(step + 1);
    } else {
      onSave({ ...draft, name: draft.name.trim() });
    }
  }

  return (
    <section className={`${s.panel} ${s.editor}`}>
      <ol className={s.steps}>
        {steps.map((label, i) => (
          <li key={label} aria-current={i === step ? "step" : undefined} data-reached={i <= step}>
            <span>{i < step ? <Check size={16} /> : i + 1}</span>{label}
          </li>
        ))}
      </ol>
      <form onSubmit={(e) => { e.preventDefault(); advance(); }}>
        <div key={step} className={s.stepContent}>
          <h2 ref={title} tabIndex={-1}>{["어떤 광고를 준비할까요?", "고객에게 보여줄 내용을 적어 주세요", "초안을 저장하기 전에 확인해 주세요"][step]}</h2>
          {step === 0 && <>
            <p>Google Ads 검색광고 · 오후 커피 예시 계정</p>
            {field("name", "캠페인 이름", 80)}
            {field("budget", "하루 예산 (원)", 7)}
            <div className={s.choices}>
              {[10000, 20000, 30000].map((amount) => (
                <button type="button" key={amount} aria-pressed={budget === amount}
                  onClick={() => { setDraft({ ...draft, budget: String(amount) }); setError(""); }}>
                  {number(amount)}원
                </button>
              ))}
            </div>
          </>}
          {step === 1 && <>
            {field("keyword", "고객이 검색할 키워드", 80)}
            {field("headline", "광고 제목", 30)}
            {field("description", "광고 설명", 90)}
            {field("url", "광고를 누르면 열릴 주소", 300)}
          </>}
          {step === 2 && <>
            <dl className={s.summary}>
              {[
                ["캠페인", draft.name], ["광고 계정", "오후 커피 · Google Ads"],
                ["하루 예산", number(budget) + "원"], ["검색 키워드", draft.keyword],
                ["연결 주소", draft.url],
              ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
            <div className={s.adPreview}>
              <small>광고 미리보기</small>
              <strong>{draft.headline}</strong>
              <p>{draft.description}</p>
            </div>
          </>}
        </div>
        <p className={s.note}><Info size={17} aria-hidden />체험용 초안은 새로고침하면 사라져요. 광고가 게시되거나 비용이 발생하지 않아요.</p>
        {error && <p className={s.error} role="alert">{error}</p>}
        <div className={s.formActions}>
          <button type="button" className={s.secondary} onClick={() => {
            if (step === 0) onCancel();
            else goTo(step - 1);
          }}><ArrowLeft size={17} />{step === 0 ? "취소" : "이전"}</button>
          <button className={s.primary} type="submit">
            {step === 2 ? <><CheckCircle2 size={18} />초안 저장</> : <>다음<ArrowRight size={18} /></>}
          </button>
        </div>
      </form>
    </section>
  );
}
