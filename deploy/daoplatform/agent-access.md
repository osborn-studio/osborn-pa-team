# 团队版 Agent 接入与验收

**云端候选默认关闭 Agent 访问，四类客户端均待实测。** 候选飞书工作台站点为 `https://pa.daoplatform.ai`。[浏览器入口](public.caddy)拒绝带 Authorization 的访问，也未开放设备登录、CLI 下载或 MCP。网页可查阅与撤销已有的设备授权。[CRM 内部入口](private.Caddyfile)仅供获准的 CRM 集成使用。不得把 CRM 的地址、密钥或个人版接口填入 Agent。

## 确认使用的是团队版

基线为团队版 `04a69a8`，迁移候选包含本地修改。[原设计](../../docs/design/2026-12-23-osborn-pa-team-design.md)保留飞书企业账号、个人设备确认和角色权限。[MCP 接口约定](../../docs/plans/2026-12-25-mcp-and-api.md)区分个人和对接应用。原设计中依赖 Tailscale 的客户端测试无法证明云端可用。

本次检查只查看了已知 Skill 目录、可执行文件路径和源码。检查时本机 PATH 及默认安装位置均未发现团队版 `ospa`，下列常用目录未发现 `osborn-pa-team`。独立 Skill 仓库基线 `079dd04` 仅含说明，仍引用旧网络环境，缺少当前日历同步说明。此次未修改或发布该仓库。候选安装包采用[本仓 Skill](../../apps/cli/skill/SKILL.md)，分发前应核对包摘要和实际加载来源，防止旧插件或工作区同名 Skill 覆盖。

