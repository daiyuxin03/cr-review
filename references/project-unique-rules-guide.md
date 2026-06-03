# 当前项目独特规则创建指南

## 文档目标

本文档用于指导 `feishu-bot` 项目为 `cr-review` 创建项目专属规则。

这里的“独特规则”不是 GitLab 页面里的审批规则，而是 `cr-review` 在评审时会加载的项目级知识和门禁配置，主要落在以下两类位置：

- 仓库内规则：`<repo>/.cr-skill/`
- 外置规则：`skills/cr-review/knowledge-bases/<host>/<group>/<project>/`

对当前项目，建议把“解释型规则”放仓库内，把“强门禁规则”优先放外置目录。

## 为什么当前项目需要独特规则

当前项目不是普通业务仓库，核心变更集中在以下高风险区域：

- GitLab MR 快照冻结、diff 采集、评论回写
- 飞书消息路由、回复格式化、卡片渲染
- 队列并发、任务状态机、失败补偿
- Windows 守护脚本、日志、进程恢复
- 本地配置文件与敏感信息隔离

如果只使用通用规则，模型容易出现两个问题：

- 评审过于泛化，只给出通用代码质量建议
- 没有把当前项目真正关心的门禁收敛到结论里

## 规则应该放在哪里

### 方案 A：仓库内 `.cr-skill/`

适合：

- 希望规则随仓库一起演进
- 规则需要和代码一起评审、一起版本化
- 团队成员希望直接在项目内维护规则

优点：

- 离代码最近
- 容易和模块目录对应
- MR 中可直接看到规则变化

风险：

- 当前 MR 的 source 分支也可能改到规则文件
- 不适合承载必须绝对稳定的强门禁

### 方案 B：外置 `knowledge-bases/`

适合：

- 需要平台侧统一治理
- 规则不能被业务 MR 轻易改变
- 需要跨多个仓库共享部分门禁

对当前仓库，推荐外置目录为：

```text
skills/cr-review/knowledge-bases/gitlab.cscec3b-iti.com/servicemirn/feishu-bot/
```

优点：

- 更稳定
- 更适合放硬性门禁
- 能避免“同一个 MR 顺手改规则绕过审查”

## 推荐治理策略

建议采用以下拆分：

- 外置目录放“强门禁”
  - token/密钥禁止入库
  - MR 快照与评论锚点一致性
  - 队列重复执行与重复评论
  - Windows 守护异常恢复与日志可观测性
- 仓库内 `.cr-skill/` 放“解释型规则”
  - 哪些模块要重点看
  - 哪些目录是历史兼容区
  - 哪些问题允许抑制
  - 当前阶段重点关注的业务流

## 当前项目推荐的目录结构

如果先从仓库内规则开始，建议直接创建：

```text
.cr-skill/
├── profile.json
└── rules/
    ├── gitlab-runtime-security.md
    ├── cr-snapshot-consistency.md
    ├── feishu-reply-idempotency.md
    ├── windows-watchdog-safety.md
    └── local-config-secrets.md
```

如果需要平台级强门禁，再补：

```text
skills/cr-review/knowledge-bases/
└── gitlab.cscec3b-iti.com/
    └── servicemirn/
        └── feishu-bot/
            ├── profile.json
            └── rules/
                ├── gitlab-runtime-security.md
                └── cr-snapshot-consistency.md
```

## 第一步：先定义项目的不变量

写规则前，不要先写“代码风格建议”，先写本项目不可破坏的不变量。

对当前项目，建议先列出这 5 类：

1. 敏感信息不变量
   - `config/local.json`、`.env`、临时 token 不得入库
   - GitLab token 只能来自运行时环境或安全配置
2. 快照一致性不变量
   - MR 评论必须基于冻结快照
   - 行评论不能锚定到漂移分支
3. 幂等与重复执行不变量
   - 重跑 CR 不能重复发同一批评论
   - 飞书通知不能因补偿逻辑产生明显重复
4. 并发与状态机不变量
   - 队列并发不能破坏任务状态推进
   - 失败后必须有记录、可诊断、可补偿
