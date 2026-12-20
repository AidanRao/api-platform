# App 平台与通用能力

## 职责与依赖

Segment 在平台共享。公告、版本、灰度开关、广告位和投放按 App 隔离，广告活动和素材由平台共享。

| 层次 | 代码入口 | 责任 |
| --- | --- | --- |
| App 注册 | `src/apps/registry.ts` | 代码维护 `id`、`name` 和可选的版本补丁配置，校验唯一且合法的路径标识；仅后端维护，前端通过 API 获取 |
| 后端装配 | `src/apps/routes.ts` | 为每个 App 挂载全部通用能力，另外挂载应用专属扩展 |
| 通用业务 | `src/features/announcements/`、`src/features/ads/`、`src/features/versions/`、`src/features/feature-flags/`、`src/features/segments/` | 各自拥有 schema、存储和业务规则；App 资源接收平台传入的身份 |
| 共享媒体 | `src/features/media/`、`src/infrastructure/oss.ts` | 同源上传入口、图片校验和 OSS 存储，不引用公告业务 |
| 管理框架 | `web/src/App.tsx`、`web/src/platform/` | React Router 路由、App 上下文、TanStack Query、会话草稿和通用 API 客户端 |
| 应用扩展 | `src/domains/buaa-classhopper/` 与对应前端目录 | 只向 BUAA 提供 iClass 白名单和签到预约 |

基础设施和 HTTP 层不导入具体业务模块。App 注册表不导入公告／广告，版本补丁通过 `versions: { patches: true }` 按需启用，默认关闭。通用模块不包含 `buaa-classhopper` 的名称或请求地址。数据库、OSS 配置和管理 HTML 都归平台共享。

## 注册 App

只在 `src/apps/registry.ts` 的 `APPS` 中加入：

```ts
{ id: "another-app", name: "Another App" }
```

重新构建部署后，该 App 自动获得：

