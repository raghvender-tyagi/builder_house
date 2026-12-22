import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

const HOOK_EVENTS = [
	'SessionStart',
	'UserPromptSubmit',
	'PreToolUse',
	'PermissionRequest',
	'PostToolUse',
	'PostToolUseFailure',
	'SubagentStart',
	'SubagentStop',
	'TaskCreated',
	'TaskCompleted',
	'Stop',
	'StopFailure',
	'Interrupt',
	'SessionEnd',
] as const;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownedHandler(value: unknown, forwarderPath: string): boolean {
	if (!isRecord(value) || value.type !== 'command' || value.command !== 'node' || !Array.isArray(value.args)) {
		return false;
	}
	return value.args.length === 1 && value.args[0] === forwarderPath;
}

function parseSettings(contents: string): JsonRecord {
	let parsed: unknown;
	try {
		parsed = JSON.parse(contents);
	} catch (error) {
		throw new Error(`Claude Code settings contain invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!isRecord(parsed)) {
		throw new Error('Claude Code settings must contain a JSON object.');
	}
	if (parsed.hooks !== undefined && !isRecord(parsed.hooks)) {
		throw new Error('Claude Code settings "hooks" property must be an object.');
	}
	return parsed;
}

async function writeSettings(settingsPath: string, settings: JsonRecord): Promise<void> {
	const temporaryPath = `${settingsPath}.${process.pid}.${Date.now()}.tmp`;
	try {
		await fs.writeFile(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
		await fs.rename(temporaryPath, settingsPath);
	} catch (error) {
		await fs.rm(temporaryPath, { force: true });
		throw error;
	}
}

async function readSettings(settingsPath: string): Promise<JsonRecord> {
	try {
		return parseSettings(await fs.readFile(settingsPath, 'utf8'));
	} catch (error) {
		if (isRecord(error) && error.code === 'ENOENT') {
			return {};
		}
		throw error;
	}
}

export function getBuilderTownHome(): string {
	return path.join(os.homedir(), '.buildertown');
}

export async function installHooks(
	workspacePath: string,
	extensionPath: string,
	builderTownDirectory = getBuilderTownHome(),
): Promise<void> {
	const settingsPath = path.join(workspacePath, '.claude', 'settings.local.json');
	const forwarderPath = path.join(builderTownDirectory, 'forward.js');
	const settings = await readSettings(settingsPath);
	const hooks = (settings.hooks ??= {}) as JsonRecord;
	const additions: Array<{ event: typeof HOOK_EVENTS[number]; group: JsonRecord }> = [];

	for (const event of HOOK_EVENTS) {
		const groups = hooks[event];
		if (groups !== undefined && !Array.isArray(groups)) {
			throw new Error(`Claude Code settings "hooks.${event}" property must be an array.`);
		}
		const eventGroups = (groups ?? []) as unknown[];
		if (eventGroups.some((group) => isRecord(group)
			&& Array.isArray(group.hooks)
			&& group.hooks.some((handler) => ownedHandler(handler, forwarderPath)))) {
			continue;
		}

		const handler: JsonRecord = {
			type: 'command',
			command: 'node',
			args: [forwarderPath],
		};
		if (event === 'SessionEnd') {
			handler.timeout = 1;
		} else {
			handler.async = true;
			handler.timeout = 5;
		}
		additions.push({ event, group: { hooks: [handler] } });
	}

	await fs.mkdir(builderTownDirectory, { recursive: true, mode: 0o700 });
	const temporaryForwarderPath = `${forwarderPath}.${process.pid}.${Date.now()}.tmp`;
	try {
		await fs.copyFile(path.join(extensionPath, 'hook', 'forward.js'), temporaryForwarderPath);
		await fs.rename(temporaryForwarderPath, forwarderPath);
	} catch (error) {
		await fs.rm(temporaryForwarderPath, { force: true });
		throw error;
	}

	if (additions.length > 0) {
		await fs.mkdir(path.dirname(settingsPath), { recursive: true });
		for (const { event, group } of additions) {
			const eventGroups = (hooks[event] ??= []) as unknown[];
			eventGroups.push(group);
		}
		await writeSettings(settingsPath, settings);
	}
}

export async function removeHooks(
	workspacePath: string,
	builderTownDirectory = getBuilderTownHome(),
): Promise<boolean> {
	const settingsPath = path.join(workspacePath, '.claude', 'settings.local.json');
	const settings = await readSettings(settingsPath);
	if (settings.hooks === undefined) {
		return false;
	}
	if (!isRecord(settings.hooks)) {
		throw new Error('Claude Code settings "hooks" property must be an object.');
	}

	const forwarderPath = path.join(builderTownDirectory, 'forward.js');
	let changed = false;
	for (const event of HOOK_EVENTS) {
		const groups = settings.hooks[event];
		if (groups === undefined) {
			continue;
		}
		if (!Array.isArray(groups)) {
			throw new Error(`Claude Code settings "hooks.${event}" property must be an array.`);
		}
		const updatedGroups: unknown[] = [];
		for (const group of groups) {
			if (!isRecord(group) || !Array.isArray(group.hooks)) {
				updatedGroups.push(group);
				continue;
			}
			const updatedHandlers = group.hooks.filter((handler) => !ownedHandler(handler, forwarderPath));
			if (updatedHandlers.length === group.hooks.length) {
				updatedGroups.push(group);
				continue;
			}
			changed = true;
			if (updatedHandlers.length > 0) {
				updatedGroups.push({ ...group, hooks: updatedHandlers });
			} else if (Object.keys(group).some((key) => key !== 'hooks')) {
				updatedGroups.push({ ...group, hooks: updatedHandlers });
			}
		}
		if (updatedGroups.length > 0) {
			settings.hooks[event] = updatedGroups;
		} else if (groups.length > 0) {
			delete settings.hooks[event];
		}
	}

	if (changed) {
		await writeSettings(settingsPath, settings);
	}
	return changed;
}
