# System One 决策工具（DSH 插件）

> 仓库：https://github.com/TwotwoPiggy/dsh-tool-systemone

给 DeepSeek Harness（DSH）加一个 `systemone_judge` 工具：把一段证据和若干**带类型的判断问题**
发给 TypeSafe System One 协议的决策模型，拿回**每题一个概率**，而不是一段生成的文本。

```
systemone_judge(state="客户说被重复扣款两次，要求退回多扣的钱。", questions={...})
  → is_urgent         : P(yes) = 0.91
  → category          : "billing"（confidence 0.84）
  → severity          : 2.4 / 4（level 概率分布）
```

它解决的是「生成模型不适合当裁判」的问题：分类、路由、放行门禁、质量打标，需要的是一个
**可解释的标量**，而不是另一段可以被说服的文字。

---

## 1. 为什么是工具，而不是一个模型提供商

DSH 的 LLM 接缝只暴露生成类协议（`openai-completions`、`openai-responses`、
`anthropic-messages`、`google-generative-ai`），System One 不在其中：

- 请求体没有 `stream` 字段，没有最大输出长度的概念；
- 返回的是每题的答案分布，不是 message；
- 因此它**无法被选为一个聊天模型**。

所以本插件走的是工具注册表（`ctx.tools.register()`），每次判定是一次工具调用。这样不需要
改 DSH 的已安装源码，升级也不会被覆盖。

| | pi-ai 的 LLM provider 路由 | 本工具插件 |
|---|---|---|
| 扩展点 | `ctx.llm.stream()` | `ctx.tools.register()` |
| 谁发请求 | pi-ai SDK | 插件自己的 `fetch` |
| 依赖 pi-ai | 是 | **否** |
| 可被选为聊天模型 | 是 | 否 |
| 能在 DSH 里用 | 否（该协议未接线到接缝） | 是 |

> 插件只有两个运行时导入：Node 内置的 `node:fs`、`node:path`，以及用于配置声明的
> `@deepseek-ai/schemastery`。请求、`bool → noul` 的翻译、答案归一化全部在本仓库实现，
> **不依赖 pi-ai 或任何第三方 SDK**。

---

## 2. 安装

插件以 DSH 的 profile 依赖形式安装。任选一种：

### 方式 A：从 npm 安装（推荐）

```powershell
dsh plugin --profile web add dsh-tool-systemone
```

升级：

```powershell
dsh plugin --profile web remove dsh-tool-systemone
dsh plugin --profile web add dsh-tool-systemone@latest
```

装完重启 `dsh web` 生效。

### 方式 B：本地路径 link（开发调试推荐）

```powershell
# 1) 在 profile 的 package.json 里加一条 link 依赖
#    "dsh-tool-systemone": "link:<本仓库绝对路径>"
# 2) 并在 dsh.profile.bundles 里追加 "dsh-tool-systemone"
# 3) 让 pnpm 建立链接
pnpm install
```

如果 profile 目录里 `pnpm install` 因为没有 TTY 而中止（`ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`），
可以直接补一个符号链接，效果等价：

```powershell
$link = "$env:USERPROFILE\.dsh\profiles\<profile>\node_modules\dsh-tool-systemone"
Remove-Item $link -Force -ErrorAction SilentlyContinue
New-Item -ItemType SymbolicLink -Path $link -Target '<本仓库绝对路径>'
```

### 方式 C：通过插件管理器安装

在 DSH Web 界面的「设置 → 插件」里添加 `github:` 源或本地路径，由插件管理器写入 profile：

```
github:TwotwoPiggy/dsh-tool-systemone
```

注意：`github:` 源同样不包含 `node_modules/`，装完仍需在安装目录跑一次 `npm install`。

### 安装后验证

```powershell
cd "$env:USERPROFILE\.dsh\profiles\<profile>"
node --input-type=module -e "const p = await import('dsh-tool-systemone'); console.log(p.name, Object.keys(p.PRESETS))"
```

