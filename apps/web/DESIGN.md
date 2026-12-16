---
name: GrowdoAds
description: 처음 광고를 준비하는 사업자와 팀을 위한 한국어 웹 서비스
colors:
  primary: oklch(0.67 0.19 42)
  background: oklch(0.982 0.008 70)
  foreground: oklch(0.245 0.025 255)
  card: oklch(0.993 0.005 78)
  border: oklch(0.9 0.018 68)
  public-action: '#176a4b'
  public-action-hover: '#105438'
  public-on-action: '#f6faf7'
  public-paper: '#f8faf9'
  public-ink: '#202b27'
  public-copy: '#56635c'
  public-rule: '#dce4df'
  workspace-paper: '#faf8f5'
  workspace-ink: '#18212f'
  workspace-muted: '#657080'
  workspace-rule: '#e9e2da'
  campaign-action: '#f26b3a'
  campaign-hover: '#df582b'
  campaign-on-action: '#fff8f2'
  campaign-focus: '#c04b24'
  nav-selected: '#feeae2'
  nav-active-ink: '#b43c18'
  performance-number: '#ff9b72'
  performance-ink: '#fffaf4'
  report-surface: '#fdfefd'
  report-ink: '#202b26'
  report-muted: '#5c6863'
  report-line: '#dce2df'
  report-enabled: '#e2f1e8'
  report-enabled-ink: '#1b6549'
  error-ink: '#a23428'
  report-paper: '#f8faf8'
  form-hover: '#f3eee8'
  public-login-hover: '#e9f2ec'
  workspace-field: '#ffffff'
  workspace-disabled: '#e9ecef'
  workspace-disabled-ink: '#8a929e'
  nav-hover: '#f4efe9'
  report-status: '#edf1ee'
  report-status-ink: '#4f5d54'
  report-hover: '#eaf1ec'
  report-bar: '#247d5d'
  report-bar-hover: '#b84e2d'
typography:
  display:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 56px
    fontWeight: 800
    lineHeight: 1.15
    letterSpacing: 0em
  headline:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 55px
    fontWeight: 900
    lineHeight: 1.14
    letterSpacing: 0em
  title:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 26px
    fontWeight: 750
    lineHeight: 1.5
    letterSpacing: 0em
  lead:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 23px
    fontWeight: 600
    lineHeight: 1.65
    letterSpacing: 0em
  description:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.9
    letterSpacing: 0em
  body:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 1rem
    fontWeight: 400
    lineHeight: 1.5
  public-label:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 14px
    fontWeight: 700
    lineHeight: 1.5
    letterSpacing: 0em
  label:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 0.875rem
    fontWeight: 700
    lineHeight: 1.25rem
  navigation:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 0.94rem
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: 0em
  campaign-link:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 0.95rem
    fontWeight: 700
    lineHeight: 1.5
    letterSpacing: 0em
  performance:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 38px
    fontWeight: 800
    lineHeight: 1.25
    letterSpacing: 0em
  report-value:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 1.1rem
    fontWeight: 700
    lineHeight: 1.5
  report-cell:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 0.75rem
    fontWeight: 400
    lineHeight: 1.5
  report-status:
    fontFamily: Noto Sans KR, Noto Sans KR Fallback, sans-serif
    fontSize: 0.7rem
    fontWeight: 600
    lineHeight: 1.5
rounded:
  sm: 0.375rem
  md: 0.5rem
  lg: 0.625rem
  xl: 0.875rem
  2xl: 1.125rem
  performance: 28px
  report-status: 4px
spacing:
  '1': 0.25rem
  '2': 0.5rem
  '3': 0.75rem
  '4': 1rem
  '5': 1.25rem
  '6': 1.5rem
  '8': 2rem
  '12': 3rem