- `/admin/another-app/` 独立管理入口，使用同一 HTML 和管理组件，展示该 App 名称。
- `/api/another-app/announcement` 公告读取，以及 `/api/admin/another-app/announcement` 管理接口。
- `/admin/another-app/versions` 版本管理、`/api/admin/another-app/versions` 管理 API，以及 `/api/another-app/versions/latest` 适用版本查询；灰度引用平台共享 Segment，详见 [版本管理](./VERSIONS.md)。
- `/admin/another-app/feature-flags` 灰度开关管理，`/api/another-app/feature-flags` 查询可用功能，详见 [灰度开关](#灰度开关)。
- 自动出现在 `GET /api/admin/apps` 和管理端应用选择器中。

未知 App 的入口和接口返回 404。App ID 使用小写字母、数字，可用单个短横线或下划线分隔，例如 `another-app`、`another_app`；不允许重复和 `admin/assets/index/apps/media/token/ads/segments` 保留值。前端从 `/api/admin/apps` 获取目录，根据 URL 匹配应用并向业务组件提供 App 上下文；管理 API 的 App 由后端挂载路径绑定，不接受请求体更改。切换应用前检查未保存内容，确认放弃后清除当前应用草稿，不带入其他 App。

注册 App 不会自动创建 D1 表，也不提供新增、修改或删除 App 的管理 API；业务表通过迁移显式创建。`app_id` 由代码注册表管理并出现在通用业务表中。更改或删除已有 ID 不会自动迁移、删除数据库记录或 OSS 对象；已有应用应保留稳定 ID。

所有管理入口继续由同一个 Cloudflare Access 管理员策略保护，当前不区分每个管理员能够访问哪些 App。

BUAA 专属签到预约的 SSO、API Token 接口及 D1 表见 [预约文档](./RESERVATIONS.md)。API Token 在各应用的管理栏目中创建、查看元数据与撤销。

BUAA 发布流水线可使用 `versions:create` 权限调用 `POST /api/token/buaa-classhopper/versions` 创建灰度版本；不能提交发布类型，也不能更改最新版本。该路由复用平台版本 Service，按 App 绑定 Token 鉴权。请求与调用示例见 [版本管理文档](./VERSIONS.md#流水线创建接口)。

补丁由版本管理负责。启用后自动提供补丁页签、版本和补丁登记权限以及客户端查询接口。当前只有 BUAA ClassHopper 启用。详情见[版本补丁](./VERSIONS.md#版本补丁)。

## 平台管理接口与前端

平台人群入口为 `/admin/segments`，独立于 App。Segment 仅提供名称、三类名单、修订号和字段条目数，不提供说明字段、引用查询或消费者注册表。版本业务在 `app_versions.segment_ids` JSON 数组中保存人群 ID，由 Repository 条件写入及人群条件删除保护引用；iClass 白名单在 KV 中保存引用配置，通过 `SegmentReader.load()`、`mergeMembers`、`matchesMembers` 读取、合并与匹配。详见 [共享人群协议](./SEGMENTS.md)。

`GET /api/admin/apps` 需要 Cloudflare Access，返回 `Cache-Control: no-store`，顺序与代码注册表一致：

```json
{"code":1,"msg":"获取成功","data":{"items":[{"id":"buaa-classhopper","name":"BUAA ClassHopper","versions":{"patches":true}}]}}
```

前端只共享 `src/apps/schema.ts` 的类型与校验，不能导入 `APPS` 运行时目录。增加应用后目录接口和通用能力自动生效。

管理端采用 Vite + React + TypeScript，React Router Data Mode 处理深链接，TanStack Query 管理读缓存，React Hook Form + Zod 校验公告表单；UI 使用仓库内的 shadcn/ui 源码和 Tailwind CSS 4。组件配置在 `components.json`，业务组件位于各自 feature/domain 目录。

固定且数量较少的单选选项使用公共组件 `web/src/components/ui/segmented-choice.tsx`，通过 `@/components/ui/segmented-choice` 导入。它保留原生单选的键盘操作与表单行为，统一连续灰底、选中描边和短竖分隔线样式；活动、素材等动态记录仍使用列表选择器。

```tsx
import { SegmentedChoice } from "@/components/ui/segmented-choice";

<SegmentedChoice
  label="状态"
  value={status}
  options={[
    { value: "all", label: "全部" },
    { value: "enabled", label: "启用" },
    { value: "disabled", label: "停用" },
  ]}
  onChange={setStatus}
/>
```

`value` 与 `onChange` 由调用方控制，支持字符串联合类型；`disabled` 禁用整组，`options[].disabled` 禁用单项。`hideLabel` 只在视觉上隐藏标签，仍保留无障碍名称；`name` 可指定原生表单字段名，默认自动生成以隔离多组控件，`className` 用于调整外层布局。选项与组件属性类型分别导出为 `SegmentedChoiceOption` 和 `SegmentedChoiceProps`。

创建、编辑页的保存、发布、删除等主操作统一使用 `@/components/ui/editor-actions` 的 `EditorActions`。操作栏固定在内容区底部，带顶部分隔线，随侧边栏展开/收起适配宽度；管理框架会根据实际栏高为页面底部留出空间。表单操作栏应放在 `<form>` 内，保留提交按钮原有的校验与提交行为；局部添加、筛选和分页按钮仍放在对应内容处。

顶部导航由 `web/src/platform/AdminHeader.tsx` 统一展示应用、模块与当前创建/编辑层级，并提供返回对应列表的入口，页面正文不重复放置返回链接。多步骤页面可通过 `useAdminPageTitle` 更新当前层级名称，例如 Token 创建、预览和保存阶段。

| 路由 | 行为 |
| --- | --- |
| `/admin/` | 平台入口，提示从侧边栏选择应用，不自动选中 |
| `/admin/:appId/` | BUAA 跳转版本管理，其他应用跳转公告列表 |
| `/admin/:appId/announcements` | 公告列表，`page` 和 `status` 查询参数支持历史前进后退 |
| `/admin/:appId/announcements/new` | 新建草稿 |
| `/admin/:appId/announcements/:id` | 公告编辑 |
| `/admin/:appId/api-tokens` | 当前应用的 API Token 列表、轮换、撤销及撤销后删除 |
| `/admin/:appId/api-tokens/new` | 独立的 Token 创建与一次性明文展示页 |
| `/admin/buaa-classhopper/whitelist` | 旧入口，跳转版本管理；白名单在版本编辑页配置 |
| `/admin/buaa-classhopper/reservations` | 全部用户签到预约的分页列表 |

侧边栏切换应用时保留当前栏目类型，目标不支持该栏目时使用默认栏目；不会带上原公告 ID。Worker 只为已注册应用的合法页面返回统一 HTML，未知页面、应用或静态资源仍返回 404。

草稿按平台或 App、资源和 ID 保存在内存中，同范围导航保留草稿；跨范围离开时提示，关闭或刷新标签页使用浏览器原生提醒。草稿不写 localStorage。缓存 key 区分平台与 App；后台刷新不会覆盖编辑表单，写请求不自动重试。冲突时保留编辑内容或所选 Segment，管理员核对并明确采用最新修订号后再保存。

生产 CSP 保持 `script-src 'self'`，不允许内联脚本。shadcn/Radix 的定位、侧边栏尺寸和弹层滚动锁需要内联样式，因此 `style-src` 允许 `'unsafe-inline'`；图片域名仍仅按 OSS Bucket 域名放行。开发环境另允许 HMR WebSocket。

## 广告能力

广告已实现平台共享 Campaign、Creative，以及按 App 隔离的 AdSlot、Placement；素材草稿与不可变发布版本分开管理。点击行为统一为投放上的 `targetUrl`，由客户端处理 HTTP(S) 与 App 深链接，不接入埋点。

平台入口 `/admin/ads/campaigns`、`/admin/ads/creatives` 不要求选择 App。在 App 的「广告投放」列表中，「新建投放」左侧的「广告位管理」进入现有广告位列表。表单草稿、缓存显式区分平台与 App 作用域，跨作用域导航提示未保存内容。

共享 API 挂载于 `/api/admin/ads`；App 管理 API 挂载于 `/api/admin/:appId/ads`；公开读取为 `/api/:appId/ads/slots/:slotKey`。详见 [广告协议与接入](./ADS.md)。

## 灰度开关

选择 App 后，打开「管理功能」下的「灰度开关」新建、编辑或删除功能。功能 key 在同一 App 唯一并在创建后固定，允许 1–64 个字符，使用小写英文字母、数字及作为分隔符的单个短横线或下划线。`gray` 关联 1–100 个平台共享人群，重复 ID 会合并。`full` 使用空 `segmentIds`，切换为全量会解除已有的人群关联。

`GET /api/:appId/feature-flags` 支持匿名访问。匿名请求获得当前 App 的全量功能。携带该 App 的有效 SSO Bearer Token 时，还会返回 JWT `sub` 在任一所选人群的 `sso_id` 名单中命中的灰度功能。无效凭证返回 `401`，灰度名单读取失败时返回可重试的 `503`。接口拒绝查询参数，使用 `Cache-Control: no-store`。成功时 `data` 为按 key 升序排列的字符串数组，没有适用的功能时返回空数组 `[]`。

```json
{"code":1,"msg":"获取成功","data":["settings_developers_logs"]}
```

管理 API 使用 Cloudflare Access，路径以 `/api/admin/:appId/feature-flags` 开头。全部响应沿用 `code/msg/data` 信封和 `Cache-Control: no-store`。单条记录包含 `{key,mode,segmentIds,revision}`。

| 方法与子路径 | 请求和结果 |
| --- | --- |
| `GET /` | `page=1&pageSize=20`，每页最多 100 条。返回 `{items,page,pageSize,total}` |
| `POST /` | `{key,mode,segmentIds}`，成功返回 201 和记录 |
| `GET /:key` | 返回记录 |
| `PUT /:key` | `{mode,segmentIds,revision}`，返回保存后的记录 |
| `DELETE /:key` | `{revision}`，成功返回 `data:null` |

`revision` 为不透明字符串。key 重复、更新或删除使用过期修订、选择已删除人群均返回 `409`。D1 表 `app_feature_flags` 的 `segment_ids` 列存储人群 ID 的 JSON 数组，保存时校验引用并原子替换配置。仍被开关引用的人群无法删除。发布 Worker 及后台前先应用 `0011_feature_flags.sql`。

## 公共数据库

D1 绑定为 `API_PLATFORM_DB`，建议数据库名为 `api-platform`。公告使用迁移 `0001`–`0003`，签到预约与 API Token 使用 `0004`，广告使用 `0005`–`0006` 及 `0009`–`0010`，平台 Segment 和应用版本使用 `0007`–`0008`，灰度开关使用 `0011`。个人名单由平台 Segment 存在 KV 中。

本地：

```sh
npm run db:migrate:local
npm run dev
```

首次生产接入：

```sh
npx wrangler d1 create api-platform-production
```

将返回的真实 ID 写到 `wrangler.jsonc` 的 `env.production.d1_databases[0].database_id`，再执行：

```sh
npm run types
npm run db:migrate:production
npm run deploy:production:dry
npm run deploy:production
```

当前仓库已在 `wrangler.jsonc` 中填写生产 D1 ID。新账号接入时需换成该账号的真实数据库 ID，并按顺序迁移和发布。若本地旧绑定中有需保留的数据，请先导出再导入新绑定；本地迁移命令不会自动搬运旧库。

## 平台图片上传与 OSS

```http
POST /api/admin/media/images
Content-Type: image/png

<图片原始二进制，不是 multipart>
```

成功 HTTP 201：

```json
{"code":1,"msg":"上传成功","data":{"url":"https://examplebucket.oss-cn-hangzhou.aliyuncs.com/api-platform/images/uuid.png"}}
```

- 对象 key 为 `<OSS_PREFIX>/images/<uuid>.<ext>`。上传不接收 App ID，图片是平台共享资源。旧的应用级上传路径已移除，没有兼容别名；已有 OSS 对象与正文 URL 不改写。
- 允许 JPEG、PNG、WebP、GIF，校验声明类型和文件头，按实际读取字节数限制单张 5 MiB。不包含完整图片解码器，不接受 SVG。
- Worker 使用 [OSS V4 签名](https://www.alibabacloud.com/help/en/oss/developer-reference/recommend-to-use-signature-version-4)执行 [PutObject](https://www.alibabacloud.com/help/en/oss/developer-reference/putobject)，超时 30 秒，不跟随重定向，不覆盖已存在对象。
- 浏览器只请求同源 Worker，无需 OSS 浏览器直传 CORS。返回稳定匿名可读 URL，不把临时下载签名写入公告或素材。
- 未配置返回 503，非法图片 400，文件过大 413，上游失败 502；均沿用平台响应信封。删除业务记录不自动删除共享图片，首版无图片清理。

在各环境 `vars` 中配置以下非敏感参数：

| 参数 | 示例 / 约束 |
| --- | --- |
| `OSS_BUCKET` | `examplebucket` |
| `OSS_REGION` | `cn-hangzhou` |
| `OSS_PREFIX` | 默认 `api-platform`；允许字母、数字、短横线、下划线和分层斜杠 |

图片访问 URL 直接使用 `https://<OSS_BUCKET>.oss-<OSS_REGION>.aliyuncs.com/<objectKey>`，上传地址由 Bucket 和 Region 自动生成，与图片访问使用同一个 Bucket 域名，无需单独配置 Endpoint 或公共访问域名。管理页 CSP 自动放行该 Bucket 域名；Bucket 需允许图片长期匿名读取，上传不会更改 ACL。

凭据由管理员在自己的终端配置，不提交源码、不传给前端：

```sh
npx wrangler secret put OSS_ACCESS_KEY_ID --env production
npx wrangler secret put OSS_ACCESS_KEY_SECRET --env production
```

本地使用被 Git 忽略的 `.dev.vars` 配置同名凭据，推荐独立测试 Bucket。RAM 身份只需目标图片前缀 `oss:PutObject` 权限；当前不包含 STS 自动刷新。

## 验收

```sh
npm run types:check
npm run typecheck
npm test
npm run build
npm run deploy:production:dry
```

测试用第二个 App 验证自动挂载、数据与管理页隔离、未知应用拒绝和 BUAA 专属扩展边界。通用媒体的签名和失败场景用 mock 验证。配置 OSS 后再执行真实图片上传、匿名 URL 读取；生产数据库迁移发布后再验证完整发布／下架链路。具体公告协议见 [公告文档](./ANNOUNCEMENTS.md)。

### 本次重构验证边界

自动化覆盖 App 目录鉴权、平台图片入口、旧入口 404、深链接回退、应用隔离、URL 分页历史、内存草稿、离开确认和刷新保护、后台刷新保留编辑、公告与白名单冲突处理。真实浏览器视觉验收需要可用的浏览器连接与解锁的桌面；自动化组件测试不替代该验收。OSS 参数和生产 D1 ID 尚未配置，真实上传、匿名读取和生产发布链路需在配置完成后验证。

### 上传 502 排查

Worker 日志中的 `oss_upload_failed` 区分 `phase: request`（网络或运行时异常，记录 `errorType`）和 `phase: response`（记录 OSS HTTP 状态、错误 `code` 和 `requestId`）。日志不包含凭据、签名、图片正文或 OSS 完整响应。客户端仍返回统一的上传失败提示。

上传使用 `redirect: manual` 并拒绝非成功响应，包括 3xx，不向重定向目标发送签名头。项目当前 workerd 运行时不接受 `redirect: error`，会在构造请求时立即抛出 TypeError；回归测试使用实际运行时的 Request 构造器验证此行为边界。

## iClass 签到服务请求签名

App 完成授权时，`PUT /api/buaa-classhopper/v1/iclass/authorization` 接收 `{ loginName }`。Worker 使用签名后的 `POST /internal/iclass/identity` 向 Go 服务查询北航身份，成功后将凭据、授权时间和身份写入同一条 KV 记录。授权成功与 `GET /api/buaa-classhopper/v1/iclass/authorization` 均返回 `authorized`、`authorizedAt` 和 `identity`。已授权时，`identity` 包含 `studentName`、`studentId` 和 `academyName`，上游未提供学院时该字段为 `null`。未授权时，`authorizedAt` 和 `identity` 均为 `null`。凭据仅保存在服务端。先更新生产 VPC 节点上的 Go 服务，再发布 Worker 和 Web。

课表、直接签到和预约执行通过统一的 `iclass/node-pool.ts` 选择本地直连或生产 VPC 节点；预约模块的 `checkin-client.ts` 将账号作为选点依据，`checkin-service.ts` 负责请求签名和响应解析，通用 HMAC 签名位于 `src/infrastructure/hmac.ts`。`iclass-checkin` Workflow 到点后以 `{reservationId,attemptId}` 调用 Go 服务的 `POST /internal/checkin-executions`；Go 服务使用只读 API Token 查询预约详情，并在同一 HTTP 响应中返回结果。具体契约见 `docs/RESERVATIONS.md`。

本地开发时，`wrangler.jsonc` 顶层 `vars.ICLASS_SERVICE_BASE_URL` 指向本机 Go 服务（当前 `http://127.0.0.1:8020`）。复制示例文件并将密钥改为与 Go 服务 `ICLASS_SERVICE_SECRET` 相同的值：

```sh
cp .dev.vars.example .dev.vars
npm run dev
```

启动 Go 服务时也需让其实际监听 `:8020`（例如将 `LISTEN_ADDR=:8020` 导入进程环境）；若监听其他端口，同步修改顶层 `vars.ICLASS_SERVICE_BASE_URL`。

`.dev.vars` 已被 Git 忽略；本地密钥不会自动同步到生产。生产请求使用 `env.production.vars.ICLASS_SERVICE_BINDINGS` 指定的 VPC 节点，绑定声明在 `env.production.vpc_services` 中；当前配置 `ICLASS_PRIVATE_API_ALIYUN` 和 `ICLASS_PRIVATE_API_LAB` 两个节点。节点采用账号亲和与就绪检查，预约签到还检查剩余容量。新增和移除节点见 [多节点 VPC 配置](./RESERVATIONS.md#多节点-vpc-配置)。先确认 Go 服务器上的 Cloudflare Tunnel 正常运行、VPC Service 指向服务器本机 `127.0.0.1:8020`，再构建和部署生产 Worker。生产 `ICLASS_SERVICE_BASE_URL=http://localhost` 只提供 HTTP Host 和请求路径，实际连接目标由 VPC Service 决定；不需要公开的 iClass 域名。本地开发仍使用顶层配置中的普通 `fetch()`。详见 [Workers VPC Service 文档](https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/)。生产密钥单独存为 Worker secret：

```sh
npx wrangler secret put ICLASS_SERVICE_SECRET --env production
```

Go 签到服务配置相同的 `ICLASS_SERVICE_SECRET`。两边时钟需保持在三分钟内；Workflow 负责持久化执行结果和重试，Go 服务在重复执行前先查询课表签到状态。
