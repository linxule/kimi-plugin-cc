import { kimiCertifiedReleaseHas } from "./kimi-releases.js";
import { decideHookOutcomePure, type PolicyContext } from "./hooks/approval-policy.js";
import type { StreamJsonRecord } from "./stream-json.js";

export interface HookEscape {
  tool_call_id: string;
  tool_name: string;
  /** `mismatch`: the result was not the managed hook's denial — hook drift, a pre-hook
   * upstream rejection other than a recognized parse rejection, or another
   * hook/policy that blocked first with its own text.
   * `unresolved`: the run settled before any result for the denied call arrived. */
  kind: "mismatch" | "unresolved";
  content_excerpt?: string;
}

// Upstream decorates results it still delivers verbatim otherwise
// (`agent/toolDedupe/toolDedupeService.ts`): the repeat breaker appends
// `\n\n<system-reminder>…</system-reminder>` blocks from the 3rd identical
// call (`appendReminder`, also for vetoed results — `finalizeToolResult` runs
// the `onDidExecuteTool` hooks on every settled result).
const REMINDER_SUFFIX = /^(?:\n\n<system-reminder>[\s\S]*?<\/system-reminder>)+$/;

/** Stock 2.9.0 can deliver a result as one text block, which stream-json stringifies; 2.9.1 joins text-only results into a string.
 * Mixed content or additional fields are not proof of an exact managed denial. */
export function singleTextOutput(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!Array.isArray(value) || value.length !== 1) return undefined;
  const block = value[0];
  return block?.type === "text" && typeof block.text === "string" && Object.keys(block).length === 2
    ? block.text : undefined;
}

export function streamToolOutput(content: string): string {
  if (!content.startsWith("[")) return content;
  try { return singleTextOutput(JSON.parse(content)) ?? content; }
  catch { return content; }
}

/** True when `content` is the hook's denial, possibly carrying upstream's repeat-breaker decoration. */
export function carriesDenial(content: string, reason: string): boolean {
  if (content === reason) return true;
  return content.startsWith(reason) && REMINDER_SUFFIX.test(content.slice(reason.length));
}

/** Upstream's parse-stage rejection of a call streamed as `{}`
 * (`invalidToolArgsMessage` over `formatToolArgumentsIssue`), optionally with
 * repeat-breaker decoration. Such a call never reached the hook or execution. */
export function isParseRejection(content: string, toolName: string): boolean {
  const prefix = `Invalid args for tool "${toolName}": Tool arguments `;
  if (!content.startsWith(prefix)) return false;
  const rest = content.slice(prefix.length);
  const end = "\n\nUpdate the arguments and call the tool again.";
  const cut = rest.lastIndexOf(end);
  if (cut === -1) return false;
  const tail = rest.slice(cut + end.length);
  return /^(?:are not valid JSON: [\s\S]*?|must be a JSON object\.)\n\nReceived arguments:\n/.test(rest)
    && (tail === "" || REMINDER_SUFFIX.test(tail));
}

/** Detection evidence, never enforcement. Results arrive after a tool may have
 * executed, and the stream carries no outcome field: a result other than the
 * managed denial is also what upstream emits for calls it rejected BEFORE the
 * hook ran or what a coexisting hook emits when it blocks first. */
export function createHookEscapeMonitor(
  ctx: Omit<PolicyContext, "rescueEvaluator"> & { cwd: string; kimiVersion?: string | null },
) {
  const pending = new Map<string, { reason: string; tool_name: string; emptyArgs: boolean }>();
  const parseRejects = kimiCertifiedReleaseHas(ctx.kimiVersion, "parse-rejects-invalid-arguments");
  return {
    observe(record: StreamJsonRecord): HookEscape | undefined {
      if (!ctx.commandLabel) return;
      if (record.role === "assistant") {
        for (const call of record.tool_calls ?? []) {
          let args: unknown;
          try { args = JSON.parse(call.function.arguments); } catch { args = {}; }
          if (typeof args !== "object" || args === null || Array.isArray(args)) args = {};
          const result = decideHookOutcomePure({
            hook_event_name: "PreToolUse", tool_name: call.function.name,
            tool_input: args, tool_call_id: call.id, cwd: ctx.cwd,
          }, ctx);
          if (!("evaluator" in result) && result.decision === "deny") {
            pending.set(call.id, { reason: result.reason!, tool_name: call.function.name,
              emptyArgs: call.function.arguments === "{}" });
          }
        }
      } else if (record.role === "tool") {
        const denied = pending.get(record.tool_call_id);
        if (denied) {
          pending.delete(record.tool_call_id);
          const observed = kimiCertifiedReleaseHas(ctx.kimiVersion, "text-block-result") ? streamToolOutput(record.content) : record.content;
          const parseRejected = parseRejects && denied.emptyArgs && isParseRejection(observed, denied.tool_name);
          if (!parseRejected && !carriesDenial(observed, denied.reason)) {
            return { tool_call_id: record.tool_call_id, tool_name: denied.tool_name,
              kind: "mismatch", content_excerpt: record.content.slice(0, 200) };
          }
        }
      }
    },
    /** Every denied call still without a result; call once at settlement. */
    settle(): HookEscape[] {
      const unresolved = [...pending.entries()].map(([tool_call_id, { tool_name }]) =>
        ({ tool_call_id, tool_name, kind: "unresolved" as const }));
      pending.clear();
      return unresolved;
    },
  };
}
