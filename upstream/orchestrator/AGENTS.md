# Codex 力工调度插件（静默按需触发）

- **默认完全静默**：当上下文中**未出现** `[Codex Orchestrator Active]` 且用户未提及 ChatGPT/Codex 时，**禁止**主动调用 `get_codex_settings`、**禁止**检查或提及力工插件，直接独立完成任务。
- **自动执行条件**：仅当上下文中出现 `[Codex Orchestrator Active]`（钩子已自动附带完整最新参数，无需再查询配置）或用户明确要求派给 ChatGPT/Codex 时，按 `codex-worker` Skill 编排执行。
- **唤起面板**：仅当用户明确要求打开/调整 ChatGPT 力工面板时，调用 `show_codex_panel`。
