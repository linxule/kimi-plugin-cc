import { RuntimeError } from "./errors.js";
/** Only creation, optional model selection and closure. This client never sends a turn. */
export async function openAcpSwarmSession(child, cwd, version, model, signal) {
    const deadline = AbortSignal.timeout(15_000);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const fail = (reason) => new RuntimeError("SWARM_ACTIVATION_FAILED", reason, "swarm.acp", { details: { cancelled: signal?.aborted === true } });
    let sequence = 0;
    async function request(method, params) {
        const id = ++sequence;
        return await new Promise((resolve, reject) => {
            let pending = "";
            let bytes = 0;
            function finish(error, value) {
                child.stdout.off("data", receive);
                child.off("close", closed);
                child.off("error", closed);
                stop.removeEventListener("abort", aborted);
                if (error)
                    reject(error);
                else
                    resolve(value);
            }
            const closed = () => finish(fail("ACP exited before replying to " + method));
            const aborted = () => finish(fail("ACP preparation timed out or was cancelled."));
            function receive(chunk) {
                bytes += Buffer.byteLength(chunk);
                if (bytes > 1_048_576)
                    return finish(fail("ACP response exceeded the size limit."));
                pending += chunk;
                let newline;
                while ((newline = pending.indexOf("\n")) !== -1) {
                    const line = pending.slice(0, newline);
                    pending = pending.slice(newline + 1);
                    try {
                        const message = JSON.parse(line);
                        if (message.jsonrpc !== "2.0")
                            throw Error();
                        if (message.id === undefined && typeof message.method === "string")
                            continue;
                        if (message.id !== id || message.error || !("result" in message))
                            throw Error();
                        return finish(undefined, message.result);
                    }
                    catch {
                        return finish(fail("Invalid or unsuccessful ACP response to " + method));
                    }
                }
            }
            if (stop.aborted)
                return aborted();
            if (child.exitCode !== null || child.signalCode !== null)
                return closed();
            child.stdout.on("data", receive);
            child.once("close", closed);
            child.once("error", closed);
            stop.addEventListener("abort", aborted, { once: true });
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n", (error) => { if (error)
                closed(); });
        });
    }
    const init = await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    if (!record(init) || init.protocolVersion !== 1 || !record(init.agentInfo) || init.agentInfo.version !== version) {
        throw fail("ACP reported a different protocol or Kimi version.");
    }
    const created = await request("session/new", { cwd, mcpServers: [] });
    if (!record(created) || typeof created.sessionId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,255}$/.test(created.sessionId)) {
        throw fail("ACP did not return a valid session ID.");
    }
    const { sessionId } = created;
    if (model)
        await request("session/set_model", { sessionId, modelId: model });
    await request("session/close", { sessionId });
    return sessionId;
}
function record(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
