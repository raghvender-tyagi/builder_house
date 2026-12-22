import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import type { BuilderTownState } from './state/types';

interface PanelDependencies {
	getState: () => BuilderTownState;
	onInstallHooks: () => Promise<void>;
	onReplay: () => Promise<void>;
	hooksInstalled: () => Promise<boolean>;
}

export class BuilderTownPanel {
	public static readonly viewType = 'builderTown.village';
	private static current: BuilderTownPanel | undefined;

	private readonly panel: vscode.WebviewPanel;
	private readonly dependencies: PanelDependencies;
	private readonly extensionUri: vscode.Uri;
	private disposed = false;
	private reducedMotion = false;

	private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri, dependencies: PanelDependencies) {
		this.panel = panel;
		this.extensionUri = extensionUri;
		this.dependencies = dependencies;
		this.panel.webview.options = {
			enableScripts: true,
			localResourceRoots: [
				vscode.Uri.joinPath(extensionUri, 'dist'),
				vscode.Uri.joinPath(extensionUri, 'media'),
			],
		};
		this.panel.webview.html = this.getHtml();
		this.panel.onDidDispose(() => this.dispose(), null, []);
		this.panel.webview.onDidReceiveMessage(async (message: unknown) => {
			if (!isRecord(message)) {
				return;
			}
			if (message.type === 'ready') {
				this.reducedMotion = message.reducedMotion === true;
				await this.sendSnapshot();
			} else if (message.type === 'installHooks') {
				await this.dependencies.onInstallHooks();
				await this.sendSnapshot();
			} else if (message.type === 'replay') {
				await this.dependencies.onReplay();
			}
		}, null, []);
	}

	public static async createOrShow(extensionUri: vscode.Uri, dependencies: PanelDependencies): Promise<BuilderTownPanel> {
		if (BuilderTownPanel.current) {
			BuilderTownPanel.current.panel.reveal(vscode.ViewColumn.One);
			await BuilderTownPanel.current.sendSnapshot();
			return BuilderTownPanel.current;
		}
		const panel = vscode.window.createWebviewPanel(
			BuilderTownPanel.viewType,
			'BuilderTown',
			vscode.ViewColumn.One,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
			},
		);
		const village = new BuilderTownPanel(panel, extensionUri, dependencies);
		village.panel.webview.html = village.getHtml();
		BuilderTownPanel.current = village;
		return village;
	}

	public postSnapshot(state = this.dependencies.getState(), hooksInstalled = false): void {
		if (this.disposed) {
			return;
		}
		void this.dependencies.hooksInstalled().then((installed) => {
			if (this.disposed) {
				return;
			}
			void this.panel.webview.postMessage({
				type: 'snapshot',
				state,
				hooksInstalled: hooksInstalled || installed,
				reducedMotion: this.reducedMotion,
			});
		});
	}

	public async sendSnapshot(): Promise<void> {
		const [installed] = await Promise.all([this.dependencies.hooksInstalled()]);
		if (this.disposed) {
			return;
		}
		await this.panel.webview.postMessage({
			type: 'snapshot',
			state: this.dependencies.getState(),
			hooksInstalled: installed,
			reducedMotion: this.reducedMotion,
		});
	}

	private dispose(): void {
		this.disposed = true;
		if (BuilderTownPanel.current === this) {
			BuilderTownPanel.current = undefined;
		}
	}

	private getHtml(): string {
		const nonce = crypto.randomBytes(16).toString('base64');
		const scriptUri = this.panel.webview.asWebviewUri(
			vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'),
		);
		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${this.panel.webview.cspSource} https: data:; style-src ${this.panel.webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}' ${this.panel.webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">
html, body, #game { width: 100%; height: 100%; margin: 0; overflow: hidden; }
body { background: #16251f; color: #f7f2df; font-family: system-ui, sans-serif; }
#game canvas { display: block; }
</style>
</head>
<body>
<div id="game"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