components:
  button-connect:
    backgroundColor: '{colors.public-action}'
    textColor: '{colors.public-on-action}'
    typography: '{typography.public-label}'
    rounded: '{rounded.sm}'
    padding: 10px 20px
  button-connect-hover:
    backgroundColor: '{colors.public-action-hover}'
  button-login:
    textColor: '{colors.public-ink}'
    typography: '{typography.public-label}'
    rounded: '{rounded.sm}'
    padding: 0 16px
  button-login-hover:
    backgroundColor: '{colors.public-login-hover}'
  button-campaign:
    backgroundColor: '{colors.campaign-action}'
    textColor: '{colors.campaign-on-action}'
    typography: '{typography.campaign-link}'
    rounded: '{rounded.xl}'
    padding: 0 20px
    height: 3.25rem
  button-campaign-hover:
    backgroundColor: '{colors.campaign-hover}'
  button-submit:
    backgroundColor: '{colors.campaign-action}'
    textColor: '{colors.campaign-on-action}'
    typography: '{typography.label}'
    rounded: '{rounded.md}'
    padding: 0 16px
  button-submit-hover:
    backgroundColor: '{colors.campaign-hover}'
  button-check:
    textColor: '{colors.workspace-ink}'
    typography: '{typography.label}'
    rounded: '{rounded.md}'
    padding: 0 16px
  button-check-hover:
    backgroundColor: '{colors.form-hover}'
  navigation-item:
    textColor: '{colors.workspace-muted}'
    typography: '{typography.navigation}'
    rounded: '{rounded.xl}'
    padding: 0 14px
  navigation-item-current:
    backgroundColor: '{colors.nav-selected}'
    textColor: '{colors.nav-active-ink}'
  navigation-item-hover:
    backgroundColor: '{colors.nav-hover}'
    textColor: '{colors.workspace-ink}'
  input-campaign:
    backgroundColor: '{colors.workspace-field}'
    textColor: '{colors.workspace-ink}'
    typography: '{typography.body}'
    rounded: '{rounded.md}'
    padding: 8px 12px
  input-campaign-disabled:
    backgroundColor: '{colors.workspace-disabled}'
    textColor: '{colors.workspace-disabled-ink}'
  card-performance:
    backgroundColor: '{colors.workspace-ink}'
    textColor: '{colors.performance-ink}'
    rounded: '{rounded.performance}'
    padding: 36px 32px
  card-performance-mobile:
    backgroundColor: '{colors.workspace-ink}'
    textColor: '{colors.performance-ink}'
    rounded: '{rounded.performance}'
    padding: 28px 24px
  button-refresh:
    backgroundColor: '{colors.report-surface}'
    textColor: '{colors.report-ink}'
    rounded: '{rounded.sm}'
    padding: '0'
    size: 40px
  button-refresh-hover:
    backgroundColor: '{colors.report-hover}'
  chip-status:
    backgroundColor: '{colors.report-status}'
    textColor: '{colors.report-status-ink}'
    typography: '{typography.report-status}'
    rounded: '{rounded.report-status}'
    padding: 2px 6px
  chip-status-enabled:
    backgroundColor: '{colors.report-enabled}'
    textColor: '{colors.report-enabled-ink}'
  report-cell:
    textColor: '{colors.report-ink}'
    typography: '{typography.report-cell}'
    padding: 14px 12px
---

# Design System: GrowdoAds

## Overview

**Creative North Star: "첫 광고를 위한 작업대"**

공개 페이지에서는 넓은 여백 사이로 계정 연결 버튼이 눈에 띈다. 홈에 들어오면 왼쪽에는 자주 쓰는 메뉴가, 인사말 옆에는 캠페인을 만드는 버튼이 있다. 처음 방문한 사람도 지금 할 일을 하나씩 찾을 수 있는 차분한 작업대에 가깝다.

성과를 볼 때는 같은 정보를 두 가지 밀도로 보여 준다. 홈에서는 남색 바탕에 클릭 수를 한 문장으로 크게 쓰고, 상세 리포트에서는 숫자의 자릿수를 맞춰 여러 캠페인을 한 줄씩 비교하게 한다.

**Key Characteristics:**

