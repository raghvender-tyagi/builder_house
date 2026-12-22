import * as assert from 'assert';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

import * as vscode from 'vscode';
import { installHooks, removeHooks } from '../installHooks';
import { startEventServer } from '../server';
import type { HookEvent } from '../state/types';

const extensionPath = path.resolve(__dirname, '..', '..');

async function createTempDirectory(): Promise<string> {
	return fs.mkdtemp(path.join(os.tmpdir(), 'buildertown-test-'));
}

function request(
	port: number,
	options: { method?: string; token?: string; body: Buffer | string },
): Promise<number> {
	return new Promise((resolve, reject) => {
		const req = http.request({
			host: '127.0.0.1',
			port,
			path: '/event',
			method: options.method ?? 'POST',
			headers: options.token ? { authorization: `Bearer ${options.token}` } : {},
		}, (response) => {
			response.resume();
			response.on('end', () => resolve(response.statusCode ?? 0));
		});
		req.on('error', reject);
		req.end(options.body);
	});
}

function runForwarder(cwd: string, home: string, payload: unknown): Promise<{ code: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [path.join(extensionPath, 'hook', 'forward.js')], {
			cwd,
			env: { ...process.env, USERPROFILE: home, HOME: home },
			stdio: ['pipe', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => stdout += chunk);
		child.stderr.setEncoding('utf8').on('data', (chunk: string) => stderr += chunk);
		child.on('error', reject);
		child.on('close', (code) => resolve({ code, stdout, stderr }));
		child.stdin.end(JSON.stringify(payload));
	});
}