应输出 `tool-systemone [ 'intern-tokenplan', 'system-one-dev', 'local-lmdeploy' ]`。
之后重启 DSH，工具列表里会出现 `systemone_judge`。

### 依赖安装

从 npm 安装（方式 A）时依赖由包管理器自动装好，**无需**手动 `npm install`。
只有本地 link（方式 B）和 `github:` 源（方式 C）才需要，因为二者都不提交也不带 `node_modules/`：

```powershell
cd <本仓库绝对路径>
npm install          # 或 pnpm install，会生成并遵守 lockfile
```

这会生成 `package-lock.json`（**纳入版本管理**）和本地 `node_modules/`（**不纳入**）。

> 为什么必须在插件目录装而不是只靠 profile：`plugin_manager` 对本地路径是**链接**而非安装，
> 链接的包不会自动装它自己的依赖。npm 的 `node_modules` 解析会向上查找，插件目录里的
> `node_modules/` 正好满足这一点，所以装一次就够，profile 那边无需关心。
> 若漏装，激活时会报 `ERR_MODULE_NOT_FOUND`。

---

## 3. 配置

配置在 profile 的 `cordis.patch.yml` 里，通过导出的 `Config` schema 校验，字段名写错会在激活
阶段直接报错而不是被静默忽略。所有字段都是可选的，空配置就是一条可用的 Intern TokenPlan 路由。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `preset` | `intern-tokenplan` | 具名网关，用来补齐未显式设置的字段 |
| `baseURL` | 取自 preset | 端点基址，插件自动追加 `/systemone` |
| `model` | 取自 preset | 决策模型 id，必须在该网关上支持 System One |
| `apiKeyEnv` | 取自 preset | 凭据名：先查环境变量，再查 DSH 凭据库 |
| `timeoutMs` | `60000` | 单次请求超时（毫秒） |

显式设置的字段永远覆盖 preset，所以可以拿 preset 当基线、只改其中一项。

内置预设：

| Preset | 端点 | 模型 |
|---|---|---|
| `intern-tokenplan` | `https://discovery-api.intern-ai.org.cn/v1` | `intern-decision-4b` |
| `system-one-dev` | `https://system-one.dev/v1` | `jev` |
| `local-lmdeploy` | `http://127.0.0.1:23333/v1` | `intern-decision-4b` |

切换网关只需改 `preset`：

```yaml
- id: tool-systemone
  name: 'dsh-tool-systemone'
  config:
    preset: system-one-dev
    apiKeyEnv: SYSTEMONE_API_KEY
```

---

## 4. 凭据

插件**从不写入、复制或缓存密钥**，每次工具调用都重新解析。取值链只有两级
（`index.js` 的 `resolveApiKey()`）：

```
① 环境变量 process.env[apiKeyEnv]          ← 优先
② ~/.dsh/.credentials.yaml 的 refs: 段     ← 回退
③ 都没有 → 调用时抛错，不会静默降级
```

`apiKeyEnv` 缺省时取 preset 的默认值：

| preset | 默认 `apiKeyEnv` |
|---|---|
| `intern-tokenplan` | `DISCOVERY_API_KEY` |
| `system-one-dev` | `SYSTEMONE_API_KEY` |
| `local-lmdeploy` | `LOCAL_DECISION_API_KEY` |

### `refs:` 与 `records:` 的区别（重要）

凭据库是 DSH 自己的文件，但插件**只读顶层 `refs:` 块**：

```yaml
version: 1
refs:                       # ← 插件只认这里，逐行的 KEY: value
  DEEPSEEK_API_KEY: sk-...
  DISCOVERY_API_KEY: sk-...
records:                    # ← 加密记录，插件完全不读
  - kind: ...
    payload:
      secret: ...
```

