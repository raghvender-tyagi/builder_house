import Phaser from 'phaser';
import type { BuilderTownState, Builder, ConstructionTask, VillageSession } from '../src/state/types';

declare const acquireVsCodeApi: () => {
	postMessage(message: unknown): void;
};

const vscode = acquireVsCodeApi();
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let latestState: BuilderTownState = { sessions: [] };
let hooksInstalled = false;
let game: Phaser.Game | undefined;
let sceneReference: VillageScene | undefined;

function currentSession(state: BuilderTownState): VillageSession | undefined {
	const active = state.sessions.filter((session) => session.status === 'active');
	const sessions = active.length > 0 ? active : state.sessions;
	return sessions
		.slice()
		.sort((left, right) => right.updatedAt - left.updatedAt)[0];
}

class VillageScene extends Phaser.Scene {
	private renderedSessionId = '';

	constructor() {
		super('Village');
		sceneReference = this;
	}

	create(): void {
		this.drawLatest();
	}

	public drawLatest(): void {
		this.cameras.main.setBackgroundColor('#1e3328');
		this.children.removeAll(true);

		const session = currentSession(latestState);
		this.drawGround();
		this.drawTownHall();
		this.drawTasks(session?.tasks ?? []);
		this.drawBuilders(session?.builders ?? []);
		this.drawStatus(session);
		this.renderedSessionId = session?.id ?? '';
	}

	private drawGround(): void {
		const graphics = this.add.graphics();
		graphics.fillStyle(0x2f5138, 1);
		graphics.fillRect(0, 0, 960, 600);
		graphics.lineStyle(2, 0x3d6545, 1);
		for (let x = 40; x < 960; x += 80) {
			graphics.lineBetween(x, 0, x, 600);
		}
		for (let y = 40; y < 600; y += 80) {
			graphics.lineBetween(0, y, 960, y);
		}
	}

	private drawTownHall(): void {
		const x = 480;
		const y = 132;
		const graphics = this.add.graphics();
		graphics.fillStyle(0xc89b60, 1);
		graphics.fillRect(x - 58, y - 34, 116, 68);
		graphics.fillStyle(0x7a3e32, 1);
		graphics.fillTriangle(x - 74, y - 34, x + 74, y - 34, x, y - 82);
		graphics.lineStyle(3, 0xf5dfa7, 1);
		graphics.strokeRect(x - 58, y - 34, 116, 68);
		this.add.text(x, y + 46, 'Town Hall', {
			color: '#f7f2df',
			fontSize: '18px',
			fontStyle: 'bold',
			align: 'center',
		}).setOrigin(0.5);
	}

	private drawTasks(tasks: ConstructionTask[]): void {
		const visibleTasks = tasks.slice(0, 8);
		visibleTasks.forEach((task, index) => {
			const column = index % 4;
			const row = Math.floor(index / 4);
			const x = 190 + column * 195;
			const y = 260 + row * 130;
			const complete = task.status === 'complete';
			const graphics = this.add.graphics();
			graphics.fillStyle(complete ? 0x67a76f : 0x9b7b50, 1);
			graphics.fillRoundedRect(x - 62, y - 42, 124, 84, 10);
			graphics.lineStyle(3, complete ? 0xc3e2a4 : 0xd8bd82, 1);
			graphics.strokeRoundedRect(x - 62, y - 42, 124, 84, 10);
			if (!complete) {
				graphics.fillStyle(0xd1b47c, 1);
				graphics.fillRect(x - 38, y - 54, 76, 12);
				graphics.fillStyle(0x604a35, 1);
				graphics.fillRect(x - 38, y - 54, 76, 12);
			}
			const title = task.title.length > 18 ? `${task.title.slice(0, 17)}…` : task.title;
			this.add.text(x, y + 4, title, {
				color: '#f8f4e7',
				fontSize: '12px',
				align: 'center',
				wordWrap: { width: 112 },
			}).setOrigin(0.5);
			this.add.text(x, y + 52, complete ? 'Complete' : 'Building', {
				color: complete ? '#c6e5a9' : '#d9bc86',
				fontSize: '11px',
			}).setOrigin(0.5);
		});
		if (tasks.length > 8) {
			this.add.text(480, 540, `${tasks.length - 8} tasks queued`, {
				color: '#d9cda9',
				fontSize: '13px',
			}).setOrigin(0.5);
		}
	}

	private drawBuilders(builders: Builder[]): void {
		const visibleBuilders = builders.slice(0, 9);
		const main = visibleBuilders.find((builder) => builder.id === 'main');
		if (main) {
			this.drawBuilder(main, 480, 205, true);
		}
		const subagents = visibleBuilders.filter((builder) => builder.id !== 'main').slice(0, 8);
		subagents.forEach((builder, index) => {
			const column = index % 4;
			const row = Math.floor(index / 4);
			const x = 190 + column * 195;
			const y = 430 + row * 80;
			this.drawBuilder(builder, x, y, false);
		});
		if (builders.length > 9) {
			this.add.text(800, 540, `${builders.length - 9} builders queued`, {
				color: '#d9cda9',
				fontSize: '13px',
			}).setOrigin(0.5);
		}
	}

