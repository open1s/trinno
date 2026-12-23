import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { BrainOS, McpStatusCallback } from '@open1s/ezbos';
import { McpServerConfig } from './config/toolPermissions.js';
import { DEFAULT_OUTPUT_TOKENS, type FallbackEndpoint } from './agent-run-options.js';

function loadMcpFromConfig(): McpServerConfig[] {
  try {
    const { ConfigLoader } = require('@open1s/ezbos');
    const loader = new ConfigLoader();
    loader.discover();
    const configJson = loader.loadSync();
    const config = JSON.parse(configJson);
    return config?.mcp?.servers || [];
  } catch {
    return [];
  }
}

export interface AgentConfig {
  name: string;
  systemPrompt: string;
  temperature?: number;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  apiMode?: string;
  reasoningEffort?: string;
  maxTokens?: number;
  timeoutSecs?: number;
  tools?: any[];
  hooks?: any[];
  plugins?: any[];
  mcpServers?: McpServerConfig[];
  skillsDirs?: string[];
  extraTools?: any[];
  sessionId?: string;
  brainOsSession?: string;
  onMcpStatus?: McpStatusCallback;
  skipDefaultHooks?: boolean;
  skipDefaultTools?: boolean;
  /** ezbos 2.x resilience options (circuit breaker + rate limit). Omit for defaults. */
  resilience?: ResilienceConfig;
  /** Engine ReAct steps one run may take (`withMaxSteps`). Omit for the engine default. */
  maxSteps?: number;
  /** Ceiling on the text one tool result may add to the model context (`withToolOutputCap`). */
  toolOutputCap?: number;
  /** Send-side history ceiling in tokens that arms jsbos 4.1.36 ageing (`withContextBudget`); 0 disables. */
  contextBudget?: number;
  /** Retries after the first attempt on a transient provider failure (`withMaxRetries`). Omit for the engine default. */
  maxRetries?: number;
  /** Alternate endpoints tried in order when the primary model call fails (`withFallback`). */
  fallbacks?: FallbackEndpoint[];
}

/**
 * Output tokens one chat answer may produce. The engine stops a response at
 * 4096, which truncates a paper section or a long document mid-sentence;
 * Trinno raises it and lets `[agent] max_output_tokens` change it. The number
 * itself lives beside the `[agent]` parser so the extension host can reserve the
 * same answer budget without importing this engine-side module.
 */
export const DEFAULT_CHAT_MAX_TOKENS = DEFAULT_OUTPUT_TOKENS;

/**
 * Run-shape limits Trinno gives the chat/research agent.
 *
 * The engine's own defaults stop one run after 10 ReAct steps and put no
 * ceiling on a single tool result: a turn that has to search, download, read
 * and then write runs out of steps mid-task, and one large result (a paper
 * dump, a whole source file) is re-sent on every later step of the run. Trinno
 * raises the ceiling to what `[agent] max_iterations` has always documented and
 * caps one tool result at 16 000 characters.
 *
 * `maxTokens` sits here rather than staying implicit so the number the prompt
 * and `/context` state is the number `buildAgent` sends — an answer ceiling the
 * model is told about but `withMaxTokens` never receives would be fiction.
 *
 * `contextBudget` stays 0 (off) on purpose: arming it also arms jsbos 4.1.36's
 * mid-turn compaction, and history rewriting stays `/compact`'s job. Set
 * `[agent] context_budget` to a token count to opt in for a small model window.
 */
export type AgentRunShape = Required<
  Pick<AgentConfig, 'maxSteps' | 'toolOutputCap' | 'contextBudget'>
> &
  Required<Pick<AgentConfig, 'maxTokens'>> &
  Partial<Pick<AgentConfig, 'maxRetries' | 'fallbacks'>>;
export const DEFAULT_CHAT_RUN_SHAPE: AgentRunShape = {
  maxSteps: 100,
  toolOutputCap: 16_000,
  contextBudget: 0,
  maxTokens: DEFAULT_CHAT_MAX_TOKENS,
};