`records:` 里那些 `kind` / `payload` / `secret` / `id` / `token` 条目是 DSH 的加密存储，
`readCredentialStore()` 明确跳过。**如果某个 key 只存在于 `records:` 里，插件会认为「没有 key」并
报 `no API key found`** —— 这时必须往 `refs:` 里补一条同名引用。

解析是逐行正则而非 YAML 解析器（只认 `KEY: value` 形式、靠缩进判断块结束），所以：

- `refs:` 里不要用 YAML 的列表式 `- KEY: value` 写法，插件读不到；
- 值两端的引号会被剥掉，裸值也可以；
- 文件不存在或不可读时按「没有」处理，不抛异常。

### 三种配置方式

```powershell
# 方式一：环境变量（仅当前进程，适合一次性验证）
$env:DISCOVERY_API_KEY = 'sk-...'   # 仅示例，不要把真实值写进仓库
```

```yaml
# 方式二：写进凭据库 refs:（推荐，不落进程环境）
refs:
  SYSTEMONE_API_KEY: sk-你的真实key
```

```yaml
# 方式三：切网关但复用凭据库里已有的 key —— 显式覆盖 apiKeyEnv
- id: tool-systemone
  name: dsh-tool-systemone
  config:
    baseURL: https://your-gateway/v1
    model: intern-decision-4b
    apiKeyEnv: DISCOVERY_API_KEY
```

因为密钥是运行时解析的，改了**凭据库**后下一次调用立刻生效，无需重启 `dsh web`；
而**环境变量**属于 DSH 进程本身，改动后必须重启进程才能被读到。

自查当前解析到哪一级（不打印值）：

```powershell
$n       = 'DISCOVERY_API_KEY'
$hitEnv  = [bool][Environment]::GetEnvironmentVariable($n)
$hitRefs = [bool](Select-String -Path "$env:USERPROFILE\.dsh\.credentials.yaml" -Pattern "^\s+$n\s*:" -Quiet)
"env={0} refs={1} => {2}" -f $hitEnv, $hitRefs, $(if ($hitEnv) {'环境变量'} elseif ($hitRefs) {'凭据库 refs:'} else {'都没有，调用会报 no API key found'})
```

---

## 5. 怎么提问

`state` 是全部问题共用的证据；`questions` 以 id 为键，每题必须声明 `type` 和 `instructions`。
`criteria` 对三种题型**都是必填**，形状不符会被端点拒绝，不会被自动纠正：

| 题型 | `criteria` 形状 | 返回值 |
|---|---|---|
| `bool` | 恰好含 `true` / `false` 两个键的对象 | `probability` + `decision`（阈值为 0.5） |
| `choice` | 有序对象：选项名 → 描述 | `choice` + 全部选项概率 + `confidence` |
| `score` | 有序数组：各等级描述（取值 0,1,2…） | `score`（概率加权）+ 各级概率 + `confidence` + `legend` |

线上协议里 `bool` 写作 `noul`，插件负责双向翻译，调用侧只用 `bool`。

示例：

```json
{
  "state": "客户说被重复扣款两次，要求退回多扣的钱，附了两张账单截图。",
  "questions": {
    "is_urgent": {
      "type": "bool",
      "instructions": "这条工单是否需要在 4 小时内响应？",
      "criteria": { "true": "涉及资金且客户已明确要求退款", "false": "可排入常规队列" }
    },
    "category": {
      "type": "choice",
      "instructions": "这张工单属于哪个团队？",
      "criteria": {
        "billing": "账单、扣款、退款相关",
        "technical": "产品功能异常",
        "other": "无法判断，转人工分诊"
      }
    }
  }
}
```

一次请求可带 1–16 个问题。对同一段 `state` 一次问多题比反复调用更省，因为计费只统计输入 token。

---

## 6. 已知限制

