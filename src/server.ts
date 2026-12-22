import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';

export interface HookEvent {
	hook_event_name: string;
	session_id?: string;
	agent_id?: string;
	agent_type?: string;
	tool_name?: string;
	tool_use_id?: string;
	task_id?: string;
	task_subject?: string;
	label?: string;
	is_test?: boolean;
}

interface ServerDiscovery {
	port: number;
	token: string;
	workspacePath: string;
}

export interface EventServer {
	discoveryPath: string;
	port: number;
	dispose(): Promise<void>;
}

const MAX_BODY_BYTES = 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bounded(value: string): string {
	return value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80);
}

function parseHookEvent(value: Record<string, unknown>): HookEvent | undefined {
	if (typeof value.hook_event_name !== 'string') {
		return undefined;
	}
	const event: HookEvent = { hook_event_name: bounded(value.hook_event_name) };
	for (const field of ['session_id', 'agent_id', 'agent_type', 'tool_name', 'tool_use_id', 'task_id'] as const) {
		if (typeof value[field] === 'string') {
			event[field] = bounded(value[field]);
		}
	}
	for (const field of ['task_subject', 'label'] as const) {
		if (typeof value[field] === 'string') {
			event[field] = bounded(value[field]);
		}
	}
	if (typeof value.is_test === 'boolean') {
		event.is_test = value.is_test;
	}
	return event;
}

function workspaceKey(workspacePath: string): string {
	const normalized = path.resolve(workspacePath).replace(/[\\/]+$/, '');
	return crypto.createHash('sha256')
		.update(process.platform === 'win32' ? normalized.toLowerCase() : normalized)
		.digest('hex');
}

function readRequestBody(request: http.IncomingMessage, response: http.ServerResponse): Promise<Buffer | undefined> {
	return new Promise((resolve) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let tooLarge = false;

		request.on('data', (chunk: Buffer) => {
			if (tooLarge) {
				return;
			}
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				tooLarge = true;
				response.writeHead(413).end();
				chunks.length = 0;
				return;
			}
			chunks.push(chunk);
		});
		request.on('end', () => resolve(tooLarge ? undefined : Buffer.concat(chunks)));
		request.on('error', () => resolve(undefined));
	});
}

export async function startEventServer(
	workspacePath: string,
	onEvent: (event: HookEvent) => void,
	builderTownDirectory = path.join(os.homedir(), '.buildertown'),
): Promise<EventServer> {
	const resolvedWorkspacePath = await fs.realpath(workspacePath);
	const token = crypto.randomBytes(32).toString('hex');
	const server = http.createServer((request, response) => {
		if (request.method !== 'POST' || request.url !== '/event') {
			response.writeHead(request.method === 'POST' ? 404 : 405).end();
			return;
		}

		if (request.headers.authorization !== `Bearer ${token}`) {
			response.writeHead(401).end();
			return;
		}

		void readRequestBody(request, response).then((body) => {
			if (!body || response.writableEnded) {
				return;
			}
			let value: unknown;
			try {
				value = JSON.parse(body.toString('utf8'));
			} catch {
				response.writeHead(400).end();
				return;
			}
			if (!isRecord(value)) {
				response.writeHead(400).end();
				return;
			}
			const event = parseHookEvent(value);
			if (!event) {
				response.writeHead(400).end();
				return;
			}
			try {
				onEvent(event);
				response.writeHead(204).end();
			} catch {
				response.writeHead(500).end();
			}
		});
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			server.removeListener('error', reject);
			resolve();
		});
	});

	const address = server.address();
	if (!address || typeof address === 'string') {
		await new Promise<void>((resolve) => server.close(() => resolve()));
		throw new Error('BuilderTown event server did not bind to a TCP port.');
	}

	const serverDirectory = path.join(builderTownDirectory, 'servers');
	const discoveryPath = path.join(serverDirectory, `${workspaceKey(resolvedWorkspacePath)}.json`);
	const discovery: ServerDiscovery = {
		port: address.port,
		token,
		workspacePath: resolvedWorkspacePath,
	};
	const temporaryPath = `${discoveryPath}.${crypto.randomBytes(8).toString('hex')}.tmp`;
	try {
		await fs.mkdir(serverDirectory, { recursive: true, mode: 0o700 });
		await fs.writeFile(temporaryPath, `${JSON.stringify(discovery)}\n`, { mode: 0o600 });
		await fs.rename(temporaryPath, discoveryPath);
	} catch (error) {
		await fs.rm(temporaryPath, { force: true });
		await new Promise<void>((resolve) => server.close(() => resolve()));
		throw error;
	}

	let disposed = false;
	return {
		discoveryPath,
		port: address.port,
		async dispose() {
			if (disposed) {
				return;
			}
			disposed = true;
			try {
				const current = JSON.parse(await fs.readFile(discoveryPath, 'utf8')) as ServerDiscovery;
				if (current.token === token) {
					await fs.rm(discoveryPath, { force: true });
				}
			} catch (error) {
				if (!isRecord(error) || error.code !== 'ENOENT') {
					throw error;
				}
			} finally {
				await new Promise<void>((resolve, reject) => {
					server.close((error) => error ? reject(error) : resolve());
				});
			}
		},
	};
}
