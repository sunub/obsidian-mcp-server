# 도구 호출 흐름 예시

이 문서는 사용자가 요청한 자연어가 MCP 도구 호출로 어떻게 변환되는지 보여줍니다.

## 1) Vault 조회 도구 흐름

사용자가 말을 하면 모델은 목적에 맞는 독립 도구(`vault_search`, `vault_read`, `vault_stats`)를 직접 호출합니다.

### 예시 1: 검색 (`vault_search`)

자연어:

```text
Obsidian에서 "README.md의 시작하기 (빠른 설정)"과 관련된 "npx" 설정 예시만 찾아줘.
```

내부 호출:

```json
{
  "method": "tools/call",
  "params": {
    "name": "vault_search",
    "arguments": {
      "query": "README.md 시작하기 빠른설정 npx 설정",
      "limit": 5
    }
  }
}
```

### 예시 2: 노트 열람 (`vault_read`)

자연어:

```text
tool-reference.md의 도구 설명 부분을 읽어줘.
```

내부 호출:

```json
{
  "method": "tools/call",
  "params": {
    "name": "vault_read",
    "arguments": {
      "filename": "tool-reference.md",
      "maxChars": 12000
    }
  }
}
```

응답의 `truncated`가 `true`이면 반환된 `nextOffset`을 `offset`에 넣어 이어 읽습니다.

## 2) 쓰기 및 상태 도구 호출

`write_property`와 `vault_stats`도 도구 이름을 직접 지정해 호출합니다.

### 예시 3: frontmatter 적용 (`write_property`)

```json
{
  "method": "tools/call",
  "params": {
    "name": "write_property",
    "arguments": {
      "filePath": "my-first-post.md",
      "properties": {
        "title": "제목",
        "tags": ["obsidian", "mcp"],
        "summary": "간단 요약"
      },
      "quiet": false
    }
  }
}
```

## 3) 사용 시 참고

- `vault_search`는 본문을 반환하지 않으므로, 필요한 노트는 반환된 `path`를 `vault_read`의 `filename`에 넣어 읽습니다.