5. Windows 运行稳定性不变量
   - watchdog、bot、日志路径、pid 文件必须可恢复
   - 脚本修改不能导致后台常驻失效

只有先写清不变量，后面的 `gates` 和规则文档才不会变成空泛模板。

## 第二步：把规则拆成 4 种内容

### 1. 仓库描述

用于告诉模型这个仓库到底在干什么。

示例：

```json
{
  "repository": {
    "name": "feishu-bot",
    "summary": "该仓库负责飞书机器人接入、CR 调度、GitLab MR 快照准备、结构化评审结果发布与回复卡片生成。"
  }
}
```

### 2. 提示语

用于告诉模型优先看什么，不要看什么。

示例：

```json
{
  "prompts": {
    "prepend": "优先检查 GitLab token 使用、MR 快照一致性、回复幂等、并发状态流转与 Windows 守护脚本稳定性。",
    "append": "若证据不足，不要给 approve；若涉及本地配置、凭证或回写链路，必须明确说明残余风险。"
  }
}
```

### 3. 门禁

用于在模型输出之后再次收口结论。

对当前项目，推荐起步配置：

```json
{
  "gates": {
    "minOverall": "comment",
    "blockOnSeverities": ["P0", "P1"],
    "commentOnSeverities": ["P2"],
    "requireEvidenceCount": 2
  }
}
```

含义：

- 默认最低结论不低于 `comment`
- 发现 `P0/P1` 必须至少 `block`
- 证据不足时，即使模型想给 `approve`，也会被降级

### 4. 知识规则

用于把“哪些文件改动时要额外检查什么”告诉模型。

这是最有价值的一层。

## 第三步：为当前项目设计规则主题

建议先从下面 5 条规则开始，不要一次写太多。

### 规则 1：GitLab 运行时安全

适用范围：

- `skills/cr-review/scripts/lib/**`
- `skills/feishu-bot/features/cr/**`
- `skills/feishu-bot/config/**`

重点检查：

- token 是否被写死到代码或配置
- API 失败时是否暴露敏感响应
- 评论回写是否带来权限扩大或错误目标项目写入

### 规则 2：MR 快照与评论锚点一致性

适用范围：

- `skills/cr-review/scripts/lib/repo-cache.js`
- `skills/cr-review/scripts/lib/gitlab-client.js`
- `skills/cr-review/scripts/lib/review-executor.js`
- `skills/feishu-bot/features/cr/runtime/**`

重点检查：

- source sha、target sha、base sha 是否一致
- 行评论是否基于冻结快照定位
- force-push、分支重写后是否有明确失败处理

### 规则 3：飞书回复与任务幂等

适用范围：

- `skills/feishu-bot/features/cr/service.js`
- `skills/feishu-bot/scripts/lib/reply-card.js`
- `skills/feishu-bot/scripts/lib/runner.js`

重点检查：

- 同一任务多次回调是否重复通知
- 重试后是否重复发卡片或重复 mention
- 长文本裁剪后是否丢失核心结论

### 规则 4：Windows 守护与恢复安全

适用范围：

- `skills/feishu-bot/scripts/runtime/*.cmd`
- `skills/feishu-bot/scripts/runtime/*.ps1`
- `skills/feishu-bot/scripts/runtime/*.js`

重点检查：

- pid、锁文件、日志路径是否一致
- bot 异常退出后 watchdog 是否能拉起
- 脚本更新后是否会留下僵尸进程或重复守护

### 规则 5：本地配置与敏感文件治理

适用范围：

- `skills/cr-review/config/**`
- `skills/feishu-bot/config/**`
- `skills/feishu-bot/.env*`

重点检查：

- 本地配置样例与真实配置是否混淆
- 是否把临时文件、空文件、调试残留带入提交
- 是否应该加入 `.gitignore` 或单独做安全校验

## 第四步：编写 `profile.json`

下面是一份适合当前项目直接起步的示例：