export interface ResilienceConfig {
  circuitBreakerMaxFailures?: number;
  circuitBreakerCooldownSecs?: number;
  rateLimitCapacity?: number;
  rateLimitWindowSecs?: number;
  rateLimitMaxRetries?: number;
}
export interface SessionConfig {
  brainOsSession: string;
  lastUpdated: number;
}

const DEFAULT_SKILLS_DIRS = [
  path.join(os.homedir(), '.agents', 'skills'),
  path.join(os.homedir(), '.bos', 'skills'),
];

const DEFAULT_MCP_SERVERS: McpServerConfig[] = [];

const DEFAULT_PLUGINS: any[] = [];

// ezbos 2.x withResilience defaults: trip the circuit breaker after 5
// consecutive failures (cooldown 30s) and cap the model client at 120
// requests/minute with 3 rate-limit retries.
const DEFAULT_RESILIENCE: ResilienceConfig = {
  circuitBreakerMaxFailures: 5,
  circuitBreakerCooldownSecs: 30,
  rateLimitCapacity: 120,
  rateLimitWindowSecs: 60,
  rateLimitMaxRetries: 3,
};

const POOL_MAX_SIZE = 16;

export function fnv1aHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

class BuilderLru {
  private map: Map<string, { builder: any; refs: number }> = new Map();

  constructor(private maxSize: number) {}

  keyFor(config: AgentConfig): string {
    const toolSig = (config.tools ?? []).map((t: any) => t?.name ?? String(t)).sort().join('|');
    const hookSig = (config.hooks ?? []).map((h: any) => h?.name ?? String(h)).sort().join('|');
    const mcpSig = ((config.mcpServers ?? []) as McpServerConfig[]).map(s => `${s.name}:${s.type}`).sort().join('|');
    return [
      config.name,
      config.model ?? '-',
      config.baseUrl ?? '-',
      config.apiKey ?? '-',
      config.apiMode ?? '-',
      config.reasoningEffort ?? '-',
      config.maxSteps ?? '-',
      config.toolOutputCap ?? '-',
      config.contextBudget ?? '-',
      config.maxTokens ?? '-',
      config.maxRetries ?? '-',
      (config.fallbacks ?? []).map(f => `${f.baseUrl}|${f.model}|${fnv1aHash(f.apiKey ?? '')}`).join(','),
      fnv1aHash(config.systemPrompt),
      fnv1aHash(toolSig),
      fnv1aHash(hookSig),
      fnv1aHash(mcpSig),
    ].join('::');
  }

  get(key: string): any | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    entry.refs += 1;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.builder;
  }

  set(key: string, builder: any): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, { builder, refs: 1 });
    while (this.map.size > this.maxSize) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.map.delete(oldestKey);
    }
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

let instance: AgentFactory | null = null;

export async function resetAgentFactory(): Promise<void> {
  if (instance) {
    await instance.dispose();
  }
  instance = null;
}

export function getAgentFactory(): AgentFactory {
  if (!instance) {
    throw new Error('AgentFactory not initialized. Call initAgentFactory() first.');
  }
  return instance;
}

export function initAgentFactory(
  brain: BrainOS,
  options?: {
    defaultTools?: any[];
    defaultHooks?: any[];
    defaultPlugins?: any[];
    defaultMcpServers?: McpServerConfig[];
  },
): AgentFactory {
  if (!instance) {
    const mcpServers = options?.defaultMcpServers && options.defaultMcpServers.length > 0
      ? options.defaultMcpServers
      : loadMcpFromConfig();
    instance = new AgentFactory(brain, { ...options, defaultMcpServers: mcpServers });
  } else if (options) {
    // Late registration: if factory already exists (e.g., ResearchAnalysisTools ran first),
    // register tools/hooks that may have been missed. Merges, not overwrites.
    instance.registerDefaults(options);
  }
  return instance;
}