- **答案是概率，不是结论。** 判断贴近 0.5 时要先看 `confidence` 再决定是否采纳。
- `bool` 的答案**不返回 `confidence`**，端点只给概率，阈值需要调用方自己定。
- 端点拒绝 `stream`；计费只算输入 token，输出不计。
- 模型 id 写错时，插件会去查该网关的 `/v1/models` 并把实际可用的决策模型列出来；
  这一步是尽力而为，列表读不到就原样抛出原错误。
- 「能聊天」不等于「能决策」。在 Intern TokenPlan 上要 `jev`、`clef-flash`、`decider` 等名字会失败；
  要 `Sage-S2.1-Flash` 这类聊天模型会报 `does not support systemone protocol`。
  `intern-decision-4b` 的定位是 **Jev/TypeSafe 兼容**——它遵循同一套协议，但不是那个商用模型本体。

---

## 7. 脱敏说明

本仓库可公开分享，已做如下处理：

| 项目 | 处理方式 |
|---|---|
| API Key / Bearer Token | 仓库内**不存在任何真实密钥**；示例一律用 `sk-...`、`YOUR_API_KEY` 占位 |
| 账号 / 组织 / 租户标识 | 无 |
| 本机绝对路径 | 一律改为 `<本仓库绝对路径>`、`$env:USERPROFILE\.dsh\profiles\<profile>` 等占位符 |
| 会话 id / 跟踪 id | 无 |
| 内网地址 / 私有域名 | 无（`127.0.0.1:23333` 只是 LMDeploy 的默认本地端口） |
| 凭证库内容 | 只说明「从这个文件读取」，不包含任何条目值 |

`index.js` 内的 `DEFAULT_BASE_URL` 与 preset 中的端点均为**公开文档地址**，可保留。
若你的部署使用私有网关，请改 `config.baseURL`，不要改代码里的常量。

新增配置或示例时请遵守同一规则：**只写占位符，不写真实凭据**。

---

## 8. 目录结构

| 路径 | 说明 |
|---|---|
| `index.js` | 插件实现：工具注册、问题校验与翻译、请求、答案归一化、凭据解析 |
| `package.json` | 包元数据；`dsh.bundle.patch` 指向 patch 文件，`files` 决定发布内容 |
| `cordis.patch.yml` | bundle 默认 patch：插入 `tool-systemone` 行并给出 preset |
| `docs/DETAIL.md` | 设计取舍与协议细节（英文），插件详情页直接引用 |
| `locale/zh.json`、`locale/en.json` | 插件列表里的标题与描述 |
| `icon.svg` | 插件图标 |
| `scripts/smoke.mjs` | 冒烟测试：加载插件、检查工具定义与配置 schema，不需要联网 |
| `scripts/check-version.mjs` | 发布前校验：tag 名必须与 `package.json` 的 version 一致 |
| `.github/workflows/publish.yml` | 打 tag 自动发布到 npm（OIDC Trusted Publishing） |
| `package-lock.json` | 依赖锁文件，纳入版本管理 |
| `node_modules/` | 本地安装产物，**不纳入版本管理**，由 `npm install` 重建 |

冒烟测试：

```powershell
npm test
# 或 npm run smoke / node scripts/smoke.mjs
# registered tool: systemone_judge
# params required: [ 'state', 'questions' ]
# presets: [ 'intern-tokenplan', 'system-one-dev', 'local-lmdeploy' ]
# config schema keys: [ 'preset', 'apiKeyEnv', 'baseURL', 'model', 'timeoutMs' ]
```

---

## 9. 发布到 npm（打 tag 自动发）

`.github/workflows/publish.yml` 在推送 `v*` 或 `1.2.3` 形式的 tag 时自动执行：
**校验 tag 与版本号一致 → `npm ci` → 冒烟测试 → `npm pack --dry-run` → 认证自查 → `npm publish --provenance`**。

认证支持两条路径，**工作流代码不用改**，按是否配置了 secret 自动选择：

