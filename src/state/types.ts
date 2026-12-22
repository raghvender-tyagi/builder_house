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

export interface TimedHookEvent extends HookEvent {
	receivedAt: number;
}

export type BuilderStatus =
	| 'idle'
	| 'planning'
	| 'working'
	| 'building'
	| 'testing'
	| 'waiting'
	| 'error'
	| 'left';

export interface Builder {
	id: string;
	type: string;
	status: BuilderStatus;
	label?: string;
	updatedAt: number;
	hasError: boolean;
}

export interface ConstructionTask {
	id: string;
	title: string;
	status: 'building' | 'complete';
	createdAt: number;
	updatedAt: number;
}

export interface VillageActivity {
	hook_event_name: string;
	receivedAt: number;
	builderId?: string;
	tool_name?: string;
	label?: string;
	task_id?: string;
}

export interface VillageSession {
	id: string;
	status: 'active' | 'resting';
	startedAt?: number;
	endedAt?: number;
	updatedAt: number;
	builders: Builder[];
	tasks: ConstructionTask[];
	recentEvents: VillageActivity[];
}

export interface BuilderTownState {
	sessions: VillageSession[];
}