class AgentFactory {
  private brain: BrainOS;
  private defaultTools: any[];
  private defaultHooks: any[];
  private defaultPlugins: any[];
  private defaultMcpServers: McpServerConfig[];
  private sessionContexts: Map<string, SessionConfig>;
  private builderPool?: BuilderLru;

  constructor(
    brain: BrainOS,
    options?: {
      defaultTools?: any[];
      defaultHooks?: any[];
      defaultPlugins?: any[];
      defaultMcpServers?: McpServerConfig[];
    },
  ) {
    this.brain = brain;
    this.defaultTools = options?.defaultTools ?? [];
    this.defaultHooks = options?.defaultHooks ?? [];
    this.defaultPlugins = options?.defaultPlugins ?? DEFAULT_PLUGINS;
    this.defaultMcpServers = options?.defaultMcpServers ?? DEFAULT_MCP_SERVERS;
    this.sessionContexts = new Map();
  }

  getSessionContext(sessionId: string): SessionConfig | undefined {
    return this.sessionContexts.get(sessionId);
  }

  getDefaultMcpServers(): McpServerConfig[] {
    return this.defaultMcpServers;
  }

  getDefaultTools(): any[] {
    return this.defaultTools;
  }

  getSkillsDirs(): string[] {
    return DEFAULT_SKILLS_DIRS.filter(d => fs.existsSync(d));
  }

  setSessionContext(sessionId: string, context: SessionConfig): void {
    this.sessionContexts.set(sessionId, context);
  }

  clearSessionContext(sessionId: string): void {
    this.sessionContexts.delete(sessionId);
  }

  /**
   * Register defaults that may have been missed on initial construction.
   * Merges — does NOT overwrite existing values.  Used when
   * initAgentFactory is called a second time (e.g. TRP ran first, now
   * chat wants to add tools).
   */
  registerDefaults(options: {
    defaultTools?: any[];
    defaultHooks?: any[];
    defaultPlugins?: any[];
    defaultMcpServers?: McpServerConfig[];
  }): void {
    if (options.defaultTools && this.defaultTools.length === 0) {
      this.defaultTools = options.defaultTools;
    }
    if (options.defaultHooks && this.defaultHooks.length === 0) {
      this.defaultHooks = options.defaultHooks;
    }
    if (options.defaultPlugins && this.defaultPlugins.length === 0) {
      this.defaultPlugins = options.defaultPlugins;
    }
    if (options.defaultMcpServers && this.defaultMcpServers.length === 0) {
      this.defaultMcpServers = options.defaultMcpServers;
    }
  }

  create(config: AgentConfig): any {
    return this.buildAgent(config);
  }

  /**
   * Like `create`, but reuses a previously-built AgentBuilder when the same
   * (name, model, baseUrl, systemPrompt, tool set) is requested.
   *
   * Reusing a builder keeps the underlying jsbos.Agent (and its HTTP model
   * connection) warm across calls, so the first `ask()` is not paying cold-
   * start cost. Caveat: the inner agent retains conversation context. Pass a
   * `sessionId` on the config if you need isolated sessions, or use
   * `create()` for one-off agents.
   */
  getOrCreate(config: AgentConfig): any {
    if (!this.builderPool) {
      this.builderPool = new BuilderLru(POOL_MAX_SIZE);
    }
    const key = this.builderPool.keyFor(config);
    const cached = this.builderPool.get(key);
    if (cached) {
      return cached;
    }
    const builder = this.buildAgent(config);
    this.builderPool.set(key, builder);
    return builder;
  }

  /** Clear the pool (e.g. after config reload). */
  async dispose(): Promise<void> {
    this.clearPool();
    try {
      await this.brain.stop();
    } catch {
      // ignore errors during cleanup
    }
  }

  clearPool(): void {
    if (this.builderPool) {
      this.builderPool.clear();
    }
  }

  /** Pool size — useful for diagnostics and tests. */
  poolSize(): number {
    return this.builderPool?.size ?? 0;
  }

