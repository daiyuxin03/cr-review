---
name: cr-review
description: 可独立运行的代码评审 skill。当需要校验 CR 请求、准备本地或已冻结的评审上下文、加载 knowledge-bases 和 .cr-skill 规则、生成结构化评审结果、渲染 GitLab 评论并按策略回写时使用。不要将飞书接入、队列调度、watchdog 或自然语言任务路由放进这里。
---

# CR Review

按下面的顺序执行，不要跳步。

## 核心边界

- 本 skill 只负责 CR 业务能力：
  - 请求校验
  - 仓库上下文准备
  - 规则与知识库加载
  - 结构化评审结果标准化
  - GitLab 评论素材生成
  - 可选的 GitLab 评论发布
  - 状态机与执行记录
- 本 skill 不负责：
  - 飞书消息接入
  - 队列、并发、watchdog、launchd
  - 自然语言任务理解与连续对话
  - 模型运行时拉起

## 当前约束

- GitLab Token 只允许通过环境变量注入
- `reviewRuntime.gitlabToken` 已禁用
- 默认变量名是 `GITLAB_TOKEN`
- 如需自定义变量名，只能通过 `reviewRuntime.gitlabTokenEnv` 指向新的环境变量名
- `cr-review` 自身不会主动加载 `.env`，只读取调用进程当前环境
- 所有自然语言输出必须是简体中文
- 输出必须符合 `assets/review-result.schema.json`
- 无明确证据时不要给出乐观结论

## 必读资源

先读：

- `references/review-rubric.md`
- `references/knowledge-extension.md`
- `references/solid-checklist.md`
- `references/security-checklist.md`
- `references/code-quality-checklist.md`
- `references/removal-plan.md`

执行入口：

- `scripts/cli.js`

## 标准执行流程

### 1. prepare

```bash
node skills/cr-review/scripts/cli.js prepare <request.json>
```

这个步骤会：

- 校验输入
- 准备仓库/快照上下文
- 采集 diff
- 加载知识库和 `.cr-skill`
- 创建执行记录

### 2. start-review

```bash
node skills/cr-review/scripts/cli.js start-review <requestId>
```

只推进状态机到 `reviewing`。

### 3. 评审

要求：

- 只基于真实证据输出结论
- 尽量给 `file + line + lineSide`
- 覆盖架构、安全、正确性、性能、删除候选
- 问题级别统一使用 `P0 / P1 / P2 / P3`

### 4. finalize

```bash
node skills/cr-review/scripts/cli.js finalize <requestId> <review-result.json>
```

这个步骤会：

- 校验结果 schema
- 应用门禁与抑制
- 生成评论素材
- 按策略决定是否发布 GitLab 评论
- 保存 `result.json` 与 `comments.json`

### 5. fail

```bash
node skills/cr-review/scripts/cli.js fail <requestId> <error.json>
```

## 输出与记录

默认目录：

`data/features/cr/runtime/jobs/<requestId>/`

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

## 仓库规则加载优先级

1. `knowledge-bases/_global/`
2. `knowledge-bases/<host>/.../<project>/`
3. `<repo>/.cr-skill/`

## 使用建议

- 让 `feishu-bot` 负责接入、路由和队列
- 让 `cr-review` 只聚焦评审执行
- 配置文件只放非敏感项；所有 token 通过环境变量管理
- Windows 独立执行时，先用 `set GITLAB_TOKEN=...` 或 `setx GITLAB_TOKEN ...`
- macOS 独立执行时，先用 `export GITLAB_TOKEN=...`
- 如果由 `feishu-bot` 调用，则复用 bot 进程已经注入好的 `GITLAB_TOKEN`
