# cr-review

`skills/cr-review` 是当前仓库的代码评审业务 skill。  
它可以独立运行，也可以被 `skills/feishu-bot` 调用。

---

## 1. 当前能力

### 负责

- 校验 CR 请求
- 解析 MR 链接与运行参数
- 基于 `preparedContext` 或本地仓库准备评审上下文
- 加载默认规则、`knowledge-bases`、仓库 `.cr-skill`
- 输出结构化评审结果
- 生成 GitLab 总评论与行评论素材
- 在允许发布时回写 GitLab 评论
- 落地状态机、执行记录和调试产物

### 不负责

- 飞书消息接入
- 队列并发、watchdog、实例路由
- 飞书 `@` 用户识别与卡片渲染
- 模型进程拉起与对话路由策略

这些能力分别由 `feishu-bot` 和 `task-orchestrator` 处理。

---

## 2. 运行模式

### 2.1 Bot 集成模式

由 `feishu-bot` 上游完成：

- 消息接收
- 任务去重
- MR 快照准备
- 连续对话与任务续接

`cr-review` 只接收标准化请求并执行评审。

### 2.2 独立运行模式

你也可以直接调用 CLI：

```bash
node skills/cr-review/scripts/cli.js validate request.json
node skills/cr-review/scripts/cli.js prepare request.json
node skills/cr-review/scripts/cli.js start-review <requestId>
node skills/cr-review/scripts/cli.js finalize <requestId> review-result.json
node skills/cr-review/scripts/cli.js status <requestId>
```

失败补偿：

```bash
node skills/cr-review/scripts/cli.js fail <requestId> error.json
```

---

## 3. 安全配置

### 3.1 GitLab Token 只允许走环境变量

当前版本已禁止：

- `reviewRuntime.gitlabToken`
- 任意配置文件中的明文 `gitlabToken`

如果配置文件里仍然写了明文 token，启动会直接报错。

### 3.2 默认环境变量

默认直接读取：

- `GITLAB_TOKEN`

如需自定义变量名，再在配置中声明：

```json
{
  "reviewRuntime": {
    "gitlabTokenEnv": "CUSTOM_GITLAB_TOKEN"
  }
}
```

然后把真实 token 注入系统环境变量：

```bash
export CUSTOM_GITLAB_TOKEN=xxxxx
```

### 3.3 `cr-review` 本身不会主动加载 `.env`

`cr-review` 独立运行时只读取当前进程环境变量，不会像 `feishu-bot` 那样主动去加载 `.env`。

这意味着：

- 直接执行 `node skills/cr-review/scripts/cli.js ...` 前，需要先在当前 shell 或系统环境变量里注入 token
- 如果它是被 `feishu-bot` 调用，则直接复用 bot 进程里的 `GITLAB_TOKEN`

### 3.4 Windows 环境变量示例

持久化到当前用户：

```powershell
[Environment]::SetEnvironmentVariable('GITLAB_TOKEN', 'your_gitlab_token', 'User')
```

或使用 `cmd`：

```bat
setx GITLAB_TOKEN "your_gitlab_token"
```

仅对当前窗口临时生效：

```bat
set GITLAB_TOKEN=your_gitlab_token
```

如果你把 `gitlabTokenEnv` 改成了其他变量名，就把上面的 `GITLAB_TOKEN` 替换成自定义变量名。  
`setx` 生效后需要重新打开终端。

### 3.5 macOS 环境变量示例

当前终端临时生效：

```bash
export GITLAB_TOKEN='your_gitlab_token'
```

写入默认 shell 配置，以 `zsh` 为例：

```bash
cat >> ~/.zshrc <<'EOF'
export GITLAB_TOKEN='your_gitlab_token'
EOF

source ~/.zshrc
```

如果你使用的是 `bash`，改写到 `~/.bash_profile` 或 `~/.bashrc`。  
如果自定义了 `gitlabTokenEnv`，同样替换变量名即可。

### 3.6 最小验证方式

配置好环境变量后，可以先跑一个不依赖 GitLab 发布的命令，确认 CLI 能正常启动：

```bash
node skills/cr-review/scripts/cli.js status latest
```

如果当前还没有历史任务，也至少应该看到 “未找到对应的 skill 执行状态”，而不是 token 配置结构错误。  
真正需要 GitLab 评论发布时，`finalize` 步骤会读取当前进程中的 `GITLAB_TOKEN`。

### 3.7 本地配置文件的定位

`skills/cr-review/config/local.json` 只应该保存非敏感配置，例如：

- `dataDir`
- `repoCacheDir`
- `knowledgeBasesDir`
- `gitlabApiBasePath`
- `gitlabTokenEnv`
- `maxDiffChars`
- `maxChangedFiles`

---

## 4. 默认评审能力

当前 skill 默认覆盖这些维度：

