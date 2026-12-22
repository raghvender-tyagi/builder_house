'use strict';

const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const MAX_STDIN_BYTES = 5 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 500;

function isRecord(value) {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value) {
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function bounded(value) {
	return value ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80) : undefined;
}

function basename(value) {
	if (typeof value !== 'string' || value.length === 0) {
		return undefined;
	}
	return path.win32.basename(value.replace(/\//g, '\\'));
}

function workspaceContains(root, cwd) {
	const resolvedRoot = path.resolve(root);
	const resolvedCwd = path.resolve(cwd);
	const relative = path.relative(resolvedRoot, resolvedCwd);
	return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function findServer(cwd) {
	const directory = path.join(os.homedir(), '.buildertown', 'servers');
	let files;
	try {
		files = await fs.readdir(directory);
	} catch {
		return undefined;
	}

	const matches = [];
	for (const file of files) {
		if (!file.endsWith('.json')) {
			continue;
		}
		try {
			const server = JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'));
			if (isRecord(server)
				&& Number.isInteger(server.port)
				&& server.port > 0
				&& server.port <= 65535
				&& typeof server.token === 'string'
				&& typeof server.workspacePath === 'string'
				&& workspaceContains(server.workspacePath, cwd)) {
				matches.push(server);
			}
		} catch {
			// A stale or concurrently replaced discovery file is ignored.
		}
	}
	matches.sort((left, right) => right.workspacePath.length - left.workspacePath.length);
	return matches[0];
}

function readStdin() {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		process.stdin.on('data', (chunk) => {
			size += chunk.length;
			if (size > MAX_STDIN_BYTES) {
				reject(new Error('Hook input exceeded the size limit.'));
				process.stdin.destroy();
				return;
			}
			chunks.push(chunk);
		});
		process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		process.stdin.on('error', reject);
	});
}

function makeEvent(input) {
	const hookEventName = stringValue(input.hook_event_name);
	if (!hookEventName) {
		return undefined;
	}

	const event = { hook_event_name: hookEventName };
	for (const field of ['session_id', 'agent_id', 'agent_type', 'tool_name', 'tool_use_id', 'task_id']) {
		const value = stringValue(input[field]);
		if (value) {
			event[field] = bounded(value);
		}
	}

	const taskSubject = bounded(stringValue(input.task_subject));
	if (taskSubject) {
		event.task_subject = taskSubject;
	}

	const toolInput = isRecord(input.tool_input) ? input.tool_input : {};
	const toolResponse = isRecord(input.tool_response) ? input.tool_response : {};
	const agentId = stringValue(toolResponse.agentId);
	if (!event.agent_id && agentId) {
		event.agent_id = bounded(agentId);
	}

	const fileLabel = basename(toolInput.file_path || toolInput.path || toolResponse.filePath);
	const description = stringValue(toolInput.description) || stringValue(toolResponse.description);
	const label = bounded(fileLabel || description || taskSubject);
	if (label) {
		event.label = label;
	}

	const command = stringValue(toolInput.command);
	if (command) {
		event.is_test = /\b(?:test|vitest|jest|pytest)\b/i.test(command);
	}
	return event;
}

function sendEvent(server, event) {
	return new Promise((resolve) => {
		const body = Buffer.from(JSON.stringify(event));
		const request = http.request({
			host: '127.0.0.1',
			port: server.port,
			path: '/event',
			method: 'POST',
			headers: {
				authorization: `Bearer ${server.token}`,
				'content-type': 'application/json',
				'content-length': body.length,
			},
		}, (response) => {
			response.resume();
			response.on('end', resolve);
		});
		const timeout = setTimeout(() => request.destroy(), REQUEST_TIMEOUT_MS);
		timeout.unref();
		request.on('close', () => clearTimeout(timeout));
		request.on('error', resolve);
		request.end(body);
	});
}

async function main() {
	let raw;
	try {
		raw = await readStdin();
	} catch {
		return;
	}
	let input;
	try {
		input = JSON.parse(raw);
	} catch {
		return;
	}
	if (!isRecord(input) || typeof input.cwd !== 'string') {
		return;
	}
	const event = makeEvent(input);
	if (!event) {
		return;
	}
	const server = await findServer(input.cwd);
	if (server) {
		await sendEvent(server, event);
	}
}

main().catch(() => {});
