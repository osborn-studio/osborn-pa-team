# 个人版运行清单

只读快照 `8ff12c97264bd521714c92df063db4df80580d5a`。W = `apps/web/`，A = `W/app/api/`（路由省略 `/route.js`），M = `supabase/migrations/`（文件省略时间戳与 .sql）。新站 = `https://osbornpa.tailb3422a.ts.net`。范围为运行代码和随附客户端，不含测试、历史文档、示例 URL 和生成物副本。

## Supabase

|用途|调用点和约束|
|---|---|
|邮箱密码、注册、退出、刷新|W/app/{login/LoginForm,register/RegisterForm}.jsx、W/lib/local/session-scope.js、W/lib/supabase/{client,server,middleware}.js。@supabase/ssr Cookie，共用 URL 首段和 anon key，服务端 getUser 复核。默认关闭注册。|
|邀请、恢复、改密、改邮箱、临时密码|W/app/auth/{callback/route,reset/page,set-password/page}.js、W/app/settings/account/page.js、A/lib/{invite/admin-invite,account/forced-password}.js。PKCE 换码或 verifyOtp，admin.inviteUserByEmail、getUserById、updateUserById。发信须 SMTP。|
|第三方登录、绑定与解绑|W/lib/auth/providers.js、W/components/{OAuthProviderButtons,AccountIdentitySettings}.jsx。Google/GitHub/Apple，需匹配 NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS、OAUTH_PROVIDERS_ENABLED、GoTrue 提供商和手动绑定设置，默认关闭。|
|REST 和角色|A/lib/knowledge/supabase.js、A/lib/services/canonical-{goals,schedule}.js、A/app-state、A/lib/auth/resolve-user.js。authenticator 切换 anon、authenticated（auth.uid、RLS）或 service_role（绕过 RLS，API 按用户限定）。只暴露 public。还读写 profiles、user_settings、saved_urls、articles_queue、workspace、agent、review、bridge 等表。|
|RPC 按功能分组|A/lib/auth/{api-token,feature-grant,principal-observation}.js、A/lib/invite、A/lib/channel-binding.js、A/lib/settings/clipper-tokens.js 处理令牌、授权、邀请、绑定。A/app-state、A/lib/services/life-completion-command*.js、A/life-horizon/{v2,retention} 处理操作回执、完成和保留期。|
|知识、LLM 和设备 RPC|A/lib/knowledge/{capture-store,canonical-store,reader-api,search,text-search,grain-worker,personal-notes,goal-command,source-budgets,translation-artifacts,digest-artifacts}.js、A/knowledge-{translate,materialization}，涵盖采集、全文/向量、队列、预算和发布。A/lib/{brain-cloud/http,brain-reading/runtime,bridge/delivery,llm/config,llm/spend}.js 调用 brain_*、pa_*、llm_*。|
|MCP / Agent|A/lib/agent-gateway/{pool,metered,rate-limit,invoke}.js。默认 REST RPC。可选 pg.Pool 只认 *.pooler.supabase.com:6543、pa_mcp.<ref>、PA_MCP_POOL_URL 和 PA_MCP_POOL_CA，故两项留空。五个直连入口为 resolve_api_token、has_feature、agent_gateway_private.pool_meter、agent_capture、agent_call_observe；agent_rate_take 仍走 REST。|
|Storage|W/scripts/sync-queue.mjs 的 processImages 上传公开桶 article-images 并写入 /storage/v1/object/public/article-images/…；旧链接检查只认 supabase.co/storage。W/components/knowledge/reader/ReaderDocument.jsx 显示原图。项目标识 pmdexudremfmsanuvnze 见 M/remote_baseline，旧对象域名为 pmdexudremfmsanuvnze.supabase.co。备份元数据在 storage，文件另迁。未发现其他桶、Realtime 订阅或 Edge Functions 调用。|
|PG 17、扩展|W/scripts/test-knowledge-source-budgets-db.mjs、M/grain_vector_search、M/knowledge_grain_jobs 依赖 public.vector，M/strategic_radar、M/account_deletion 用 pgcrypto，W/scripts/migrations/0022 用内置全文索引。scripts/verify-pa-encrypted-backup.py 还列 uuid-ossp。按实际归档保留扩展及所在 schema。|
|内部 schema|M/account_deletion 涉及 auth.users、sessions、refresh_tokens、account_erase_inner、account_erase_private 以及 authenticator 的 public.account_deletion_request_guard。保留 postgres、supabase_admin、supabase_auth_admin、supabase_storage_admin 等属主及 ACL。|
|其余私有 schema（均加 _private）|M/{agent_gateway,app_state_write_fence,article_personal_notes,brain_machine_analysis,brain_reading_loop,llm_config,life_horizon_feedback_v2,materializer_device_grants} 创建 agent_gateway、app_state_fence、article_personal、brain_machine、brain_reading、llm、pa_lh、pa_materializer。M/knowledge_{digest_artifacts,legacy_write_fence,goal_command,grain_jobs,translation_artifacts} 创建 knowledge_{digest,fence,goal,grain,translation}。|
|额外角色与直连|W/scripts/migrations/0010-powersync-role.sql 的 powersync_role 属旧逻辑复制，W/scripts/load/README.md 的 pa_mcp 为手配，W/scripts/revocation/candidate-{producer,reader}.sql 的 pa_revocation_candidate 和 pa_revocation_reader_owner 属候选方案。均不启用登录。运维 SQL、scripts/verify-pa-encrypted-backup.py、ops/knowledge-fence/*.sql 用 psql/pg_restore，限库内执行。|

## 外部服务

除自建基础设施外，以下均可不配，仍能登录和读写本地目标。花括号表示各选项分别展开。

|服务与主机|变量|缺失影响和调用点|
|---|---|---|
|OpenAI api.openai.com、Gemini generativelanguage.googleapis.com、百炼 dashscope{,-us,-intl}.aliyuncs.com|OPENAI_API_KEY、GEMINI_API_KEY、DASHSCOPE_API_KEY、DASHSCOPE_TEXT_API_KEY、DASHSCOPE_VL_API_KEY|文字、视觉、转写、向量或 grain 降级或失败。A/lib/{llm,stt,knowledge/embed}.js、A/knowledge-grain-worker|
|api.deepseek.com、api.moonshot.{cn,ai}、open.bigmodel.cn、ark.cn-beijing.volces.com、openrouter.ai|DEEPSEEK_API_KEY、MOONSHOT_{,INTL_}API_KEY、ZHIPU_API_KEY、ARK_API_KEY、OPENROUTER_API_KEY|相应模型不可用。还需任务价格和预算。packages/llm-registry/data/providers.json、A/lib/llm/{providers,spend-preconditions}.js|
|MiniMax api.minimaxi.com、api.minimax.io、api.minimax.chat|MINIMAX_API_KEY、MINIMAX_INTL_API_KEY，朗读另需 MINIMAX_GROUP_ID|相应模型和 TTS 不可用。上述注册表和 A/knowledge-tts|
|Notion|NOTION_TOKEN、NOTION_{GOALS,SCHEDULE}_DATABASE_ID|影响镜像、旧接口、顺延、通知及订阅等。A/lib/notion.js、A/notion-{goals,schedule}、A/{auto-shift,auto-gantt,notify,calendar.ics}|
|Redis、Upstash REST|REDIS_URL 或 KV_REST_API_{URL,TOKEN}，对话也认 UPSTASH_REDIS_REST_{URL,TOKEN}|缓存、短记忆降级，甘特去重只用直连，旧收件箱无后端时失败。A/lib/{memory,brain-today,services/inbox}.js、A/{knowledge-briefing,calendar.ics,auto-gantt}。无需 Vercel KV。|
|抓取原站、mp.weixin.qq.com、www.youtube.com、api.{fxtwitter,fixupx,vxtwitter}.com、r.jina.ai|JINA_API_KEY 可空，KNOWLEDGE_SOURCE_PROVIDERS 为供应商 ID|正文、字幕或嵌入降级。无密钥仍可能向第三方发送 URL。A/lib/knowledge/{extract,public-extractor,source-policy-rollout}.js、W/components/knowledge/ReadingPanel.jsx|
|独立删除账本|BRAIN_READING_ 和 LH_ 各接 LEDGER_{URL,TOKEN,INDEX_KEY,NAMESPACE,VERIFIED}、RUNTIME_GENERATION、BACKUP_WINDOW_DAYS。LH 另有 LH_V2_ENABLED、LH_HMAC_KEY、LH_HMAC_KEY_VERSION|必须可出站 HTTPS，分别使用原命名空间和索引密钥；缺失则阅读、删除证明或 LH v2 拒绝服务。ledger.osbornpa.com 是告警文字。A/lib/brain-reading/{ledger,daily-stall}.js、A/life-horizon/v2、W/scripts/account-erase.mjs|
|fonts.googleapis.com、api.fontshare.com、www.googleapis.com、osborn-money.vercel.app|浏览器直连，无服务端密钥|字体回退，Google 日历用浏览器 access token，快照缺 /api/gcal-refresh。Money 是独立外链，gilbertchen.com 仅 TODO。W/app/layout.js、W/components/{ScheduleView,OsbornMoneyEntry}.jsx|
|构建和发布|W/package.json、package-lock.json、.osstack/repo.yaml|npm 及本地缓存的 cdn.sheetjs.com 原包为构建所需。旧发布配置写有 humaner.me 和 osbornpa.com。A/notion-goals 的 @vercel/functions.waitUntil 只是包内的可选运行时钩子，长驻 Node 可执行镜像写入。|

## 地址与外部调用方

“可用”均要求调用设备入网且 ACL 放行。以下集成均可选。OWNER_USER_ID 取原 owner UUID，owner 代理用已登记的 OWNER_INTEGRATION_TOKEN 或旧 INTEGRATION_TOKEN，不与 INBOX_TOKEN、NEXT_PUBLIC_INBOX_TOKEN 共用（A/lib/auth/owner-integration.js）。

|来源、旧地址和代码|仅限 tailnet 后的处理|
|---|---|
|浏览器、PWA、回执 W/components/TideCalendar.jsx、A/lib/{settings/clipper-tokens,knowledge/save-receipt}.js|可用。APP_URL 从 osbornpa.com 改新站。旧域 IndexedDB、localStorage 和登录态不迁移；OAuth 要重登记浏览器回调，需供应商接受新域。|
|Chrome、Safari apps/clipper-*/…/popup.js、scripts/export-domain-artifacts.mjs 默认 osbornpa.com，W/public/clipper.js、W/app/clip/page.js 写死旧站|改插件 API URL，检查队列和个人凭据。重新安装指向新站的书签，脚本、readability 和 /api/knowledge-save 都要换。旧 Safari 外壳若拉 humaner.me/clipper-safari/manifest.json 需换壳。|
|Telegram A/webhook、A/lib/{telegram,channel-binding}.js，api.telegram.org|入站不通，出站可用。TELEGRAM_{BOT_TOKEN,WEBHOOK_SECRET,CHAT_ID,ALLOWED_CHAT_IDS} 和用户绑定。可取消 webhook，另用单实例 getUpdates 长轮询，将更新带 X-Telegram-Bot-Api-Secret-Token 转到私网路由。|
|apps/bot-telegram/main.py 也是 webhook，OSBORN_PA_URL/HUMANER_URL 默认 osbornpa.com|云函数不能直连，停用或迁到网内改轮询。另用 TELEGRAM_TOKEN、AUTHORIZED_CHAT_ID、OSBORN_PA_INTEGRATION_TOKEN（旧 HUMANER_{INTEGRATION_TOKEN,INBOX_TOKEN}）、OpenAI/Gemini。|
|飞书 A/feishu/webhook，open.feishu.cn；Discord A/discord/interactions，discord.com|公网回调不通，可另用飞书长连接、Discord Gateway 转内部 API。FEISHU_{APP_ID,APP_SECRET,VERIFICATION_TOKEN}（语音另用 OpenAI）、DISCORD_PUBLIC_KEY（W/scripts/discord-register-commands.mjs 另用 DISCORD_APP_ID、DISCORD_BOT_TOKEN）。两者及 Telegram 内部 fetch 原用 APP_URL，补丁改用 INTERNAL_APP_URL。|
|Messenger A/facebook/webhook，graph.facebook.com|公网回调不通，停用或另设外部验签队列、网内拉取。FB_{APP_SECRET,PAGE_TOKEN,VERIFY_TOKEN}、旧 INBOX_TOKEN。OSBORN_PA_URL → HUMANER_URL → NEXT_PUBLIC_BASE_URL → osbornpa.com。|
|A/{calendar-feed-urls,calendar.ics}|只用网内本机订阅新 APP_URL，配 CALENDAR_FEED_TOKEN；云端抓取不通。humaner.me 为事件 UID，保留。|
|A/{mcp,agent/v1/*}、A/lib/agent-gateway/transport.js、packages/mcp-stdio/src/{cli,forwarder}.js、ops/plugins/osborn-pa/.mcp.json|桌面和 CLI 可用，云端执行移入网内。PA_PUBLIC_ORIGINS 取代 osbornpa.com,www.osbornpa.com，插件 URL 和 PA_BASE_URL 改新站，配 PA_AGENT_TOKEN。旧 apps/knowledge-mcp/src/client.js 改 OSBORN_KNOWLEDGE_URL（默认 localhost:3000）、OSBORN_KNOWLEDGE_TOKEN。|
|OpenClaw A/inbox、A/voice-command，W/scripts/{strategic-radar-worker,strategic-radar-import-corpus,capture-delivery-cli}.mjs|可用。收件箱走 ownerAdmin，语音内部 VERCEL_URL 回退 localhost:3000。STRATEGIC_RADAR_PA_BASE_URL/PA_BASE_URL 从 localhost:3000 改新站，配 STRATEGIC_RADAR_TOKEN。投递改 KNOWLEDGE_DELIVERY_ENDPOINT、KNOWLEDGE_DELIVERY_PRINCIPAL 和 INTEGRATION_TOKEN。|
|知识机器 A/brain-machine-worker、A/lib/brain-cloud/{http,contract}.js、A/brain-policy-control|外部 Brain 主机须入网，改从新站拉任务、回传结果/反馈/擦除回执。BRAIN_MACHINE_ENABLED、NEXT_PUBLIC_BRAIN_MACHINE_ENABLED、已登记 brain_worker，未登记前兼容 BRAIN_MACHINE_WORKER_TOKEN。控制用 scheduler 主体。主机地址未写在快照中。|
|W/scripts/{bridge-cli,bridge/reader-cli}.mjs → A/{knowledge-bridge,knowledge-brain}|网内 PA_BRIDGE_URL（默认 127.0.0.1:3000）、PA_BRIDGE_TOKEN。核对 PA_BRIDGE_ENABLED、PA_BRIDGE_PRODUCER_COMMIT、PA_BRIDGE_BUILD_CLEAN、PA_READER_PUBLIC_ORIGIN。Reader 另要求 PA_READER_BRIDGE_ENABLED 和 PA_READER_BRIDGE_DEPLOYMENT=local_conformance。|

ops/launchd/com.osborn.* 为 Mac 任务，Compose 开关不管它们。

|任务和文件|切换|
|---|---|
|ops/bin/osborn-pa-materializer{,-enroll}.sh 每小时 :07，A/lib/knowledge/materialization-http.js|Mac 入网。注册 OSBORN_PA_ORIGIN 默认 www.osbornpa.com，实际 PA_MATERIALIZER_ORIGIN 改新站，持 PA_MATERIALIZER_TOKEN。核对数据库授权及 PA_MATERIALIZER_{ENABLED,DEVICE_ID,EPOCH,TOKEN_SHA256,NOT_BEFORE,EXPIRES_AT}。|
|ops/bin/osborn-ima-connector.sh 每小时、ops/cloud/install_ima_connector.py、W/scripts/ima-connector.mjs|各 profile 的 OSBORN_PA_URL 从 osbornpa.com 改新站，网内用 TOKEN_FILE 的个人 ima_connector，先 whoami 再 POST /api/knowledge-save。IMA_CONNECTOR_TOKEN 仅旧入口。|
|ops/bin/osborn-knowledge-vault-sync.sh 本地 02:00、W/scripts/knowledge-vault-backfill-http.mjs|网内 APP_URL 从 osbornpa.com 改新站，列表、正文用私有 INTEGRATION_TOKEN。|
|ops/bin/osborn-db-export.sh 本地 03:00、W/scripts/db-export.mjs|停用。直读 SUPABASE_URL/rest/v1 的 anon key 在 RLS 下可能导出空集，换库内完整加密备份。|
|W/scripts/{vault-watcher,sync-queue}.mjs、A/lib/knowledge/legacy-vault-client.js、A/obsidian-write/writer-config.js|HUMANER_API_URL 默认 humaner.me，另有 INBOX_TOKEN、FEATURE_PHASE_F_VAULT_REVERSE。OBSIDIAN_WRITE_URL 默认 localhost:3000，另需 OBSIDIAN_WRITER_HOST、OBSIDIAN_VAULT_PATH。旧反写停用，首选网内 materializer。旧图片同步另需新 SUPABASE_URL、服务密钥及 KNOWLEDGE_VAULT_PATH。|
|W/scripts/knowledge-{extract,score,coverage}-worker.mjs、W/scripts/powersync/print-onboarding.sh|独立 worker 在受信网内改 SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY；提取另需 KNOWLEDGE_EXTRACT_WORKER=public-web。旧 PowerSync Cloud 写死 db.pmdexudremfmsanuvnze.supabase.co:5432，停用。|

## 定时任务

W/vercel.json 共 39 条，[Vercel Cron](https://vercel.com/docs/cron-jobs) 使用 UTC，以下路径均带 /api/ 前缀，时刻为 UTC。新调度器用 Bearer CRON_SECRET。除 auto-shift 只实现 POST（原 GET 会 405），其余保持 GET，auto-gantt 仅预览，notify 仍需 NOTIFY_CRON_ENABLED=on。各接口业务开关和授权继续生效。

|周期|时间|路径|
|---|---|---|
|每日|16:00、23:00|auto-shift、auto-gantt|
|每日|00:00、13:00|notify?type=morning、notify?type=evening|
|周日|12:00|knowledge-digest|
|每日|04:15、04:30、00:10|life-horizon/retention、brain-policy-learning、brain-reading-daily|
|每日|01:20、07:20、13:20、19:20|brain-machine-health?slot=1、2、3、4，依次对应|
|每日|02:50、03:25、03:35|brain-spend-reconcile、llm-spend-reconcile、agent-gateway-prune|
|每小时|00:40 至 23:40|knowledge-grain-worker?slot=0 至 23，slot 为 UTC 小时|
