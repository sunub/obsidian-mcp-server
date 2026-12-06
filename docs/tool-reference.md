# Tool Reference

이 문서는 실제 코드 기준으로 현재 동작하는 Obsidian MCP Server 도구를 정리합니다.

## 공통: Vault 및 경로 규칙

- Vault 인덱싱은 `.md`, `.mdx` 파일을 대상으로 합니다.
- `VAULT_DIR_PATH` 미설정 시 Vault 조회·쓰기 도구가 실패합니다.
- 조회 도구는 Vault 상대 경로/파일명/절대 경로를 해석하며, 응답 경로는 Vault 기준 상대 경로를 반환합니다.
- 쓰기 작업은 Vault 경계 바깥을 차단하며, 경계 밖 쓰기는 `VaultPathError`로 처리됩니다.

## Vault 조회 도구

### `vault_search`

키워드 검색(BM25)과 의미 기반 검색(LanceDB)을 결합한 하이브리드 후보 탐색을 수행합니다. 로컬 임베딩 모델이 준비되지 않은 경우 키워드 검색으로 폴백합니다.

- 필수: `query` (요청 문장이 아니라 찾을 대상의 핵심어나 내용 설명)
- 선택: `limit` (기본 `10`, 범위 `1`~`100`)
- 일치하는 문서를 `limit`건까지 순위 순서대로 모두 반환합니다. 응답 크기 때문에 문서를 빼지 않습니다.
- 각 문서는 `path`(Vault 기준 상대 경로), `title`, `tags`, `snippet`(최대 200자)을 담습니다. 본문에서 맞은 곳이 없으면 `snippet`이 생략됩니다.
- 최상위 필드는 `query`, `search_status`, `found`, `documents`이며 결과가 있을 때만 `hint`를 포함합니다.
- 본문은 `vault_read`의 `filename`에 `path`를 넣어 읽습니다.

예시:

```json
{
  "query": "project deadline",
  "limit": 5
}
```

### `vault_read`

단일 노트의 frontmatter, 본문, 백링크를 조회합니다. 파일명은 Vault 상대 경로/파일명/절대 경로를 처리합니다.

- 필수: `filename`
- 선택:
  - `maxChars`: 본문 최대 반환 문자 수 (기본 `12000`, 범위 `100`~`100000`)
  - `offset`: 이어 읽기를 시작할 본문 문자 위치 (기본 `0`)
- 응답에는 `path`, `frontmatter`, `content`(frontmatter YAML 원문을 제외한 본문), `totalChars`, `truncated`, `backlinks`(최대 20건, `{ path, title }`), `backlinksTotal`이 포함됩니다.
- 본문이 `maxChars`를 넘으면 `truncated: true`와 함께 `nextOffset`, 이어 읽기 `hint`를 반환합니다.

예시:

```json
{
  "filename": "notes/meeting-notes.md",
  "maxChars": 8000,
  "offset": 0
}
```

### `vault_stats`

Vault 상태 메타(`vaultPath`, `isInitialized`, `totalFiles`, `ragStatus`, `localModels.embedderReady`)를 반환합니다. 로컬 임베딩 모델이 없으면 `setupCommand`가 함께 포함됩니다.

- 입력 파라미터 없음 (`{}`)

예시:

```json
{}
```

## Frontmatter 기반 도구

### `write_property`

- 파일 frontmatter를 즉시 갱신/추가합니다.
- 입력: `filePath`, `properties`, `quiet` (선택)
- 동작:
  - Vault 경로를 벗어난 쓰기는 `VaultPathError`.
  - 성공 시 `status`/`message`/`properties` 응답 (`quiet: true`이면 `{"status":"success"}`).

예시:

```json
{
  "filePath": "my-first-post.md",
  "properties": {
    "title": "제목",
    "tags": ["obsidian", "mcp"],
    "summary": "요약"
  },
  "quiet": false
}
```

## Vault 정리 도구

- `tidy_plan`: 중복 파일, 빈 무제 노트, 흩어진 첨부 파일, 빈 폴더 정리 계획을 생성합니다(파일 미변경).
- `plan_apply`: 승인된 연산만 실행하고 Obsidian 링크를 재작성합니다.
- `plan_undo`: `plan_apply`의 `runId`를 역순으로 되돌립니다.

## 실사용 포인트

- 여러 노트를 종합할 때는 `vault_search`로 후보를 찾은 뒤 필요한 노트를 `vault_read`로 읽습니다.
- 긴 노트가 잘렸다면 응답의 `nextOffset`을 `vault_read`의 `offset`에 넣어 이어 읽습니다.