  private buildAgent(config: AgentConfig): any {
    const temperature = config.temperature ?? 0.7;
    const maxTokens = config.maxTokens ?? DEFAULT_CHAT_MAX_TOKENS;

    const allTools = config.skipDefaultTools
      ? [...(config.tools ?? []), ...(config.extraTools ?? [])]
      : [...this.defaultTools, ...(config.tools ?? []), ...(config.extraTools ?? [])];
    const allHooks = config.skipDefaultHooks
      ? [...(config.hooks ?? [])]
      : [...this.defaultHooks, ...(config.hooks ?? [])];
    const allPlugins = [...this.defaultPlugins, ...(config.plugins ?? [])];
    const mcpServers = config.mcpServers ?? this.defaultMcpServers;
    const skillsDirs = config.skillsDirs ?? DEFAULT_SKILLS_DIRS;

    let builder = this.brain.agent(config.name, (config.onMcpStatus ? { onMcp: config.onMcpStatus } : {}) as any)
      .withSystemPrompt(config.systemPrompt)
      .withTemperature(temperature)
      .withMaxTokens(maxTokens)
      .withResilience({ ...DEFAULT_RESILIENCE, ...config.resilience });

    if (allTools.length > 0) {
      builder = builder.withTools(...allTools);
    }

    if (allHooks.length > 0) {
      builder = builder.withHooks(...allHooks);
    }

    if (allPlugins.length > 0) {
      builder = builder.withPlugins(...allPlugins);
    }

    if (config.model) {
      builder = builder.withModel(config.model);
    }
    if (config.baseUrl) {
      builder = builder.withBaseUrl(config.baseUrl.replace(/\/+$/, ''));
    }
    if (config.apiKey) {
      builder = builder.withApiKey(config.apiKey);
    }
    if (config.timeoutSecs) {
      builder = builder.withTimeout(config.timeoutSecs);
    }
    if (config.apiMode) {
      builder = builder.withApiMode(config.apiMode);
    }
    if (config.reasoningEffort) {
      builder = builder.withReasoningEffort(config.reasoningEffort);
    }

    // Run-shape limits: applied only when asked, so helper agents (compaction,
    // summarisers, TRIZ assessors) keep the engine's own small ceilings.
    if (typeof config.maxSteps === 'number' && config.maxSteps > 0) {
      builder = builder.withMaxSteps(Math.trunc(config.maxSteps));
    }
    if (typeof config.toolOutputCap === 'number' && config.toolOutputCap > 0) {
      builder = builder.withToolOutputCap(Math.trunc(config.toolOutputCap));
    }
    if (typeof config.contextBudget === 'number' && config.contextBudget >= 0) {
      builder = builder.withContextBudget(Math.trunc(config.contextBudget));
    }
    // Resilience: retries after the first attempt on a transient provider
    // failure, then alternate endpoints in order when the primary keeps
    // failing. Both are opt-in — an absent config leaves the engine's own
    // retry/fallback behaviour untouched.
    if (typeof config.maxRetries === 'number' && config.maxRetries >= 0) {
      builder = builder.withMaxRetries(Math.trunc(config.maxRetries));
    }
    for (const fb of config.fallbacks ?? []) {
      if (fb && fb.baseUrl && fb.model) {
        builder = builder.withFallback(fb.baseUrl.replace(/\/+$/, ''), fb.model, fb.apiKey);
      }
    }

    for (const server of mcpServers) {
      if (server.type === 'stdio' && server.command) {
        builder = builder.withMcpProcess(server.name, server.command, server.args || []);
      } else if (server.type === 'http' && server.url) {
        builder = builder.withMcpHttp(server.name, server.url);
      }
    }

    return builder;
  }

  withDefaultTools(tools: any[]): this {
    this.defaultTools = tools;
    return this;
  }

  withDefaultHooks(hooks: any[]): this {
    this.defaultHooks = hooks;
    return this;
  }

  withDefaultPlugins(plugins: any[]): this {
    this.defaultPlugins = plugins;
    return this;
  }

  withDefaultMcpServers(servers: McpServerConfig[]): this {
    this.defaultMcpServers = servers;
    return this;
  }
}