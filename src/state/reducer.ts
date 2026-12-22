import type {
	Builder,
	BuilderStatus,
	BuilderTownState,
	ConstructionTask,
	TimedHookEvent,
	VillageActivity,
	VillageSession,
} from './types';

export const BUILDER_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const MAX_RECENT_EVENTS = 20;

const HOOK_EVENTS = new Set([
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
	'Interrupt',
	'StopFailure',
	'SessionEnd',
]);

function isAgentDescription(event: TimedHookEvent): boolean {
	return event.hook_event_name === 'PostToolUse'
		&& event.tool_name === 'Agent'
		&& typeof event.agent_id === 'string'
		&& typeof event.label === 'string'
		&& event.label.length > 0;
}

function compareBuilderIds(left: Builder, right: Builder): number {
	if (left.id === 'main') {
		return right.id === 'main' ? 0 : -1;
	}
	if (right.id === 'main') {
		return 1;
	}
	return left.id.localeCompare(right.id);
}

function replaceSession(state: BuilderTownState, session: VillageSession): BuilderTownState {
	const index = state.sessions.findIndex((item) => item.id === session.id);
	if (index === -1) {
		return { sessions: [...state.sessions, session].sort((left, right) => left.id.localeCompare(right.id)) };
	}
	if (state.sessions[index] === session) {
		return state;
	}
	const sessions = [...state.sessions];
	sessions[index] = session;
	return { sessions };
}

function getOrCreateSession(state: BuilderTownState, event: TimedHookEvent): VillageSession {
	const existing = state.sessions.find((session) => session.id === event.session_id);
	if (existing) {
		return existing;
	}
	return {
		id: event.session_id!,
		status: 'active',
		updatedAt: event.receivedAt,
		builders: [],
		tasks: [],
		recentEvents: [],
	};
}

function updateSessionTime(session: VillageSession, receivedAt: number): VillageSession {
	if (receivedAt <= session.updatedAt) {
		return session;
	}
	return { ...session, updatedAt: receivedAt };
}

function builderIdFor(sessionId: string, agentId?: string): string {
	return agentId ? `${sessionId}:${agentId}` : 'main';
}

function replaceBuilder(session: VillageSession, builder: Builder): VillageSession {
	const index = session.builders.findIndex((item) => item.id === builder.id);
	const builders = [...session.builders];
	if (index === -1) {
		builders.push(builder);
	} else {
		builders[index] = builder;
	}
	builders.sort(compareBuilderIds);
	return { ...session, builders };
}

function updateBuilder(
	session: VillageSession,
	event: TimedHookEvent,
	change: { status?: BuilderStatus; hasError?: boolean } = {},
): VillageSession {
	const id = builderIdFor(session.id, event.agent_id);
	const existing = session.builders.find((builder) => builder.id === id);
	if (existing?.status === 'left') {
		if (isAgentDescription(event) && event.label !== existing.label) {
			return replaceBuilder(session, { ...existing, label: event.label });
		}
		return session;
	}
	if (existing && event.receivedAt < existing.updatedAt) {
		return session;
	}

	const builder: Builder = {
		id,
		type: event.agent_id ? (event.agent_type || existing?.type || 'subagent') : 'main',
		status: change.status ?? existing?.status ?? 'idle',
		updatedAt: event.receivedAt,
		hasError: change.hasError ?? existing?.hasError ?? false,
	};
	const label = event.label ?? existing?.label;
	if (label !== undefined) {
		builder.label = label;
	}
	return replaceBuilder(session, builder);
}