- 공개 페이지는 짙은 초록으로 계정 연결을, 홈은 귤빛 주황으로 캠페인 만들기를 강조한다.
- 한국어 설명은 어절을 살려 줄을 바꾸고, 리포트의 수치는 오른쪽 끝을 맞춘다.
- 홈은 넓은 색면과 둥근 모서리로, 상세 표는 가는 가로선으로 정보를 나눈다.
- 좁은 화면에서 홈 메뉴는 손이 닿는 하단에, 상세 메뉴는 필터 위에 놓인다.

## Colors

공개 페이지와 리포트에는 녹색 기운이 도는 회색을, 홈과 캠페인 폼에는 따뜻한 미색을 쓴다. 비유와 색 이름은 현재 구현을 설명하기 위한 가칭이다.

### Primary

- **짙은 초록** (`#176a4b`)은 공개 페이지의 계정 연결 버튼과 포커스 선에 쓴다. 버튼 글자는 옅은 흰색(`#f6faf7`)이고 포인터를 올리면 배경이 짙어진다(`#105438`).
- **귤빛 주황** (`#f26b3a`)은 홈의 캠페인 작성 링크와 폼 제출 버튼에 쓰인다. 글자는 미색(`#fff8f2`)이고 호버 배경은 더 짙은 주황(`#df582b`)이다.
- **기본 주황** (`oklch(0.67 0.19 42)`)은 `app/globals.css`에서 `--primary`와 `--ring`이 공유한다. 공개 페이지와 홈은 CSS와 JSX에서 작업별 색을 직접 지정한다.

### Secondary

- **살구색** (`#ff9b72`)은 남색 성과 카드에서 클릭 수만 강조한다. 나머지 문장은 밝은 미색(`#fffaf4`)이다.
- **상태 초록**은 Google Ads의 ‘사용 설정’ 표시에 쓴다. 연녹색 바탕(`#e2f1e8`)에 녹색 글자(`#1b6549`)를 얹는다.
- **오류 적갈색** (`#a23428`)은 캠페인 입력 오류 문구에 쓴다. 입력란 포커스는 주황빛 갈색(`#c04b24`)이다.

### Neutral

| 영역 | 바탕 | 본문 | 보조 글자 | 구분선 |
| --- | --- | --- | --- | --- |
| 공개 페이지 | `#f8faf9` | `#202b27` | `#56635c` | `#dce4df` |
| 홈과 캠페인 | `#faf8f5` | `#18212f` | `#657080` | `#e9e2da` |
| Google Ads 리포트 | `#f8faf8` (페이지), `#fdfefd` (필터) | `#202b26` | `#5c6863` | `#dce2df` |

**잉크 남색** (`#18212f`)은 홈의 제목색이자 성과 카드의 배경색이다. `.dark` 변수는 정의돼 있지만, 위 화면에는 고정된 색이 많아 이 문서는 실제 확인한 밝은 화면을 기준으로 한다.

## Typography

**Display / Body / Label Fonts** — `app/layout.tsx`에서 불러온 가변 Noto Sans KR을 제목부터 표까지 쓴다. 대체 글꼴은 Next.js가 만든 Noto Sans KR Fallback이다. Geist Mono도 등록돼 있지만 리포트 숫자는 본문 글꼴에서 `tabular-nums`를 켠다.

### Hierarchy

기본 본문은 16px, 줄 높이는 24px이다. 한 가지 배율을 반복하지 않는다. 공개 제목은 본문의 3.5배, 캠페인 작성 제목은 1.5배다. 공개 페이지와 홈의 자간은 0이다.

| 역할 | 글자 크기 / 줄 높이 | 굵기 | 적용 범위 |
| --- | --- | --- | --- |
| 공개 페이지 제목 | 56px / 1.15 | 800 | 640px 이하에서 40px |
| 홈 인사말 | 55px / 1.14 | 900 | 1024px 미만에서 32px |
| 공개 섹션 제목 | 26px / 1.5 | 750 | 640px 이하에서 24px |
| 소개 첫 문장 | 23px / 1.65 | 600 | 최대 710px, 모바일 20px / 1.7 |
| 소개 본문 | 15px / 1.9 | 400 | 최대 730px, 모바일 14px |
| 로그인 제목 | 30px / 36px | 700 | 소셜 로그인 목록 위 |
| 캠페인 작성 제목 | 24px / 32px | 800 | 워크스페이스명 아래 |
| 필드 레이블과 입력값 | 14px / 20px, 16px / 24px | 700, 400 | 작성 폼 |
| 홈 클릭 수 | 38px / 1.25 | 800 | 1024px 미만에서 25px |
| Google Ads 지표 | 17.6px / 1.5 | 700 | 480px 이하에서 16px |
| Google Ads 표 | 12px / 1.5 | 600, 400 | 열 제목과 일반 셀 |

