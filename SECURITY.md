# Security policy

**Retired.** No versions of kimi-plugin-cc receive security fixes. [Migrate to native Kimi Code](docs/native-kimi.md) or review the implementation before maintaining a fork. The archived repository is not an active reporting channel. Do not post credentials, private code or raw configuration in public reports.

## Review security changes

The safety boundary spans these components:

- `runtime/hooks/` verifies the installed hook, controls config writes, and checks tool calls
- `runtime/rescue-approval.ts` checks write paths, shell arguments, and the trusted workspace root
- `runtime/kimi-engine.ts` selects certified versions and records engine provenance
- `runtime/native-v2-preflight.ts` blocks plan mode, unsafe experimental features, and unsafe resume state
- `runtime/cli-client.ts` checks the spawned engine and tears down subprocesses

Read the [safety guide](./docs/safety.md) and [runtime contracts](./docs/invariants.md) before changing these components. The hook controls tool use; it is not an operating-system sandbox.
