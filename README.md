# Fit&Meal Coach Plugin (`fit-n-meal-coach`)

Fit&Meal 앱에서 내보낸 월간 CSV를 분석하고, 3명의 페르소나 코치가 개인 프로필에 맞춰 코칭하는 플러그인입니다. Antigravity 2.0 · Claude Code · OpenAI Codex에서 같은 엔진으로 동작합니다.

- **Fit&Meal 앱 (Google Play)**: <https://play.google.com/store/apps/details?id=com.kapi.fitnmeal>
- **블로그**: <https://blog.kapick.com/>

## 주요 기능

- **워크벤치 (Antigravity 2.0)**: CSV를 끌어다 놓으면 쿼터 없이 바로 차트가 그려집니다. 개요는 한눈에 보기 ↔ 자세히 보기로 오가고, 클릭으로 에이전트 분석을 맡긴 뒤 결과 카드로 이어서 질문합니다.
- **월간 회고 (이달의 약속)**: 매달 핵심 지표를 기록하고 지난달 약속을 자동 채점합니다. 달별 흐름과 목표 체중까지의 속도를 보여주고, 다음 달 약속을 1~3개 정합니다.
- **코치 스킬 3종**: `fitnmeal-trainer`(운동) · `fitnmeal-nutrition`(식단 · 피부 컨디션) · `fitnmeal-overview`(종합 · 월간 회고)
- **Python 엔진**: 표준 라이브러리만 써서 `pip install`이 필요 없습니다.

## 빠른 시작

Node.js(LTS)와 Python 3이 필요합니다. macOS와 Windows에서 동작합니다.

```bash
npm install && npm run build
```

| 에이전트 | 설치 |
| :--- | :--- |
| Antigravity 2.0 | `ln -sfn /path/to/fit-n-meal-plugin ~/.gemini/config/plugins/fit-n-meal-coach` 후 사이드 패널 `+` → **Fit&Meal Coach** |
| Claude Code | `claude --plugin-dir /path/to/fit-n-meal-plugin` |
| OpenAI Codex | `ln -sfn /path/to/fit-n-meal-plugin/skills/* ~/.codex/skills/` |

## 개인 데이터

- **프로필**: 저장소 루트의 `user-profile.md` 하나를 워크벤치와 스킬이 함께 씁니다. 처음 열면 `templates/user-profile.example.md`에서 복사됩니다.
- **기록**: 데이터셋 · 인사이트 · 월간 기록은 `.fitnmeal-data/`(Antigravity에서는 `PLUGIN_DATA`)에 저장됩니다.
- 둘 다 `.gitignore` 대상이라 깃에 올라가지 않습니다.

## 문서

- [워크벤치 화면 명세](docs/workbench.html): 화면 구성, 프로필 필드, 설정, 서버 도구, 저장 위치
- [월간 회고 명세](docs/monthly-review.html): 지표 카탈로그, 채점 규칙, 목표 페이스, 터미널 명령
- [설치 · 활용 가이드](docs/blog-agent-setup-guide.md): 에이전트별 설치와 데모 시나리오
- [디자인 시스템](mcp-app/DESIGN.md)

## 개발

```bash
npm run build                               # mcp-app · mcp-server 빌드
npm run test:mcp                            # MCP 서버 테스트
python3 -m unittest discover -s tests -v    # Python 엔진 테스트
```

## 라이선스

[MIT License](LICENSE)

> 이 저장소는 Fit&Meal 사용자가 개인 PC에 내려받아 활용하는 배포용 저장소입니다. 별도의 Issue 및 외부 Pull Request는 받지 않으며, 개인 환경에서 자유롭게 수정해 사용하실 수 있습니다.