| 客户端 | 候选安装器的写入位置和条件 | 验收时要确认 |
| --- | --- | --- |
| Codex | 通用目录 `~/.agents/skills` | 会话能识别团队版 Skill，允许执行指定命令并访问批准的站点 |
| WorkBuddy | 已有 `~/.workbuddy` 时写入其 `skills` 目录 | 在[已安装技能](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)中确认来源，验证实际终端权限 |
| Gemini CLI | 通用目录 `~/.agents/skills` | 按[技能发现规则](https://geminicli.com/docs/cli/using-agent-skills/)核对版本与工作区覆盖。其他 Gemini 客户端另验 |
| Antigravity | 通用目录，另同步到已存在的 `~/.gemini/config/skills` 和 `~/.gemini/antigravity-cli/skills` | 分别检查 App 和 CLI。后者专用目录不能证明 App 已加载，见[官方目录说明](https://antigravity.google/docs/customization-discovery/) |

每个目录下的相对路径均为 `osborn-pa-team/SKILL.md`。[安装器](../../apps/cli/src/install.ts)还会放置本机命令并在必要时调整用户 PATH。本次仅在隔离测试目录模拟安装。若客户端不能运行本机命令，应单独验证它能否启动本机 stdio MCP，以及文件与网络是否可达。远程工具不会自动获得本机设备登录。对模型服务商的数据访问须另行确认，禁止把令牌、Cookie、确认链接或完整业务响应发给模型或写入验收记录。

## 权限边界

1. **飞书身份。** [OAuth 登录](../../apps/server/src/auth.ts)核对 state、PKCE 和租户。保留原飞书应用、已启用组织及 `org + open_id` 对应的原用户。云端只允许获准的在职成员。新域名需重新登录，原站浏览器 Cookie 无法代替新站登录。登录时没有额外申请日历 scope。
2. **设备授权。** [个人设备登录](../../apps/server/src/cli-login.ts)需本人在同源页面核对账号、设备及有效期十分钟的确认码并批准。个人令牌有效期 90 天，数据库仅存哈希。退出网页不撤销设备。受同一本机用户环境管理的多个 Agent 可能共用一份登录，未提供逐 Agent scope。需要逐工具隔离时，保持未开通，先审查隔离方式。
3. **实际权限。** 先核对 `ospa me --json` 返回的组织、用户、角色及 `app=null`。MCP 的 `ospa_me` 省略空值，需与 CLI 核对同一身份。每次请求按有效组织、在职状态、角色、项目成员关系与记录可见性执行。[负责人也不能凭角色读取其他人的私人任务](../../apps/server/src/access.ts)。只读及可写应用受[接口白名单](../../packages/contract/src/endpoints.ts)约束。应用管理要求负责人网页会话。Skill 中删除、批量操作、修改他人记录、扩大可见性和强制覆盖前的确认要求须另行验证。
4. **日历。** 需当前用户单独同意 `offline_access` 和 `calendar:calendar`。以[服务端保存的实际授权](../../apps/server/src/tokens.ts)和同步结果为准。未连接、只读或过期时不得承诺回写。CLI 的 `ospa sync` 只提交同步请求，MCP 工具列表不提供直接授权或强制同步。飞书原生日程仍在原日历管理。

## 仅供审批的接入步骤

1. 单独审查同源 Agent 入口的允许用户、方法与路径、流量限制、日志脱敏、TLS 和回退。保留公开站点与 CRM 默认隔离。设备申请与轮询需要 `POST /api/cli/login` 和 `POST /api/cli/token`。本人浏览器需要 `/?cli=…`、`GET /api/cli/login/:userCode` 和 `POST /api/cli/login/:userCode/approve` 或 `deny`，保留 Cookie、Origin 和幂等键。设备经授权后还需要所选业务接口和 `POST /api/cli/logout`。MCP 另需 `POST /mcp`。不直接放开整个 API 或使用 CRM 内网作为替代。
2. 仅在路由和测试设备授权获批后，用受控渠道取得审核过的 Node.js 22 以上版本适用的团队版 CLI。首次使用或迁移时，由本人在终端运行 `ospa login --server URL`，将 URL 换为已批准的同源 HTTPS 地址。环境令牌必须显式配套指定服务地址，个人 Agent 不借用应用令牌。新登录会替换本机保存的登录，旧设备记录需单独核查。禁止复制旧令牌到新站点。
3. 针对上表每个客户端逐项记录版本、网络环境和脱敏结果。在无 Tailscale 的真实设备上确认 Skill 发现、本人批准、`ospa me --json` 身份、读取及创建一条授权的合成私人任务、网页可见和其他人不可见。验证未批准、拒绝、过期、停用、跨组织和撤销后无法使用。支持 MCP 的客户端另验 `ospa mcp config` 所示本机启动命令及 `ospa_me`。核对审计归属、版本冲突和重复提交。授权范围之外不得写入。
4. 任一检查失败，停止 Agent 写入，撤回本次专用入口及新增设备授权，保留网页撤销能力。核对操作记录与外部日历影响，按[联合回退流程](README.md)处理新增数据。禁止自动切回旧库。网页、Agent、日历和 CRM 的验收结果分别记录。

[本地合成测试](../../apps/server/test/feishu-agent.test.ts)覆盖模拟飞书登录、设备审批、MCP 写入、私密性、撤销与日历权限。[CLI 测试](../../apps/cli/test)覆盖安装、换域、确认链接及两代 MCP 协议。它们无法替代真实飞书工作台、真实 Agent 或云端网络验收。

## 同源受限入口的本地验证

[受限路由片段](agent.routes)仅用于另行审批的受控设备入口。默认公网配置不包含该文件。测试将片段放入独立监听器对应的 `route` 内，在拒绝所有 Authorization 请求之前检查设备交换、本人批准、限定下载、个人 API 和 MCP。只在离线环境进行组合。部署前必须确认独立访问控制确实覆盖设备、浏览器和 CLI，确保从普通公网不能到达受限监听器。本人审批页也必须从该受控路径到达同一 HTTPS 域名。

网关覆盖 `X-OSPA-Channel`，只允许进一步限制身份。个人通道拒绝应用令牌，CRM 通道只接受批准的原写应用身份。不会因为携带这个请求头就获得权限。公开站点不接收 Bearer。真实投产须核查已发的个人令牌和曾授权的设备，换域不自动撤销它们。仅重置本机登录也无法废除旧令牌。