```json
{
  "repository": {
    "name": "feishu-bot",
    "summary": "飞书机器人与 CR 评审编排仓库，重点风险集中在 GitLab MR 快照、评论发布、飞书回复幂等、队列状态机和 Windows 守护脚本。"
  },
  "prompts": {
    "prepend": "优先检查 GitLab token 安全、MR 快照一致性、评论重复发布、飞书回复重复发送、并发状态流转和 Windows 守护异常恢复。",
    "append": "若只检查了 diff 未追踪关键调用链，不要给 approve；涉及凭证、本地配置、运行脚本时要明确写出残余风险。"
  },
  "gates": {
    "minOverall": "comment",
    "blockOnSeverities": ["P0", "P1"],
    "commentOnSeverities": ["P2"],
    "requireEvidenceCount": 2
  },
  "output": {
    "noteStyle": "compact",
    "includeKnowledgeSources": true,
    "maxKnowledgeSources": 3
  },
  "suppressions": [
    {
      "id": "ignore-known-legacy-noise",
      "filePatterns": ["skills/feishu-bot/logs/**", "skills/feishu-bot/data/**"],
      "reason": "运行产物目录不作为代码质量结论依据。"
    }
  ],
  "knowledge": [
    {
      "id": "gitlab-runtime-security",
      "title": "GitLab 运行时安全",
      "file": "rules/gitlab-runtime-security.md",
      "priority": 120,
      "applyWhen": {
        "modes": ["mr-impact", "repo-flow"],
        "filePatterns": [
          "skills/cr-review/scripts/lib/**",
          "skills/feishu-bot/features/cr/**"
        ]
      }
    },
    {
      "id": "cr-snapshot-consistency",
      "title": "MR 快照与评论锚点一致性",
      "file": "rules/cr-snapshot-consistency.md",
      "priority": 130,
      "applyWhen": {
        "modes": ["mr-impact", "repo-flow"],
        "filePatterns": [
          "skills/cr-review/scripts/lib/repo-cache.js",
          "skills/cr-review/scripts/lib/review-executor.js",
          "skills/feishu-bot/features/cr/runtime/**"
        ]
      }
    },
    {
      "id": "feishu-reply-idempotency",
      "title": "飞书回复与任务幂等",
      "file": "rules/feishu-reply-idempotency.md",
      "priority": 110,
      "applyWhen": {
        "modes": ["mr-impact", "repo-flow"],
        "filePatterns": [
          "skills/feishu-bot/features/cr/service.js",
          "skills/feishu-bot/scripts/lib/reply-card.js",
          "skills/feishu-bot/scripts/lib/runner.js"
        ]
      }
    },
    {
      "id": "windows-watchdog-safety",
      "title": "Windows 守护与恢复安全",
      "file": "rules/windows-watchdog-safety.md",
      "priority": 100,
      "applyWhen": {
        "modes": ["mr-impact", "repo-flow"],
        "filePatterns": [
          "skills/feishu-bot/scripts/runtime/**"
        ]
      }
    },
    {
      "id": "local-config-secrets",
      "title": "本地配置与敏感文件治理",
      "file": "rules/local-config-secrets.md",
      "priority": 140,
      "applyWhen": {
        "modes": ["mr-diff", "mr-impact", "repo-flow"],
        "filePatterns": [
          "skills/cr-review/config/**",
          "skills/feishu-bot/config/**",
          "skills/feishu-bot/.env*"
        ]
      }
    }
  ]
}
```

## 第五步：编写规则 Markdown

每条规则文件只做一件事：

- 告诉模型这类改动为什么危险
- 告诉模型必须看什么证据
- 告诉模型什么情况应该升为 `P0/P1/P2`

不要把规则写成长篇规范手册。

### 示例 1：`rules/local-config-secrets.md`

