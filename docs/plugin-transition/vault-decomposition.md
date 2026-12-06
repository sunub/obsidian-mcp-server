# `vault` 도구 분해 작업 명세

`vault` MCP 도구 하나를 목적별 도구로 나누는 작업의 입력 문서입니다. 기준 시점은 2026-11-27, 커밋 `2c2b17e`입니다.

코드 규칙은 [`AGENTS.md`](../../AGENTS.md)를 따릅니다. 이 문서는 그 규칙과 코드만 읽어서는 알 수 없는 것을 담습니다.

## 1. 시작 조건

둘 다 만족한 뒤에 코드를 바꿉니다.

1. 작업 브랜치의 조상에 `2c2b17e`(검색 응답 수정)가 있습니다. 작성 시점에는 [PR #70](https://github.com/sunub/obsidian-mcp-server/pull/70)이 열려 있고 `main`에 병합되지 않았습니다.
   - 확인: `git merge-base --is-ancestor 2c2b17e HEAD`. 병합 방식에 따라 해시가 바뀌면 `src/tools/vault/utils/snippet.ts`가 있는지로 확인합니다.
2. 4절의 미결정 항목을 사용자에게 확인받았습니다. 권장안은 승인된 결정이 아닙니다.

## 2. 확정된 사항

| 항목 | 내용 |
|---|---|
| 방향 | `search`, `read`, `stats`는 각각 독립 도구가 됩니다. `list_all`의 처분은 미결정입니다 ([mcp-core.md](./mcp-core.md) 2절) |
| 입력 정리 | `compressionMode`, `quiet`, `includeContent` 같은 공용 입력은 분해할 때 정리합니다 |
| 의존성 주입 | 분해와 함께 도구의 전역 `state` 사용을 없앱니다 |
| 이번에 하지 않는 것 | `search`의 `offset`, 검색어에서 요청 표현("찾아줘") 제거, 순위 계산 변경, `vault-frontmatter`와 속성 조회 도구 |

### `search` 응답 계약 (구현 완료, 그대로 유지)

- `limit`(기본 10)건까지 순위 순서대로 모두 반환합니다. 응답 크기 때문에 문서를 빼지 않습니다.
- 문서: `path`(Vault 상대 경로), `title`, `tags`(빈 문자열 제외), `snippet`(최대 200자, 본문에서 맞은 곳이 없으면 생략)
- 최상위: `query`, `search_status`, `found`, `documents`, 결과가 있을 때만 `hint`
- 들여쓰기 없는 JSON
- 고정하는 테스트: `tests/unit/VaultSearchResponse.test.ts`

이 계약이 나온 배경: 전체 응답에 800자 한도를 두고 문서를 버리던 구현 때문에 에이전트가 결과 1건만 보고 셸 명령으로 우회했습니다. 크기 제한은 **문서당 상한**으로 두고, 문서 수는 호출자의 `limit`이 정합니다. 새 도구의 입력과 응답에도 같은 원칙을 적용합니다.

## 3. 현재 코드의 함정

### 동작

- **zod `.default().optional()`은 기본값을 적용하지 않습니다.** `{}`를 파싱하면 `{}`입니다. `quiet`, `includeContent`는 설명에 기본 `true`라고 돼 있지만 실제로는 지정하지 않은 값입니다.
- **`read`의 기본값은 `summary` 모드**라서 `stats`와 `backlinks`가 응답에 없습니다. frontmatter에 `summary`가 있으면 본문 대신 그 값을, 없으면 목차와 첫 단락을 돌려줍니다. 이 모드에서는 `excerptLength`도 무시됩니다.
- **`read`는 출력 한도를 넘으면** 백링크를 3개까지 줄이고, 본문을 400자 이하가 될 때까지 30%씩 자릅니다.
- **`list_all`은 `quiet: true`면 `limit`을 무시**하고 모든 파일명을 반환합니다. `includeContent`를 지정하지 않으면 본문 자리에 `"(Content not loaded)"`가 들어갑니다. frontmatter 필터는 없습니다.
- **도구 설명이 없는 기능을 약속합니다.** "미완료 할 일 목록 추출"에 해당하는 코드가 없습니다. 백링크는 `read`의 `summary` 이외 모드에서만 나옵니다.
- **사용 기록(`metrics.ts`)은 거의 남지 않습니다.** `VAULT_METRICS_LOG_PATH`가 있어야 하고, `compression.mode`가 `summary`인 응답은 버리며, `search`에는 `compression`이 없습니다. `package.json`의 `metrics:report`가 가리키는 스크립트는 없습니다.

### 구조

- **`VaultManager`는 도구와 `VaultWatcher`가 같은 인스턴스를 써야 합니다.** 둘 다 `getGlobalVaultManager()`를 부릅니다. 도구에 새 인스턴스를 주입하면 파일 변경이 도구의 키워드 색인에 반영되지 않습니다.
- **현재 `VaultToolDeps`는 `{ vaultRoot }`뿐입니다** (`src/shared/vault-ops/types.ts`). `vault`, `write_property`에 필요한 `VaultManager` 제공자는 새로 정의해야 합니다.
- **전역 설정은 `shared`에도 있습니다.** `VectorDB`와 `getVaultManager`가 `state`를, `VaultManager`가 `lowConfidenceDenseThreshold`를 `@/config`에서 읽습니다.
- **`@/config` import는 `AGENTS.md`의 import 규칙 위반**입니다. 도구 폴더에서는 이번에 없앱니다.
- **도구는 `mcpServer.registerTool`로 등록합니다.** `src/server.ts`가 이 메서드를 감싸 호출 수명(로컬 모델 해제)을 관리합니다. 현재 `src/tools/index.ts`는 의존성 없는 도구(`default`)와 주입받는 도구(`toolsWithDeps`)로 나뉘어 있습니다.
- **`AGENTS.md`: 기능마다 폴더 하나.** 두 도구가 함께 쓰는 코드가 실제로 생길 때만 `src/shared/<역할>/`로 옮깁니다. 지금 `utils/document.ts`는 `list_all`만, `utils/snippet.ts`는 `search`만, `utils/shared.ts`의 압축 함수는 `read`만 씁니다.
- **손대는 파일의 주석은 지웁니다.** `types/list_all.ts`에 남아 있습니다.

## 4. 미결정 항목 (확정 완료)

### D1. 도구 이름
- **확정**: `vault_search`, `vault_read`, `vault_stats` (기능별 폴더: `src/tools/vault_search/`, `src/tools/vault_read/`, `src/tools/vault_stats/`)

### D2. `list_all`
- **확정**: **제거**. `tests/server.test.ts`의 `waitForIndexing`은 `vault_stats`의 `totalFiles` 폴링으로 전환합니다.

### D3. `vault_read` 입력과 응답
- **확정**:
  - 입력: `filename`(필수), `maxChars`(선택, 기본 `12000`, 범위 `100`~`100000`), `offset`(선택, 기본 `0`, 최소 `0`). `compressionMode`, `maxOutputChars`, `excerptLength`, `quiet` 제거.
  - 응답(들여쓰기 없는 JSON):
    - `path`(Vault 상대 경로), `frontmatter`, `content`(frontmatter YAML 원문을 제외한 본문), `totalChars`, `truncated`
    - 잘렸을 때만 `nextOffset`과 이어 읽기 안내 `hint`(`vault_read`에 `filename`, `offset` 전달) 포함
    - `backlinks`는 Vault 상대 경로(`{ path, title }`)로 최대 `20`건까지 항상 포함하고, 전체 개수를 `backlinksTotal`로 함께 제공

### D4. `vault_search` 입력
- **확정**: `query`(필수, 기존 `keyword`에서 변경), `limit`(선택, 기본 `10`, 범위 `1`~`100`). `quiet` 제거. 설명에 "요청 문장이 아니라 찾을 대상의 핵심어나 내용 설명을 넣는다"를 명시합니다.

### D5. 사용 기록
- **확정**: `src/tools/vault/metrics.ts`, `tests/unit/VaultMetrics.test.ts`, `package.json`의 `metrics:report` 스크립트를 삭제합니다.

## 5. 작업 순서

각 단계를 테스트부터 작성해 커밋 하나로 만듭니다. 완료 조건을 모두 확인한 뒤 다음 단계로 갑니다.

1. **의존성 주입.** `vault`, `write_property`가 `VaultManager` 제공자를 주입받습니다. 도구 동작은 바꾸지 않습니다.
   - 완료: `grep -rn "@/config" src/tools`의 결과가 없고, 기존 테스트가 수정 없이(주입 방식 변경 제외) 통과합니다.
2. **`vault_stats` 분리.** `vault`에서 `stats` 액션을 없앱니다. `plugin/commands/status.md`를 함께 바꿉니다.
   - 완료: 응답에 `status.md`가 읽는 필드(`vaultPath`, `isInitialized`, `totalFiles`, `ragStatus`, `localModels.embedderReady`, `setupCommand`)가 모두 있습니다.
3. **`vault_read` 분리** (D3, D5). 오류 안내와 `expand_hint`에 남은 `vault` 도구 언급을 새 이름으로 바꿉니다.
4. **`vault_search` 분리** (D4). `search.ts`의 `READ_HINT`를 새 도구 이름과 입력에 맞춥니다.
   - 완료: 2절의 계약 테스트가 통과합니다.
5. **`list_all` 처분과 `vault` 삭제** (D2).
   - 완료: `listTools` 결과가 확정한 도구 목록과 정확히 같고, `src/tools/vault/`가 없습니다.
6. **의존하는 곳 갱신.**
   - `README.md`, `docs/tool-reference.md`, `docs/tools-usage-guide.md`, `docs/tool-call-flows.md`
   - `docs/plugin-transition/`의 `mcp-core.md`, `commands.md`, `README.md`
   - 완료: 아래 명령의 결과가 없습니다. 과거 기록 문서는 대상에서 뺍니다.
     ```bash
     grep -rnE "\`vault[\`/(]|vault 도구|action ?[=:] ?['\"](search|read|list_all|stats)" \
       src plugin README.md docs/tool-reference.md docs/tools-usage-guide.md \
       docs/tool-call-flows.md docs/plugin-transition --exclude=vault-decomposition.md
     ```

`vault` 도구를 부르는 테스트는 `tests/server.test.ts`와 `tests/unit/Vault*.test.ts`에 있습니다. `src/server.ts`의 `instructions`는 도구 이름을 담지 않으며, `tests/unit/ServerInstructions.test.ts`가 이를 고정합니다. Hook과 `vault-tidy` Skill은 이 도구들을 참조하지 않습니다.

## 6. 검증

```bash
npm run build
npx vitest run
npx biome check src scripts tests plugin
```

- `tests/unit/VaultTidyEndToEnd.test.ts`는 `build/index.js`를 실행하므로 빌드가 먼저입니다.
- 파일 감시가 제한된 샌드박스에서는 이 테스트가 `EMFILE`로 실패합니다. 제한 밖에서 다시 실행해 판정합니다.
- 빌드는 지운 파일의 산출물을 `build/`에 남깁니다. 삭제를 검증할 때는 깨끗한 복사본에서 빌드합니다.
- 최종 확인: 빌드한 서버에 MCP 클라이언트로 연결해 새 도구를 하나씩 호출하고, `vault_search`가 돌려준 `path`로 `vault_read`가 열리는지 봅니다.

## 7. 배포와 작업 규칙

- 도구 이름이 바뀌어 호환성이 깨집니다. 다음 버전은 `0.5.0`을 권장하며, `package.json`과 `plugin/.claude-plugin/plugin.json`을 함께 올립니다.
- **병합과 배포를 붙여서 합니다.** 플러그인 파일은 저장소에서, 서버는 npm의 `@latest`에서 옵니다(`plugin/.mcp.json`). 새 `status.md`가 `main`에 들어가고 npm이 옛 버전이면 `/vault-tidy:status`가 없는 도구를 부릅니다.
- `v*` 태그를 push하면 CI가 npm에 배포합니다. 태그 push는 사용자 승인을 받고 합니다.
- 커밋과 push는 사용자가 요청할 때 합니다. 추적하지 않는 `.claude/`, `.codex/`, `artifacts/`, `eval/`, `mcp-servers.json`은 커밋에서 뺍니다.
- 저장소는 공개 상태입니다. 커밋 메시지, 테스트, PR 본문에 사용자 Vault의 노트 이름이나 본문을 넣지 않습니다.
