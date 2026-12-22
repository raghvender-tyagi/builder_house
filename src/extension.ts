import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext): void {
	const openVillage = vscode.commands.registerCommand('builderTown.openVillage', () => {
		vscode.window.showInformationMessage('BuilderTown: Village view will be available in Milestone 4.');
	});

	const installHooks = vscode.commands.registerCommand('builderTown.installHooks', () => {
		vscode.window.showInformationMessage('BuilderTown: Hook installer will be available in Milestone 2.');
	});

	const removeHooks = vscode.commands.registerCommand('builderTown.removeHooks', () => {
		vscode.window.showInformationMessage('BuilderTown: Hook remover will be available in Milestone 2.');
	});

	context.subscriptions.push(openVillage, installHooks, removeHooks);
}

export function deactivate(): void {}