소개 문단과 홈 제목은 `word-break: keep-all`로 어절을 보존한다. 한 줄보다 긴 문자열에는 `overflow-wrap: anywhere`가 적용된다.

## Layout

간격은 주로 4px 단위로 커진다. 캠페인 폼의 레이블과 입력란 사이는 8px, 리포트 필터 사이는 12px, 홈의 카드 사이는 20px이다. 공개 페이지의 열 간격은 별도 CSS에서 정한다.

| 영역 | 넓은 화면 | 좁은 화면 |
| --- | --- | --- |
| 공개 페이지 | 최대 1168px, 좌우 32px. 1500px 이상에서 최대 1280px. 제목 열 240px과 본문 사이 64px | 850px 이하에서 제목 열 190px, 간격 32px. 640px 이하에서 한 열, 간격 28px, 좌우 20px |
| 약관과 정책 | 왼쪽 목차 218px, 본문과 간격 66px. 목차를 상단 28px에 고정 | 640px 이하에서 본문 위에 두 열로 배치하고 고정 해제 |
| 로그인 | 1024px 이상에서 소개와 로그인 영역을 분할. 폼은 최대 420px | 로그인 목록을 한 열로 표시 |
| 홈 | 왼쪽 고정 메뉴 248px, 본문 최대 1180px. 요약 영역은 `minmax(0, 1.55fr) minmax(280px, 0.72fr)` | 1024px 미만에서 카드 한 열과 하단 메뉴 네 개. 본문 좌우는 기본 20px, 640px부터 32px, 1024px부터 48px |
| 캠페인 작성 | 바깥 영역 최대 896px, 입력 폼 최대 672px | 한 열을 유지하며 좌우 여백을 32px에서 20px로 줄임 |
| 상세 리포트 | 왼쪽 메뉴 216px, 본문 최대 1440px | 1024px 미만에서 상단 메뉴를 가로로 스크롤 |
| 기간 성과 | Google Ads 5열, Meta 4열 | Google Ads는 900px 이하 3열, 480px 이하 2열. Meta는 640px 이하 2열 |

공개 페이지의 `max-width: 640px`과 Tailwind의 `sm`은 정확히 640px에서 모두 성립한다. 각 화면의 스타일을 기준으로 경계를 확인한다.

## Elevation & Depth

배경의 밝기와 1px 경계선이 대부분의 영역을 나눈다. 홈의 성과 카드는 남색 면으로 깊이를 만들고, 캠페인 작성 링크에만 따뜻한 그림자가 보인다.

### Shadow Vocabulary

- **홈의 캠페인 작성 링크** (`0 8px 24px rgba(192, 69, 27, 0.18)`)는 포인터를 올리면 200ms 동안 2px 위로 움직인다. 폼 제출 버튼에는 이 그림자가 없다.
- **스크롤 위의 메뉴**는 홈의 상단 바와 모바일 하단 바에 불투명도 95%의 바탕과 `backdrop-filter: blur(12px)`를 쓴다. 하단 여백에는 기기 안전 영역이 포함된다.

홈 섹션은 12px 아래에서 원래 위치로 올라오며 나타난다(560ms, `cubic-bezier(0.16, 1, 0.3, 1)`). 다음 섹션의 지연은 90ms, 170ms, 240ms다. 로딩 자리표시는 1.8초 주기로 불투명도가 55%까지 내려간다. 동작 줄이기 설정에서는 홈의 등장 효과, 자리표시와 로딩 회전, 공개 링크의 색 전환을 끈다.

