/**
 * Core modules shared between all run modes.
 */

export type { CompactionResult } from "./compaction/index.ts";
export { type BashExecutorOptions, type BashResult, executeBashWithOperations } from "./execution/bash-executor.ts";
export { createEventBus, type EventBus, type EventBusController } from "./extensions/event-bus.ts";
// Extensions system
export {
	type AgentActivityOutcome,
	type AgentBeforeSettleEvent,
	type AgentBeforeSettleEventResult,
	type AgentEndEvent,
	type AgentSettledEvent,
	type AgentStartEvent,
	type AgentToolResult,
	type AgentToolUpdateCallback,
	type BeforeAgentStartEvent,
	type BeforeAgentStartEventResult,
	type BoundaryContextPreview,
	type BoundaryResult,
	type BoundaryState,
	type BuildSystemPromptOptions,
	type CacheWarmingDecisionEvent,
	type CacheWarmingDecisionEventResult,
	type CompactionEntryDraft,
	type ContextEditEntryDraft,
	type ContextEvent,
	type ContextWithSystemEvent,
	type CustomEntryDraft,
	type CustomMessageEntryDraft,
	defineTool,
	discoverAndLoadExtensions,
	type ExecOptions,
	type ExecResult,
	type Extension,
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
	type ExtensionError,
	type ExtensionEvent,
	type ExtensionFactory,
	type ExtensionFlag,
	type ExtensionHandler,
	ExtensionRunner,
	type ExtensionShortcut,
	type ExtensionUIContext,
	type InlineExtension,
	type LoadExtensionsResult,
	type MessageRenderer,
	type NormalizedBuildSystemPromptOptions,
	type RegisteredCommand,
	type SessionBeforeCompactEvent,
	type SessionBeforeForkEvent,
	type SessionBeforeSwitchEvent,
	type SessionBeforeTreeEvent,
	type SessionBoundaryDraft,
	type SessionCompactEvent,
	type SessionShutdownEvent,
	type SessionStartEvent,
	type SessionTreeEvent,
	type ToolCallEvent,
	type ToolCallEventResult,
	type ToolDefinition,
	type ToolRenderResultOptions,
	type ToolResultEvent,
	type TurnEndEvent,
	type TurnEndEventResult,
	type TurnStartEvent,
	type WorkingIndicatorOptions,
} from "./extensions/index.ts";
export type { CacheWarmingDecision, CacheWarmingStatus } from "./models/cache-warmer.ts";
export { createSyntheticSourceInfo } from "./resources/source-info.ts";
export {
	AgentSession,
	type AgentSessionConfig,
	type AgentSessionEvent,
	type AgentSessionEventListener,
	type ModelCycleResult,
	type PromptOptions,
	type SessionStats,
} from "./session/agent-session.ts";
export {
	AgentSessionRuntime,
	type CreateAgentSessionRuntimeFactory,
	type CreateAgentSessionRuntimeResult,
	createAgentSessionRuntime,
} from "./session/agent-session-runtime.ts";
export {
	type AgentSessionRuntimeDiagnostic,
	type AgentSessionServices,
	type CreateAgentSessionFromServicesOptions,
	type CreateAgentSessionServicesOptions,
	createAgentSessionFromServices,
	createAgentSessionServices,
} from "./session/agent-session-services.ts";
export { areExperimentalFeaturesEnabled } from "./settings/experimental.ts";
