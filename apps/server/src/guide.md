# 接入 Osborn PA

工作台地址是 <{{PUBLIC_ORIGIN}}>。飞书账号登录只建立网页会话。设备授权、日历授权和应用对接各自独立，并受在职状态、角色及项目可见范围限制。请负责人确认授权范围和实际可用的接口地址。下方示例仅在已开放相应路由的环境使用。工作台入口可能禁用 Bearer、设备登录、MCP 和 `GET /api/openapi.json`。不要向未确认的地址发送令牌。

## 验证密钥

请负责人在设置的“对接其他产品”中新建对接。密钥只显示一次，有效期 365 天，重新生成后旧密钥立即失效。把密钥存到服务端环境变量 `OSPA_TOKEN`，不要放进前端代码或日志。

```sh
curl -sS -H "Authorization: Bearer $OSPA_TOKEN" \
  {{PUBLIC_ORIGIN}}/api/me
```

返回的 `app` 为 `read` 时只能读取，为 `write` 时还可新建和修改工作记录。`role` 决定可见范围。应用不能删除记录、修改日程或代替个人操作。

## 查人和写入

- 用 `GET /api/members?unionId=on_…` 按飞书 `union_id` 查人。使用返回的在职成员 `id`，不要用应用自己的 ID。
- 新建任务须传 `assigneeId`，新建目标、项目、OKR 和每条关键结果须传 `ownerId`。查个人当天安排用 `GET /api/today?user=成员ID`。
- POST 写入使用 JSON，请求头加 `Content-Type: application/json` 和 `Idempotency-Key`。每次操作生成一个 UUID。7 天内重试同一请求请沿用原值，更换内容须换新值。
- PATCH 前先读取记录，把 `version` 放入请求体。遇到 409，请核对 `error.current` 后再修改。
- 错误看 `error.code`、`error.message` 和 `error.fields`。401 请检查密钥，403 表示无权操作，404 表示记录不存在或不可见。每个应用每分钟最多 600 次请求，遇到 429 请按 `Retry-After` 指定的秒数等待。

## 分页和跟踪变化

应用查询目标、任务和日程时，未指定成员会查全部可见范围。列表数据在 `items`，默认每页 100 条，`limit` 最大为 200，搜索每页最多 20 条。保持筛选条件不变，将 `nextCursor` 作为下一次的 `cursor`，直到它为 `null`。

用 `GET /api/activity?since=2026-12-25T00:00:00Z` 轮询变化，包含起始时刻。按活动 `id` 去重，读完所有页再把 `since` 推进到最新的 `createdAt`。日期按北京时间，时间戳要带时区。

## MCP

在支持远程 MCP 的工具里配置 `{{PUBLIC_ORIGIN}}/mcp`，选择 Streamable HTTP，使用相同的 Bearer 密钥。先调用 `ospa_me` 检查身份。工具列表查询默认每页 50 条，搜索最多 20 条。使用 2025-03-26 版协议时，每批最多 20 条请求，超出上限整批不执行。

个人使用本地工具时，仅在获准的同源入口运行 `ospa login --server {{PUBLIC_ORIGIN}}`。本人用飞书账号核对设备验证码并确认后，用 `ospa me --json` 核对身份、组织和角色，再运行 `ospa mcp config`。不得把对接应用密钥交给个人 Agent。