function updateTask(
	session: VillageSession,
	event: TimedHookEvent,
	status: ConstructionTask['status'],
): VillageSession {
	if (!event.task_id) {
		return session;
	}
	const existing = session.tasks.find((task) => task.id === event.task_id);
	const title = event.task_subject || event.label || existing?.title;
	if (!title) {
		return session;
	}
	const newestEvent = !existing || event.receivedAt >= existing.updatedAt;
	const task: ConstructionTask = {
		id: event.task_id,
		title: existing?.title || title,
		status: existing?.status === 'complete' || !newestEvent ? existing?.status ?? status : status,
		createdAt: Math.min(existing?.createdAt ?? event.receivedAt, event.receivedAt),
		updatedAt: newestEvent ? event.receivedAt : existing!.updatedAt,
	};
	const tasks = session.tasks.filter((item) => item.id !== task.id);
	tasks.push(task);
	tasks.sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
	return { ...session, tasks };
}

function appendActivity(
	session: VillageSession,
	event: TimedHookEvent,
	builderId?: string,
): VillageSession {
	const activity: VillageActivity = {
		hook_event_name: event.hook_event_name,
		receivedAt: event.receivedAt,
	};
	if (builderId !== undefined) {
		activity.builderId = builderId;
	}
	if (event.tool_name !== undefined) {
		activity.tool_name = event.tool_name;
	}
	const label = event.label ?? event.task_subject;
	if (label !== undefined) {
		activity.label = label;
	}
	if (event.task_id !== undefined) {
		activity.task_id = event.task_id;
	}
	const recentEvents = [...session.recentEvents, activity]
		.sort((left, right) => left.receivedAt - right.receivedAt
			|| left.hook_event_name.localeCompare(right.hook_event_name)
			|| (left.builderId ?? '').localeCompare(right.builderId ?? ''))
		.slice(-MAX_RECENT_EVENTS);
	return { ...session, recentEvents };
}

function addSessionActivity(
	state: BuilderTownState,
	session: VillageSession,
	event: TimedHookEvent,
	builderId?: string,
): BuilderTownState {
	const withTime = updateSessionTime(session, event.receivedAt);
	return replaceSession(state, appendActivity(withTime, event, builderId));
}

function isClosed(session: VillageSession): boolean {
	return session.endedAt !== undefined && (session.startedAt === undefined || session.startedAt <= session.endedAt);
}

function reduceSessionStart(
	state: BuilderTownState,
	session: VillageSession,
	event: TimedHookEvent,
): BuilderTownState {
	const startedAt = Math.max(session.startedAt ?? Number.NEGATIVE_INFINITY, event.receivedAt);
	let updated: VillageSession = {
		...session,
		startedAt,
		status: session.endedAt !== undefined && session.endedAt >= startedAt ? 'resting' : 'active',
		updatedAt: Math.max(session.updatedAt, event.receivedAt),
	};
	updated = updateBuilder(updated, { ...event, agent_id: undefined, agent_type: undefined }, { status: 'idle' });
	updated = appendActivity(updated, event, 'main');
	return replaceSession(state, updated);
}

function reduceSessionEnd(
	state: BuilderTownState,
	session: VillageSession,
	event: TimedHookEvent,
): BuilderTownState {
	if (session.endedAt !== undefined && event.receivedAt < session.endedAt) {
		return state;
	}
	const builders = session.builders.map((builder) => builder.status === 'left'
		? builder
		: { ...builder, status: 'idle' as const, updatedAt: event.receivedAt });
	let updated: VillageSession = {
		...session,
		status: 'resting',
		endedAt: event.receivedAt,
		updatedAt: Math.max(session.updatedAt, event.receivedAt),
		builders,
	};
	updated = updateBuilder(updated, { ...event, agent_id: undefined, agent_type: undefined }, { status: 'idle' });
	updated = appendActivity(updated, event, 'main');
	return replaceSession(state, updated);
}

function toolStatus(event: TimedHookEvent): BuilderStatus {
	if (event.is_test) {
		return 'testing';
	}
	if (event.tool_name && /^(?:Read|Grep|Glob|Search|ToolSearch)$/i.test(event.tool_name)) {
		return 'planning';
	}
	if (event.tool_name && /^(?:Edit|Write)$/i.test(event.tool_name)) {
		return 'building';
	}
	return 'working';
}

