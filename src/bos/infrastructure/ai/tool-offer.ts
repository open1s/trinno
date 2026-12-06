/**
 * What a started agent actually offers the model on its next request.
 *
 * Since jsbos 4.1.36 the advertised tool array is rebuilt per request: a
 * `find_tool` discovery the model never called, a definition the conversation
 * stopped using and a tool `deferTool` hid all leave the array while staying
 * registered and callable. ezbos 2.2.0 surfaces that as `withheldTools()`, so
 * Trinno can say what the engine did instead of leaving a "tool missing" report
 * unexplained.
 *
 * The advertised array also carries entries the engine adds itself — `find_tool`
 * on a large tool set, the provider's hosted `web_search`. Those are not
 * registered tools, so they are reported separately rather than counted as
 * Trinno tools.
 */

/** Shape of the run-state accessors on a started ezbos agent. */
export interface ToolOfferAgentLike {
  toolDefinitions?(): Array<{ name?: unknown }>;
  modelToolDefinitions?(): Array<{ name?: unknown }>;
  withheldTools?(): string[];
}

export interface ToolOffer {
  /** Every registered tool, in registration order. */
  registered: string[];
  /** Registered tools whose definition the next request carries. */
  advertised: string[];
  /** Entries the engine adds itself (`find_tool`, hosted `web_search`). */
  hosted: string[];
  /** Registered but withheld from the request; still callable by name. */
  withheld: string[];
  /** Characters of JSON schema the request carries for all advertised entries. */
  advertisedBytes: number;
  /** Characters the registered definitions alone would take. */
  registeredBytes: number;
}

function defsOf(read: (() => unknown) | undefined): unknown[] {
  if (typeof read !== 'function') return [];
  try {
    const defs = read();
    return Array.isArray(defs) ? defs : [];
  } catch {
    return [];
  }
}

function namesOf(defs: unknown[]): string[] {
  return defs
    .map((d) => (d && typeof d === 'object' ? (d as { name?: unknown }).name : undefined))
    .filter((n): n is string => typeof n === 'string' && n.length > 0);
}

function bytesOf(defs: unknown[]): number {
  return defs.reduce<number>((sum, d) => {
    try {
      return sum + JSON.stringify(d ?? null).length;
    } catch {
      return sum;
    }
  }, 0);
}

/**
 * Read the tool offer from a started agent. Never throws: an agent from an
 * older ezbos exposes fewer accessors, and `withheld` is then derived from the
 * difference between the two definition arrays.
 */
export function describeToolOffer(agent: ToolOfferAgentLike | null | undefined): ToolOffer {
  // Call through the agent: these accessors read instance state, so detaching
  // them (`const f = agent.toolDefinitions`) yields nothing useful.
  const registeredDefs = defsOf(agent?.toolDefinitions ? () => agent.toolDefinitions!() : undefined);
  const advertisedDefs = defsOf(agent?.modelToolDefinitions ? () => agent.modelToolDefinitions!() : undefined);
  // An engine without modelToolDefinitions() advertises everything it holds.
  const offeredDefs = advertisedDefs.length ? advertisedDefs : registeredDefs;

  const registered = namesOf(registeredDefs);
  const offered = namesOf(offeredDefs);
  const registeredSet = new Set(registered);

  const advertised = offered.filter((name) => registeredSet.has(name));
  const hosted = offered.filter((name) => !registeredSet.has(name));

  let withheld: string[];
  const apiWithheld =
    typeof agent?.withheldTools === 'function' ? safeWithheld(() => agent.withheldTools!()) : undefined;
  if (apiWithheld) {
    withheld = apiWithheld.filter((n): n is string => typeof n === 'string');
  } else {
    const offeredSet = new Set(advertised);
    withheld = registered.filter((name) => !offeredSet.has(name));
  }

  return {
    registered,
    advertised,
    hosted,
    withheld,
    advertisedBytes: bytesOf(offeredDefs),
    registeredBytes: bytesOf(registeredDefs),
  };
}

function safeWithheld(read: () => string[]): string[] | undefined {
  try {
    const names = read();
    return Array.isArray(names) ? names : undefined;
  } catch {
    return undefined;
  }
}

/** One-line summary for a log or the `/context` tool section. */
export function formatToolOffer(offer: ToolOffer): string {
  const parts = [
    `${offer.registered.length} registered`,
    `${offer.advertised.length} advertised`,
    `${offer.withheld.length} withheld`,
    `${offer.advertisedBytes} chars of schema`,
  ];
  if (offer.hosted.length) {
    parts.push(`engine adds ${offer.hosted.map((n) => `\`${n}\``).join(', ')}`);
  }
  return parts.join(' · ');
}
