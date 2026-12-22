import * as vscode from 'vscode';
import { installHooks, removeHooks } from './installHooks';
import { startEventServer, type EventServer } from './server';
import type { HookEvent } from './state/types';

let eventServer: EventServer | undefined;
let output: vscode.OutputChannel | undefined;
let activeWorkspacePath: string | undefined;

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
	eventServer = await startEventServer(workspacePath, logEvent);
	activeWorkspacePath = workspacePath;
	output?.appendLine(`Listening for Claude Code events on 127.0.0.1:${eventServer.port}.`);
	return workspacePath;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	output = vscode.window.createOutputChannel('BuilderTown');
	context.subscriptions.push(output);

	const openVillage = vscode.commands.registerCommand('builderTown.openVillage', () => {
		vscode.window.showInformationMessage('BuilderTown: Village view will be available in Milestone 4.');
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

	context.subscriptions.push(openVillage, installHooksCommand, removeHooksCommand);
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
