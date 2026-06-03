# CR Review Rubric

## 目标

基于 Merge Request 和仓库上下文做结构化代码评审，输出可复用的结构化结论。

## 审计模式

- `mr-diff`：仅看 diff 主体，适合快速 CR。
- `mr-impact`：以 diff 为入口，追踪受影响的上下文、调用链和业务流程。
- `repo-flow`：结合 focus 对仓库相关业务流程做全局审计，不局限于 diff 文件。

## 重点评审维度

- 架构与 SOLID：职责边界、扩展性、依赖方向、继承/接口设计、模块耦合
- 安全与可靠性：注入、XSS、SSRF、路径穿越、权限校验、密钥泄露、竞态、幂等、数据一致性
- 代码质量：异常处理、性能热点、N+1、缓存、边界条件、静默失败
- 删除候选与迭代建议：死代码、冗余分支、永久关闭开关、可渐进式拆分/移除的历史逻辑

重点优先关注：

- 权限链路
- 支付、库存、订单、状态机推进
- 数据写入、事务、补偿与回调
- 外部网络调用、重试、超时、限流

## 严重级别

- `P0`：严重问题。安全漏洞、数据丢失/损坏、明确正确性 bug，必须阻塞合入。
- `P1`：高优先级问题。逻辑错误、明显性能回退、重要设计/SOLID 缺陷，应在合入前修复。
- `P2`：中优先级问题。可维护性问题、代码异味、边界处理缺陷，可在本次或后续修复。
- `P3`：低优先级问题。风格、命名、轻微优化建议，可选改进。

## 总体结论

- `block`：存在至少一个 `P0`/`P1` 问题，或整体不建议合入。
- `comment`：存在 `P2`/`P3` 级建议项，但不一定阻塞。
- `approve`：未发现明确阻塞问题。

## 语言规范（强制）

- `reviewResult` 的自然语言内容必须使用**简体中文**。
- 以下字段必须是中文叙述：`summary`、`risk`、`scope`、`nextAction`、`repositoryInsights[]`、`findings[].title`、`findings[].reason`、`findings[].suggestion`。
- 允许保留英文的仅限技术字面量：代码标识符、文件路径、URL、命令、协议名、接口名。
- 禁止整句英文评审结论；若模型返回英文，需要重试并改为中文。

## 输出 JSON 结构

```json
{
  "reviewMode": "mr-diff | mr-impact | repo-flow",
  "overall": "approve | comment | block",
  "summary": "一句话总结",
  "risk": "对主要风险的简短说明",
  "scope": "本次评审覆盖范围说明，例如是否截断 diff、是否扩展阅读仓库上下文",
  "findings": [
    {
      "severity": "P0 | P1 | P2 | P3",
      "title": "问题标题",
      "file": "文件路径",
      "line": 123,
      "endLine": 125,
      "lineSide": "new | old",
      "reason": "问题原因",
      "suggestion": "修复建议"
    }
  ],
  "nextAction": "建议的后续动作",
  "repositoryInsights": [
    "仓库级流程观察"
  ],
  "evidence": [
    "实际检查过的文件、命令或业务链路线索"
  ]
}
```

## 约束

- 只输出 JSON，不要输出 Markdown 代码块。
- 若无明确问题，`findings` 返回空数组。
- 不要编造未实际查看过的文件和流程。
- 结论必须与 `findings` 严重级别一致；命中 `P0`/`P1` 时 `overall` 至少为 `block`，仅有 `P2`/`P3` 时至少为 `comment`。
- `repositoryInsights` 和 `evidence` 要基于真实检查结果，不要空泛表述。
- 若发现适合分阶段删除/重构的内容，可写入 `repositoryInsights` 或 `nextAction`，不必强行写成阻塞 finding。
- 若未发现明确问题，也要在 `summary/scope/evidence` 中说明已检查维度、未覆盖项与残余风险。
- 能定位到 MR diff 行的问题，优先填写 `line` 和 `lineSide`；无法可靠定位时可以省略。
- `lineSide` 取值：
  - `new`：评论锚定到新增/修改后的新行
  - `old`：评论锚定到删除/修改前的旧行