```md
---
title: 本地配置与敏感文件治理
priority: 140
modes: mr-diff,mr-impact,repo-flow
paths: skills/cr-review/config/**,skills/feishu-bot/config/**,skills/feishu-bot/.env*
---
涉及本地配置、环境变量或示例文件时，必须检查：

- 是否把真实 token、密码、cookie、内部域名或私有路径提交入库
- `local.json`、`.env`、测试临时文件是否应被 `.gitignore` 忽略
- 示例配置与真实配置是否混淆，导致新成员误把真实凭证写入仓库

判定建议：

- 明文凭证入库：至少 P0
- 高风险内部地址、错误项目 token、可直接利用的凭证信息：至少 P1
- 易误提交流程缺失、忽略规则缺失：P2
```

### 示例 2：`rules/cr-snapshot-consistency.md`

```md
---
title: MR 快照与评论锚点一致性
priority: 130
modes: mr-impact,repo-flow
paths: skills/cr-review/scripts/lib/repo-cache.js,skills/cr-review/scripts/lib/review-executor.js,skills/feishu-bot/features/cr/runtime/**
---
涉及 MR 快照、仓库准备、diff 计算或 GitLab 行评论时，必须检查：

- `baseSha`、`targetSha`、`sourceSha` 的来源是否一致
- 评论锚点是否依赖冻结快照，而不是浮动分支状态
- force-push、提交丢失、分支重写时是否明确失败并提示重新发起 CR

判定建议：

- 评论可能写到错误代码位置，或快照与评审内容不一致：至少 P1
- 异常分支场景缺少可靠失败保护：P2
```

## 第六步：定义严重级别映射

对当前项目，建议统一按下表写：

| 场景 | 建议级别 |
|---|---|
| 明文 token / 密钥 / 私密配置入库 | `P0` |
| MR 评论锚到错误快照，可能误导合入 | `P1` |
| 重试后重复发评论或重复通知 | `P1` 或 `P2` |
| 队列状态推进不一致，可能导致任务假成功 | `P1` |
| watchdog 失效但不影响单次本地运行 | `P2` |
| 卡片文案、摘要裁剪、格式可读性问题 | `P2` 或 `P3` |

级别映射不要经常变，否则门禁会失去稳定性。

## 第七步：控制规则粒度

推荐：

- 每条规则只覆盖一个主题
- 每条规则正文控制在 10 到 30 行
- `profile.json` 中先放 3 到 5 条高价值规则
- 路径命中条件尽量具体，不要一上来就写全仓库通配

不推荐：

- 把所有规范写进一个超长 Markdown
- 把“代码风格偏好”也当成阻塞门禁
- 大量使用空泛表述，如“注意健壮性”“注意性能”

## 第八步：先用真实 MR 验证

规则写完后，不要直接扩散到所有项目。先用最近的真实 MR 回放。

建议验证 3 类 MR：

1. GitLab 回写链路变更
2. 飞书回复/卡片变更
3. Windows 脚本或配置文件变更

验证时重点看：

- 命中的规则是否准确
- 结论是否因门禁被合理提升或降级
- 是否出现明显误报
- 是否能在 `knowledge.sources` 和 `policy.adjustments` 中看到预期结果

## 第九步：哪些规则不要写

以下内容不建议写进项目专属规则：

- 纯编码风格偏好
- 与当前仓库无关的通用安全常识
- 无法给出可验证证据的主观审美判断
- 明显依赖个人习惯、经常变化的临时意见

项目规则应该服务于“稳定的仓库风险”，不是服务于“本周偏好”。

## 第十步：当前项目的落地顺序

建议按这个顺序推进：

1. 先创建 `.cr-skill/profile.json`
2. 先落 `local-config-secrets.md`
3. 再落 `cr-snapshot-consistency.md`
4. 再补 `feishu-reply-idempotency.md`
5. 最后把最硬的门禁迁到外置 `knowledge-bases/`

这样能最快让当前项目的 CR 结果从“通用建议”变成“真正懂这个仓库”。

## 建议结论

对 `feishu-bot` 当前项目，独特规则的核心不是“多”，而是“稳”。

优先把下面三件事写成规则：

- 凭证与本地配置不能误入库
- MR 快照与评论锚点必须一致
- 回复、评论、任务执行必须具备幂等性

只要这三类规则先稳定，当前项目的 CR 结果质量会明显提升，误报和漏报也会更容易治理。
