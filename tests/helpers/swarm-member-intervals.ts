// The bounded-swarm contract, read straight from Kimi's journals: a child may
// run a model turn only while the coordinator counts it as a running swarm
// member. The coordinator journals each member run as a `task.started` /
// `task.terminated` pair naming the child; each child journals its own turns.

export interface JournalLike {
  readonly agent: string;
  readonly events: readonly any[];
}

export interface MemberInterval {
  readonly agent: string;
  readonly parentToolCallId: string | undefined;
  readonly start: number;
  /** Undefined when the coordinator never recorded the member's termination. */
  readonly end: number | undefined;
}

export interface TurnInterval {
  readonly agent: string;
  readonly turnId: number;
  readonly trigger: string | undefined;
  readonly start: number;
  /** Undefined when the child never recorded the turn's end. */
  readonly end: number | undefined;
}

export interface MemberIntervalReport {
  readonly members: readonly MemberInterval[];
  readonly turns: readonly TurnInterval[];
  /** Child turns not contained in any member run of that child. */
  readonly outside: readonly TurnInterval[];
  /** Most member runs open at one instant. */
  readonly peakOpenMembers: number;
}

export function memberIntervalReport(journals: readonly JournalLike[]): MemberIntervalReport {
  const members: MemberInterval[] = [];
  const open = new Map<string, { parentToolCallId: string | undefined; start: number }>();
  for (const journal of journals) {
    if (journal.agent !== "main") continue;
    for (const event of journal.events) {
      const info = event?.info;
      if (info?.kind !== "agent" || typeof info.agentId !== "string") continue;
      if (event.type === "task.started") {
        const earlier = open.get(info.agentId);
        if (earlier !== undefined) members.push({ agent: info.agentId, ...earlier, end: undefined });
        open.set(info.agentId, { parentToolCallId: info.parentToolCallId, start: event.time });
      } else if (event.type === "task.terminated") {
        const started = open.get(info.agentId);
        if (started === undefined) continue;
        open.delete(info.agentId);
        members.push({ agent: info.agentId, ...started, end: event.time });
      }
    }
  }
  for (const [agent, started] of open) members.push({ agent, ...started, end: undefined });

  const turns: TurnInterval[] = [];
  for (const journal of journals) {
    if (journal.agent === "main") continue;
    const started = new Map<number, { trigger: string | undefined; start: number }>();
    for (const event of journal.events) {
      if (event?.type === "turn.prompt") {
        started.set(event.turnId, { trigger: event.trigger, start: event.time });
      } else if (event?.type === "turn.ended") {
        const turn = started.get(event.turnId);
        if (turn === undefined) continue;
        started.delete(event.turnId);
        turns.push({ agent: journal.agent, turnId: event.turnId, ...turn, end: event.time });
      }
    }
    for (const [turnId, turn] of started) turns.push({ agent: journal.agent, turnId, ...turn, end: undefined });
  }

  const contains = (member: MemberInterval, turn: TurnInterval): boolean =>
    member.agent === turn.agent &&
    turn.start >= member.start &&
    (member.end === undefined || (turn.end !== undefined && turn.end <= member.end));
  const outside = turns.filter((turn) => !members.some((member) => contains(member, turn)));

  const edges = members.flatMap((member) => [
    { time: member.start, delta: 1 },
    ...(member.end === undefined ? [] : [{ time: member.end, delta: -1 }]),
  ]);
  // A member that ends in the same millisecond another starts has left its slot first.
  edges.sort((a, b) => a.time - b.time || a.delta - b.delta);
  let current = 0;
  let peakOpenMembers = 0;
  for (const edge of edges) {
    current += edge.delta;
    peakOpenMembers = Math.max(peakOpenMembers, current);
  }
  return { members, turns, outside, peakOpenMembers };
}
