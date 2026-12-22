import * as assert from 'assert';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createInitialState, reduceEvent, markIdleBuilders, BUILDER_IDLE_TIMEOUT_MS } from '../state/reducer';
import type { BuilderTownState, TimedHookEvent, VillageSession } from '../state/types';

const fixturesPath = path.resolve(__dirname, '..', '..', 'test', 'fixtures');

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function normalizeFixture(value: unknown, index: number): TimedHookEvent {
	assert.ok(isRecord(value), 'Fixture event must be an object.');
	const raw = value as Record<string, unknown>;
	assert.strictEqual(typeof raw.hook_event_name, 'string');
	assert.strictEqual(typeof raw.session_id, 'string');

	const event: TimedHookEvent = {
		hook_event_name: raw.hook_event_name as string,
		session_id: raw.session_id as string,
		receivedAt: (index + 1) * 1000,
	};
	for (const field of ['agent_id', 'agent_type', 'tool_name', 'tool_use_id', 'task_id'] as const) {
		const item = stringField(raw[field]);
		if (item) {
			event[field] = item;
		}
	}
	const taskSubject = stringField(raw.task_subject);
	if (taskSubject) {
		event.task_subject = taskSubject;
	}

	const toolInput = isRecord(raw.tool_input) ? raw.tool_input : {};
	const toolResponse = isRecord(raw.tool_response) ? raw.tool_response : {};
	const responseAgentId = stringField(toolResponse.agentId);
	if (!event.agent_id && responseAgentId) {
		event.agent_id = responseAgentId;
	}
	const filePath = stringField(toolInput.file_path) || stringField(toolInput.path) || stringField(toolResponse.filePath);
	const fileLabel = filePath ? path.win32.basename(filePath.replace(/\//g, '\\')) : undefined;
	const description = stringField(toolInput.description) || stringField(toolResponse.description);
	const label = fileLabel || description || taskSubject;
	if (label) {
		event.label = label.slice(0, 80);
	}
	const command = stringField(toolInput.command);
	if (command) {
		event.is_test = /\b(?:test|vitest|jest|pytest)\b/i.test(command);
	}
	return event;
}

async function loadSequence(): Promise<TimedHookEvent[]> {
	const sequence = JSON.parse(await fs.readFile(path.join(fixturesPath, 'session-sequence.json'), 'utf8')) as unknown;
	assert.ok(Array.isArray(sequence));
	return sequence.map((event, index) => normalizeFixture(event, index));
}

function replay(events: readonly TimedHookEvent[]): BuilderTownState {
	return events.reduce(reduceEvent, createInitialState());
}

function deterministicShuffle<T>(items: readonly T[]): T[] {
	const shuffled = [...items];
	let seed = 41;
	for (let index = shuffled.length - 1; index > 0; index--) {
		seed = (seed * 48271) % 2147483647;
		const other = seed % (index + 1);
		[shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
	}
	return shuffled;
}

function onlySession(state: BuilderTownState): VillageSession {
	assert.strictEqual(state.sessions.length, 1);
	return state.sessions[0];
}

function event(
	hook_event_name: string,
	receivedAt: number,
	fields: Partial<TimedHookEvent> = {},
): TimedHookEvent {
	return {
		hook_event_name,
		session_id: 'session-test',
		receivedAt,
		...fields,
	};
}

suite('State reducer', () => {
	test('replays the recorded session and a shuffled parallel-subagent sequence consistently', async () => {
		const sequence = await loadSequence();
		const orderedState = replay(sequence);
		const shuffledMiddle = deterministicShuffle(sequence.slice(1, -1));
		const shuffledState = replay([sequence[0], ...shuffledMiddle, sequence[sequence.length - 1]]);
		assert.deepStrictEqual(shuffledState, orderedState);

		const session = onlySession(orderedState);
		assert.strictEqual(session.status, 'resting');
		assert.strictEqual(session.builders.length, 3);
		assert.strictEqual(session.builders[0].id, 'main');
		assert.strictEqual(session.builders[0].status, 'idle');
		assert.deepStrictEqual(
			session.builders.slice(1).map((builder) => builder.status),
			['left', 'left'],
		);
		assert.ok(session.builders.slice(1).every((builder) => Boolean(builder.label)));
		assert.deepStrictEqual(
			session.tasks.map((task) => [task.id, task.status]),
			[['1', 'complete'], ['2', 'complete']],
		);
		assert.strictEqual(session.recentEvents.length, 20);
		assert.strictEqual(session.recentEvents[19].hook_event_name, 'SessionEnd');
		assert.ok(!JSON.stringify(orderedState).includes('task_description'));
		assert.ok(!JSON.stringify(orderedState).includes('tool_input'));
	});

	test('creates unknown builders on demand and ignores activity after they leave', () => {
		let state = createInitialState();
		state = reduceEvent(state, event('PreToolUse', 100, {
			agent_id: 'agent-late',
			agent_type: 'Explore',
			tool_name: 'Edit',
		}));
		let session = onlySession(state);
		assert.strictEqual(session.builders.length, 1);
		assert.strictEqual(session.builders[0].id, 'session-test:agent-late');
		assert.strictEqual(session.builders[0].status, 'building');

		state = reduceEvent(state, event('SubagentStop', 200, {
			agent_id: 'agent-late',
			agent_type: 'Explore',
		}));
		session = onlySession(state);
		assert.strictEqual(session.builders[0].status, 'left');
		const stoppedState = state;
		state = reduceEvent(state, event('PreToolUse', 300, {
			agent_id: 'agent-late',
			tool_name: 'Write',
		}));
		assert.strictEqual(state, stoppedState);
	});

	test('maps tool activity to builder states', () => {
		const cases: Array<{ tool_name: string; is_test?: boolean; status: string }> = [
			{ tool_name: 'Read', status: 'planning' },
			{ tool_name: 'ToolSearch', status: 'planning' },
			{ tool_name: 'Edit', status: 'building' },
			{ tool_name: 'Write', status: 'building' },
			{ tool_name: 'PowerShell', is_test: true, status: 'testing' },
			{ tool_name: 'PowerShell', status: 'working' },
		];
		for (const [index, item] of cases.entries()) {
			const state = reduceEvent(createInitialState(), event('PreToolUse', index + 1, item));
			assert.strictEqual(onlySession(state).builders[0].status, item.status);
		}
	});

	test('handles out-of-order task completion without duplicate or reopened tasks', () => {
		let state = createInitialState();
		state = reduceEvent(state, event('TaskCompleted', 200, {
			task_id: 'task-1',
			task_subject: 'Finish tests',
		}));
		state = reduceEvent(state, event('TaskCreated', 100, {
			task_id: 'task-1',
			task_subject: 'Finish tests',
		}));
		const tasks = onlySession(state).tasks;
		assert.strictEqual(tasks.length, 1);
		assert.strictEqual(tasks[0].title, 'Finish tests');
		assert.strictEqual(tasks[0].status, 'complete');
		assert.strictEqual(tasks[0].createdAt, 100);
	});

	test('marks builders idle after five minutes without mutating prior state', () => {
		const activeState = reduceEvent(createInitialState(), event('UserPromptSubmit', 1));
		assert.strictEqual(onlySession(activeState).builders[0].status, 'planning');
		assert.strictEqual(markIdleBuilders(activeState, BUILDER_IDLE_TIMEOUT_MS), activeState);

		const idleState = markIdleBuilders(activeState, 1 + BUILDER_IDLE_TIMEOUT_MS);
		assert.notStrictEqual(idleState, activeState);
		assert.strictEqual(onlySession(idleState).builders[0].status, 'idle');
		assert.strictEqual(onlySession(activeState).builders[0].status, 'planning');
	});

	test('keeps StopFailure idle with its error marker and handles Interrupt', () => {
		const failureState = reduceEvent(createInitialState(), event('StopFailure', 10));
		assert.strictEqual(onlySession(failureState).builders[0].status, 'idle');
		assert.strictEqual(onlySession(failureState).builders[0].hasError, true);

		const interruptedState = reduceEvent(failureState, event('Interrupt', 20));
		assert.strictEqual(onlySession(interruptedState).builders[0].status, 'idle');
		assert.strictEqual(onlySession(interruptedState).builders[0].hasError, false);
	});
});