- 架构与 SOLID
- 安全、权限、竞态、幂等、数据一致性
- 异常处理、边界条件、静默失败
- 性能热点、缓存、N+1、无效 IO
- 删除候选、冗余逻辑、兼容层退役建议

统一严重级别：

- `P0`
- `P1`
- `P2`
- `P3`

所有自然语言输出要求为简体中文。

---

## 5. 输入要求

### 5.1 常用字段

| 字段 | 说明 |
|---|---|
| `requestId` | 请求 ID，不传会自动生成 |
| `taskId` | 外部任务号 |
| `mergeRequest` / `mrUrl` | GitLab MR 链接 |
| `workspace` | 本地仓库工作区 |
| `preparedContext` | 上游已准备好的评审上下文 |
| `flags.mode` | `mr-diff` / `mr-impact` / `repo-flow` |
| `flags.focus` | `repo-flow` 时建议必填 |
| `publish.gitlabComment` | 是否回写 GitLab 评论 |
| `publish.summaryNote` | 是否生成总评论 |
| `publish.inlineComments` | 是否生成行评论 |

### 5.2 MR 链接格式

必须包含：

```text
/-/merge_requests/<数字ID>
```

例如：

```text
https://git.example.com/group/project/-/merge_requests/123
```

---

## 6. 输出要求

评审结果必须符合：

- `skills/cr-review/assets/review-result.schema.json`

核心字段：

- `reviewMode`
- `overall`
- `summary`
- `risk`
- `scope`
- `findings[]`
- `nextAction`
- `repositoryInsights[]`
- `evidence[]`

`findings[]` 需要尽量带：

- `file`
- `line`
- `endLine`
- `lineSide`

当前渲染器已支持更完整的输出，不再默认截断 GitLab 总评论中的问题、证据和仓库规则命中结果。

---

## 7. GitLab 发布行为

默认逻辑：

1. 如果能从 `gitlabTokenEnv` 指向的环境变量读到 token，则默认允许发布
2. 如果读不到 token，则默认只生成本地 `comments.json`
3. 可由请求级 `publish.gitlabComment` 覆盖

这意味着：

- 无 token 时仍可完整执行 CR
- 只是不会自动写 GitLab 评论

---

## 8. 知识库与仓库规则

加载优先级：

1. `knowledge-bases/_global/`
2. `knowledge-bases/<host>/`
3. `knowledge-bases/<host>/<group>/.../<project>/`
4. `<repo>/.cr-skill/`

适合放入的内容：

- 项目专属门禁
- 高风险链路说明
- 输出风格约束
- 误报抑制规则

---

## 9. 状态机与产物

默认目录：

```text
skills/cr-review/data/features/cr/runtime/jobs/<requestId>/
```

关键文件：

- `request.json`
- `context.json`
- `state.json`
- `record.json`
- `review-input.json`
- `result.json`
- `comments.json`
- `error.json`
- `events.jsonl`

常见阶段：

- `validating_input`
- `loading_mr`
- `freezing_snapshot`
- `preparing_repo`
- `collecting_diff`
- `loading_knowledge`
- `reviewing`
- `rendering_report`
- `publishing_gitlab_note`
- `completed`
- `failed`

---

## 10. 关键文件

| 文件 | 作用 |
|---|---|
| `scripts/cli.js` | CLI 入口 |
| `scripts/lib/request-validator.js` | 请求校验 |
| `scripts/lib/review-executor.js` | 主评审流程 |
| `scripts/lib/renderers.js` | GitLab 评论渲染 |
| `scripts/lib/gitlab-client.js` | GitLab API 封装 |
| `scripts/lib/repo-cache.js` | 仓库缓存、worktree、锁 |
| `scripts/lib/knowledge-loader.js` | 知识库与 `.cr-skill` 规则加载 |
| `scripts/lib/runtime-config.js` | skill 配置与 token 环境变量解析 |

---

## 11. 常见排障

### GitLab 评论没有发布

- 先看 `GITLAB_TOKEN` 是否存在
- 再看 `gitlabTokenEnv` 是否指向正确变量名
- 最后检查请求里的 `publish.gitlabComment`

### 准备阶段失败

优先检查：

- MR 链接是否合法
- GitLab DNS 是否可达
- 当前 worktree / repo cache 是否可写

### 输出被拒绝

常见原因：

- 不符合 schema
- 自然语言不是简体中文
- `findings[]` 结构缺字段

---

## 12. 与其他 skill 的关系

```text
feishu-bot
  -> task-orchestrator（自然语言任务理解）
  -> cr-review（评审执行）
  -> GitLab（评论沉淀）
```

推荐理解方式：

- `feishu-bot` 解决接入和运行
- `task-orchestrator` 解决“理解用户想做什么”
- `cr-review` 解决“如何把代码评审做完并产出结果”
