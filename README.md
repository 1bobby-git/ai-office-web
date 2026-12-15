# ai-office-web

**AI 비서실 대시보드** — 정적 웹(GitHub Pages)입니다. 피클 AI와 메타 뮤즈가 같은 대화방에서 답하고,
4·6·8턴 자동 회의를 화면에서 시작할 수 있습니다. 빌드 없이 `index.html` 하나로 뜹니다.

- 릴레이 서버: `ai-office-relay` (Private, Render 무료 플랜)
- 여기에는 **비밀값이 없습니다.** 공용 키(`RELAY_SHARED_KEY`)는 서버에만 있고 이 저장소에는 들어가지 않습니다.

## 설정 (2개 값)

`config.js` 만 고치면 됩니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-xxxxxxxx.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com"
};
```

| 값 | 어디서 |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Google Cloud Console > 사용자 인증 정보 > OAuth 2.0 클라이언트 ID(웹 애플리케이션). Render 의 같은 이름 환경변수와 같은 값 |
| `RELAY_URL` | Render 에 올린 릴레이 서비스 주소 (끝 `/` 없이) |

Google Cloud Console 의 해당 OAuth 클라이언트에 아래를 등록해야 로그인이 동작합니다.

- **승인된 JavaScript 원본**: `https://<깃허브아이디>.github.io`
- **승인된 리디렉션 URI**: 필요 없음 (Google Identity Services 팝업/버튼 방식)

## 화면

### 📋 비서실 지시
- 대상(🥒 피클 AI / 🎨 메타 뮤즈)을 고르고 **한 번만** 질문합니다.
- 25초마다 답변을 확인하고, 화면에 띄우면 곧바로 확인(ack) 처리합니다.

### 💬 에이전트 채팅방
- 28초마다 피드를 동기화합니다(대기 + 완료).
- 말풍선: **나**(오른쪽 노랑 `#FEE500`) · **피클 AI**(왼쪽 민트) · **메타 뮤즈**(왼쪽 연보라)
- 1턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 주제 원문만 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접습니다: `🤝 회의 2/4 · 피클AI에게 전달 중`
- 입력창 위 토글: `💬 1회 질문` / `🤝 자동 회의`. 회의를 켜면 `4턴` `6턴` `8턴` 알약이 뜨고(기본 4턴),
  고른 값이 `meeting_turns` 로 전송됩니다.
- `🧹정리` / `↩️되돌리기` 는 **화면에서만** 동작합니다(서버·기록에 영향 없음).

## 보안

- 세션 토큰은 `sessionStorage` 에만 둡니다. 탭을 닫으면 사라집니다.
- 401(만료·위조)이면 즉시 로그아웃 화면으로 돌아갑니다.
- 프론트엔드에 API 키·공용 키를 넣지 않습니다. `config.js` 의 두 값은 공개되어도 되는 값입니다.

## GitHub Pages

1. 저장소 **Settings > Pages**
2. Source: **Deploy from a branch**, Branch: **main** / **/(root)** → Save
3. 1~2분 뒤 `https://<깃허브아이디>.github.io/ai-office-web/` 접속
4. 위 주소를 Google OAuth 의 **승인된 JavaScript 원본**에 추가

## 모바일

390px 폭까지 가로 스크롤 없이 보이도록 맞췄습니다. 좁은 화면에서는 탭·모드·턴 알약이 줄바꿈되고
말풍선 폭이 화면에 맞춰 줄어듭니다.

## 로컬에서 보기

```bash
python3 -m http.server 8000
# http://localhost:8000
```

`localhost` 는 Google OAuth 의 승인된 JavaScript 원본에 따로 추가해야 로그인이 됩니다.