export function createInitialState(): BuilderTownState {
	return { sessions: [] };
}

export function markIdleBuilders(state: BuilderTownState, now: number): BuilderTownState {
	let nextState = state;
	for (const session of state.sessions) {
		let updated = session;
		for (const builder of session.builders) {
			if (builder.status === 'left'
				|| builder.status === 'idle'
				|| now < builder.updatedAt + BUILDER_IDLE_TIMEOUT_MS) {
				continue;
			}
			updated = replaceBuilder(updated, { ...builder, status: 'idle' });
		}
		if (updated !== session) {
			nextState = replaceSession(nextState, updated);
		}
	}
	return nextState;
}

export function reduceEvent(state: BuilderTownState, event: TimedHookEvent): BuilderTownState {
	if (!event.session_id
		|| !Number.isFinite(event.receivedAt)
		|| !HOOK_EVENTS.has(event.hook_event_name)) {
		return state;
	}

	let nextState = markIdleBuilders(state, event.receivedAt);
	let session = getOrCreateSession(nextState, event);
	if (event.hook_event_name !== 'SessionStart'
		&& event.hook_event_name !== 'SessionEnd'
		&& isClosed(session)
		&& event.receivedAt > (session.endedAt ?? Number.POSITIVE_INFINITY)) {
		return nextState;
	}
	if (event.hook_event_name === 'SessionStart') {
		return reduceSessionStart(nextState, session, event);
	}
	if (event.hook_event_name === 'SessionEnd') {
		return reduceSessionEnd(nextState, session, event);
	}

	if (event.hook_event_name === 'SubagentStart' && !event.agent_id) {
		return nextState;
	}
	if (event.hook_event_name === 'SubagentStop' && !event.agent_id) {
		return nextState;
	}

	const mainAgentEvent = ['Stop', 'Interrupt', 'StopFailure'].includes(event.hook_event_name);
	const builderEvent = mainAgentEvent
		? { ...event, agent_id: undefined, agent_type: undefined }
		: event;
	const builderId = builderIdFor(session.id, builderEvent.agent_id);
	const existingBuilder = session.builders.find((builder) => builder.id === builderId);
	if (existingBuilder?.status === 'left' && !isAgentDescription(builderEvent)) {
		return nextState;
	}

	switch (event.hook_event_name) {
		case 'UserPromptSubmit':
			session = updateBuilder(session, builderEvent, { status: 'planning' });
			break;
		case 'SubagentStart':
			session = updateBuilder(session, builderEvent, { status: 'working' });
			break;
		case 'SubagentStop': {
			const existing = session.builders.find((builder) => builder.id === builderId);
			if (existing) {
				session = updateBuilder(session, builderEvent, { status: 'left' });
			}
			break;
		}
		case 'PreToolUse':
			session = updateBuilder(session, builderEvent, { status: toolStatus(event) });
			break;
		case 'PostToolUse':
			session = updateBuilder(session, builderEvent, { hasError: false });
			break;
		case 'PostToolUseFailure':
			session = updateBuilder(session, builderEvent, { status: 'error', hasError: true });
			break;
		case 'PermissionRequest':
			session = updateBuilder(session, builderEvent, { status: 'waiting' });
			break;
		case 'TaskCreated':
			session = updateTask(session, event, 'building');
			session = updateBuilder(session, builderEvent);
			break;
		case 'TaskCompleted':
			session = updateTask(session, event, 'complete');
			session = updateBuilder(session, builderEvent);
			break;
		case 'Stop':
		case 'Interrupt':
			session = updateBuilder(session, builderEvent, { status: 'idle', hasError: false });
			break;
		case 'StopFailure':
			session = updateBuilder(session, builderEvent, { status: 'idle', hasError: true });
			break;
	}

	session = updateSessionTime(session, event.receivedAt);
	session = appendActivity(session, event, builderId);
	return replaceSession(nextState, session);
}
