# Milestone 1 Hook Fixture Notes

Recorded from a single real Claude Code CLI (`2.1.353`) session in a sample Node project using `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` (required on newer models such as `claude-sonnet-5-5` for `TaskCreate`/`TaskUpdate` tools to be registered). All personal paths, session/prompt/agent IDs, prompts, file contents, and command outputs have been sanitized.

## Events Recorded

12 of the 14 target lifecycle events fired and have fixtures in `test/fixtures/`:

- `session-start.json` (`SessionStart`)
- `user-prompt-submit.json` (`UserPromptSubmit` — also fires when background subagents report back)
- `task-created.json` (`TaskCreated`)
- `task-completed.json` (`TaskCompleted`)
- `subagent-start.json` (`SubagentStart`)
- `subagent-stop.json` (`SubagentStop`)
- `pre-tool-use.json` (`PreToolUse`)
- `post-tool-use.json` (`PostToolUse`)
- `post-tool-use-failure.json` (`PostToolUseFailure`)
- `permission-request.json` (`PermissionRequest`)
- `stop.json` (`Stop`)
- `session-end.json` (`SessionEnd`)
- `session-sequence.json` (all 44 sanitized events in observed order)

## Events That Did Not Fire

- **`Interrupt`**: Only fires when an active main-conversation turn is interrupted (`Esc`, `Ctrl+C`, or an Agent SDK `interrupt()` call). The recorded session completed without interruption.
- **`StopFailure`**: Only fires instead of `Stop` when a turn ends due to an API error (e.g., `rate_limit`, `authentication_failed`, `server_error`). No API error occurred during the recorded session.

## Linking a Subagent's Task Description to `agent_id`

`SubagentStart` provides `agent_id` and `agent_type`, but does **not** include the task description or `tool_use_id`. The task description can be linked to `agent_id` via:

1. **`PostToolUse` on `tool_name === "Agent"`**:
   - `tool_response.agentId` equals the subagent's `agent_id`.
   - `tool_input.description` (and `tool_response.description` when `tool_response.status === "async_launched"`) contains the short task description.
   - Ordering note observed in the trace: for background/async subagents, `PostToolUse` (`Agent`) can arrive either **before** or **after** `SubagentStart`. In the reducer, `PostToolUse` (`Agent`) should upsert/annotate the builder keyed by `${session_id}:${tool_response.agentId}` regardless of arrival order. For foreground subagents (per `hooks.md`), `PostToolUse` (`Agent`) fires after `SubagentStop` (`status === "completed"`), still carrying `tool_response.agentId` and `tool_input.description`.
2. **`Stop` / `SubagentStop` `background_tasks` array**:
   - Each entry with `type === "subagent"` includes `id` (matching `agent_id`) and `description`.

Also note on Windows: Claude Code routes shell commands through the `PowerShell` tool (`tool_name === "PowerShell"`) rather than `Bash`, so command inspection should match both `Bash` and `PowerShell`.
