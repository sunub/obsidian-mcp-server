# MCP로 남겨야 하는 부분과 리팩터링 대상

대상 코드: `src/tools/`, `src/server.ts`, `src/index.ts`, `src/shared/vault-ops/`

MCP 서버는 **항상 동일하게 동작해야 하는 결정론적 손발과 상태 엔진**만 소유합니다. 판단 규칙, 대화형 안내, 요약 휴리스틱은 덜어냅니다.

---

## 1. 그대로 MCP 코어로 유지할 기능

### 1.1 Vault 정리 및 복원 엔진 (`tidy_plan`, `plan_apply`, `plan_undo`)
- 위치: `src/shared/vault-ops/`, `src/tools/tidy/`, `src/tools/plan/`
- 유지 이유: 파일 해시 비교(stale plan 거부), 최상위 폴더 경계 강제(`boundary.ts`), Obsidian 링크 파싱/해석/재작성(`links.ts`, `rewritePlan.ts`), `.trash/` 이동, `.vault-tidy/runs/<runId>.json` 저널 기반 역순 복원(`apply.ts`, `journal.ts`)은 프롬프트로 대체할 수 없는 안전 코어입니다.
- 정리 완료:
  - `src/tools/tidy/index.ts`, `src/tools/plan/apply.ts`, `src/tools/plan/undo.ts`의 `description`에서 `vault-tidy` Skill과 중복되던 대화 절차 지시문을 제거하고 입출력 계약과 부작용만 남겼습니다.

### 1.2 Frontmatter 안전 쓰기 (`write_property`) + 조회 도구 신설
- 위치: `src/tools/write_property/`
- 유지 이유: YAML frontmatter 파싱·병합 직렬화 실수 방지와 `VaultPathError` 기반 Vault 바깥 쓰기 차단.
- 적용: 임의 key-value를 받아 병합·덮어쓰기합니다. 알려진 속성(`tags`, `title`, `completed` 등)은 타입을 검증합니다. 노트 유형별 스키마는 `vault-frontmatter` Skill이 관리합니다.
- 개선할 점:
  - 3단계 `vault-frontmatter` Skill이 기존 태그·속성을 일관되게 재사용할 수 있도록 **Vault 내 기존 태그·속성 목록을 읽는 읽기 전용 도구**(예: `vault_list_properties`) 추가가 필요합니다.

---

## 2. 분해 완료된 조회 도구 (`vault_search`, `vault_read`, `vault_stats`)

기존 단일 액션 라우터 모놀리스를 목적별 독립 도구로 분리하고, `list_all`과 레거시 압축·사용 기록(`metrics.ts`)을 제거했습니다.

| 이전 action | 처분 | 변경 후 역할 |
|---|---|---|
| `search` | **독립 MCP 도구 분리 완료** (`vault_search`) | 로컬 BM25(`Indexer`) + LanceDB 벡터 검색 + RRF 융합 (`query`, `limit`). 호스트 도구(`Grep`)가 대체 불가 |
| `read` | **독립 MCP 도구 분리 완료** (`vault_read`) | 파일명 해석, frontmatter 파싱, 본문(`maxChars`/`offset` 이어 읽기), **backlinks 조회**에 집중 |
| `collect_context` | **제거함** | 검색과 발췌가 `vault_search`, `vault_read`와 겹쳤습니다. 여러 노트를 종합할 때는 `vault_search` 후 `vault_read`합니다. 근거: [검토 기록](../collect-context-review.md) |
| `list_all` | **제거함** | 단순 경로 나열은 호스트 `Glob`과 중복. 속성 필터가 필요해지면 `vault_list_properties` 단계에서 설계 |
| `stats` | **독립 MCP 도구 분리 완료** (`vault_stats`) | Vault 문서 수, 인덱스 상태, 로컬 모델 준비 상태를 구조화된 JSON으로 반환 (`/vault-tidy:status` Command 백엔드) |
| `index_vault_to_vectordb` | **제거함** | 전체 색인은 타임아웃 위험이 크고 AI가 임의 호출하면 안 되는 운영 작업이라 CLI 서브커맨드(`obsidian-mcp-server reindex`)로 옮김 |

### 조회 도구 내부에서 제거한 레거시 패턴
- `<system_directive>` 텍스트 주입을 없앴습니다. `vault_search`는 `search_status` 필드(`src/shared/searchStatus.ts`)로 검색 상태를 반환합니다.
- 분리된 CLI의 잔재인 `shorthandDescription`과 공용 입력(`compressionMode`, `maxOutputChars`, `excerptLength`, `quiet`) 및 `metrics.ts`를 없앴습니다.

---

## 3. `src/server.ts` 및 런타임 인프라 정리

- **유지할 것**:
  - `McpServer` 생성과 `ServerLifecycle.runToolCall` 래핑.
- **정리 완료**:
  - 서버 `instructions`는 다루는 범위(`VAULT_DIR_PATH`)와 최소 정체성만 알립니다. 도구별 사용법은 도구 설명과 Skill/Command가 맡습니다.
  - **도구 등록 DI 통일(`src/server.ts`, `src/tools/index.ts`)**: 도구 계층의 전역 `state` 직접 참조를 없애고 모든 도구가 `toolsWithDeps`를 통해 `VaultToolDeps & VaultManagerDeps`를 주입받도록 통일했습니다. (`src/shared/`의 `VectorDB`, `getVaultManager`, `VaultManager`의 전역 설정 참조는 후속 정리 대상)
- **기동·감시 비용 점검(`src/index.ts`, `src/shared/vault-manager/VaultWatcher.ts`)**:
  - 현재 서버 시작 시 정리 기능만 쓰려 해도 로컬 모델 체크와 `chokidar` 기반 `VaultWatcher`를 무조건 기동합니다.
  - `plan_apply`로 대량 파일을 이동하면 파일마다 `unlink`/`add` 이벤트가 생깁니다. 색인 큐가 같은 파일의 요청을 합쳐 순서대로 처리하므로, 부하를 측정해 문제가 확인되면 배치 동기화를 검토합니다.

---

## 4. 미결 설계 포인트 (구현 전 결정 필요)

1. **elicitation 미지원 클라이언트의 처리**:
   - `plan_apply`는 `src/tools/plan/confirm.ts`로 실행 전 확인을 받습니다. `elicitation.form`을 지원하지 않는 클라이언트에서는 확인 없이 실행합니다.
   - 거부하도록 바꿀지 결정이 필요합니다.
2. **2단계(주제별 재구성)의 임베딩 의존 경로**:
   - 임베딩·벡터 검색 코드는 `src/shared/local-ai/`와 `src/shared/indexing/`에 있어 `src/tools/`에서 `@shared/*`로 import할 수 있습니다.
