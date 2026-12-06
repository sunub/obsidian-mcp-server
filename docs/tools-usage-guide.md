# obsidian-mcp-server 도구 사용 가이드

이 문서는 현재 등록된 모든 top-level MCP 도구의 사용 의도를 한 번에 정리합니다.

각 기능은 목적별 독립 도구로 분리되어 있습니다.

## 1. 도구 목록(등록 순서)

1. `vault_search` (하이브리드 검색)
2. `vault_read` (노트 본문·frontmatter·백링크 조회)
3. `vault_stats` (Vault 및 인덱스·로컬 모델 상태 조회)
4. `write_property` (frontmatter 쓰기)
5. `tidy_plan`, `plan_apply`, `plan_undo` (Vault 정리 및 복원)

## 2. Vault 조회 도구

### 2.1 `vault_search`

목적: 키워드와 의미 기반 검색을 결합한 후보 탐색. `query`에는 요청 문장이 아니라 핵심어나 내용 설명을 넣습니다.

요청 예시:

```json
{
  "query": "ES6 모듈 문법",
  "limit": 5
}
```

권장 쓰임:
- 1차 후보 확인
- Agent Context Pipeline에 넣을 문서 후보 선별
- 개념 키워드 또는 의미적으로 가까운 문서 탐색

### 2.2 `vault_read`

목적: 단일 파일의 본문, frontmatter, 백링크 조회.

요청 예시:

```json
{
  "filename": "Projects/ES6-notes.md",
  "maxChars": 12000,
  "offset": 0
}
```

권장 쓰임:
- `vault_search`가 돌려준 `path`로 세부 본문 확인
- 백링크로 연결된 관련 노트 탐색
- 긴 노트는 응답의 `nextOffset`을 `offset`에 넣어 이어 읽기

### 2.3 `vault_stats`

목적: Vault 문서 수, 벡터 색인 진행률(`ragStatus`), 로컬 임베딩 모델 준비 상태(`localModels.embedderReady`) 조회.

요청 예시:

```json
{}
```

권장 쓰임:
- 환경 점검(`/vault-tidy:status`)
- 인덱스 상태와 검색 모드(하이브리드 vs 키워드) 확인

## 3. `write_property`

목적: 실제 frontmatter 반영.

요청 예시:

```json
{
  "filePath": "notes/my-first-post.md",
  "properties": {
    "title": "ES6 요약",
    "tags": ["javascript", "es6"],
    "summary": "ES6 핵심 기능 정리",
    "slug": "es6-summary",
    "category": "study",
    "completed": true
  },
  "quiet": false
}
```

주의:
- `filePath`는 `VAULT_DIR_PATH` 내부여야 함
- `quiet: true`를 넘기면 최소 응답 `{"status":"success"}`만 반환

## 4. 도구 조합 추천 패턴

### 패턴 A: 탐색-확인-요약
1) `vault_search`로 후보 탐색
2) 필요한 노트를 `vault_read`로 열람
3) Agent가 읽은 내용을 정리

### 패턴 B: 메타데이터 자동화
1) `vault_read`로 문서를 읽고 속성을 작성
2) `write_property`로 저장

## 5. 사용자 입장에서 꼭 알아야 할 기본 체크

- `VAULT_DIR_PATH`가 먼저 유효해야 모든 도구가 동작
- `vault_search`의 `query`에는 "찾아줘" 같은 요청 표현 대신 핵심어나 주제 설명을 입력
- 저장 동작(`write_property`)은 Vault 외부 경로 쓰기를 차단
