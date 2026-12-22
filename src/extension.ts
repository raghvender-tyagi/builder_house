import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { installHooks, removeHooks } from './installHooks';
import { startEventServer, type EventServer } from './server';
import { BuilderTownPanel } from './panel';
import { createInitialState, reduceEvent } from './state/reducer';
import type { BuilderTownState, HookEvent, TimedHookEvent } from './state/types';

let eventServer: EventServer | undefined;
let output: vscode.OutputChannel | undefined;
let activeWorkspacePath: string | undefined;
let villageState: BuilderTownState = createInitialState();
let panel: BuilderTownPanel | undefined;

function currentWorkspacePath(): string | undefined {
	return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function logEvent(event: HookEvent): void {
	const details = [
		event.tool_name,
		event.label,
		event.task_subject ? `task: ${event.task_subject}` : undefined,
		event.is_test ? 'test command' : undefined,
	].filter(Boolean).join(' · ');
	output?.appendLine(`${event.hook_event_name}${details ? ` — ${details}` : ''}`);
}

function onHookEvent(event: HookEvent): void {
	logEvent(event);
	villageState = reduceEvent(villageState, {
		...event,
		receivedAt: Date.now(),
	});
	panel?.postSnapshot(villageState);
}

function reducedReplayDelay(index: number): number {
	return index % 12 === 0 ? 80 : 35;
}

async function hooksInstalled(workspacePath: string): Promise<boolean> {
	try {
		const forwarderPath = path.join(os.homedir(), '.buildertown', 'forward.js');
		const settings = JSON.parse(await fs.readFile(path.join(workspacePath, '.claude', 'settings.local.json'), 'utf8')) as unknown;
		if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
			return false;
		}
		const hooks = (settings as { hooks?: unknown }).hooks;
		if (!hooks || typeof hooks !== 'object') {
			return false;
		}
		for (const groups of Object.values(hooks as Record<string, unknown>)) {
			if (!Array.isArray(groups)) {
				continue;
			}
			for (const group of groups) {
				if (!group || typeof group !== 'object' || Array.isArray(group)) {
					continue;
				}
				const handlers = (group as { hooks?: unknown }).hooks;
				if (!Array.isArray(handlers)) {
					continue;
				}
				for (const handler of handlers) {
					if (!handler || typeof handler !== 'object' || Array.isArray(handler)) {
						continue;
					}
					const args = (handler as { args?: unknown }).args;
					if (Array.isArray(args) && args.length === 1 && args[0] === forwarderPath) {
						return true;
					}
				}
			}
		}
		return false;
	} catch {
		return false;
	}
}