## Shapes

기본 모서리 반경은 `--radius: 0.625rem`이다. 기본 글자 크기 16px에서 `sm`은 6px, `md`는 8px, `lg`는 10px, `xl`은 14px, `2xl`은 18px이다.

- 공개 버튼과 리포트 필터는 6px, 캠페인 입력란은 8px, 소셜 로그인 링크는 10px이다.
- 홈 메뉴와 작성 링크는 14px이다. 성과 카드는 28px로 더 둥글고 내부 콘텐츠를 모서리 안에서 자른다.
- Google Ads의 상태 표시는 4px 직사각형이다. 차트 막대는 위쪽 두 모서리만 2px로 둥글게 처리한다.

## Components

### 공개 페이지의 두 링크

계정 연결은 채운 버튼으로, 로그인은 테두리로 구별한다. 계정 연결 링크는 최소 높이 48px, 안쪽 여백 10px 20px, 화살표와 간격 10px이다. 로그인은 최소 높이 44px, 좌우 16px, 경계선 `#b9cbc0`이다. 640px 이하에서는 로그인 링크가 최소 38px, 좌우 10px로 줄어든다. 호버 시 바탕은 각각 `#105438`과 `#e9f2ec`로 바뀐다. 두 링크의 키보드 포커스는 바깥으로 5px 띄운 초록색 2px 선이다.

### 소셜 로그인

같은 크기의 링크 세 개를 쌓아 제공자별 색이 보이게 한다. 높이 44px, 좌우 16px, 아이콘 간격 12px이다. 네이버는 초록(`#03c75a`), 카카오는 노랑(`#fee500`), Google은 흰색이다. 호버 시 각각 `#02b351`, `#f5dc00`, `slate-50`으로 바뀐다. 포커스는 2px 띄운 2px 인디고 선이다.

### 캠페인 만들기

같은 문구라도 이동과 제출은 구별된다. 두 요소 모두 더하기 아이콘을 글자 왼쪽에 8px 띄워 놓는다.

| 용도 | 크기와 안쪽 여백 | 상태 |
| --- | --- | --- |
| 홈에서 작성 화면 열기 | 높이 52px, 좌우 20px, 아이콘 20px | 호버 시 떠오름. 포커스는 4px 띄운 주황색 2px 선 |
| 폼 제출 | 최소 높이 44px, 좌우 16px, 아이콘 16px | 요청 중 아이콘이 회전하며 ‘요청 중’ 표시. 비활성 불투명도 50% |
| 요청 상태 확인 | 최소 높이 44px, 좌우 16px, 1px 테두리 `#d8d0c8` | 호버 배경 `#f3eee8`. 비활성 불투명도 50% |

폼 버튼은 포커스가 오면 `#c04b24` 선을 2px 띄워 2px 두께로 표시한다. 별도 눌림색은 지정하지 않는다.

### 캠페인 입력란

레이블 아래에 흰색 입력란을 놓는다. 최소 높이는 48px이고 안쪽 여백은 8px 12px이다. 기본 테두리(1px, `#cfc7bf`)는 포커스 때 `#c04b24`로 바뀌며 같은 색의 2px 외곽선이 생긴다. 비활성 상태는 불투명도를 유지하고 바탕(`#e9ecef`)과 글자(`#8a929e`)를 함께 바꾼다. 진행 상황은 `role="status"`로 알린다. 오류 문구는 입력란 아래 8px에 두고 `aria-invalid`, `aria-describedby`와 `role="alert"`로 연결한다.

### 홈 메뉴

현재 위치는 연한 주황 배경(`#feeae2`), 진한 글자(`#b43c18`)와 `aria-current="page"`로 표시한다. 데스크톱 항목은 최소 높이 44px, 좌우 14px, 아이콘 19px, 간격 12px이다. 다른 항목에 포인터를 올리면 배경은 `#f4efe9`, 글자는 잉크 남색이 된다. 포커스는 2px 띄운 주황색 2px 선이다. 모바일은 최소 높이 52px 안에 아이콘과 글자를 세로로 놓고 현재 항목을 `#c04b24`로 표시한다.

