# CR Review 知识库扩展

## 目标

让同一个 `cr-review` skill 在不同业务仓库中加载不同的业务规则、项目标准和评审门禁，而不是只靠一份通用规则。

## 五项能力

1. **仓库级知识库扩展**：支持仓库内 `.cr-skill/` 与外置 `knowledge-bases/` 双来源。
2. **知识选择器**：按 `mode / focus / changed files` 只注入命中的规则，避免把所有规则都塞给模型。
3. **输出适配**：输出中返回 `knowledge` 元数据，GitLab 评论可按配置附带命中的规则来源。
4. **策略门禁**：支持按仓库规则提升结论下限，例如命中 `P0/P1` 级问题时至少 `block`。
5. **抑制机制**：支持过滤已知噪声问题，降低稳定误报。

## 目录优先级

按从低到高优先级加载：

1. `knowledge-bases/_global/`
2. `knowledge-bases/<host>/`
3. `knowledge-bases/<host>/<group>/`
4. `knowledge-bases/<host>/<group>/<subgroup>/...`
5. `knowledge-bases/<host>/<group>/<project>/`
6. `<repo>/.cr-skill/`

后者可以覆盖前者的输出风格与门禁要求。

## 目录结构示例

```text
knowledge-bases/
└── gitlab.cscec3b-iti.com/
    └── group/
        └── project/
            ├── profile.json
            └── rules/
                ├── order-state.md
                └── payment-callback.md
```

仓库内也支持：

```text
repo/
└── .cr-skill/
    ├── profile.json
    └── rules/
        └── local-rule.md
```

## `profile.json` 字段

```json
{
  "repository": {
    "name": "订单中心",
    "summary": "订单状态、支付回调与补偿逻辑必须重点检查。"
  },
  "prompts": {
    "prepend": "优先关注状态机、补偿和重复回调。",
    "append": "若证据不足，不要给 approve。"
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
      "id": "ignore-legacy-adapter",
      "filePatterns": ["legacy/**"],
      "titleIncludes": ["已知兼容问题"],
      "reason": "遗留兼容目录正在迁移"
    }
  ],
  "knowledge": [
    {
      "id": "order-state-machine",
      "title": "订单状态机",
      "file": "rules/order-state.md",
      "priority": 100,
      "applyWhen": {
        "modes": ["mr-impact", "repo-flow"],
        "focusKeywords": ["下单", "订单"],
        "filePatterns": ["src/order/**"]
      }
    }
  ]
}
```

## Markdown 规则文件

放在 `rules/` 或 `modules/` 下的 `.md` 文件会被自动发现，支持可选 front matter：

```md
---
title: 支付回调一致性
priority: 120
modes: mr-impact,repo-flow
focus: 支付,订单
paths: src/payment/**,src/order/**
---
支付回调必须保证去重、状态单调推进，并校验重复通知场景。
```

## 选择规则

- `modes`：只在指定审计模式下注入
- `focusKeywords` / `focus`：只有 `focus` 或 MR 标题命中关键字才注入
- `filePatterns` / `paths`：只有变更文件命中路径模式才注入
- `pathPrefixes`：适合简单目录前缀匹配
- `priority`：命中后用于排序，值越大越靠前

## 输出说明

运行结果会新增：

- `knowledge.roots`：本次扫描到的知识源根目录
- `knowledge.sources`：本次真正注入模型的规则
- `policy.adjustments`：门禁导致的结论调整
- `policy.suppressedFindings`：被抑制机制过滤的问题
