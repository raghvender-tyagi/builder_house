# BuilderTown

BuilderTown is a VS Code extension that turns local Claude Code hook activity into a small animated 2D village. The main agent works at the town hall; subagents receive plots and task sites.

## Setup

1. Install [Node.js](https://nodejs.org/) and ensure `node` is available on `PATH`.
2. Open the Claude Code project as a VS Code workspace folder.
3. Run **BuilderTown: Open Village**.
4. Use **BuilderTown: Install Claude Code Hooks** and confirm.
5. Start or resume Claude Code in the workspace.

All hooks are observational. They do not approve, deny, or modify Claude actions.

## Commands

- **BuilderTown: Open Village** — open or restore the editor-tab village.
- **BuilderTown: Install Claude Code Hooks** — add BuilderTown entries to `.claude/settings.local.json`.
- **BuilderTown: Remove Claude Code Hooks** — remove only BuilderTown entries.
- **BuilderTown: Replay Mock Claude Activity** — replay the sanitized fixture sequence for a demo.

## What data is read

BuilderTown reads Claude Code hook JSON and forwards only:

- `hook_event_name`
- `session_id`
- `agent_id`
- `agent_type`
- `tool_name`
- `tool_use_id`
- task ID and title
- a file basename, task description, or tool description limited to 80 characters
- a test-command boolean

The forwarder does not copy prompts, file contents, command output, or full tool responses. Events are sent only to `127.0.0.1` and are held in memory by the extension.

## Uninstall

1. Run **BuilderTown: Remove Claude Code Hooks**.
2. Uninstall the extension from VS Code Extensions.
3. Optionally remove `~/.buildertown/`.

Removing BuilderTown preserves unrelated Claude Code hooks and settings.

## Development

```powershell
npm install
npm run compile
npm test
```

Package a `.vsix` with:

```powershell
npm run package:vsix
```

The VS Code test host is used for extension tests. A mock replay command is available without an active Claude session.

## Supported scope

Version 1 supports local VS Code workspaces and Claude Code command hooks. Remote/WSL/container setups, cloud sessions, persistent history, and session controls are not implemented.

## Assets

The village is drawn with original Phaser 2D shapes. It uses no external art packs or copyrighted game assets. Phaser 3 is MIT-licensed.