| 路径 | 触发条件 | 能否首发新包 |
|---|---|---|
| **NPM_TOKEN**（granular access token） | 仓库 Secret `NPM_TOKEN` 存在 | ✅ **能** |
| **OIDC 信任发布** | 无 `NPM_TOKEN`，且该包已配 trusted publisher | ❌ 不能，包必须已存在 |

`Diagnose auth path` 步骤会在 job summary 里写明本次实际走了哪条路径。

> **本仓库当前实际走的是 OIDC。** 仓库 Secrets 数量为 0，`NPM_TOKEN` 从未配置。
> 证据：registry 上 `1.0.1` 的 `_npmUser.name` 是 `GitHub Actions` 且带
> `trustedPublisher` 记录；而 `1.0.0`（首发，当时包还不存在）的发布者是 `twotwopiggy`。

---

## 9A. 用 NPM_TOKEN 发布（备用路径，当前未启用）

> 当前**没有配置** `NPM_TOKEN`，发布走的是 9B 的 OIDC。这一节保留为备选方案，
> 适用于需要绕开分阶段发布审批、或在 trusted publisher 失效时应急的场景。

选 token 的核心理由：**OIDC 无法首发一个不存在的包**（npm 没有 PyPI 那样的 pending
publisher，配置页挂在包自己的 Settings 下），而 token 不受此限制，CI 能一次完成首次发布。

### 9A.1 创建 token

`https://www.npmjs.com/settings/twotwopiggy/tokens` → **Generate New Token → Granular Access Token**：

| 选项 | 建议值 | 说明 |
|---|---|---|
| Token name | `dsh-tool-systemone-ci` | 便于日后识别与吊销 |
| Expiration | 90 天或更短 | 到期需轮换 |
| **Bypass two-factor authentication** | **勾选** | 不勾会在 CI 发布时要求 2FA，报 `EOTP` |
| Packages and scopes | **Read and write**，仅限 `dsh-tool-systemone` | 不要给全账号写权限 |