suite('Extension Test Suite', () => {
	vscode.window.showInformationMessage('Start all tests.');

	test('server authenticates events, enforces the body limit, and removes discovery on dispose', async () => {
		const temp = await createTempDirectory();
		const workspace = path.join(temp, 'workspace');
		const builderTownDirectory = path.join(temp, '.buildertown');
		await fs.mkdir(workspace);
		const received: HookEvent[] = [];
		const server = await startEventServer(workspace, (event) => received.push(event), builderTownDirectory);
		try {
			const discovery = JSON.parse(await fs.readFile(server.discoveryPath, 'utf8'));
			assert.strictEqual(discovery.port, server.port);
			assert.strictEqual(discovery.workspacePath, await fs.realpath(workspace));
			assert.strictEqual(await request(server.port, { body: '{}' }), 401);
			assert.strictEqual(await request(server.port, { method: 'GET', body: '' }), 405);
			assert.strictEqual(await request(server.port, { token: discovery.token, body: '{' }), 400);
			assert.strictEqual(
				await request(server.port, { token: discovery.token, body: Buffer.alloc(1024 * 1024 + 1) }),
				413,
			);
			assert.strictEqual(
				await request(server.port, { token: discovery.token, body: JSON.stringify({ hook_event_name: 'SessionStart' }) }),
				204,
			);
			assert.deepStrictEqual(received.map((event) => event.hook_event_name), ['SessionStart']);
		} finally {
			await server.dispose();
		}
		await assert.rejects(fs.access(server.discoveryPath));
		await fs.rm(temp, { recursive: true, force: true });
	});

	test('forwarder sends only the allowlisted event fields and exits silently', async () => {
		const temp = await createTempDirectory();
		const home = path.join(temp, 'home');
		const workspace = path.join(temp, 'workspace');
		await fs.mkdir(home);
		await fs.mkdir(workspace);
		const received: HookEvent[] = [];
		const server = await startEventServer(workspace, (event) => received.push(event), path.join(home, '.buildertown'));
		try {
			const result = await runForwarder(workspace, home, {
				cwd: workspace,
				hook_event_name: 'PostToolUse',
				session_id: 'session-1',
				agent_type: 'Explore',
				tool_name: 'PowerShell',
				tool_use_id: 'tool-1',
				task_id: 'task-1',
				task_subject: 'Build fixture',
				prompt: 'must not be forwarded',
				tool_input: {
					command: 'npm run test',
					file_path: path.join(workspace, 'tests', 'private.test.ts'),
					old_string: 'private file contents',
				},
				tool_response: {
					agentId: 'agent-1',
					originalFile: 'private output',
				},
			});
			assert.deepStrictEqual(result, { code: 0, stdout: '', stderr: '' });
			assert.deepStrictEqual(received, [{
				hook_event_name: 'PostToolUse',
				session_id: 'session-1',
				agent_id: 'agent-1',
				agent_type: 'Explore',
				tool_name: 'PowerShell',
				tool_use_id: 'tool-1',
				task_id: 'task-1',
				task_subject: 'Build fixture',
				label: 'private.test.ts',
				is_test: true,
			}]);

			await runForwarder(workspace, home, {
				cwd: workspace,
				hook_event_name: 'TaskCreated',
				task_id: 'task-2',
				task_subject: 'T'.repeat(100),
			});
			assert.strictEqual(received[1].task_subject?.length, 80);
			assert.strictEqual(received[1].label?.length, 80);
		} finally {
			await server.dispose();
			await fs.rm(temp, { recursive: true, force: true });
		}
	});

	test('forwarder exits silently when VS Code is closed and no discovery file exists', async () => {
		const temp = await createTempDirectory();
		const home = path.join(temp, 'home');
		const workspace = path.join(temp, 'workspace');
		await fs.mkdir(home);
		await fs.mkdir(workspace);
		try {
			const result = await runForwarder(workspace, home, {
				cwd: workspace,
				hook_event_name: 'SessionStart',
				session_id: 'session-1',
			});
			assert.deepStrictEqual(result, { code: 0, stdout: '', stderr: '' });
		} finally {
			await fs.rm(temp, { recursive: true, force: true });
		}
	});

	test('installer is idempotent and removes only its own hook entries', async () => {
		const temp = await createTempDirectory();
		const workspace = path.join(temp, 'workspace');
		const builderTownDirectory = path.join(temp, '.buildertown');
		const settingsPath = path.join(workspace, '.claude', 'settings.local.json');
		await fs.mkdir(path.dirname(settingsPath), { recursive: true });
		await fs.writeFile(settingsPath, JSON.stringify({
			otherSetting: true,
			hooks: {
				PreToolUse: [{
					matcher: 'Edit',
					hooks: [{ type: 'command', command: 'my-existing-hook' }],
				}],
			},
		}));

		try {
			await installHooks(workspace, extensionPath, builderTownDirectory);
			await installHooks(workspace, extensionPath, builderTownDirectory);
			const installed = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
			assert.strictEqual(installed.otherSetting, true);
			assert.strictEqual(installed.hooks.PreToolUse.length, 2);
			assert.deepStrictEqual(installed.hooks.PreToolUse[0].hooks, [
				{ type: 'command', command: 'my-existing-hook' },
			]);
			assert.strictEqual(installed.hooks.SessionEnd[0].hooks[0].timeout, 1);
			assert.strictEqual(installed.hooks.SessionEnd[0].hooks[0].async, undefined);
			assert.strictEqual(installed.hooks.SessionStart[0].hooks[0].async, true);
			assert.strictEqual(
				await fs.readFile(path.join(builderTownDirectory, 'forward.js'), 'utf8'),
				await fs.readFile(path.join(extensionPath, 'hook', 'forward.js'), 'utf8'),
			);

			assert.strictEqual(await removeHooks(workspace, builderTownDirectory), true);
			const removed = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
			assert.strictEqual(removed.otherSetting, true);
			assert.deepStrictEqual(removed.hooks, {
				PreToolUse: [{
					matcher: 'Edit',
					hooks: [{ type: 'command', command: 'my-existing-hook' }],
				}],
			});
			assert.strictEqual(await removeHooks(workspace, builderTownDirectory), false);
		} finally {
			await fs.rm(temp, { recursive: true, force: true });
		}
	});

	test('installer rejects invalid settings without replacing them', async () => {
		const temp = await createTempDirectory();
		const workspace = path.join(temp, 'workspace');
		const builderTownDirectory = path.join(temp, '.buildertown');
		const settingsPath = path.join(workspace, '.claude', 'settings.local.json');
		await fs.mkdir(path.dirname(settingsPath), { recursive: true });
		await fs.writeFile(settingsPath, '{invalid');
		try {
			await assert.rejects(
				installHooks(workspace, extensionPath, builderTownDirectory),
				/invalid JSON/,
			);
			assert.strictEqual(await fs.readFile(settingsPath, 'utf8'), '{invalid');
			assert.strictEqual(await fs.stat(builderTownDirectory).then(() => true, () => false), false);
		} finally {
			await fs.rm(temp, { recursive: true, force: true });
		}
	});
});