	private drawBuilder(builder: Builder, x: number, y: number, isMain: boolean): void {
		const statusColors: Record<string, number> = {
			idle: 0x8eb0a1,
			planning: 0x72a2bf,
			working: 0xd6ad70,
			building: 0xe4a86f,
			testing: 0x72c2a6,
			waiting: 0xe1cf72,
			error: 0xc96161,
			left: 0x777777,
		};
		const container = this.add.container(x, y);
		const shadow = this.add.ellipse(0, 24, 34, 10, 0x132019, 0.6);
		const body = this.add.rectangle(0, 4, isMain ? 30 : 24, isMain ? 38 : 32, statusColors[builder.status] ?? 0x8eb0a1);
		const head = this.add.circle(0, -20, isMain ? 12 : 10, 0xf1c79f);
		const hat = this.add.rectangle(0, -30, isMain ? 24 : 20, 5, 0xf0d48a);
		container.add([shadow, body, head, hat]);
		container.setSize(44, 64);
		container.setInteractive();
		container.on('pointerdown', () => showBuilderDetails(builder));
		container.on('pointerover', () => container.setScale(1.08));
		container.on('pointerout', () => container.setScale(1));

		const shortType = builder.type.length > 10 ? `${builder.type.slice(0, 9)}…` : builder.type;
		const label = this.add.text(x, y + 44, `${isMain ? 'Main' : shortType}${builder.hasError ? ' !' : ''}`, {
			color: builder.status === 'left' ? '#9e9e9e' : '#fffaf0',
			fontSize: '11px',
		}).setOrigin(0.5);
		if (!reducedMotion && builder.status !== 'idle' && builder.status !== 'left') {
			this.tweens.add({
				targets: container,
				y: y - 4,
				duration: 700,
				yoyo: true,
				repeat: -1,
				ease: 'Sine.easeInOut',
			});
		}
		void label;
	}

	private drawStatus(session: VillageSession | undefined): void {
		if (hooksInstalled) {
			return;
		}
		const button = this.add.rectangle(480, 568, 188, 38, 0xd19a57, 1)
			.setInteractive()
			.setStrokeStyle(2, 0xf5dda9);
		this.add.text(480, 568, 'Set up Claude Code hooks', {
			color: '#17261f',
			fontSize: '13px',
			fontStyle: 'bold',
		}).setOrigin(0.5);
		button.on('pointerdown', () => vscode.postMessage({ type: 'installHooks' }));
		void session;
	}
}

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#039;');
}

function ensureOverlay(): void {
	const existing = document.getElementById('buildertown-overlay');
	if (existing) {
		return;
	}
	const overlay = document.createElement('div');
	overlay.id = 'buildertown-overlay';
	overlay.style.cssText = 'position:absolute;left:12px;top:12px;width:260px;max-height:calc(100% - 24px);z-index:10;color:#fffaf0;font:12px system-ui;';
	overlay.innerHTML = `
		<div id="builder-details" style="padding:10px;margin-bottom:8px;border-radius:8px;background:rgba(13,29,21,.92);border:1px solid rgba(220,205,161,.35);min-height:48px">Select a builder</div>
		<div id="builder-feed" style="padding:10px;border-radius:8px;background:rgba(13,29,21,.92);border:1px solid rgba(220,205,161,.35);max-height:250px;overflow:auto"></div>
		<button id="mock-replay" style="margin-top:8px;padding:7px 10px;border:0;border-radius:6px;background:#d9b77d;color:#17261f;font-weight:700;cursor:pointer">Replay fixtures</button>
	`;
	document.body.appendChild(overlay);
	document.getElementById('mock-replay')?.addEventListener('click', () => {
		vscode.postMessage({ type: 'replay' });
	});
}

function showBuilderDetails(builder: Builder): void {
	const details = document.getElementById('builder-details');
	if (!details) {
		return;
	}
	details.innerHTML = `<strong>${escapeHtml(builder.type)}</strong><br>Status: ${escapeHtml(builder.status)}<br>Label: ${escapeHtml(builder.label ?? 'None')}`;
}

function renderFeed(state: BuilderTownState): void {
	const feed = document.getElementById('builder-feed');
	if (!feed) {
		return;
	}
	const session = currentSession(state);
	const events = session?.recentEvents.slice().reverse().slice(0, 20) ?? [];
	feed.innerHTML = events.length === 0
		? 'No Claude activity yet.'
		: events.map((event) => {
			const label = event.label ? ` — ${escapeHtml(event.label)}` : '';
			return `<div style="padding:3px 0;border-bottom:1px solid rgba(220,205,161,.12)">${escapeHtml(event.hook_event_name)}${label}</div>`;
		}).join('');
}

window.addEventListener('message', (event: MessageEvent) => {
	const message = event.data as {
		type?: string;
		state?: BuilderTownState;
		hooksInstalled?: boolean;
	};
	if (message.type !== 'snapshot' || !message.state) {
		return;
	}
	latestState = message.state;
	hooksInstalled = message.hooksInstalled === true;
	ensureOverlay();
	renderFeed(latestState);
	if (sceneReference) {
		sceneReference.drawLatest();
	}
});

document.addEventListener('visibilitychange', () => {
	if (!game) {
		return;
	}
	if (document.hidden) {
		game.loop.sleep();
	} else {
		game.loop.wake();
	}
});

ensureOverlay();
game = new Phaser.Game({
	type: Phaser.AUTO,
	parent: 'game',
	width: 960,
	height: 600,
	banner: false,
	audio: { noAudio: true },
	scale: {
		mode: Phaser.Scale.RESIZE,
		autoCenter: Phaser.Scale.CENTER_BOTH,
		width: 960,
		height: 600,
	},
	scene: VillageScene,
});

vscode.postMessage({
	type: 'ready',
	reducedMotion,
});