### 최근 30일 광고 결과

남색 카드 안에서 기간, 클릭 수, 최근 7일 추이를 함께 읽는다. 안쪽 여백은 28px 24px이고 640px부터 36px 32px이다. 막대 영역은 높이 128px이며, ‘자세한 성과’ 링크는 호버 시 밝아지고 포커스 때 4px 띄운 살구색 2px 선이 생긴다. 불러오는 동안에는 `aria-busy`와 자리표시를 쓰고, 조회 결과가 없을 때는 ‘—’와 확인 안내를 보여 준다.

### 리포트 필터와 표

자주 바꾸는 값은 표 바로 위에서 조작한다. Google Ads 필터는 높이 40px, 좌우 10px, 테두리 1px(`#b8c4bd`)이다. 새로고침 버튼은 40px 정사각형 안에 17px 아이콘이 있다. 호버 배경은 `#eaf1ec`, 비활성 불투명도는 45%다. 키보드 포커스는 3px 띄운 2px 선(`#b84723`)이다. Meta 필터는 최소 높이 44px에 안쪽 여백 8px 12px이다.

- **표**는 Google Ads 기준으로 머리글에 10px 12px, 본문에 14px 12px 여백을 둔다. 행 사이에는 1px 선(`#e8ece9`)을 긋고 호버 시 해당 행을 `#f2f6f3`로 밝힌다. 캠페인명은 190~320px 범위에서 줄바꿈하고 수치는 한 줄을 유지한다.
- **상태 표시**는 2px 6px 여백을 둔 짧은 텍스트다. 기본 바탕은 `#edf1ee`, 글자는 `#4f5d54`다. 캠페인 행에서 ‘사용 설정’은 초록으로 구분한다. 표 안에서 상태를 읽는 용도다.
- **차트**는 최소 너비 480px, 그래프 높이 180px이다. 막대의 초록(`#247d5d`)은 호버와 포커스 때 주황(`#b84e2d`)으로 바뀌고 수치가 나타난다.

### 구현 위치

| 확인할 내용 | `apps/web` 기준 소스 |
| --- | --- |
| 공통 테마, 글꼴 | [globals.css](app/globals.css), [layout.tsx](app/layout.tsx) |
| 공개 페이지와 로그인 | [공개 페이지 스타일](components/public/public-site.module.css), [로그인 링크](components/auth/login-form.tsx) |
| 홈과 상세 메뉴 | [홈](components/dashboard/dashboard-overview.tsx), [로딩 효과](components/dashboard/dashboard-overview.module.css), [상세 메뉴](components/dashboard/dashboard-page.tsx) |
| 캠페인 입력과 제출 | [입력란](components/campaigns/google-ads-search-ad-fields.tsx), [폼](components/campaigns/google-ads-campaign-form.tsx) |
| 리포트 | [Google Ads](components/dashboard/google-ads-report.module.css), [Meta](components/dashboard/meta-report.module.css) |

## Do's and Don'ts

### Do:

- **Do** 공개 페이지의 계정 연결에는 `#176a4b`, 홈의 캠페인 작성에는 `#f26b3a`를 쓴다.
- **Do** 캠페인 입력란의 최소 높이 48px과 레이블 간격 8px을 유지하고 키보드로 2px 포커스 선을 확인한다.
- **Do** 리포트의 숫자 열에는 `tabular-nums`와 오른쪽 정렬을 함께 적용한다.

### Don't:

- **Don't** 홈의 52px 작성 링크에 쓰는 그림자와 떠오르는 효과를 폼의 제출 버튼(최소 44px)에 옮기지 않는다.
- **Don't** 좁은 화면에서 차트나 표 때문에 페이지 전체에 가로 스크롤이 생기게 하지 않는다. Google Ads 차트(최소 480px)와 Meta 표(최소 1150px)는 각 영역 안에서 스크롤한다.
- **Don't** 조회되지 않은 값(—)을 실제로 집계된 0과 같은 숫자로 표시하지 않는다.