> ⚠️ **这是个会过期的方案。** npm 正在收紧「bypass 2FA」token 的发布权限，
> 目标时间 2027-01（[官方说明](https://gh.io/npm-gat-bypass2fa-deprecation)）。
> 届时需要迁移到 OIDC。好在两条路径可以在本工作流里并存，迁移成本只是删掉一个 secret。

### 9A.2 存进仓库 Secret

```powershell
# 需要 gh CLI；未安装则到 GitHub 仓库 Settings → Secrets → Actions 手动添加
# Name 必须是 NPM_TOKEN
gh secret set NPM_TOKEN --repo TwotwoPiggy/dsh-tool-systemone
# 粘贴 token，回车
```

确认：

```powershell
gh secret list --repo TwotwoPiggy/dsh-tool-systemone
```

### 9A.3 发布

```powershell
npm version patch        # 或 minor / major
git push --follow-tags
```

tag 触发工作流后即完成发布。首次发布（`v1.0.0`）同样适用，无需手动 `npm publish`。

### 9A.4 ⚠️ 分阶段发布：CI 发完仍需人工 2FA 审批

**这是最容易踩的坑：`npm publish` 在 CI 里返回成功，包却没过审、没生效。**

npm 的[分阶段发布](https://docs.npmjs.org/staged-publishing)（staged publishing）会把
自动化流程提交的版本放进审核队列。表现分两种情况：

**情况 1：包首次创建** —— registry 上会出现一个占位版本：

```
0.0.0-stage   ← description: "Temporary package placeholder for staged publishing"
                stub: true, 只有 2 个文件、300 多字节
```

**情况 2：已有包发新版** —— **不产生占位版**，`dist-tags.latest` 就停在**旧版本**上，
新版本在 `versions` 里根本不存在。这种情况更隐蔽，容易误以为版本号写错了。

两种情况下 **`npm publish` 的退出码都是 0**，单看日志会以为发布成功。

> token 的 **Bypass 2FA 不适用于审批环节**。审批必须由维护者本人带 2FA 完成，
> 这是该机制的立意所在（proof-of-presence）。

审批方式（任选其一，都需要你的 2FA）：

```powershell
npm login
npm stage list dsh-tool-systemone      # 拿到 stageId
npm stage approve <stageId>
```

或网页：`https://www.npmjs.com/package/dsh-tool-systemone` → **Staged publishes** → Approve。

批准后 `latest` 才会变成新版本，此时才算真正可安装。

> **批准后不要重跑工作流。** 版本已在 registry 中，重跑只会得到 `EPUBLISHCONFLICT`。
> 工作流的 `Publish to npm` 步骤已加了「版本已存在则跳过」的判断来避免这种假红。

工作流的 `Verify the published version actually landed` 步骤专门抓这种假成功：
它查新版本**是否出现在 registry 的 `versions` 列表里**（而不是只比对 `latest`，
因为情况 2 下 `latest` 只是停在旧版本上），并重试约 60 秒容忍传播延迟。
判定为未生效时**报错退出 1**，同时在 job summary 里给出审批命令。

所以**工作流变红不一定是发布失败**，要看它是哪一步红的：

| 红的步骤 | 含义 |
|---|---|
| `Publish to npm` | 真的没发出去：认证、权限或冲突 |
| `Verify the published version actually landed` | 发出去了但卡在审核队列，**等审批** |
| 两者都绿 | 完全发布成功 |

#### 占位版 `0.0.0-stage` 只能在本地标记

包首次发布后会在 `versions` 里永久留下 `0.0.0-stage`。它不影响安装
（`latest` 指向正式版本），但列在版本页里容易让人误选。

想给它打 `deprecated` 标记，**只能在本地用你的账号做**：

```powershell
npm login
npm logout   # 若已有失效凭据，先清掉再登录
npm login
npm deprecate dsh-tool-systemone@0.0.0-stage "占位版本，由 npm 分阶段发布自动生成，无任何代码。请安装正式版本。"
```

**不要试图在 CI 里做。** 实测两种方式都失败：

| 方式 | 报错 | 原因 |
|---|---|---|
| 用 `secrets.NPM_TOKEN` | `E404 not in this registry` | 该 secret 从未配置，`NODE_AUTH_TOKEN` 为空 |
| 走 OIDC | `E404 ... you do not have permission to access it` | OIDC 身份对该版本无写权限；`0.0.0-stage` 的 `_npmUser` 是 `twotwopiggy`，不是 `GitHub Actions` |
这也顺带说明：**trusted publisher 的授权范围只覆盖它自己发布的那些版本**，
不能用来改动别人（哪怕是你本人）用账号发布的版本。

### 9A.5 token 失效的典型报错

| 报错 | 原因 |
|---|---|
| `EOTP` / `one-time password` | token 没勾 **Bypass two-factor authentication** |
| `E401 Unauthorized` | token 已过期、被吊销，或粘贴时带了多余空白 |
| `E403 Forbidden` | token 的 Packages and scopes 未覆盖该包，或只给了 read |
| `ENEEDAUTH` | Secret 名不是 `NPM_TOKEN`，或 workflow 没把它映射成 `NODE_AUTH_TOKEN` |
| 工作流绿了但 `latest` 仍是 `0.0.0-stage` | 进入了审核队列，见 9A.4 |

---

## 9B. OIDC 信任发布（本仓库当前采用）

`1.0.1` 已由 OIDC 成功发布，说明 trusted publisher 记录已存在且工作正常。
相比之下 OIDC 的最大限制是**不能首发一个全新的包**——包必须已在 registry 中，
因为配置入口挂在包自己的 Settings 页（[npm/documentation#1926](https://github.com/npm/documentation/issues/1926)）。

一旦包存在，OIDC 就是更优路径：无长期凭据、自动附带 provenance、不用担心 token 过期。
若日后从 9A 的 token 方案切回来，先删掉 `NPM_TOKEN` secret，工作流自动切换，代码无需改动。

### 已配置的记录

若需重建（例如记录过期或换仓库），配置如下：

`https://www.npmjs.com/package/dsh-tool-systemone/access`
→ **Trusted Publisher → GitHub Actions**：

| 字段 | 值 |
|---|---|
| Organization or user | `TwotwoPiggy` |
| Repository | `dsh-tool-systemone` |
| Workflow filename | `publish.yml`（区分大小写，含扩展名） |
| Environment | 留空 |

也可用 CLI（npm ≥ 11.15.0，账号需开启 2FA）：

```powershell
npm trust github dsh-tool-systemone --repo TwotwoPiggy/dsh-tool-systemone --file publish.yml --allow-publish
```

> 闲置超过两天未成功发布的 trusted-publisher 记录会过期，之后发布报 404 或 ENEEDAUTH。
> 遇到过期的记录删掉重建即可。

### 验证当前发布走的是 OIDC

```powershell
# 看版本的发布者：GitHub Actions + trustedPublisher 即为 OIDC
npm view dsh-tool-systemone@1.0.1 _npmUser
```

---

## 9C. 通用操作

### 9C.1 演练与补发

`workflow_dispatch` 手动触发时默认 **`dry_run: true`**，只跑校验和打包、不真正发布；
把 `dry_run` 取消勾选才会真发。tag 打错（比如版本号没改）时可以用它急救。

### 9C.2 常见失败

| 报错 | 原因 |
|---|---|
| `tag vX 与 package.json version Y 不一致` | 忘了改 `package.json` 版本号就打了 tag |
| `ENEEDAUTH / need auth` | Secret 未配置或名字不对；或走 OIDC 但包还不存在、trusted publisher 未配置、工作流文件名不匹配 |
| `404 Not Found - PUT ...` | OIDC 路径下包不存在或 trust 记录过期；token 路径下多为 scope 不足 |
| `E422 ... repository.url` | `package.json` 的 `repository` 缺失或指向别的仓库 |
| `EPUBLISHCONFLICT` | 该版本号已存在于 npm，只能升版本 |
| `couldn't find remote ref <sha>`（checkout 步骤） | 本仓库是 sha256 对象格式，`actions/checkout` 必须 ≥ v6.0.3 |
| `Verify the published version actually landed` 报红：latest 是 `0.0.0-stage` | 发布进了审核队列，需维护者 2FA 审批，见 9A.4 |

预发布版本（形如 `1.0.0-beta.1`）会被自动以 `--tag next` 发布，不会顶掉 `latest`。

---

## 9D. 发布后续版本

```powershell
# 1) 改版本号（会自动生成一个 local 的 version commit 与 tag）
npm version patch        # 或 minor / major
# 2) 推送提交和 tag
git push --follow-tags
```

`--follow-tags` 会把 `npm version` 生成的 `v1.0.1` 之类 tag 一起推上去，工作流随即触发。

也可以手动打 tag：

```powershell
git tag v1.0.1
git push origin v1.0.1
```

> 版本号必须与 tag 一致，否则 `check-version.mjs` 会在发布前失败——这是刻意的设计，
> 防止「打了 tag 却忘了改版本」发出重复或错位的版本。

---

## 10. 验证状况

- 依赖经 `npm install` 正规安装（`@deepseek-ai/schemastery@3.18.1` + `cosmokit` + `@standard-schema/spec`）；
- 模块加载与 `Config` / `PRESETS` 导出已在目标 DSH profile 内验证通过；
- 工具链路曾在 Intern TokenPlan 网关做过真实调用（`/v1/models` 探测 + `/v1/systemone` 判定），
  返回了逐题概率与 `confidence`；
- 该网关之外的两个 preset（`system-one-dev`、`local-lmdeploy`）**未做联网验证**，
  它们只是协议兼容的等价路由，需要各自的 key / 本地服务。

---

## 11. 许可

MIT。