function normalizeRecordedEvent(raw: unknown, index: number): TimedHookEvent | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return undefined;
	}
	const value = raw as Record<string, unknown>;
	if (typeof value.hook_event_name !== 'string' || typeof value.session_id !== 'string') {
		return undefined;
	}
	const event: TimedHookEvent = {
		hook_event_name: value.hook_event_name,
		session_id: value.session_id,
		receivedAt: (index + 1) * 1000,
	};
	for (const field of ['agent_id', 'agent_type', 'tool_name', 'tool_use_id', 'task_id', 'task_subject'] as const) {
		if (typeof value[field] === 'string') {
			event[field] = value[field];
		}
	}
	const toolInput = value.tool_input && typeof value.tool_input === 'object'
		? value.tool_input as Record<string, unknown>
		: {};
	const toolResponse = value.tool_response && typeof value.tool_response === 'object'
		? value.tool_response as Record<string, unknown>
		: {};
	if (!event.agent_id && typeof toolResponse.agentId === 'string') {
		event.agent_id = toolResponse.agentId;
	}
	const filePath = typeof toolInput.file_path === 'string'
		? toolInput.file_path
		: typeof toolInput.path === 'string'
			? toolInput.path
			: typeof toolResponse.filePath === 'string'
				? toolResponse.filePath
				: undefined;
	let label = filePath ? path.win32.basename(filePath.replace(/\//g, '\\')) : undefined;
	if (!label && typeof toolInput.description === 'string') {
		label = toolInput.description;
	}
	if (!label && typeof toolResponse.description === 'string') {
		label = toolResponse.description;
	}
	if (!label) {
		label = event.task_subject;
	}
	if (label) {
		event.label = label.slice(0, 80);
	}
	if (typeof toolInput.command === 'string') {
		event.is_test = /\b(?:test|vitest|jest|pytest)\b/i.test(toolInput.command);
	}
	return event;
}

async function ensureEventServer(): Promise<string> {
	const workspacePath = currentWorkspacePath();
	if (!workspacePath) {
		throw new Error('Open a workspace folder before setting up Claude Code hooks.');
	}
	if (eventServer && activeWorkspacePath === workspacePath) {
		return workspacePath;
	}
	await eventServer?.dispose();
	eventServer = undefined;
	activeWorkspacePath = undefined;
	eventServer = await startEventServer(workspacePath, onHookEvent);
	activeWorkspacePath = workspacePath;
	output?.appendLine(`Listening for Claude Code events on 127.0.0.1:${eventServer.port}.`);
	return workspacePath;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	output = vscode.window.createOutputChannel('BuilderTown');
	context.subscriptions.push(output);

	const replayFixtures = async (): Promise<void> => {
		const fixturePath = path.join(context.extensionPath, 'test', 'fixtures', 'session-sequence.json');
		const rawEvents = JSON.parse(await fs.readFile(fixturePath, 'utf8')) as unknown;
		if (!Array.isArray(rawEvents)) {
			throw new Error('The BuilderTown fixture sequence is invalid.');
		}
		villageState = createInitialState();
		for (const [index, rawEvent] of rawEvents.entries()) {
			const event = normalizeRecordedEvent(rawEvent, index);
			if (event) {
				villageState = reduceEvent(villageState, event);
				panel?.postSnapshot(villageState);
				await new Promise<void>((resolve) => setTimeout(resolve, reducedReplayDelay(index)));
			}
		}
	};

	const ensurePanel = async (): Promise<BuilderTownPanel> => {
		if (!panel) {
			panel = await BuilderTownPanel.createOrShow(context.extensionUri, {
				getState: () => villageState,
				onInstallHooks: async () => {
					await vscode.commands.executeCommand('builderTown.installHooks');
				},
				onReplay: replayFixtures,
				hooksInstalled: async () => {
					const workspace = currentWorkspacePath();
					return workspace ? hooksInstalled(workspace) : false;
				},
			});
		} else {
			await panel.sendSnapshot();
		}
		return panel;
	};

	const openVillage = vscode.commands.registerCommand('builderTown.openVillage', () => {
		void ensurePanel();
	});

	const mockReplay = vscode.commands.registerCommand('builderTown.mockReplay', async () => {
		await ensurePanel();
		await replayFixtures();
	});

	const installHooksCommand = vscode.commands.registerCommand('builderTown.installHooks', async () => {
		try {
			const workspace = await ensureEventServer();
			const confirmation = await vscode.window.showWarningMessage(
				'BuilderTown will add observational command hooks to this workspace’s Claude Code settings.',
				{ modal: true },
				'Install Hooks',
			);
			if (confirmation !== 'Install Hooks') {
				return;
			}
			await installHooks(workspace, context.extensionPath);
			output?.show(true);
			vscode.window.showInformationMessage('BuilderTown Claude Code hooks installed.');
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			output?.appendLine(`Hook installation failed: ${message}`);
			vscode.window.showErrorMessage(`BuilderTown could not install Claude Code hooks: ${message}`);
		}
	});

	const removeHooksCommand = vscode.commands.registerCommand('builderTown.removeHooks', async () => {
		try {
			const workspace = currentWorkspacePath();
			if (!workspace) {
				throw new Error('Open a workspace folder before removing Claude Code hooks.');
			}
			const confirmation = await vscode.window.showWarningMessage(
				'Remove only BuilderTown entries from this workspace’s Claude Code settings?',
				{ modal: true },
				'Remove Hooks',
			);
			if (confirmation !== 'Remove Hooks') {
				return;
			}
			const removed = await removeHooks(workspace);
			vscode.window.showInformationMessage(
				removed ? 'BuilderTown Claude Code hooks removed.' : 'No BuilderTown hooks were installed in this workspace.',
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			output?.appendLine(`Hook removal failed: ${message}`);
			vscode.window.showErrorMessage(`BuilderTown could not remove Claude Code hooks: ${message}`);
		}
	});

	context.subscriptions.push(openVillage, mockReplay, installHooksCommand, removeHooksCommand);
	if (currentWorkspacePath()) {
		try {
			await ensureEventServer();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			output?.appendLine(`Event server startup failed: ${message}`);
			vscode.window.showErrorMessage(`BuilderTown could not start its event server: ${message}`);
		}
	}
}

export async function deactivate(): Promise<void> {
	await eventServer?.dispose();
	eventServer = undefined;
	activeWorkspacePath = undefined;
	output = undefined;
}
