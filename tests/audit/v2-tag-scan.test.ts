// Mechanized native-v2 tag scan (audit routine, not CI-default).
//
// Native v2 (>= 2.8.0 floor) is certified on a construction, not on an upstream
// ordering contract: the engine's ONLY chain-breaking final allow is the
// plan-file guard, it fires only while plan mode is active, and the plugin
// closes every route by which plan mode can arm in a `kimi -p` session. That
// construction is an enumeration over one exact source tree, so it must be
// re-established for every kimi-code version before that version is appended to
// `KIMI_V2_RELEASES` (runtime/kimi-releases.ts). This file is that
// re-establishment, in symbol-level form. It cannot see semantic regressions
// (a new listener that performs a side effect and then vetoes; a tool whose
// `resolveExecution` has effects; a final allow reached via a destructured or
// bracket-notation reference such as `const {allow}=event; allow()` or
// `event['allow']()`, which the literal ".allow()" scan below does not match)
// — those remain the human checklist in docs/upstream-compat-audit.md. The
// sha256 pins below are the backstop: any byte change to a load-bearing file
// (the allow gate, the plan guard, or the restore-folding source the journal
// taint scan depends on) forces a human re-read even when a symbol scan is
// blind to the change.
//
// Run: KIMI_CODE_SOURCE_TAG_DIR=/path/to/kimi-code@<tag> bun test tests/audit/
// Skips (does not fail) when the env var is unset. When the variable names the
// top level of a kimi-code git clone, the per-release suite at the end of this
// file also reads every certified row's tag through `git show`.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";

import stock290Pins from "./pins-2.9.0.json" with { type: "json" };
import stock2100Pins from "./pins-2.10.0.json" with { type: "json" };
import stock2101Pins from "./pins-2.10.1.json" with { type: "json" };
import stock2102Pins from "./pins-2.10.2.json" with { type: "json" };
import stock2110Pins from "./pins-2.11.0.json" with { type: "json" };
import stock2111Pins from "./pins-2.11.1.json" with { type: "json" };
import stock2120Pins from "./pins-2.12.0.json" with { type: "json" };
import stock291Pins from "./pins-2.9.1.json" with { type: "json" };
import { KIMI_V2_RELEASES, kimiVersionsWith } from "../../runtime/kimi-releases.js";
import { PLAN_PAIR_BOOKKEEPING } from "../../runtime/native-v2-preflight.js";

const SOURCE = process.env.KIMI_CODE_SOURCE_TAG_DIR;
const suite = SOURCE !== undefined && existsSync(SOURCE) ? describe : describe.skip;

const CORE = "packages/agent-core-v2/src";
const CORE_RUNTIME = "packages/core/src";
const CLI = "apps/kimi-code/src";
const KAP = "packages/kap-server/src";
const SDK = "packages/node-sdk/src";
const KLIENT = "packages/klient/src";
const ACP = "packages/acp-server/src";

/**
 * Per-version pins for files whose exact bytes decide the construction (>= 2.8.0 floor).
 * A new version MUST add its own row after a human read of the diff; a missing row
 * fails the scan rather than silently accepting drift.
 */
const HASHES_2_8_0: Record<string, string> = {
  [`${CORE}/features/externalHooks/configSection.ts`]: "a95482d27f1a873a64d4e67fda77e844dc8dc29e424acbe03f6ffb094d832b20",
    [`${CORE}/features/externalHooks/internal/types.ts`]: "eb697379c4efdc48b0ee5ac00256d1205b85d99eefb7b19843218d35107852dc",
    [`${CORE}/agent/toolExecutor/beforeToolExecuteEvent.ts`]: "54d52bb02917cebbc97df66e92aa67ea0aab2768fe1b759c9a3f53f27571841b",
    [`${CORE}/features/plan/planService.ts`]: "bca08fffe66ed16dc75d932e39d5e069b70e099ed6fcf37544abe9a8e7cc20d2",
    [`${CORE}/state/eventDispatcherService.ts`]: "d8b74a5001eb6ec4567e674013c002ddad650f1f815f45aca2d1057962821094",
    [`${CORE}/state/state.ts`]: "e48d456b078fd387857599a8b0f7f289623d7d1614230e46b898fa4a1f719e75",
    [`${CORE}/features/plan/planOps.ts`]: "37b3d018746da238686733b66d9e9328248897859ca45f96ae28c26533564637",
    [`${CORE}/app/config/toml.ts`]: "57f3830d4fcbf48bb79f6e400efb53af3198ea64de194b381ff8545ab808e334",
    [`${CORE}/app/sessionExport/wire-scan.ts`]: "29489dabbc2a585a5cc70015a7b160f7c0a13403f102de007bbce89d1a6b5ef9",
    [`${CORE}/wire/wireService.ts`]: "04fcdaf00ce688c2cc4e9e5d243569cee3e7a2717b19a89391d0671bdac995aa",
    [`${CORE}/wire/record.ts`]: "68357abd44314ff757cd049155f35bf772f2310c2bc7dd65b793a05e417fea88",
    [`${CORE}/wire/tree/fork.ts`]: "9588d05ee09f9c5534f19f0c4be7c521b4c74c4071d489073abfa203d533a5a9",
    [`${CLI}/cli/v2/run-v2-print.ts`]: "c7e724748b238245407f6f29e6af42ac41cf84f08a90f382eee51854b1b8ccb3",
    [`${CORE}/app/sessionManager/sessionLookup.ts`]: "d4a087aa8364e1ca1b9c7b2324956d06495c8c54c880c2a767a27560c676129d",
    [`${CORE}/session/sessionActivity/sessionRunGateService.ts`]: "2ed8303ec3d042f3c613ca6e1c62d264178752609128dad710102e54ae523a01",
    [`${SDK}/sdk-rpc-client-v2.ts`]: "0e837e1ccf87f578f4018208b1a5ab1380065c3d68ffb0dbf1f45a48f90552e6",
    [`${CORE}/app/sessionManager/sessionManagerService.ts`]: "9f7b0909c592767c5affd66349d953379758a27e78be9e610fcd7ae020b3f4b6",
    [`${CORE}/workspace/sessionLifecycle/sessionLifecycleService.ts`]: "26aeced07e2a632f1ed9fe1f5b17e5755806084ce3756b841dc7fd4fd1ed8dec",
    [`${CORE}/session/agentLifecycle/agentLifecycleService.ts`]: "b69296cbf00b30993e45c8450f215696e7587a0c88a9b19e837a9cb4879ba3b5",
    [`${CORE}/agent/environmentBinding/environmentBindingService.ts`]: "6fb825ba3b5f38511bc90ce4a3adbfd2f0dd211b46f80490ff4b35deba69ee9b",
    [`${CORE}/agent/environmentBinding/environmentBindingOps.ts`]: "2f65bebb17455c435603520f73089bfdf239864742df86124e3bd8acf2aa5269",
    [`${CORE}/app/config/configService.ts`]: "afa300f75bb7f5be6636bc95686390e5554af36d600b5c77313027c6d2470b7b",
    [`${CORE}/workspace/workspaceTrust/configSection.ts`]: "e10c5e96f0211e3936d03f68ee3695c8573ceb1398aed4e0bb4a3782f500d758",
    [`${CORE}/workspace/workspaceTrust/workspaceTrustStore.ts`]: "ff59ccb811c48fe3e0535becc9a68ad8921962ca5be8ac4e8a02762690fea164",
    [`${CORE}/workspace/workspaceMcpConfig/workspaceMcpConfigService.ts`]: "d1b5324ac1c7242f14c9428fe22809f92a275111610c47684c321dffed82ba8f",
    [`${CORE}/features/externalHooks/agent/agentExternalHooksService.ts`]: "2847e3f3f75247e71bc0fd9139a28a34f7dfca8d9d0cbff87df8d395b3c64222",
    [`${CORE}/agent/tools/os/bash/bashTool.ts`]: "833de1b6a83e39ede4c7973815bf493bcc2a26ccea09bb0df61d0c80fe7b996f",
    [`${CORE}/remote/client/remoteEnvironmentProvider.ts`]: "0260b35b201e632f4e742694f962ee414bd7bbac16eb9193e08540b8e8ad26f9",
    [`${CLI}/cli/prompt-render.ts`]: "ddfc890858766e43d635a37268d6131baf3f82fbab8bd06bd5e16e3d3397265d",
    [`${CLI}/cli/goal-prompt.ts`]: "4db3c76ccdca5bf68bbb34cd083a7ff8bc0ce0363c2630bd0daef4895fd5a801",
    [`${CLI}/cli/headless-exit.ts`]: "d6a77ec31627583ab7acec016fa66070524b72b0a4730d81b7d5ec5f46cfec5c",
    [`${KAP}/protocol/ws-agent.ts`]: "0fda7f2f53f5cf73ba1b8c9fe93573bd1ba926c23c8bc4e194f6d051ae29682e",
    [`${KAP}/transport/ws/v1/agentState.ts`]: "46d265a6ed2baa50c34beccb24255e3185d5b3630b518e8302aa47cedf66a05a",
    [`${KAP}/transport/ws/bearerProtocol.ts`]: "c9ee2315b3872bcc86a1a50ba965cfa43700754b6421873fd9771067c5eb8ec2",
    [`${KAP}/transport/ws/v1/wsConnectionV1.ts`]: "8eed7a6e80a616c1f52599fcce3127e6c43fee2c12b862e3b50df9d05eeb3783",
    [`${KAP}/transport/ws/v1/sessionAgentFeed.ts`]: "bdceb5d5e0481a897f8a096c73e356927b85e8b7723521a4bb33f4d46801bd69",
    [`${KAP}/transport/ws/v1/sessionEventBroadcaster.ts`]: "0765abb76c9f02274b5d9868ec52461daac0434c7b6b97a19f21b42535724b35",
    [`${KAP}/routes/environment.ts`]: "c5e3a48fea50ab98e85b5d5d052e1a2e8e52063d5c843996f0cf5c971ae75f4d",
    [`${KAP}/routes/sessions.ts`]: "40f2640cfb434111597c2aa5129e47ba994f59aa07dbb5fc3913a22156dfad3f",
    [`${KAP}/start.ts`]: "789ac2191601f4a0def5cb8ded6a0000c7a9b7a7529548a32f5be07c540d1d30",
    [`${CORE}/agent/toolExecutor/legacyHooks.ts`]: "e900c7bb1028dab051bfa94f7e5b3c5f60b5049f4d490a2b7e2bad8b75622c0f",
    [`${CORE}/agent/toolExecutor/toolExecutorService.ts`]: "eaf092c3fd053df510b126097bbeffc8901fdbe3a14404acecd23b0fa2adca5f",
    [`${CORE}/agent/toolExecutor/toolExecutor.ts`]: "efb780931c8a690927279dfdd4c4b236709084f1a7f81cd5e6036df721936543",
    [`${CORE}/agent/permissionGate/permissionGateService.ts`]: "e54b9f3c60e16542af71b52211b8eb37eb05a05fdbcae335296075400af34f13",
    [`${CORE}/tool/executor/tool-executor.ts`]: "f4920ab7e585d545525291dab916a16f595ca4b64695f4dc18db7c9d0f29ac94",
    [`${CORE}/tool/executor/legacy-adapter.ts`]: "f0c6044ae8bc8d001e359aead0f0483a9620603e9aa8eec7e6cb670c38f749ca",
    [`${CORE}/features/externalHooks/externalHooksFeature.ts`]: "658b6655cd2484d0001240e3ddbf9bc7c740f94d9ff93cbe83ce472a12188fc1",
    [`${CORE}/wire/human.ts`]: "13bebbc0dfd6774a12a6573d53e4b0df5533db40a44e987020da4b8bbe1c193d",
    [`${CORE}/agent/shellCommand/shellCommandService.ts`]: "412b926a7df371c613b5006423d5b6d0062bb9052f0d34fbe7a26663d9e68006",
    [`${CORE}/features/swarm/agent/swarmService.ts`]: "39e7b76f2ee237d1f55ebc32ea84dee7b7d851d9370c6d4a971732869475ef39",
    [`${CORE}/features/swarm/session/agentRunBatch.ts`]: "6fc11370e81cb68ca1ae6dd89406790127dc3d2631d524bc0f3db908e050e5e4",
    [`${CORE}/features/swarm/session/sessionSwarmService.ts`]: "c2fd0e5a363918ab66f660e4b7b68120f62274dc3e1c6f751e50f6720359c547",
    [`${CORE}/features/swarm/session/swarmMemberTask.ts`]: "0d3dc139b4b3046b6aa924de1ef97a7342a0fef7f7e9680aa1c590b16186b7a4",
    [`${CORE}/agent/task/taskService.ts`]: "84f9c0c2c58903b0e35d80b6e9c8c4f245838fbed23937cdc6afbc58b50ff87e",
    [`${CORE}/agent/tools/task/task-stop/taskStopTool.ts`]: "2b0ea33daa6c7ebb28ecf756332ab2852351a69a7f9d862c37bd571e5f56b039",
    [`${CORE}/session/subagent/subagentService.ts`]: "5f2dac3f6818892bc254f1464dc462bd01bc1e6aec0fc40a11c05ed00b395502",
    [`${CORE}/features/swarm/tools/agent-swarm/agentSwarmTool.ts`]: "9353c5e958f62e7c0ede4bc635b179bda2ed201790fbbf69a16537a935587514",
    [`${CORE}/features/swarm/swarmOps.ts`]: "d7fbf7172ceb102398caaf34293c6c0851efc171d66ffb4a9201807b4d72c15a",
    [`${CORE}/agent/loop/journal.ts`]: "e1c351c9458f1a2e2aa2241d8b47ce3cc1c3673b81c64e70a9db12c14e0df132",
    [`${CORE}/agent/loop/turnOps.ts`]: "f45a1e8e41a2d8374015468fe22bb642d47c97d26ffdbd022aac216c66a919cd",
    [`${CORE}/agent/loop/loopService.ts`]: "5b4ba72ce809711e84b4b05ce3ae1020ec611bbe02c7dfbe321b32bf4f9fc050",
    [`${CORE}/agent/loop/turnProjection.ts`]: "fa4cad103b41fda7b3912e4414e216d71485706055999df3a7ca13f03e82f150",
    [`${CORE}/agent/contextMemory/loopEventFold.ts`]: "bbc2075e28049e68ee9c2cae1c2238c5d7fee91c067afb829380306447a276d4",
    [`${CORE}/session/subagent/mirrorAgentRun.ts`]: "c02c80ed75d961ce9c9f49ca12393bfd0698c9b9fceb69b9970dce439d03e5cb",
    [`${CORE}/_base/di/cascadeEngine.ts`]: "ceb727b65f6a60e1644789b30048e5bb0436270cf01b9924f8985f8a7ac78c21",
    [`${CORE}/_base/di/scope.ts`]: "62118f732d5b27cf784a801b8cc46d51a202d2e690d5cc16003774d62d50b6ff",
    [`${CORE}/features/feature.ts`]: "e0b281a039200524bd289401be1d937d0709dc1951f4352cd130e89656a3451b",
    [`${CORE}/workspace/workspaceDirs/workspaceDirsService.ts`]: "8b93555ab2d73cf12fd7e717ba935017a1add233fb0af10f288d6a731a0b6fa6",
    [`${CORE}/session/workspaceContext/workspaceRoots.ts`]: "8b1d6bfdb3da68afad5b00c9e869270996b32128148027692e446dbbc53e2487",
    [`${CORE}/workspace/workspaceTrust/workspaceTrustService.ts`]: "29c7756014c7f0ad94a640d2183b60bb6e91f36632d634af1284871b08973dc6",
    [`${CORE}/app/sessionIndex/sessionIndexSource.ts`]: "e3659f557668cf798c424e1c4a1c846abf98fe84f0750ee6b313b5baac774055",
    [`${CORE}/workspace/workspaceInstance/workspaceInstanceManagerService.ts`]: "b3df3ca89f671efa6d6f755015a824128f6200937aaf17494de662430771bcb2",
    [`${CORE}/agent/loop/profileAdapter.ts`]: "66440bf899aa19e4a499235cae55f70ea4813061365ddec2b184e0ba4457cd2a",
    [`${CORE}/features/btw/btwService.ts`]: "ba5bdc6cfb2023b998ec04e9d05229d22e978b7483b5bc9a3d8e8448ca2b6d7f",
    [`${CORE}/features/goal/goalService.ts`]: "2f7099b1e7f0320adc193266e5c2fc8dd87716d76574da31411b70e17bf486c9",
    [`${CORE}/features/tower/towerService.ts`]: "2d2d041ecd66c2d204b3a36030e3c8c04870c9ce6fdf561da528c0dc38b12337",
    [`${CORE}/agent/toolDedupe/toolDedupeService.ts`]: "4d47d0d798946652571fc6f653a235ba0de6cb3088a37878eb37e6ad9a33cb98",
    [`${CORE}/agent/toolPolicy/toolPolicyService.ts`]: "364fadd926c88eebccebf7277daae3284bc58b5b78c1cdce4b8d0d2e2682948d",
    [`${CORE}/agent/toolSelect/toolSelectService.ts`]: "86fae31764e5ef88d055b22c84ba9a08c68ca20eb885d8126599839213c72595",
    [`${CORE}/agent/mcp/mcpService.ts`]: "2eeff269aa8f25f35fd32803f661e425d82e6e276de191fae8de89211f222c28",
    [`${CORE}/features/fileHistory/fileHistoryService.ts`]: "59685167b17932f3d1f28a4a5c25af0fa71ab8c92a55f03f6a08b35aedfdeabc",
    [`${CORE}/agent/agentsMdReminder/agentsMdReminderService.ts`]: "c7c3ebc1d19372d664f24635dc65337374d7b4b3f410636920065db2ae4e81db",
    [`${CORE}/features/plan/planFeature.ts`]: "5f225e09c7d2997d35137f33fba9425bfd9c25c0cd2d4f6666a6d9a256fe3e73",
    [`${CORE}/agent/tools/os/write/write.ts`]: "2e68559fcc0cb191ab41145fa84ab83bad8f87a5d8c9d81604e3144e7ce10167",
    [`${CORE}/agent/tools/edit/edit.ts`]: "7041e1d31bbe766e3e00c7f86ade466d1887c575770b51a2022f196df1095eae",
    [`${CORE}/agent/tools/os/bash/bash.ts`]: "16b1de61b520b5a6670c81c6b1d657f7e9ed124acf695e7225322f1dafe39cef",
    [`${KAP}/protocol/ws-control.ts`]: "91cabbf7af237eb11437d6884ca9bb94d8a736e95afbf744cd14b46442eb2cc4",
    [`${KAP}/routes/sessionAgentConfig.ts`]: "6f9c15167ef1696d8726da70b01786fc0040eb0a098689ae1edfbd68c77e99e7",
    [`${CORE}/features/swarm/tools/agent-swarm/agent-swarm.ts`]: "49148cbd55ccfc9218a86f8ed00d66ca2e1da7e75bd6328150bba527c4b652b8",
    [`${CORE}/features/swarm/configSection.ts`]: "fb08489d5d56b17af20fdbd11676cf9a37127519d33e769649dd35c10164e7c3",
    [`${CORE}/features/swarm/swarmFeature.ts`]: "a28426dfd4a2f53fb66e6e00d4e8d6e4a1dd30f37d694bbaff65664c9dab2fd7",
    [`${CORE}/session/subagent/runAgentTurn.ts`]: "2e9769aa29c080a9513d8996ef68888607ade1779bab6d5357e4a6b0346265cb",
    [`${CORE}/session/subagent/spawn.ts`]: "2d826b33e4ddcdf9f2fb2bd839b0ad30889f1448f10b290f39ff4a6ac5256bf9",
    [`${CORE}/session/agentLifecycle/subagentMetadata.ts`]: "75996d22d8d1ec954d59cdc67c95e4ad25ec8685a1e14afaa4529ce3b297f7c4",
    [`${CORE}/session/agentLifecycle/profile/profiles.ts`]: "ca88c1c4034e2e06a5ba9cc2b99e20cba28d7bb29a135a98d60885caaa3c4ba3",
    [`${CORE}/agent/toolExecutor/toolScheduler.ts`]: "6112511b45092a3d63150395166b5610337732a24420cb0f9598d65f8ec667ab",
    [`${CORE}/agent/task/printDefaults.ts`]: "cd96a9ef7b5c44c7b15d197ef73ffced96718ba4306c93cfd17687a62f1d2925",
    [`${CORE}/_base/utils/timer.ts`]: "840147aa36f6c1cdd7bb8a3e479342dfeca2f3a88a885ccb6c0fb3cea7ff9b9a",
    [`${CORE}/_base/utils/abort.ts`]: "e8acf6b9bd0fadddfda105a64a2c5ad1cfb1b735b3dfb15736487e4a43db8991",
    [`${CORE}/features/externalHooks/session/sessionExternalHooksService.ts`]: "201925b50a1a49b104e79a3b6db75de4f527fd2e84c80a7c1df6785506f7b7ab",
    [`${CORE}/features/externalHooks/app/externalHooksRunnerService.ts`]: "63ebf53f2e312ca5984b50bcbaf360d3114221d2fd1c1bd44579df1f69271444",
    [`${CORE}/agent/task/taskOutput.ts`]: "bf03ba076185fb141383f940f7b83ab5e9b26702bae8f3c0333561e3062425a2",
    [`${CORE}/agent/task/configSection.ts`]: "ee84882f5d3fbf0887c6967ea060f2eec31b050aa2c9e1fa8aee752c30906d87",
    [`${CORE}/session/sessionToolPolicy/sessionToolPolicyService.ts`]: "0fd170d82e6bfe8a1e4111886f5ccf1e7ed0532bf0dcbaf6dc911f2993ccce8e",
    [`${CORE}/agent/toolPolicy/evaluate.ts`]: "087c8c39b94ffbc6dfad59a45bac792d8ddbdbfbd8898788644f97062a1f3901",
    [`${CORE}/persistence/backends/node-fs/atomicDocumentStore.ts`]: "2a738b0d4e6e806150d1c2e91b579c035f88ad4fd4aaf571c5e6637a07ef19fa",
    [`${CORE}/persistence/backends/node-fs/fileStorageService.ts`]: "1ce85627f50b58de3fc7d8b0b029bdab9d773eeea96eb8753135078b3b9d0b9e",
    [`${CORE}/session/sessionContext/sessionContext.ts`]: "d64fa89b478cfedfbab5f2f566180415ad972f2e71b25bb55d2fcb684a284b1d",
    [`${CORE}/workspace/sessionLifecycle/internal/addressing.ts`]: "9118987642f8749dc6cce9c1cd130212e807b31dc434059f60578d75725273eb",
    [`${CORE}/features/tower/tools/spawn/spawnTool.ts`]: "fdd1c37384683444bdd7f9b9595265578429061ce1ad1b346382b8bb800c60fc",
    [`${CORE}/agent/tools/ask-user-question/askUserQuestionTool.ts`]: "b6f18610da05b24270a096c7c7ee9305a22c4f6d0974c6078c717a65c626cfda",
    [`${CORE}/agent/tools/agent/agentTool.ts`]: "8200b20096a62222f1ccd0f7ab8a89cdfa7c1c0b3fde8cade31b1bf57c20a3b4",
    [`${CORE_RUNTIME}/tool/tool-executor.ts`]: "320afa56cad79d80e1e2bef4b957e3033b6bfdb3eb141f267bdf948bf79a8c84",
    [`${CORE_RUNTIME}/loop/loop-actor.ts`]: "883a154b1fe3af41ecead4697b5bd465a27aa9c4d9bf07bd44a7611cfeccbf1a",
    [`${CLI}/cli/sub/web/run.ts`]: "04b05b28ac88652779aee73f9e61bd959f5b7c3db1a326d12f09c5d0b66699a8",
    [`${KAP}/routes/meta.ts`]: "152519f2e01799e8f672f5e8c734f88a47afa4917b202a6495eaa211d63de402",
    [`${KAP}/protocol/rest-meta.ts`]: "18516d8a5268747a058f37f7f1e71be47c4eeaa7447b3485909c64ece13a0143",
    [`${KAP}/routes/registerApiV1Routes.ts`]: "cf6bf3db62956b5b21acee22c65e20c21fad8b7d9c17c4fbb2e531dac11ed0bd",
    [`${KAP}/index.ts`]: "ac37b26fdec8937f8b9d8ccf0cd449e1ab0c080cce75633c6eef2c88bac25a5b",
    [`${CORE_RUNTIME}/tool/types.ts`]: "adaabc997192bd0d6139b86ee1c3a56245059eaf70233c65093e34b751fbc5fd",
    [`${CORE_RUNTIME}/tool/args.ts`]: "99360f02a783e65425f668dc3f8bd050fd36a2479a9945a9880d20c1ab905a83",
    [`${CORE_RUNTIME}/tool/output-store.ts`]: "7dd29fcbbadd66abe78d52452b7e4b0ebeb90a6554003f91f1e5480d555d0987",
    [`${CORE_RUNTIME}/tool/validate.ts`]: "5fc3d7906972395ab086425158ac9f691444deaac71a852f038ee31bbbcb1db1",
    [`${CORE_RUNTIME}/loop/create-loop.ts`]: "6d8e4bf9a4fbe30de0d6a75da2c245c53c9a8ae33082afe06fb1d825f41ebb45",
    [`${CORE_RUNTIME}/loop/contract/emitted.ts`]: "9b4c255a31421ed37723ec995214e3952fd2142919c40593774710c15edd2ded",
    [`${CORE_RUNTIME}/llm/policy/policy.ts`]: "77f2dbe6f4cb64fefb4ff16df26f404bb8244c5959c743ee16e2bbe832b1ec09",
    [`${CORE_RUNTIME}/llm/policy/retry.ts`]: "8804d648c0f6b9208d4f3673a35d3c7456152a9d44bb3f1424b2fd1bc9adc864",
    [`${CORE_RUNTIME}/llm/policy/settle.ts`]: "308013b78708641c03ecb854578a62426b44f255d39f124b61f3314b85db63c7",
    [`${CORE_RUNTIME}/llm/policy/recovery.ts`]: "a622a10733b536d4215eac34e52973153038fc508a2e1a39b4682ecf7107ff4f",
    [`${CORE_RUNTIME}/llm/policy/credentials.ts`]: "6a173360e94ce46a99f5714b11e15839000809adc4f0b8f4cb9261aa32832bf6",
    [`${CORE}/llm-adapter/contract/errors.ts`]: "87f74f5c5d749b83971c6777763d63dbf06cc3b43b653cfa46fd66f3e746946b",
    [`${CORE_RUNTIME}/llm/response.ts`]: "df1b9a89183d3f87b13e62fa3bdd656c962c34bb8ac374205fb799e6256d5e5c",
    [`${CORE_RUNTIME}/llm/protocol/errors.ts`]: "f808584bebf6d3089752ad58193fb609dad67b3e63dbb19e08b58d228faec505",
    [`${CORE_RUNTIME}/llm/protocol/rules/status.ts`]: "be47fb08fa85a6304ff934d1d9828594b5607f47caff8b4f110028f8dd081629",
    [`${CORE_RUNTIME}/llm/requester.ts`]: "f10ad24cf1dccc7eb04b6bf71e352989207028629f187673f1f3ba333d626387",
    [`${CORE_RUNTIME}/utils/abort.ts`]: "d1b20d9f1862842419f49c5b259bbc6276ab13ad17a7d7abfc52eeffd56ac911",
    [`${CORE}/features/promptPrediction/promptPrediction.ts`]: "6ceab958a79db24510fcc1f679753075a8230fbbbee2fb835256bf0db5fc5d77",
    [`${CORE}/features/promptPrediction/promptPredictionService.ts`]: "9f921424589ab5a592be39fed84805c2f9a7147788e26090a3798acdd029301b",
    [`${SDK}/v2/resume-replay.ts`]: "9755904af88307320013d230fb2f8860cc7d563693a42d1ed1746b369175e31f",
    [`${KAP}/transport/ws/v1/taskRequests.ts`]: "ba3b5fff35fc372e94a69f3388616c8f1166823121256e096c980433219dda78",
    [`${KAP}/transport/ws/v1/registerWsV1.ts`]: "f0b2e5b8b65bc70c9ee7df92eb993ab1f64e36d717128083849fca772cfea50b",
    [`${CLI}/cli/commands.ts`]: "c801169c5a33b239f82795f9a5774090a79af0ca945225d7192da8f255a49873",
    [`${CLI}/cli/options.ts`]: "ffcbde708de9c4730814f246450f2bd211a51641e83b8dcd4d5b8e4d8f2832e2",
    [`${CLI}/cli/main.ts`]: "e0bccbe77e49768e4d85a4b5317226afc9faeecfdfbf711114b80f76ac4c8105",
    [`${CLI}/cli/update/preflight.ts`]: "5a72c0c69f846f2dfb2cd01862fb143cfe8735bbc6a681856f8bc80a00191cdb",
    [`${CLI}/cli/update/forced.ts`]: "3337af0706eb882fd56b2245a7491375c67ffe357f0730b8bd99e9d033377749",
    [`${CLI}/cli/update/native-swap.ts`]: "8aa424c2d9ae19e506c85bc917ff1deebf35562186152d57dddee4b8e1453739",
    [`${KLIENT}/core/facade/agent.ts`]: "9a37f478ffa5ca249f0fa532dcb70481eddbafea04972122ebbb6b098b4020e3",
    [`${ACP}/session.ts`]: "df7805cf2b677f6990720dcc0d3e072589c071db132777076dc90ee8c7f4fddc",
    [`${CORE}/agent/loop/requestMetadata.ts`]: "25bd79507736a66045859350268b3114020fc13bf5fabcb53f972c91b8e49bbb",
    [`${CORE}/agent/loop/requestObservation.ts`]: "51cac2b8cfb5e4312abc820c737f966711d500b3274cfde072f4220d47433250",
    [`${CORE}/session/requestAttribution/requestAttribution.ts`]: "3a59320b98c5c1a16813c60eea605286ac812eb58079f75517e7120d5435bb48",
    [`${CORE}/session/requestAttribution/requestAttributionService.ts`]: "1f233b5ffc01c9929d5c13012ea8f14d49afd6a264ce7fd0bc606ad047802453",
    [`${KAP}/services/legacyStatus/legacyStatus.ts`]: "b369f294ee6a3a2e53f62819384c5660c51836319824c55e391cc483b23ff0e3",
    [`${KAP}/services/conversation/conversationFold.ts`]: "7c4e6a02883630c1f1b7eb70be729c1d8862b88fdc16739712bf07ad49216c30",
    [`${CORE_RUNTIME}/hook/tool-executor/registry.ts`]: "7c156995f7e90ef4c1d4a9c70a90b510da3c26d822e3fd12b1e0a25fbdebef22",
    [`${CORE_RUNTIME}/hook/registry.ts`]: "002603fe818e910ce87c40049ec256a0b66c3504a94f2b05821a9cc3e0242387",
    [`${CORE_RUNTIME}/hook/result.ts`]: "749b4c9bc71563e0fc3184787d4d2baac36e9df9944d91d4e68ac2da1a2c2e38",
    [`${CORE_RUNTIME}/hook/loop/run.ts`]: "ab1449f2f85debcef1921169217bf4b6f5a0590005b80b39dd94c130c199d7e5",
    [`${CORE_RUNTIME}/hook/loop/registry.ts`]: "bd41686e93f562ff3e38bbc3c77542ee890ef9b1691eaf5dd7cbf9bcac23c912",
    [`${CORE_RUNTIME}/loop/turn/create-turn.ts`]: "b0736f3722b0c03a9a7c9ff9ab8129d86bdd7980f319998df83b9548ba9aac76",
    [`${CORE_RUNTIME}/store/backend/node.ts`]: "645f691cedf65e5041465ed35c2903b837053afe40ce6907d20c0304a77a3d53",
    [`${CORE}/agent/permissionPolicy/permissionPolicyService.ts`]: "b16bbc3c8678eb384dd0589f7e442d8e3ad1c7ecaecdadef8b6ca2499d02f0e1",
    [`${CORE}/agent/permissionPolicy/policies/bash-read-only.ts`]: "f2a640271f33957b95bc67017dbe8264a9632fe37b1f2f451bf09ec1bc47337e",
    [`${CORE}/agent/permissionPolicy/policies/bash-read-only-specs.ts`]: "e90a859048a860f141fd509517729d24d3080130cd7148b3d7759f0f5224563a",
    [`${CORE}/features/plan/tools/exit-plan-mode/exitPlanModeTool.ts`]: "1d36cf9c8bcd8c24ab93199928740f147f6e6a959abf59afbf83f0cead38083a",
    [`${CORE}/features/tower/towerOps.ts`]: "90de8ecdee312b68bcae931f2c2528f8ae827e3cb6559b78429e04742687f28f",
    [`${CORE}/agent/mcp/mcpDiscoveryOps.ts`]: "e0ab31236276de123509579d6b1a9ad8b5bb4110c60468eb4ac72aa009d7fe6c",
    [`${CORE}/agent/mcp/mcpFailureOps.ts`]: "cc345370443fc1064407ca56fb885cc0105a1ed4843628eb237a5c655df7b4a9",
  [`${CORE}/agent/tools/task/task-wait/taskWaitTool.ts`]: "2b6c62a2fc611c6bf27f998d76d3de98f072dde83e91e1fb4ea09fd9aa42dc35",
  [`${CORE}/agent/tools/task/task-wait/task-wait.ts`]: "70a620adb3bad8da904d5e5d77e6e6ac2fa5e8f7540d1c9507a60a269c7b08e2",
};

const PINNED_HASHES: Record<string, Record<string, string>> = {
  "2.12.0": stock2120Pins,
  "2.11.1": stock2111Pins,
  "2.11.0": stock2110Pins,
  "2.10.1": stock2101Pins,
  "2.10.2": stock2102Pins,
  "2.10.0": stock2100Pins,
  "2.9.1": stock291Pins,
  "2.9.0": stock290Pins,
  "2.8.0": HASHES_2_8_0,
  "2.8.1": {
    ...HASHES_2_8_0,
    [`${CORE}/agent/toolSelect/toolSelectService.ts`]: "ced5e3ca3e9ef7230f69be16b55f3237d6516a9461c9f7c53a43644d630f7eb4",
  },
};

/**
 * Every durable plan-state event type at the pinned tag. The journal taint scan
 * (runtime/native-v2-preflight.ts::scanJournalLines) treats any record whose
 * decoded `type` starts with `plan_mode.` or `plan.` as taint; this list is
 * what makes that prefix test complete rather than a guess.
 */
const EXPECTED_PLAN_EVENT_TYPES = [
  "plan_mode.enter",
  "plan_mode.cancel",
  "plan_mode.exit",
  "plan.revision",
];

function abs(rel: string): string {
  return path.join(SOURCE ?? "", rel);
}

function read(rel: string): string {
  return readFileSync(abs(rel), "utf8");
}

function isProductionTs(rel: string): boolean {
  return rel.endsWith(".ts") && !rel.includes("/test/") && !rel.endsWith(".test.ts");
}

function* walk(rel: string): Generator<string> {
  const dir = abs(rel);
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const childRel = path.join(rel, entry);
    if (statSync(abs(childRel)).isDirectory()) {
      yield* walk(childRel);
    } else {
      yield childRel;
    }
  }
}

function filesContaining(roots: string[], needle: string | RegExp): string[] {
  const hits: string[] = [];
  for (const root of roots) {
    for (const rel of walk(root)) {
      if (!isProductionTs(rel)) continue;
      const contents = read(rel);
      const matched = typeof needle === "string" ? contents.includes(needle) : needle.test(contents);
      if (matched) hits.push(rel);
    }
  }
  return hits.sort();
}

function upstreamVersion(): string {
  const pkg = JSON.parse(read("apps/kimi-code/package.json")) as { version: string };
  return pkg.version;
}

function versionAtLeast(version: string, major: number, minor: number): boolean {
  const [maj = 0, min = 0] = version.split(".").map(Number);
  return maj > major || (maj === major && min >= minor);
}

function upstreamAtLeast(major: number, minor: number): boolean {
  return versionAtLeast(upstreamVersion(), major, minor);
}

/** Stock 2.9 moved session lifecycle, trust and MCP config under `project/` and provider errors under `provider-catalog/`. */
const stock29Layout = (version: string) => versionAtLeast(version, 2, 9);
/** Tags audited with the hidden provider-level retry for invalid tool arguments; later tags settle them as failed results. */
const INVALID_ARGUMENT_RETRY: ReadonlySet<string> = new Set(["2.8.0", "2.8.1", "2.9.0"]);
const isStock29 = SOURCE !== undefined && existsSync(SOURCE) && stock29Layout(upstreamVersion());
const isStock210 = isStock29 && upstreamAtLeast(2, 10);
/** 2.11.0 moved subagent, task and MCP agent code under `features/` and rebuilt the tool-executor hook composition. */
const stock211Layout = (version: string) => versionAtLeast(version, 2, 11);
const isStock211 = isStock210 && upstreamAtLeast(2, 11);
const isStock212 = isStock211 && upstreamAtLeast(2, 12);

// At 2.12 KAP re-exports the agent core's protocol schemas.
function protocolSchema(name: string): string {
  const exposed = read(`${KAP}/protocol/${name}.ts`);
  if (!isStock212) return exposed;
  expect(exposed.trim()).toBe(`export * from '@moonshot-ai/agent-core-v2/protocol/${name}';`);
  const pkg = JSON.parse(read("packages/agent-core-v2/package.json"));
  expect(pkg.exports["./protocol/*"].default).toBe("./src/kap/protocol/*.ts");
  return read(`${CORE}/kap/protocol/${name}.ts`);
}

// These tags share the composed services, ACP binding and outbox shutdown paths.
const hasComposedServices = isStock210 && upstreamVersion() !== "2.10.0";
const subagentDir = isStock211 ? `${CORE}/features/subagent/session` : `${CORE}/session/subagent`;
const taskDir = isStock211 ? `${CORE}/features/task/agent` : `${CORE}/agent/task`;
const taskToolsDir = (version: string) => stock211Layout(version) ? `${CORE}/features/task/tools` : `${CORE}/agent/tools/task`;
const mcpDir = isStock211 ? `${CORE}/features/mcp/agent` : `${CORE}/agent/mcp`;
const agentToolPath = isStock211 ? `${CORE}/features/subagent/tools/agent/agentTool.ts` : `${CORE}/agent/tools/agent/agentTool.ts`;
const providerErrors = isStock210 ? "features/providerCatalog/catalog" : isStock29 ? "provider-catalog" : "llm-adapter/contract";
const lifecyclePath = (version: string) => stock29Layout(version)
  ? `${CORE}/project/sessionLifecycle/sessionLifecycleService.ts`
  : `${CORE}/workspace/sessionLifecycle/sessionLifecycleService.ts`;
const trustModule = isStock29 ? "project/projectTrust" : "workspace/workspaceTrust";
// The SDK's setPlanMode is the host's explicit plan toggle; print never calls it.
const SDK_PLAN_ENTRY = isStock211 ? "input.enabled ? agent.enterPlan() : agent.cancelPlan()," : "return agent.enterPlan()";

suite("native-v2 tag scan (>= 2.8.0 floor): the no-plan construction holds at this source tree", () => {
  test("the tag meets the >= 2.8.0 floor, is pinned, and its load-bearing files are byte-identical", () => {
    const version = upstreamVersion();
    expect(upstreamAtLeast(2, 8), `kimi-code ${version} is below the 2.8.0 floor`).toBe(true);
    const pins = PINNED_HASHES[version];
    expect(pins, `no pinned hashes for kimi-code ${version}; audit the diff and add a row`).toBeDefined();
    for (const [rel, expected] of Object.entries(pins ?? {})) {
      const actual = createHash("sha256").update(readFileSync(abs(rel))).digest("hex");
      expect(actual, `${rel} changed since the audited ${version} bytes`).toBe(expected);
    }
  });

  if (isStock212) test("the split launcher still enters the CLI without drawing early input, and print fails on unflushed journals", () => {
    orderedIndexes(read("apps/kimi-code/tsdown.config.ts"), [
      "entry: ['./src/launcher.ts']", "entryFileNames: 'main.mjs'", "entry: ['./src/main.ts']", "entryFileNames: 'app.mjs'",
    ], "CLI bundle entries");
    orderedIndexes(read(`${CLI}/native/cache-base.ts`), [
      "optionalEnvValue(env, 'KIMI_CODE_CACHE_DIR')", "if (cacheDirEnv !== null) return cacheDirEnv;", "if (platform === 'darwin')",
    ], "explicit cache location before platform defaults");
    expect(read(`${CLI}/launcher.ts`)).toContain("void import(new URL('app.mjs', import.meta.url).href);");
    expect(read(`${CLI}/main.ts`)).toContain("const { main } = await import('./cli/main');");
    expect(read(`${CLI}/early-input/show.ts`)).toContain("if (process.argv.length > 2 || !process.stdin.isTTY || !process.stdout.isTTY) return undefined;");
    orderedIndexes(read(`${CLI}/cli/v2/run-v2-print.ts`), [
      "raceWithTimeout(flushWires(), CLI_SHUTDOWN_TIMEOUT_MS)", "journalFlushFailed = true;", "await client.close();",
      "appendLogs.unflushedCount(sessionJournalScope);", "if (journalFlushFailed || unsavedCount > 0) {",
      "if (!process.exitCode) process.exitCode = 1;",
    ], "print journal shutdown");
  });

  if (isStock210 && upstreamVersion() === "2.10.2") test("print and child turns wait for startup before dispatch", () => {
    const print = read(`${CLI}/cli/v2/run-v2-print.ts`);
    orderedIndexes(print, [
      "async function runNativeTurn(", "await loop.ready();", "const { id } = loop.submit(",
    ], "first print submission");
    const child = read(`${subagentDir}/runAgentTurn.ts`);
    orderedIndexes(child, [
      "options.signal.throwIfAborted();", "await loop.ready();", "options.signal.throwIfAborted();",
      "if (request.kind === 'retry')", "retry: () => loop.retry()", "const { id } = loop.submit(",
    ], "cancellation during child startup must precede retry or submission");
  });

  if (isStock29) test("stock ACP creates a local session without a prompt and local resume follows the verified root", () => {
    const server = read(`${ACP}/server.ts`);
    const create = server.slice(server.indexOf("async newSession("), server.indexOf("async unstable_forkSession("));
    expect(create).toContain("workDir: params.cwd");
    expect(create).toContain("environmentId: 'local'");
    expect(create).toContain("this.activateSession(meta.id)");
    expect(create).not.toContain(".prompt(");
    if (hasComposedServices) {
      orderedIndexes(create, [
        "await this.ensureAuthed()", "this.klient.global.sessions.create({",
        "environmentId: 'local'", "sessionId: meta.id", "this.activateSession(meta.id)",
      ], "owned ACP session");
      const wire = sliceBetween(server, "private async wireSession(", "private async activateSession(");
      expect(wire).toContain("const session = this.klient.session(sessionId);");
      expect(wire).toContain("await this.bindDefaultModel(session.agent('main'));");
      expect(server).toContain("this.sessions.set(sessionId, acpSession);");
      const start = read(`${ACP}/start.ts`);
      const bus = sliceBetween(start, "resolveMainAgentBus: (sessionId) => {", "resolveServer(server);");
      expect(bus).toContain("const session = getLiveSessionById(core.accessor, sessionId);");
      expect(bus).toContain("session?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)?.accessor.get(IEventBus)");
      expect(read(`${ACP}/session.ts`)).toContain("const bus = this.resolveMainAgentBus(this.sessionId);");
    }
    expect(server).toContain("await this.klient.session(params.sessionId).close()");
    expect(read(`${CORE}/features/swarm/agent/swarm.ts`)).toContain("SWARM_MODE_ENV = 'KIMI_CODE_SWARM'");
    expect(read(`${CORE}/session/workspaceContext/workspaceRoots.ts`)).toContain("session.environmentCwd ?? projectRoot ?? session.cwd");
    expect(read(lifecyclePath(upstreamVersion()))).toContain("const primary = this.projectContext.meta.root");
    expect(read(`${CORE}/app/project/fileProjectPersistence.ts`)).toContain("root: normalizeDir(entry.root)");
  });

  test("nothing calls the emitter's final allow; plan-file allow sits behind skipPermitting", () => {
    const sites = filesContaining([CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP], ".allow()");
    expect(sites).toEqual([]);
    if (isStock211) {
      // The emitter is deleted, so no allow of any spelling is left to produce.
      expect(filesContaining([CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP], /\ballow: true\b/)).toEqual([]);
      expect(existsSync(abs(`${CORE}/agent/toolExecutor/beforeToolExecuteEvent.ts`))).toBe(false);
      return;
    }
    expect(filesContaining([CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP], /\ballow: true\b/)).toEqual([
      `${CORE}/agent/toolExecutor/beforeToolExecuteEvent.ts`,
    ]);
    expect(read(`${CORE}/agent/toolExecutor/beforeToolExecuteEvent.ts`)).toContain(
      "if (event.finalAllowed) return { allow: true };",
    );
  });

  test("plan service entry callers match the exact audited tool surface", () => {
    expect(filesContaining([CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP], "new PlanModeEnter(")).toEqual([
      `${CORE}/features/plan/planService.ts`,
    ]);
    const enterCallers = filesContaining([CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP], "IAgentPlanService").filter((rel) =>
      read(rel).includes(".enter("),
    );
    expect(enterCallers).toEqual([
      lifecyclePath(upstreamVersion()),
      `${KAP}/routes/sessionAgentConfig.ts`,
    ]);
    expect(filesContaining([CORE], "EnterPlanMode")).toEqual([]);
  });

  test("host plan entry stays explicit and outside the print runner", () => {
    expect(read(`${SDK}/sdk-rpc-client-v2.ts`)).toContain(SDK_PLAN_ENTRY);
    expect(read(`${KLIENT}/core/facade/agent.ts`)).toContain(
      "enterPlan: () => call(scope, 'agentPlanService', 'enter', []) as Promise<void>",
    );
    expect(read(`${ACP}/session.ts`)).toContain("await this.agent.enterPlan();");
    expect(read(`${CLI}/cli/v2/run-v2-print.ts`)).not.toContain("setPlanMode(");
  });

  test("print bootstrap preserves provenance, local-selection, and host-only plan boundaries", () => {
    const runner = read(`${CLI}/cli/v2/run-v2-print.ts`);
    const marker = runner.indexOf("writeExperimentalVersion(");
    const sdk = runner.indexOf("new SDKRpcClientV2(");
    expect(marker).toBeGreaterThan(-1);
    expect(sdk).toBeGreaterThan(marker);
    expect(runner).not.toContain("setPlanMode(");
    expect(runner).toContain("environmentId: opts.environment");
    expect(runner).toContain("environmentCwd: opts.environmentCwd");
    if (isStock211) {
      // One call covers fresh and resumed sessions, inside the run gate and before the turn.
      orderedIndexes(runner, [
        "resolved.session.accessor.get(ISessionRunGate).begin();",
        "const permission = resolved.agent.accessor.get(IAgentPermissionModeService);",
        "permission.setMode('auto');",
        "await runTurnOnce();",
      ], "print forces auto before its turn");
      expect(runner.split("setMode('auto')").length - 1).toBe(1);
    } else {
      expect(runner).toContain("permissionMode.setMode('auto')");
      expect(runner).toContain("agent.accessor.get(IAgentPermissionModeService).setMode('auto')");
    }
    const sdkClient = read(`${SDK}/sdk-rpc-client-v2.ts`);
    expect(sdkClient).toContain("override async setPlanMode(");
    expect(sdkClient).toContain(SDK_PLAN_ENTRY);
  });

  test("environment and workspace-trust dependencies are explicitly reviewed", () => {
    expect(read(`${CORE}/app/sessionManager/sessionManagerService.ts`)).toContain(
      "options.environmentId === LOCAL_ENVIRONMENT_ID",
    );
    expect(read(lifecyclePath(upstreamVersion()))).toContain(
      "environment.environmentId === LOCAL_ENVIRONMENT_ID",
    );
    expect(read(`${CORE}/agent/environmentBinding/environmentBindingOps.ts`)).toContain(
      "static override readonly type = 'environment.set_binding'",
    );
    const trust = read(`${CORE}/${trustModule}/configSection.ts`);
    expect(trust).toContain("requireTrust: z.boolean().optional()");
    expect(trust).toContain("requireTrust: true");
    expect(read(`${CORE}/${trustModule}/${isStock29 ? "projectTrustStore" : "workspaceTrustStore"}.ts`)).toContain(
      "if (!this.trustGateEnabled()) return true",
    );
    expect(read(isStock29 ? `${CORE}/project/projectMcpConfig/projectMcpConfigService.ts` : `${CORE}/workspace/workspaceMcpConfig/workspaceMcpConfigService.ts`)).toContain(
      "includeProject: trusted",
    );
  });

  test("WebSocket state proof remains authenticated and bound to the live main agent", () => {
    const schema = protocolSchema("ws-agent");
    for (const field of ["session_id", "agent_id", "model", "permission_mode", "plan_mode", "swarm_mode", "tower_mode"]) {
      expect(schema).toContain(field);
    }
    expect(read(`${KAP}/transport/ws/bearerProtocol.ts`)).toContain("kimi-code.bearer.");
    expect(read(`${KAP}/transport/ws/v1/agentState.ts`)).toContain("readAgentState");
    const broadcaster = read(`${KAP}/transport/ws/v1/sessionEventBroadcaster.ts`);
    const control = protocolSchema("ws-control");
    expect(control).toContain("type: z.literal('subscribe')");
    expect(control).toContain("type: z.literal('response')");
    expect(control).toContain("request_id: z.string().min(1)");
    expect(control).toContain("session_id: z.string().min(1)");
    expect(control).toContain("agent_ids: z.array(z.string().min(1)).min(1).optional()");
    expect(control).not.toContain("server_hello");
    const connection = read(`${KAP}/transport/ws/v1/wsConnectionV1.ts`);
    expect(connection).toContain("agentIds ?? [MAIN_AGENT_ID]");
    expect(connection).toContain("this.respond(requestId, ErrorCode.SUCCESS)");
    expect(connection).not.toContain("client_hello");
    const accepted = broadcaster.indexOf("accepted?.();");
    const snapshot = broadcaster.indexOf("this.sendAgentLists(state, target, added);");
    expect(accepted).toBeGreaterThan(-1);
    expect(snapshot).toBeGreaterThan(accepted);
    // 2.10.1 removed the REST binding route. The plugin uses owned local ACP
    // on that row; retain the route check on every earlier tag.
    if (!hasComposedServices) expect(read(`${KAP}/routes/environment.ts`)).toContain("path: '/sessions/{session_id}/environment'");
    const start = read(`${KAP}/start.ts`);
    expect(start).toContain("extractWsBearerToken(req.headers['sec-websocket-protocol'])");
    orderedIndexes(start, [
      "ok = await validateCredential(candidate)",
      ...(hasComposedServices ? ["if (!ok)", "401 Unauthorized", "return;", "await proxyHostWebSocket("] : []),
      hasComposedServices ? "wssV1.handleUpgrade(req, socket, head" : "wss.handleUpgrade(req, socket, head",
    ], "authenticate before WebSocket upgrade");
  });

  test("JSON bootstrap and meta preserve authenticated direct-subscription discovery", () => {
    const web = read(`${CLI}/cli/sub/web/run.ts`);
    expect(web).toContain("randomBytes(32).toString('base64url')");
    expect(web).toContain("timingSafeEqual(actual, expected)");
    expect(web).toContain("'--json cannot be combined with --dangerous-bypass-auth.'");
    expect(web).toContain("'--json cannot be combined with --socket.'");
    expect(web).toContain("authTokenService: createEphemeralAuthTokenService(ephemeralToken!)");
    expect(web).toContain("skipInstanceRegistry: true");
    expect(web).toContain("logToStderr: true");
    expect(web).toContain("origin: normalizedOrigin");
    expect(web).toContain("ws_url: wsUrl");
    expect(web).toContain("kimi_agent_protocol_version: KIMI_AGENT_PROTOCOL_VERSION");
    expect(web).toContain("authTokenService: options.authTokenService");
    expect(web).toContain("disableAuth: options.dangerousBypassAuth");
    const meta = read(`${KAP}/routes/meta.ts`);
    if (isStock212) expect(meta).toContain("import { KIMI_AGENT_PROTOCOL_VERSION } from '../protocolVersion';");
    expect(isStock212 ? read(`${KAP}/protocolVersion.ts`) : meta).toContain("KIMI_AGENT_PROTOCOL_VERSION = '1.0.0'");
    expect(meta).toContain("kimi_agent_protocol_version: KIMI_AGENT_PROTOCOL_VERSION");
    expect(meta).toContain("websocket: true as const");
    expect(meta).toContain("interactions_list: true as const");
    expect(meta).toContain("session_wait: true as const");
    expect(meta).toContain("dangerous_bypass_auth: opts.dangerousBypassAuth");
    const schema = protocolSchema("rest-meta");
    expect(schema).toContain("kimi_agent_protocol_version: z.string().min(1)");
    expect(schema).toContain("product: z.string().min(1).optional()");
    expect(schema).toContain("interactions_list: z.literal(true)");
    expect(schema).toContain("session_wait: z.literal(true)");
    const routes = read(`${KAP}/routes/registerApiV1Routes.ts`);
    expect(routes).toContain("product: opts.hostIdentity.productName");
    expect(routes).toContain("serverId: opts.serverId ?? ulid()");
    const versionModule = isStock212 ? "protocolVersion" : "routes/meta";
    expect(read(`${KAP}/index.ts`)).toContain(`export { KIMI_AGENT_PROTOCOL_VERSION } from './${versionModule}';`);
    const start = read(`${KAP}/start.ts`);
    expect(start).toContain("const disableAuth = opts.disableAuth === true || opts.socketPath !== undefined;");
    expect(start).toContain("if (!disableAuth) {");
    expect(start.indexOf("createAuthHook(authTokenService")).toBeLessThan(
      start.indexOf("await registerApiV1Routes("),
    );
  });

  test("default_plan_mode is a plain optional boolean with default false and no env binding", () => {
    const section = read(`${CORE}/features/plan/configSection.ts`);
    expect(section).toContain("z.boolean().optional()");
    expect(section).toContain("defaultValue: false");
    expect(section).not.toMatch(/\benv\s*:/);
    expect(section).toContain("DEFAULT_PLAN_MODE_SECTION = 'defaultPlanMode'");
    const toml = read(`${CORE}/app/config/toml.ts`);
    expect(toml).toContain("return str.replaceAll(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());");
    expect(toml).toContain("const domain = snakeToCamel(key);");
    const flag = read(`${CORE}/app/flag/flag.ts`);
    const normalization = isStock210 ? read(`${CORE}/app/flag/experimentalConfig.ts`) : flag;
    if (isStock210) expect(flag).toContain("from './experimentalConfig'");
    expect(normalization).toContain(isStock29 ? "out[profile] = isPlainObject(rawBucket) ? cloneRecord(rawBucket) : rawBucket" : "isPlainObject(rawSnake) ? cloneRecord(rawSnake) : rawSnake");
    expect(flag).toContain("fromToml: experimentalFromToml");
    expect(existsSync(abs(`${CORE}/session/subagent/flag.ts`))).toBe(false);
    expect(filesContaining([CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP], /subagent_fork|SUBAGENT_FORK/)).toEqual([]);
    expect(read(`${CORE}/features/tower/tower.ts`)).toContain("TOWER_FLAG_ID = 'tower'");
  });

  test("print mode still rejects --plan and intercepts only /goal", () => {
    expect(read(`${CLI}/cli/options.ts`)).toContain("Cannot combine --prompt with --plan.");
    const runner = read(`${CLI}/cli/v2/run-v2-print.ts`);
    expect(runner).toContain("parseHeadlessGoalCreate(");
    expect(runner).not.toContain("dispatchInput(");
    expect(runner).not.toContain("'/plan'");
    expect(runner).toContain("plan.cancel();");
    expect(runner).toContain(isStock211 ? "await notePlanMode(agent, sessionId);" : "await notePlanMode(agent, opts.session);");
    expect(runner).toContain("default_plan_mode is not applied in print mode");
  });

  test("print and update boundaries remain local, noninteractive, and goal-scoped", () => {
    const options = read(`${CLI}/cli/options.ts`);
    for (const flag of ["--yolo", "--auto", "--plan"]) {
      expect(options).toContain(`Cannot combine --prompt with ${flag}.`);
    }
    expect(options).toContain("Cannot combine --environment with --session/--continue:");
    const runner = read(`${CLI}/cli/v2/run-v2-print.ts`);
    expect(runner).toContain("nonInteractive: true");
    expect(runner).not.toMatch(/promptPrediction|predictNextPrompt/);
    const prediction = read(`${CORE}/features/promptPrediction/promptPredictionService.ts`);
    expect(prediction).toContain(isStock29 ? "scope.loop.requester.with({" : "type: 'operation'");
    expect(prediction).toContain(isStock29 ? "attributes: { kind: 'prediction'" : "requestKind: 'prompt_prediction'");
    if (isStock212) {
      expect(prediction).toContain("if (bootstrap.args.nonInteractive === true) return;");
      expect(prediction).toContain("if (plan !== null || !stillCurrent(current, scope, contextSnapshot))");
    } else {
      expect(prediction).toContain("if (plan !== null || !this.stillCurrent(active, scope, contextSnapshot))");
    }
    const goal = read(`${CLI}/cli/goal-prompt.ts`);
    expect(goal).toContain("complete: 0");
    expect(goal).toContain("blocked: 3");
    expect(goal).toContain("paused: 6");
    expect(goal).toContain("if (parsed.kind !== 'create') return undefined;");
    if (isStock211) {
      // The turn a goal run submits, and so its journal prompt and stored preview, is the whitespace-collapsed objective.
      orderedIndexes(goal, ["const args = trimmed.replace(/^\\/goal/, '').trim();", "const parsed = parseGoalCommand(args);", "return { objective: parsed.objective, replace: parsed.replace };"], "headless goal parse");
      const parser = isStock212 ? "utils/goal-command.ts" : "tui/commands/goal.ts";
      orderedIndexes(sliceBetween(read(`${CLI}/${parser}`), "export function parseGoalCommand(", "\n}\n"), [
        "const tokens = args.split(/\\s+/);", "if (tokens[index] === '--') {", "const objective = tokens.slice(index).join(' ').trim();",
      ], "goal objective");
      orderedIndexes(runner, ["await runNativeGoalTurn(", "goalCreate.objective,"], "the goal turn submits the objective");
    }
    expect(read(`${CLI}/cli/update/preflight.ts`)).toContain("env['KIMI_CODE_NO_AUTO_UPDATE']");
    expect(read(`${CLI}/cli/update/forced.ts`)).toContain("if (!isInteractive) return 'continue';");
    const swap = read(`${CLI}/cli/update/native-swap.ts`);
    expect(swap).toContain("staged.manual !== true &&");
    expect(swap).toContain("isAutoUpdateDisabledByEnv(deps.env)");
  });

  if (!isStock211) test("every tool execution passes the reviewed before-execute emitter composition", () => {
    const callers = filesContaining([CORE], "fireBeforeExecute(");
    expect(callers).toEqual([
      `${CORE}/agent/toolExecutor/beforeToolExecuteEvent.ts`,
      `${CORE}/agent/toolExecutor/legacyHooks.ts`,
      `${CORE}/agent/toolExecutor/toolExecutorService.ts`,
    ]);
  });

  if (!isStock211) test("the before-execute subscriber population is exactly the audited set", () => {
    expect(filesContaining([CORE], "registerLegacyStarting(")).toEqual([
      `${CORE}/agent/toolExecutor/legacyHooks.ts`,
      `${CORE}/agent/toolExecutor/toolExecutor.ts`,
      `${CORE}/agent/toolExecutor/toolExecutorService.ts`,
      `${CORE}/features/btw/btwService.ts`,
      ...(isStock29 ? [] : [`${CORE}/features/externalHooks/agent/agentExternalHooksService.ts`]),
      `${CORE}/features/goal/goalService.ts`,
      `${CORE}/features/tower/towerService.ts`,
    ]);
    expect(filesContaining([CORE], "registerHook(")).toEqual([
      `${CORE}/agent/agentsMdReminder/agentsMdReminderService.ts`,
      `${CORE}/agent/permissionGate/permissionGateService.ts`,
      `${CORE}/agent/shellCommand/shellCommandService.ts`,
      `${CORE}/agent/task/taskService.ts`,
      `${CORE}/agent/toolDedupe/toolDedupeService.ts`,
      `${CORE}/agent/toolExecutor/toolExecutor.ts`,
      `${CORE}/agent/toolExecutor/toolExecutorService.ts`,
      `${CORE}/agent/toolPolicy/toolPolicyService.ts`,
      ...(isStock210 ? [] : [`${CORE}/agent/toolSelect/toolSelectService.ts`]),
      `${CORE}/features/externalHooks/agent/agentExternalHooksService.ts`,
      `${CORE}/features/fileHistory/fileHistoryService.ts`,
      `${CORE}/features/plan/planService.ts`,
      ...(isStock210 ? [`${CORE}/features/toolSelect/toolSelectService.ts`, `${CORE}/features/tower/towerService.ts`] : []),
    ]);
    expect(filesContaining([CORE], "registerToolBatchStarting(")).toEqual([
      `${CORE}/agent/loop/loop.ts`,
      `${CORE}/agent/loop/loopService.ts`,
      `${CORE}/features/swarm/agent/swarmService.ts`,
    ]);
  });

  if (isStock210) test("hook reloads serialize and the managed child can disable file watchers", () => {
    const runner = read(`${CORE}/features/externalHooks/app/externalHooksRunnerService.ts`);
    expect(runner).toContain("this.reloadTail = this.reloadTail.catch(() => undefined).then(() => this.loadSafe());");
    const dispatch = isStock212 ? [
      "const [shellResults, jsResults] = await Promise.all([", "runMatchedHooks(", "this.runMatchedRuntimeHooks(event, normalizedArgs),",
      "const results = [...shellResults, ...jsResults];", "return results;",
    ] : ["await runMatchedHooks("];
    orderedIndexes(runner, ["private async triggerInner(", "await this.reloadTail;", ...dispatch], "reload before dispatch");
    const agent = read(`${CORE}/features/externalHooks/agent/agentExternalHooksService.ts`);
    orderedIndexes(agent, [
      "private async runPreToolUse(", "await this.runner.settled();", "this.runner.hasHooksFor('PreToolUse')",
      "this.runner.trigger('PreToolUse'", "toolCallId: context.call.id",
    ], "wait for hook configuration before matching the original call");
    const watch = read(`${CORE}/human/utils/watch.ts`);
    expect(watch).toContain("if (!isWatchEnabled()) return disabledWatchHandle();");
    orderedIndexes(watch, [
      "WATCH_ENV = 'KIMI_CODE_WATCH'", "FALSE_WATCH_ENV = new Set(['0'", "process.env[WATCH_ENV]",
      "if (FALSE_WATCH_ENV.has(raw)) return false;", "return watchEnabledFromConfig;",
    ], "watch environment overrides config");
  });

  if (!isStock211) test("generic executors are constructed only inside the managed agent composition", () => {
    expect(filesContaining([CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP], "new ToolExecutor(")).toEqual([
      `${CORE}/agent/toolExecutor/toolExecutorService.ts`,
    ]);
    const service = read(`${CORE}/agent/toolExecutor/toolExecutorService.ts`);
    expect(service.indexOf("this.legacyStarting.fireBeforeExecute(")).toBeGreaterThan(-1);
    expect(service.indexOf("this.legacyStarting.fireBeforeExecute(")).toBeLessThan(service.indexOf("new ToolExecutor("));
    const loop = read(`${CORE_RUNTIME}/loop/loop-actor.ts`);
    expect(loop).toContain("executor.execute(");
  });

  if (!isStock211) test("the shared hook registry keeps the legacy emitter ahead of every registered starting hook", () => {
    const service = read(`${CORE}/agent/toolExecutor/toolExecutorService.ts`);
    expect(service).not.toContain("composeToolExecutorHooks(");
    orderedIndexes(service, [
      "const legacyHook: AgentToolHook = {",
      "const decision = await this.legacyStarting.fireBeforeExecute(legacyExecutionContext(context));",
      "return legacyStartingDecision(context, decision);",
      "const registry = createToolExecutorHookRegistry<LegacyToolAgentContext, LegacyToolPreparation>();",
      "for (const hook of [resetHook, legacyHook, ...hooks, internalHook]) {",
      "if (hook.starting !== undefined) registry.addToolHook({ point: 'starting', hook: hook.starting.bind(hook) });",
      "return registry.hook;",
    ], "toolExecutorService composition");
    expect(service).toContain("private readonly hooks: AgentToolHook[] = [];");
    const register = service.slice(service.indexOf("  registerHook(hook: AgentToolHook) {"));
    expect(register.slice(0, register.indexOf("\n  }\n"))).toContain("this.hooks.push(hook);");

    const chain = read(`${CORE_RUNTIME}/hook/tool-executor/registry.ts`);
    const starting = chain.slice(chain.indexOf("    async starting(items, [context], control) {"));
    orderedIndexes(starting.slice(0, starting.indexOf("    async permitting(")), [
      "for (const item of items) {",
      "const decision = await control.invoke(item, [current]) as ToolStartingDecision | void;",
      "if (decision === undefined) continue;",
      "if ('reject' in decision) return decision;",
      "if ('args' in decision) {",
      "if ('skipPermitting' in decision) {",
      "return rewritten ? { skipPermitting: true, args: current.args } : { skipPermitting: true };",
    ], "tool-executor registry starting chain");

    const registry = read(`${CORE_RUNTIME}/hook/registry.ts`);
    expect(registry).toContain("const items = [...groups.values()].flatMap(");

    const executor = read(`${CORE_RUNTIME}/tool/tool-executor.ts`);
    orderedIndexes(executor, [
      "const starting = await this.decide('starting'",
      "if (starting === undefined || !('skipPermitting' in starting))",
      "const permitting = await this.decide('permitting'",
      "await this.host.hook?.beforeExecute?.(this.decisionContext())",
      "returned = await tool.execute(toolContext)",
    ], "tool-executor phases");
    const legacy = read(`${CORE}/agent/toolExecutor/legacyHooks.ts`);
    expect(legacy).toContain("if (decision?.allow === true) return { skipPermitting: true };");
    expect(legacy).toContain("if (decision?.veto !== undefined)");
    expect(read(`${CORE}/agent/permissionGate/permissionGateService.ts`)).toContain(
      "return decision !== undefined && 'skipPermitting' in decision ? undefined : decision;",
    );
  });

  if (!isStock211) test("managed PreToolUse runs before the plan guard on the exact tag", () => {
    const moved = "If either registration moves, hook-before-plan ordering becomes construction-order dependent; re-audit it.";
    const external = read(`${CORE}/features/externalHooks/agent/agentExternalHooksService.ts`);
    const tools = external.slice(external.indexOf("  private registerToolHooks(toolExecutor: IAgentToolExecutorService): void {"));
    const body = tools.slice(0, tools.indexOf("\n  }\n"));
    const legacy = body.indexOf("this._register(registerLegacyStarting(toolExecutor, async (event) => {");
    const registered = body.indexOf("this._register(toolExecutor.registerHook({");
    if (isStock29) {
      expect(body).toContain("validating: (context) => this.runPreToolUse(context)");
      const executor = read(`${CORE_RUNTIME}/tool/tool-executor.ts`);
      orderedIndexes(executor, ["this.decide('validate'", "await this.prepare(tool)", "this.decide('starting'", "this.decide('permitting'", "await tool.execute(toolContext)"], "stock validation and execution order");
      orderedIndexes(external, ["await this.runner.trigger('PreToolUse'", "blockDecision('PreToolUse', results)", "if (block !== undefined)", "updatedInputDecision(results)", "return { args: mutation.value }"], "hook denial before optional argument replacement");
    } else {
      expect(legacy, moved).toBeGreaterThan(-1);
      expect(registered, moved).toBeGreaterThan(legacy);
      const legacyBlock = body.slice(legacy, registered);
      expect(legacyBlock, moved).toContain("const reason = await this.runPreToolUse(event);");
      expect(legacyBlock, moved).toContain("if (reason !== undefined) event.veto(denyToolExecution(reason));");
      const registeredBlock = body.slice(registered);
      expect(registeredBlock, moved).not.toContain("runPreToolUse");
      expect(registeredBlock, moved).not.toMatch(/\bstarting\s*:/);
    }
    expect(external.split("this.runPreToolUse(").length - 1, moved).toBe(1);

    const plan = read(`${CORE}/features/plan/planService.ts`);
    expect(plan, moved).not.toContain("registerLegacyStarting(");
    const guard = plan.slice(plan.indexOf("  private registerPlanGuard(toolExecutor: IAgentToolExecutorService): IDisposable {"));
    expect(guard.slice(0, guard.indexOf("\n  }\n")), moved).toContain(
      "return toolExecutor.registerHook({\n      starting: (context) => this.guardToolExecution(context),",
    );
    const check = plan.slice(plan.indexOf("  private async guardToolExecution("));
    const gate = check.indexOf("    if (plan === null) return undefined;\n\n    if (toolName === 'Write' || toolName === 'Edit') {");
    expect(gate).toBeGreaterThan(-1);
    expect(check.indexOf("if (target !== undefined && (await this.writesOnlyPlanFile(context, target))) {")).toBeGreaterThan(gate);
  });

  if (isStock212) test("runtime JS hooks and external model transports require KAP registration, not just persisted provider IDs", () => {
    const roots = [CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP];
    const providers = `${CORE}/features/plugin/app/runtimeProviders.ts`;
    expect(filesContaining(roots, /\.registerRuntimeHook(?:\?\.)?\s*\(/)).toEqual([`${KAP}/transport/ws/v1/pluginRequests.ts`]);
    expect(filesContaining(roots, /\.registerProvider(?:\?\.)?\s*\(/)).toEqual([`${KAP}/services/plugins/pluginProviderOps.ts`]);
    expect(filesContaining(roots, /\.registerRuntimeProvider(?:\?\.)?\s*\(/)).toEqual([providers]);
    expect(filesContaining(roots, /\b(?:acpTransport|backendTransport)\s*:/)).toEqual([`${CORE}/features/providerCatalog/catalog/providerCatalogService.ts`]);
    const runtime = read(providers);
    const seed = sliceBetween(runtime, "private seedKnownDynamicProvidersFromDisk(): void {", "private persistKnownDynamicProvider(");
    expect(seed).toContain("this.providerCatalog.recordKnownDynamicProvider?.(item.trim())");
    expect(seed).not.toContain("registerRuntimeProvider");
    orderedIndexes(runtime, [
      "async registerProvider(", "if (!this.flags.enabled(UI_PLUGINS_FLAG_ID))", "throw new Error2(",
      "this.providerCatalog.registerRuntimeProvider(registration);",
      "async reconcile()", "const current = this.providerCatalog.listRuntimeProviders();", "if (current.length === 0) return;",
      "for (const reg of current)", "if (reg.transport.kind === 'http')", "this.providerCatalog.registerRuntimeProvider({",
    ], "only live HTTP registrations can be re-registered on reconcile");
    expect(read(`${CORE}/features/externalHooks/app/externalHooksRunnerService.ts`))
      .toContain("if (this.flags !== undefined && !this.flags.enabled(UI_PLUGINS_FLAG_ID))");
    orderedIndexes(read(`${CORE}/agent/loop/loopService.ts`), [
      "const model = this.providerCatalog.get(resolved.modelAlias);",
      "(model.acpTransport !== undefined || model.backendTransport !== undefined) &&",
      "return this.acpTurnRunner.createRequester(model, config)",
    ], "external requester selection");
  });

  if (isStock211) test("all native tool calls run through the agent's registry-backed executor", () => {
    const roots = [CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP];
    const servicePath = `${CORE}/agent/toolExecutor/toolExecutorService.ts`;
    const acpPath = `${CORE}/agent/acp/acpTurnRunnerService.ts`;
    const loopPath = `${CORE}/agent/loop/loopService.ts`;
    expect(filesContaining(roots, /new ToolExecutor\b/)).toEqual(isStock212 ? [acpPath, servicePath] : [servicePath]);
    const service = read(servicePath);
    orderedIndexes(service, [
      "this.hookRegistry = createToolExecutorHookRegistry<AgentToolContext, AgentToolPreparation>();",
      "const participants = this.hookRegistry.hook;",
      "validating: (context) => participants.validating?.(context),",
      "starting: (context) => participants.starting?.(context),",
      "permitting: (context) => participants.permitting?.(context),",
      "this.executor = new ToolExecutor([], {",
      "hook: persistentHook,",
    ], "the executor's hook forwards every decision point to the registry");
    expect(filesContaining(roots, "executor.execute(")).toEqual([
      ...(isStock212 ? [acpPath, loopPath] : []),
      `${CORE}/agent/shellCommand/shellCommandService.ts`,
      `${CORE}/features/tower/sandbox/execTool.ts`,
      `${CORE_RUNTIME}/loop/loop-actor.ts`,
    ]);
    if (isStock212) {
      // The second executor projects an external provider's events, not native tool implementations.
      orderedIndexes(read(loopPath), [
        "this.acpTurnRunner?.canHandleToolCall(call) === true", "? this.acpTurnRunner.executeToolCall(call, ctx)",
        ": this.toolExecutor.executor.execute(call, ctx)",
      ], "native loop dispatch");
      const acp = read(acpPath);
      expect(acp).toContain("return call.extras?.[ACP_EXTERNAL_CALL_MARKER] === true || this.externalToolsByLoopId.has(call.id);");
      expect(acp).toContain("private readonly executor = new ToolExecutor<AgentToolContext>([]);");
      expect(acp.match(/this\.executor\.\w+/g)).toEqual(["this.executor.execute", "this.executor.addExecute"]);
      orderedIndexes(acp, [
        "private ensureVirtualToolRegistered(", "execute: async (ctx) => {", "const state = this.externalToolsByLoopId.get(ctx.call.id);",
        "await waitForSignalOrWake(state.waiters, () => state.settled, ctx.signal, true);",
        ": textToolReturn(state.outputText);", "this.executor.addExecute(tool);",
      ], "virtual tool only waits for an external result");
    }
    // Nothing pauses or resumes a tool hook. The registry pauses a nonblocking hook that throws, and
    // every tool hook is registered blocking; the decision chains never suspend one that throws; and
    // nothing calls the registry's manual pause. A registration leaves only through its own disposable.
    expect(service).toContain("private readonly hookRegistry: ToolExecutorHookRegistry<AgentToolContext, AgentToolPreparation>;");
    expect([...new Set([...service.matchAll(/this\.hookRegistry\.(\w+)/g)].map((match) => match[1]))].sort())
      .toEqual(["addToolImplementer", "hook", "remove"]);
    const mount = sliceBetween(service, "  private mountHook(id: string, hook: AgentToolHook): void {", "\n  }\n");
    expect([...mount.matchAll(/point: '(\w+)'/g)].map((match) => match[1])).toEqual(["validating", "starting", "beforeExecute", "observe"]);
    expect(mount).not.toContain("blocking");
    expect(filesContaining(roots, "addToolHook(")).toEqual([servicePath]);
    expect(filesContaining(roots, "addToolImplementer(")).toEqual([servicePath]);
    const hooks = read(`${CORE_RUNTIME}/hook/registry.ts`);
    expect(hooks).toContain("const mode: HookMode = !implementer && registration.blocking === false ? 'nonblocking' : 'blocking';");
    expect(hooks).toContain("if (item.mode === 'nonblocking') control.notify(item, args);");
    expect(read(`${CORE_RUNTIME}/hook/tool-executor/registry.ts`)).not.toMatch(/control\.(?:fail|suspend|notify)\(/);
    expect(service).not.toMatch(/\.(?:pause|resume)\(/);
    expect(filesContaining(roots, /[rR]egistry\.(?:pause|resume)\(/)).toEqual([]);
    // The legacy emitter, its adapter and its allow channel no longer exist.
    for (const gone of ["fireBeforeExecute(", "registerLegacyStarting(", "legacyStartingDecision(", "skipPermitting"]) {
      expect(filesContaining(roots, gone), gone).toEqual([]);
    }
    for (const rel of [
      `${CORE}/agent/toolExecutor/beforeToolExecuteEvent.ts`, `${CORE}/agent/toolExecutor/legacyHooks.ts`,
      `${CORE}/tool/executor/legacy-adapter.ts`, `${CORE}/tool/executor/tool-executor.ts`, `${CORE_RUNTIME}/hook/result.ts`,
    ]) expect(existsSync(abs(rel)), rel).toBe(false);
  });

  if (isStock211) test("the participants at each tool decision point are the audited set", () => {
    const executor = `${CORE}/agent/toolExecutor`;
    const gate = `${CORE}/agent/permissionGate`;
    // Every package print loads.
    const population = (needle: string | RegExp) => filesContaining([CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP], needle);
    expect(population("registerHook(")).toEqual([
      `${CORE}/agent/agentsMdReminder/agentsMdReminderService.ts`,
      `${CORE}/agent/toolDedupe/toolDedupeService.ts`,
      `${executor}/toolExecutor.ts`,
      `${executor}/toolExecutorService.ts`,
      `${CORE}/agent/toolPolicy/toolPolicyService.ts`,
      `${CORE}/features/btw/btwService.ts`,
      `${CORE}/features/fileHistory/fileHistoryService.ts`,
      `${CORE}/features/goal/goalService.ts`,
      `${CORE}/features/plan/planService.ts`,
      `${CORE}/features/task/agent/taskService.ts`,
      `${CORE}/features/toolSelect/toolSelectService.ts`,
      `${CORE}/features/tower/towerService.ts`,
    ]);
    expect(population("registerArgumentRewriter(")).toEqual([
      `${executor}/toolExecutor.ts`, `${executor}/toolExecutorService.ts`,
      `${CORE}/features/externalHooks/agent/agentExternalHooksService.ts`,
    ]);
    expect(population("registerPermitting(")).toEqual([
      `${gate}/permissionGateService.ts`, `${executor}/toolExecutor.ts`, `${executor}/toolExecutorService.ts`,
    ]);
    expect(population("registerResultSettler(")).toEqual([
      `${executor}/toolExecutor.ts`, `${executor}/toolExecutorService.ts`, `${executor}/toolResultPipelineService.ts`,
    ]);
    expect(population("registerAuthorization(")).toEqual([
      `${gate}/permissionGate.ts`, `${gate}/permissionGateService.ts`,
      `${CORE}/agent/shellCommand/shellCommandService.ts`,
      `${CORE}/features/goal/goalService.ts`, `${CORE}/features/plan/planService.ts`,
    ]);
    expect(population("registerReviewer(")).toEqual([
      `${gate}/permissionGate.ts`, `${gate}/permissionGateService.ts`, `${CORE}/features/autoReview/reviewService.ts`,
    ]);
    // Tool selection is the only participant beside the external hook at `validating`, and it can only reject.
    expect(population(/\bvalidating(?:: \(|\()/)).toEqual([
      `${executor}/toolExecutorService.ts`, `${CORE}/features/toolSelect/toolSelectService.ts`,
      `${CORE_RUNTIME}/hook/tool-executor/registry.ts`,
    ]);
    const select = sliceBetween(read(`${CORE}/features/toolSelect/toolSelectService.ts`), "      validating: (context) => {", "      starting: (context) => {");
    expect(select).toContain("reject: text,");
    expect(select).not.toMatch(/\bargs\b/);
    // The executor applies a rewrite from whichever phase returns one. That nothing after `validating`
    // returns one is held by these return types and by the participants being the files listed here.
    const types = read(`${CORE_RUNTIME}/tool/types.ts`);
    expect(types).toContain("export type ToolStartingDecision = ToolCallRejection;");
    orderedIndexes(types, [
      "  starting?(", "  ): ToolStartingDecision | void | Promise<ToolStartingDecision | void>;",
      "  permitting?(", "  ): ToolCallRejection | void | Promise<ToolCallRejection | void>;",
    ], "later decision points return a rejection or nothing");
    expect(filesContaining([CORE], /\bstarting(?:: \(|\()/)).toEqual([
      `${executor}/toolExecutorService.ts`, `${CORE}/agent/toolPolicy/toolPolicyService.ts`,
      `${CORE}/features/btw/btwService.ts`, `${CORE}/features/plan/planService.ts`,
      `${CORE}/features/toolSelect/toolSelectService.ts`, `${CORE}/features/tower/towerService.ts`,
    ]);
    expect(population(/\bpermitting(?:: \(|\()/)).toEqual([
      `${executor}/toolExecutorService.ts`, `${CORE_RUNTIME}/hook/tool-executor/registry.ts`,
    ]);
    // The swarm batch rule is a loop hook.
    expect(population("registerToolBatchStarting(")).toEqual([]);
    expect(population("point: 'tool.batch-starting'")).toEqual([`${CORE}/features/swarm/agent/swarmService.ts`]);
  });

  if (isStock211) test("validating may reject or rewrite, starting and permitting only reject, and all three precede execution", () => {
    const chain = read(`${CORE_RUNTIME}/hook/tool-executor/registry.ts`);
    orderedIndexes(sliceBetween(chain, "function rewriteDecisions(", "async function firstRejection("), [
      "if (decision === undefined) return visit(index + 1, current, rewritten);",
      "if ('reject' in decision) return decision;",
      "return visit(index + 1, Object.assign({}, current, { args: decision.args }), true);",
    ], "a rejection ends the validating chain");
    expect(sliceBetween(chain, "async function firstRejection(", "function chains<")).toContain("if (decision !== undefined) return decision;");
    orderedIndexes(sliceBetween(chain, "function chains<", "async beforeExecute("), [
      "validating(items, [context], control) {", "return rewriteDecisions(items, context, control);",
      "starting(items, [context], control) {", "return firstRejection(items, context, control);",
      "permitting(items, [context], control) {", "return firstRejection(items, context, control);",
    ], "decision chains");
    const registry = read(`${CORE_RUNTIME}/hook/registry.ts`);
    if (isStock212) {
      orderedIndexes(registry, [
        "const items = [...groups.values()]", ".flatMap((group) => group.filter((item) => item.point === point && !item.paused))",
        ".toSorted((left, right) => left.order - right.order);", "const blocking = items.filter((item) => item.mode === 'blocking');",
        "result: chain(blocking, args, control),",
      ], "active hooks are ordered within a phase and all blocking hooks enter its chain");
    } else {
      expect(registry).toContain("const items = [...groups.values()].flatMap((group) => group.filter((item) => item.point === point && !item.paused));");
    }
    expect(registry).toContain("if (implementer) assertImplementerAvailable(point);");
    const executor = read(`${CORE_RUNTIME}/tool/tool-executor.ts`);
    orderedIndexes(executor, [
      "const validating = this.decide('validate', (ctx) => this.host.hook?.validating?.(ctx));",
      "if (isPromiseLike(validating)) await validating;",
      "const synthetic = await this.prepare(tool);",
      "await this.decide('starting', (ctx) => this.host.hook?.starting?.(ctx));",
      "await this.decide('permitting', (ctx) => this.host.hook?.permitting?.(ctx));",
      "await this.host.hook?.beforeExecute?.(this.decisionContext());",
      "returned = await tool.execute(toolContext);",
    ], "tool-executor phases");
    expect(executor).toContain("throw new ToolStop(rejected(phase, decision.reject, decision.data), decision.result);");
  });

  if (isStock211) test("managed PreToolUse is the validating implementer; the plan guard and every final approval sit behind it", () => {
    const roots = [CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP];
    const moved = "If this registration moves, hook-before-plan ordering must be re-audited.";
    const external = read(`${CORE}/features/externalHooks/agent/agentExternalHooksService.ts`);
    expect(sliceBetween(external, "  private registerToolHooks(toolExecutor: IAgentToolExecutorService): void {", "\n  }\n"), moved)
      .toContain("toolExecutor.registerArgumentRewriter((context) => this.runPreToolUse(context)),");
    expect(external.split("this.runPreToolUse(").length - 1, moved).toBe(1);
    expect(read(`${CORE}/agent/toolExecutor/toolExecutorService.ts`), moved).toContain(
      "registerArgumentRewriter(hook: AgentToolArgsRewriteHook): IDisposable {\n    return this.mountImplementer({ point: 'validating', hook });",
    );
    orderedIndexes(external, [
      "await this.runner.trigger('PreToolUse'", "blockDecision('PreToolUse', results)", "if (block !== undefined)",
      "updatedInputDecision(results)", "return { args: mutation.value }",
    ], "hook denial before optional argument replacement");

    const plan = read(`${CORE}/features/plan/planService.ts`);
    expect(sliceBetween(plan, "  private registerPlanGuard(toolExecutor: IAgentToolExecutorService): IDisposable {", "\n  }\n"), moved).toContain(
      "return toolExecutor.registerHook({\n      starting: (context) => this.guardToolExecution(context),",
    );
    const guard = sliceBetween(plan, "  private async guardToolExecution(", "  private async authorizeToolExecution(");
    orderedIndexes(guard, [
      "if (plan === null) return undefined;", "if (toolName === 'Write' || toolName === 'Edit') {",
      "if (target !== undefined && (await this.writesOnlyPlanFile(context, target))) return undefined;",
    ], "the plan guard only refuses, and only in plan mode");
    expect(guard).not.toContain("final");

    // A final approval ends permission evaluation at `permitting`, after PreToolUse judged the call.
    const counts = Object.fromEntries(filesContaining(roots, "final: true").map((rel) => [rel, read(rel).split("final: true").length - 1]));
    expect(counts).toEqual({
      [`${CORE}/agent/shellCommand/shellCommandService.ts`]: 1,
      [`${CORE}/features/plan/planService.ts`]: 2,
    });
    orderedIndexes(plan.slice(plan.indexOf("  private async authorizeToolExecution(")), [
      "if (plan === null) return undefined;",
      "if (toolName === 'ExitPlanMode') {",
      "const decision = await this.review.requestApproval(toPermissionPolicyContext(context));",
      "return { kind: 'approve', final: true, executionMetadata: decision.executionMetadata };",
      "if (target !== undefined && (await this.writesOnlyPlanFile(context, target))) {",
      "return { kind: 'approve', final: true };",
    ], "both plan approvals require an armed plan");
    expect(plan).toContain("this._register(permissionGate.registerAuthorization((decisionContext) => this.authorizeToolExecution(decisionContext)));");
    const shell = read(`${CORE}/agent/shellCommand/shellCommandService.ts`);
    expect(shell).toContain("context.context.origin === 'shellCommand' ? { kind: 'approve', final: true } : undefined,");
    expect(shell).toContain("this.toolExecutor.executor.execute(call, { origin: 'shellCommand', turnId: -1 });");
    expect(filesContaining(roots, "origin: 'shellCommand'")).toEqual([`${CORE}/agent/shellCommand/shellCommandService.ts`]);
    expect(filesContaining(roots, "turnId: -1")).toEqual([`${CORE}/agent/shellCommand/shellCommandService.ts`]);
    const gate = read(`${CORE}/agent/permissionGate/permissionGateService.ts`);
    expect(gate).toContain("this._register(toolExecutor.registerPermitting((context) => this.permit(context)));");
    expect(gate).toContain("if (rejection !== undefined || (decision.kind === 'approve' && decision.final === true)) {");
  });

  if (isStock211) test("the experimental switches are the audited set, and auto review can only deny what the hook allowed", () => {
    const roots = [CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP];
    const names = new Set<string>();
    for (const rel of filesContaining(roots, "KIMI_CODE_EXPERIMENTAL_")) {
      for (const match of read(rel).matchAll(/KIMI_CODE_EXPERIMENTAL_[A-Z_]+/g)) names.add(match[0]);
    }
    // A name added here is a feature to read before the next row is certified.
    expect([...names].sort()).toEqual([
      "KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW",
      ...(isStock212 ? [] : ["KIMI_CODE_EXPERIMENTAL_CONTEXT_INSPECTOR"]),
      "KIMI_CODE_EXPERIMENTAL_FLAG", "KIMI_CODE_EXPERIMENTAL_NOTIFY_USER",
      ...(isStock212 ? [] : ["KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION", "KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED"]),
      "KIMI_CODE_EXPERIMENTAL_SESSION_MENTIONS", "KIMI_CODE_EXPERIMENTAL_SIDEBAR_MULTI_TAB", "KIMI_CODE_EXPERIMENTAL_TOWER",
      "KIMI_CODE_EXPERIMENTAL_TUI_DOM",
      ...(isStock212 ? ["KIMI_CODE_EXPERIMENTAL_UI_PLUGINS"] : []),
    ]);
    // The plugin leaves auto review as the user set it: off by default, never switched on by the master flag.
    const flag = read(`${CORE}/features/autoReview/flag.ts`);
    expect(flag).toContain("export const AUTO_REVIEW_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW';");
    expect(flag.match(/: 'experimental',/g)).toHaveLength(3);
    expect(flag).not.toMatch(/'(?:beta|ga)'/);
    const gate = read(`${CORE}/features/autoReview/autoReviewGate.ts`);
    orderedIndexes(gate, [
      "!flags.enabled(AUTO_REVIEW_FLAG_ID) ||", "mode === 'manual' ||",
      "(context.toolCall.name !== 'Bash' && !isMcpToolName(context.toolCall.name))", "return undefined;",
      "if (review.decision === 'failed' && review.kind === 'unavailable') {",
    ], "the reviewer sees only Bash and MCP calls, outside manual mode");
    orderedIndexes(sliceBetween(gate, "export function resolveAutoReview(", "function denial("), [
      "if (review.decision === 'allow') {", "kind: 'approve',",
      "if (review.decision === 'deny' || mode === 'auto') {", "result: denial(context, review, baseAsk.reason)",
    ], "allow keeps the approval; every other outcome denies in print's auto mode");
    expect(read(`${CORE}/features/autoReview/sessionReviewService.ts`)).toContain("tools: [],");
    orderedIndexes(read(`${CORE}/agent/permissionGate/permissionGateService.ts`), [
      "private async permit(", "const evaluation = await this.policyService.evaluate(context);", ": await this.reviewer(context, evaluation);",
    ], "the reviewer runs inside the permission stage, after PreToolUse");
  });

  if (isStock29 && !INVALID_ARGUMENT_RETRY.has(upstreamVersion())) test("a malformed tool call fails on its own call ID at parse, before PreToolUse or execution", () => {
    const normalize = read(`${CORE_RUNTIME}/llm/tool-arguments.ts`);
    expect(normalize).toContain("if (isPlainObject(parsed)) return call;");
    expect(normalize.match(/return \{\n\s+\.\.\.call,\n\s+arguments: '\{\}',\n\s+argumentsError: formatToolArgumentsIssue\(/g)?.length, "malformed JSON and non-object branches keep the call ID").toBe(2);
    // The hook-escape monitor's parse-rejects-invalid-arguments recognition keys on these exact texts.
    expect(normalize).toContain("argumentsError: formatToolArgumentsIssue(`Tool arguments are not valid JSON: ${reason}`, raw),");
    expect(normalize).toContain("argumentsError: formatToolArgumentsIssue('Tool arguments must be a JSON object.', raw),");
    const args = read(`${CORE_RUNTIME}/tool/args.ts`);
    expect(args).toContain("return `${issue}\\n\\nReceived arguments:\\n${formatToolArgumentsExcerpt(received)}`;");
    expect(args).toContain("return `Invalid args for tool \"${toolName}\": ${issue}\\n\\nUpdate the arguments and call the tool again.`;");
    const settle = read(`${CORE_RUNTIME}/llm/policy/settle.ts`);
    expect(settle).toContain("onEvent?.({ type: 'llm.delta.tool_call_end', index, toolCall: normalizeCompletedToolCall(toolCall) });");
    expect(settle).toContain("toolCalls: settled.toolCalls.map(normalizeCompletedToolCall),");
    const executor = read(`${CORE_RUNTIME}/tool/tool-executor.ts`);
    orderedIndexes(executor, [
      "this.enter('parse');",
      "if (this.call.argumentsError !== undefined) {",
      "throw new ToolStop(rejected(\n          'parse',",
      "const parsed = parseToolCallArguments(this.call.arguments);",
      "this.decide('validate'",
      "this.decide('starting'",
      "await tool.execute(toolContext)",
    ], "argument errors stop before every hook and execution");
    orderedIndexes(executor, ["private async prepare(", "this.validateArgs(tool);", "this.enter('resolve');"], "schema validation before resolve");
    const service = read(`${CORE}/agent/toolExecutor/toolExecutorService.ts`);
    if (isStock211) {
      orderedIndexes(service, [
        isStock212 ? ": toolOutputContent(settled.content);" : ": splitSettledToolContent(settled, settledToolNote(snapshot)).output;",
        "new ToolResultEvent({", "toolCallId: event.call.id,", "output,",
      ], "result keeps the call ID");
      const output = isStock212 ? `${CORE_RUNTIME}/loop/tool/outcome.ts` : `${CORE}/agent/toolExecutor/toolResult.ts`;
      expect(read(output)).toContain(
        "return parts.every((part) => part.type === 'text')\n    ? parts.map((part) => part.type === 'text' ? part.text : '').join('')",
      );
    } else {
      orderedIndexes(service, ["new ToolResultEvent({", "toolCallId: event.call.id,", "output: result?.output ?? this.finalContent(event),"], "result keeps the call ID");
      expect(service).toContain("return content.map((part) => part.type === 'text' ? part.text : '').join('');");
    }
  });

  test("the tower and MCP journal records the resume scan names fold as it assumes", () => {
    const towerOps = read(`${CORE}/features/tower/towerOps.ts`);
    expect(towerOps).toContain("export class TowerModeEnter extends AgentEvent2<");
    expect(towerOps).toContain("static override readonly type = 'tower_mode.enter';");
    expect(towerOps).toContain("export class TowerModeExit extends AgentEvent2<");
    expect(towerOps).toContain("static override readonly type = 'tower_mode.exit';");
    orderedIndexes(towerOps, [
      "export const towerKey = defineState('tower', () => false).replayable({",
      ".on(TowerModeEnter, (_s, e, ctx) => {",
      "return true;",
      ".on(TowerModeExit, (_s, e, ctx) => {",
      "return false;",
    ], "tower state fold");
    const roots = [CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP];
    expect(filesContaining(roots, /\.on\(TowerMode(?:Enter|Exit)\b/)).toEqual([`${CORE}/features/tower/towerOps.ts`]);
    const dispatcher = read(`${CORE}/state/eventDispatcherService.ts`);
    orderedIndexes(dispatcher, [
      "if (cls.agentDomain) {",
      "const recordAgentId = record['agentId'];",
      "if (recordAgentId === undefined) {",
      "} else if (recordAgentId !== this.agentScope.agentId) {",
      "return { cls, event: undefined };",
    ], "agent-domain replay rule");
    orderedIndexes(read(`${CORE}/features/tower/towerService.ts`), [
      "private async reconcileForeignTower(): Promise<void> {",
      "if (this.agentCtx.agentId !== 'main') return;",
      "if (!this.agentState.get(towerKey)) return;",
    ], "main-only tower adoption");

    const durableMcp = new Map<string, string>();
    for (const rel of filesContaining(roots, /static override readonly durable = true/)) {
      for (const body of read(rel).split(/^export class /m).slice(1)) {
        const type = /static override readonly type = '([^']+)'/.exec(body)?.[1];
        if (type?.startsWith("mcp.") && /static override readonly durable = true/.test(body.split(/^\}/m)[0]!)) durableMcp.set(type, rel);
      }
    }
    const mcpFiles = [`${mcpDir}/mcpDiscoveryOps.ts`, `${mcpDir}/mcpFailureOps.ts`];
    expect([...durableMcp.keys()].sort()).toEqual([...PLAN_PAIR_BOOKKEEPING].sort());
    expect([...new Set(durableMcp.values())].sort()).toEqual(mcpFiles);
    const allMcpTypes = filesContaining(roots, /static override readonly type = 'mcp\./).flatMap((rel) =>
      [...read(rel).matchAll(/static override readonly type = '(mcp\.[^']+)'/g)].map((match) => match[1]!)).sort();
    expect(allMcpTypes).toEqual(["mcp.server.status", "mcp.server_failed", "mcp.server_failure_resolved", "mcp.tools_discovered"]);
    expect(filesContaining(roots, /\.on\(Mcp(?:ToolsDiscovered|ServerFailed|ServerFailureResolved)\b/)).toEqual(mcpFiles);
    expect(read(`${mcpDir}/mcpDiscoveryOps.ts`)).toContain("export const mcpDiscoveryKey = defineState('mcp.discovery', ");
    expect(read(`${mcpDir}/mcpFailureOps.ts`)).toContain("export const mcpFailureKey = defineState('mcp.failures', ");
  });

  test("a turn reaches tools only through the loop's batch executor, and blocked or aborted batches run nothing", () => {
    const turn = read(`${CORE_RUNTIME}/loop/turn/create-turn.ts`);
    expect(turn).not.toContain("executor");
    expect(turn.split("this.runtime.executeBatch(step.batch)").length - 1).toBe(4);
    expect(turn.split(".executeBatch(").length - 1).toBe(4);
    expect(turn).toContain("const toolCalls = outcome.type === 'done' ? outcome.message.toolCalls : [];");
    const loop = read(`${CORE_RUNTIME}/loop/loop-actor.ts`);
    expect(loop.split("this.executor.execute(").length - 1).toBe(1);
    const method = sliceBetween(loop, "  private executeToolBatch(batch: TurnToolBatch)", "\n  private abortToolBatch(");
    const blocked = isStock212
      ? sliceBetween(method, "    if (batch.blocked !== undefined) {", "\n    }\n")
      : sliceBetween(method, "    if (batch.blocked !== undefined) {\n      return this.transition(() => {", "\n      });\n    }\n");
    if (isStock212) {
      expect(blocked).toContain("return this.recordUnstartedToolBatch(batch, (toolCall) => blockedToolOutcome(toolCall, blocked.cause, blocked.result));");
      expect(loop).toContain("return this.recordUnstartedToolBatch(batch, (toolCall) => abortedToolOutcome(toolCall, reason));");
      const unstarted = sliceBetween(loop, "  private recordUnstartedToolBatch(", "\n  }\n");
      expect(unstarted).not.toContain("executor");
      orderedIndexes(unstarted, [
        "return this.transition(() => {", "const outcome = makeOutcome(toolCall);", "type: 'tool.ended'", "toolCallId: toolCall.id", "return result;",
      ], "record unstarted calls without running tools");
    } else {
      expect(blocked).toContain("const outcome = blockedToolOutcome(toolCall, blocked.cause, blocked.result);");
      expect(blocked).toContain("\n        return result;\n");
    }
    expect(blocked).not.toContain("executor");
    orderedIndexes(method.slice(method.indexOf(blocked) + blocked.length), [
      "\n    if (batch.aborted !== undefined) return this.abortedBatchResult(batch, batch.aborted.reason);\n",
      "const handler = this.executor.execute(call.toolCall, context);",
    ], "an aborted batch returns before execution");
    const backend = read(`${CORE_RUNTIME}/store/backend/node.ts`);
    if (isStock212) expect(backend).toContain("revision: `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}`");
    expect(backend).toContain("  pathFor(scope: string, key: string): string {\n    return join(this.baseDir, scope, key);\n  }");
    const readMethod = sliceBetween(backend, "  async read(scope: string, key: string): Promise<Uint8Array | undefined> {", "\n  async *readStream(");
    expect(readMethod).toContain("    const filePath = this.pathFor(scope, key);\n");
    expect(readMethod).toContain("        bytes = await readFile(filePath);\n");
    expect(readMethod.split("readFile(").length - 1).toBe(1);
  });

  if (isStock211) test("goal continuation points the model at TaskOutput, which only reads and waits", () => {
    const tools = taskToolsDir(upstreamVersion());
    expect(read(`${CORE}/features/goal/injection/goalInjection.ts`))
      .toContain("call TaskOutput with a positive timeout to wait for them inside this turn instead of ending the turn");
    expect(read(`${tools}/task-output/task-output.ts`)).toContain("export const TASK_OUTPUT_MAX_TIMEOUT_S = 25 * 60;");
    const unique = (source: string, pattern: RegExp): string[] => [...new Set([...source.matchAll(pattern)].map((match) => match[1]!))].sort();
    const tool = read(`${tools}/task-output/taskOutputTool.ts`);
    expect(unique(tool, /@(I[A-Za-z]+) /g)).toEqual([
      "IAgentGoalService", "IAgentScopeContext", "IAgentTaskService", "IAgentToolExecutorService", "ITelemetryService",
    ]);
    expect(unique(tool, /this\.([a-zA-Z]+\.[a-zA-Z0-9]+)\(/g)).toEqual([
      "goals.getGoal", "tasks.getTask", "tasks.outputSizeBytes", "tasks.readIncrementalOutput", "telemetry.track2",
    ]);
    // The executor is only handed to the shared wait helpers, which look tasks up and wait on them.
    expect(unique(tool, /(\w+)\(this\.toolExecutor[,)]/g)).toEqual(["executeTaskWait", "listRunningTasks", "runningTaskHandlers"]);
    expect(tool.split("this.toolExecutor").length - 1).toBe([...tool.matchAll(/\w+\(this\.toolExecutor[,)]/g)].length);
    const support = read(`${tools}/taskWaitSupport.ts`);
    expect(unique(support, /\bhandler\??\.(\w+)\b/g)).toEqual(["snapshot", "taskId", "wait"]);
    expect(unique(support, /\btoolExecutor\.(\w+)\(/g)).toEqual(["handler", "handlers"]);
    expect(unique(support, /(?<![.\w])tasks\.(\w+)\(/g)).toEqual(["list"]);
    // WaitFor is retired: registered deprecated, still only a wait.
    expect(read(`${CORE}/features/task/taskFeature.ts`)).toContain("this.contributeTool(IWaitForTool, WaitForTool, { name: 'WaitFor', domain: 'agentTask', deprecated: true });");
  });

  if (!isStock211) test("goal continuation points the model at WaitFor, which only waits", () => {
    expect(read(`${CORE}/features/goal/injection/goalInjection.ts`))
      .toContain("call WaitFor to wait for them inside this turn instead of ending the turn");
    expect(read(`${CORE}/agent/tools/task/task-wait/task-wait.ts`)).toContain("export const WAIT_FOR_MAX_TIMEOUT_S = 90;");
    const tool = read(`${CORE}/agent/tools/task/task-wait/taskWaitTool.ts`);
    expect([...tool.matchAll(/\bhandler\??\.(\w+)\b/g)].map((match) => match[1]).filter((name, index, all) => all.indexOf(name) === index).sort())
      .toEqual(["snapshot", "taskId", "wait"]);
    expect([...tool.matchAll(/this\.toolExecutor\.(\w+)\(/g)].map((match) => match[1]).filter((name, index, all) => all.indexOf(name) === index).sort())
      .toEqual(["handler", "handlers"]);
  });

  if (!isStock211) test("every skipPermitting producer is a reviewed site", () => {
    const roots = [CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP];
    const counts = Object.fromEntries(
      filesContaining(roots, "skipPermitting").map((rel) => [rel, read(rel).split("skipPermitting: true").length - 1]),
    );
    expect(counts).toEqual({
      [`${CORE}/agent/permissionGate/permissionGateService.ts`]: 0,
      [`${CORE}/agent/toolExecutor/legacyHooks.ts`]: 2,
      [`${CORE}/agent/shellCommand/shellCommandService.ts`]: 1,
      [`${CORE}/features/plan/planService.ts`]: 2,
      [`${CORE_RUNTIME}/hook/tool-executor/registry.ts`]: 2,
      [`${CORE_RUNTIME}/tool/types.ts`]: 1,
      [`${CORE_RUNTIME}/tool/tool-executor.ts`]: 0,
    });
    const shell = read(`${CORE}/agent/shellCommand/shellCommandService.ts`);
    expect(shell).toContain(
      "starting: (context) => context.context.turnId === -1 ? { skipPermitting: true } : undefined,",
    );
    expect(filesContaining(roots, "turnId: -1")).toEqual([`${CORE}/agent/shellCommand/shellCommandService.ts`]);
    expect(shell.split("turnId: -1").length - 1).toBe(1);
    expect(shell).toContain("this.toolExecutor.executor.execute(call, { origin: 'shellCommand', turnId: -1 });");
    const plan = read(`${CORE}/features/plan/planService.ts`);
    const exit = plan.slice(plan.indexOf("    if (toolName === 'ExitPlanMode') {"));
    orderedIndexes(exit, [
      "if (plan === null) return undefined;",
      "const decision = await this.review.requestApproval(legacyExecutionContext(context));",
      "return { skipPermitting: true };",
    ], "planService ExitPlanMode branch");
    expect(filesContaining(roots, "legacySkipPermitting(")).toEqual([`${CORE}/agent/toolExecutor/legacyHooks.ts`]);
    expect(filesContaining(roots, "legacyStartingDecision(")).toEqual([
      `${CORE}/agent/toolExecutor/legacyHooks.ts`,
      `${CORE}/agent/toolExecutor/toolExecutorService.ts`,
      `${CORE}/features/plan/planService.ts`,
    ]);
  });

  test("the external-hooks agent service is eager (present in every agent scope)", () => {
    const feature = read(`${CORE}/features/externalHooks/externalHooksFeature.ts`);
    expect(feature).toContain("contributeAgentService(IAgentExternalHooksService, AgentExternalHooksService)");
    expect(feature).not.toContain("OnDemand");
  });

  test("hook aggregation stays first-block-wins", () => {
    const match = read(`${CORE}/features/externalHooks/internal/matchHooks.ts`);
    expect(match).toContain("results.find((result) => result.action === 'block')");
  });

  test("tool schemas the allowlist reads keep their field names", () => {
    expect(read(`${CORE}/agent/tools/os/write/write.ts`)).toMatch(/\bpath:\s*z\b/);
    expect(read(`${CORE}/agent/tools/edit/edit.ts`)).toMatch(/\bpath:\s*z\b/);
    const bash = read(`${CORE}/agent/tools/os/bash/bash.ts`);
    expect(bash).toMatch(/\bcommand:\s*z\b/);
    expect(bash).toMatch(/\bcwd:\s*z\b/);
  });

  test("session restore folds only the wire journal (the journal taint scan's premise)", () => {
    const dispatcher = read(`${CORE}/state/eventDispatcherService.ts`);
    expect(dispatcher).toContain(isStock210 ? "this.wire.readJournalChain()" : "this.wire.readJournal()");
    expect(dispatcher).not.toMatch(/\b(loadSnapshot|readSnapshot|readCheckpoint|restoreSnapshot)\s*\(/);
    const wireReads = [...dispatcher.matchAll(/this\.wire\.(read\w*)\(/g)].map((m) => m[1]);
    expect(new Set(wireReads).size).toBeGreaterThan(0);
    for (const method of wireReads) {
      expect(isStock210
        ? ["readJournalChain", "readRestorableChain", "readRestoreChains"]
        : ["readJournal", "readRestorable", "readRestoreChains"]).toContain(method);
    }
    expect(read(`${CORE}/wire/record.ts`)).toContain("AGENT_WIRE_RECORD_KEY = 'wire.jsonl'");
    const wireService = read(`${CORE}/wire/wireService.ts`);
    if (isStock210) {
      orderedIndexes(wireService, [
        "async open()", "this.scanIntoReplica()", "private async scanIntoReplica()", "scan = await this.readStableEntries();",
        "this.replica.reset(scan.entries)", "async ensureOpened()", "await this.open();",
        "private runtimeLines()", "return this.replica.entries().map(runtimeLineOf);",
      ], "wire replica provenance");
      expect(wireService).toContain("const source = this.log.read<WireRecord>(this.wireScope, AGENT_WIRE_RECORD_KEY,");
      orderedIndexes(wireService, [
        "readRestoreChains():", "restorable: this.readRestorableChain()", "journal: this.readJournalChain()",
        "readRestorableChain():", "const entries = this.runtimeLines();",
        "normalizeLegacyTurnSteerRecords(restorableChain(entries, tree).map(({ record }) => record))",
        "readJournalChain():", "this.runtimeLines().map(({ record }) => record)",
      ], "both chains derive from the same replica");
      orderedIndexes(dispatcher, [
        "async restore()", "await this.wire.ensureOpened()", "this.replayRecords()", "const chains = this.wire.readRestoreChains();",
        "this.replayPass(chains.restorable, true, resolved, batch)", "this.replayPass(chains.journal, false, resolved, batch)",
        "this.executeEvent(entry.event, undoable, batch)", "this.eventClasses.get(record.type)",
      ], "cold restore and event resolution");
    } else {
      expect(wireService).toContain("for await (const { record } of this.readEntries(false))");
    }
    const logReads = wireService.match(/this\.log\.read(?:<[^>]*>)?\(\s*\n?\s*this\.wireScope,\s*\n?\s*(\w+)/g) ?? [];
    expect(logReads.length).toBeGreaterThan(0);
    for (const call of logReads) expect(call).toContain("AGENT_WIRE_RECORD_KEY");
    if (wireService.includes("readRestorable()")) {
      const body = wireService.slice(wireService.indexOf("async *readRestorable()"));
      const end = body.indexOf("\n  }\n");
      expect(end, "readRestorable() body delimiter not found — re-read wireService.ts").toBeGreaterThan(-1);
      const restorable = body.slice(0, end);
      expect(restorable).toContain("this.readStableEntries()");
      expect(restorable).toContain("restorableChain(entries, tree)");
    }
    if (isStock210 || wireService.includes("readRestorable()")) {
      const fork = read(`${CORE}/wire/tree/fork.ts`);
      expect(fork).toMatch(/export function restorableChain\(\s*entries: readonly WireLine\[\],\s*tree: WireTree,?\s*\)/);
      expect(fork).not.toMatch(/from '(node:fs|#\/persist|#\/app\/storage)/);
    }
    if (wireReads.includes("readRestoreChains") && !isStock210) {
      const start = wireService.indexOf("async readRestoreChains()");
      expect(start, "readRestoreChains declaration missing").toBeGreaterThan(-1);
      const body = wireService.slice(start);
      const end = body.indexOf("\n  }\n");
      expect(end, "readRestoreChains body delimiter changed").toBeGreaterThan(-1);
      const chains = body.slice(0, end);
      expect(chains).toContain("const entries = await this.readStableEntries();");
      expect(chains).toContain(
        "restorable: normalizeLegacyTurnSteerRecords(restorableChain(entries, tree).map(({ record }) => record))",
      );
      expect(chains).toContain("journal: entries.map(({ record }) => record)");
      expect(dispatcher).toContain("this.replayPass(chains.restorable, true, resolved)");
      expect(dispatcher).toContain("this.replayPass(chains.journal, false, resolved)");
    }
    expect(read(`${CORE}/state/state.ts`)).toContain("snapshotExcluded");
    if (wireReads.includes("readRestoreChains")) {
      const human = read(`${CORE}/wire/human.ts`);
      expect(human).toContain("normalized.push(record);");
      expect(human).not.toMatch(/plan_mode|["'`]plan\.|planMode|PlanMode/);
    }
    expect(dispatcher).toContain(isStock210 ? "this.eventClasses.get(record.type)" : "this.folded.events.get(record.type)");
  });

  test("wire migrations never rewrite a record type into the plan domain", () => {
    const migrations = [...walk(`${CORE}/wire/migration`)].filter(isProductionTs);
    expect(migrations.length).toBeGreaterThan(0);
    for (const rel of migrations) {
      expect(read(rel), `${rel} references the plan domain`).not.toMatch(/plan_mode|["'`]plan\.|planMode|PlanMode/);
    }
  });

  test("every durable plan-state event type carries a prefix the journal taint scan keys on", () => {
    const ops = read(`${CORE}/features/plan/planOps.ts`);
    const declared = [...ops.matchAll(/static override readonly type = '([^']+)'/g)].map(
      (m) => m[1],
    );
    expect(declared).toEqual(EXPECTED_PLAN_EVENT_TYPES);
    for (const type of declared) {
      expect(
        type.startsWith("plan_mode.") || type.startsWith("plan."),
        `plan event type "${type}" would not be recognised by scanJournalLines`,
      ).toBe(true);
    }
    expect(ops).toContain("defineState('plan'");
    const otherDeclarers = filesContaining(
      [CORE, CORE_RUNTIME, CLI, KAP],
      /static override readonly type = '(plan_mode|plan)\./,
    ).filter((rel) => rel !== `${CORE}/features/plan/planOps.ts`);
    expect(otherDeclarers).toEqual([]);
    expect(read(`${CORE}/agent/permissionPolicy/types.ts`)).toContain(
      "export type PermissionMode = 'manual' | 'yolo' | 'auto';",
    );
  });

  test("the session store layout the journal scan walks is unchanged", () => {
    expect(read(`${CORE}/app/bootstrap/bootstrapService.ts`)).toContain(
      "this.sessionsDir = join(options.homeDir, 'sessions');",
    );
    const lifecycle = read(lifecyclePath(upstreamVersion()));
    if (isStock212) {
      expect(lifecycle).toContain("const sessionId = opts.sessionId ?? createSessionId();");
      expect(read(`${CORE}/project/sessionLifecycle/sessionLifecycle.ts`)).toContain("export function createSessionId(): string {\n  return `session_${randomUUID()}`;");
    } else {
      expect(lifecycle).toContain("return `session_${randomUUID()}`;");
    }
    const wireScan = read(`${CORE}/${isStock210 ? "features" : "app"}/sessionExport/wire-scan.ts`);
    expect(wireScan).toContain("const WIRE_FILENAME = 'wire.jsonl';");
    expect(wireScan).toContain("const agentsDir = join(sessionDir, 'agents');");
  });

  test("the legacy engine selector is gone (v2-only print mode)", () => {
    expect(filesContaining([CLI, CORE], "KIMI_CODE_LEGACY_FLAG")).toEqual([]);
    expect(read(`${CLI}/cli/run-prompt.ts`)).toContain("runV2Print");
  });
});

const boundedSwarmSuite = SOURCE !== undefined && existsSync(SOURCE) && upstreamAtLeast(2, 8)
  ? describe
  : describe.skip;

boundedSwarmSuite("exact bounded-swarm source premises (>= 2.8.0)", () => {
  function section(source: string, start: string, end: string): string {
    const first = source.indexOf(start);
    const last = source.indexOf(end, first + start.length);
    expect(first, `missing audited section ${start}`).toBeGreaterThan(-1);
    expect(last, `missing end of audited section ${start}`).toBeGreaterThan(first);
    return source.slice(first, last);
  }

  test("strict input constructs exactly one foreground task per new or resumed entry", () => {
    const schema = read(`${CORE}/features/swarm/tools/agent-swarm/agent-swarm.ts`);
    expect(schema).toContain(".strict()");
    expect(schema).toMatch(/items:\s*z\s*\.array\(z\.string\(\)\.trim\(\)\.min\(1\)\)/);
    expect(schema).toMatch(/resume_agent_ids:\s*z\s*\.record\(z\.string\(\)\.trim\(\)\.min\(1\), z\.string\(\)\.trim\(\)\.min\(1\)\)/);
    expect(schema).not.toMatch(/\b(?:timeout|run_in_background)\s*:/);
    const tool = read(`${CORE}/features/swarm/tools/agent-swarm/agentSwarmTool.ts`);
    expect(tool).toContain("const totalCount = resumeCount + itemCount;");
    expect(tool).toContain("return resumeCount > 0 || itemCount >= 2;");
    const specs = section(tool, "const specs: AgentSwarmSpec[] = [];", "return specs;");
    expect(specs).toContain("for (const entry of resumeEntries)");
    expect(specs).toContain("items.forEach((item, index) =>");
    expect(specs.match(/specs\.push\(/g)).toHaveLength(2);
    expect(tool).toContain("const tasks: SessionSwarmTask<AgentSwarmSpec>[] = specs.map((spec) =>");
    expect(tool).toContain("runInBackground: false,");
    expect(tool).toContain("const results = await this.swarmService.run({");
  });

  test("recovery reuses task identity after completion and ordinary retry awaits loop settlement", () => {
    const batch = read(`${CORE}/features/swarm/session/agentRunBatch.ts`);
    expect(batch).toContain("this.states = tasks.map((task, index) =>");
    expect(batch).toContain("this.pending = [...this.states];");
    expect(batch).toContain("const completion = await handle.completion;");
    const outcome = section(batch, "private handleAttemptOutcome(", "private handleAttemptError(");
    orderedIndexes(outcome, [
      "this.releaseAttempt(attempt)", "this.requeueRateLimited(attempt, outcome.agentId)",
    ], "release the previous attempt before requeue");
    expect(batch).toContain("state.retryAgentId = agentId;");
    expect(batch).toContain("this.pending.unshift(state);");
    expect(batch).toContain("this.launcher.retry(attempt.state.retryAgentId, runOptions)");
    const runner = read(`${subagentDir}/runAgentTurn.ts`);
    const loop = read(`${CORE}/agent/loop/loopService.ts`);
    const settled = section(loop, "async settled(): Promise<TurnResult | undefined> {", "continueTurn(");
    if (isStock210) {
      orderedIndexes(runner, [
        "if (request.kind === 'retry')", "watchRunCompletion(target, options.signal", "retry: () => loop.retry()",
        "let retryFinished = options.retry === undefined;", "if (!retryFinished || hasPendingWork(loop, tasks)) return;",
        "const last = await loop.settled();", "if (hasPendingWork(loop, tasks)) return;", "resolve(completion);",
        "options.retry().then((result)", "retryFinished = true;", "void evaluate();",
      ], "retry completion waits for idle and rechecks tasks");
      expect(runner).toContain("return loop.snapshot().hasPendingRequests || tasks.list(true).length > 0;");
      if (isStock211) {
        orderedIndexes(section(runner, "const evaluate = async (): Promise<void> => {", "options.retry().then((result)"), [
          "if (rejectUnlaunchedPrompt()) return;", "if (!retryFinished || hasPendingWork(loop, tasks)) return;",
          "const last = await loop.settled();", "if (hasPendingWork(loop, tasks)) return;",
          "if (rejectUnlaunchedPrompt()) return;", "resolve(completion);",
        ], "a member run completes only with no pending request and no live task");
      }
      orderedIndexes(loop, [
        "async retry():", "this.loop.continue({ force: true });", "await this.settled();", "return result === previous ? undefined : result;",
      ], "loop retry");
      orderedIndexes(settled, [
        "await this.readyPromise;", "await this.taskReconciliation;", "await this.loop.waitForIdle();",
        "await this.turns.drain();", "await this.wire.flush();",
      ], "loopService.settled");
    } else {
      expect(runner).toContain("return awaitRunCompletion(target, loop, loop.retry(), options);");
      const quiescent = section(runner, "async function awaitQuiescent(", "async function stopChildTasks(");
      expect(quiescent).toContain("const result = await loop.settled();");
      expect(quiescent).toContain("await Promise.all(active.map((task) => tasks.wait(task.taskId)));");
      expect(section(loop, "async retry():", "private maybeSettle()")).toContain("await this.settled();");
      orderedIndexes(settled, ["await this.startPromise;", "if (loop === undefined) {", "await loop.waitForIdle();\n    await this.turns.drain();"], "loopService.settled");
    }
  });

  test("active swarm rejects parallel model batches and holds the tool lease until return", () => {
    const mode = read(`${CORE}/features/swarm/agent/swarmService.ts`);
    const guard = section(mode, isStock211 ? "loop.addLoopHook({" : "loop.registerToolBatchStarting(", "enter(trigger:");
    if (isStock211) orderedIndexes(guard, ["id: 'swarm',", "point: 'tool.batch-starting',", "hook: (event) => {"], "swarm batch loop hook");
    expect(guard).toContain("if (!this.isActive) return undefined;");
    expect(guard).toContain("(toolCall) => toolCall.name === 'AgentSwarm'");
    expect(guard).toContain("agentSwarmCount === 1 && event.toolCalls.length === 1");
    expect(guard).toContain("reason: 'agent_swarm_batch'");
    expect(read(`${CORE}/features/swarm/tools/agent-swarm/agentSwarmTool.ts`)).toContain("accesses: ToolAccesses.all(),");
    const executor = read(`${CORE}/agent/toolExecutor/toolExecutorService.ts`);
    if (isStock211) {
      // The lease is released when the call's task seals, which the executor does once execute has returned.
      orderedIndexes(executor, [
        "ticket.concurrencySafe = isConcurrencySafe(execution);", "this.drainBatch(ticket.batch);",
        "const release = await ticket.leased;", "this.tickets.delete(context.taskId);", "context.defer(release);",
      ], "ordered tool lease");
      const core = read(`${CORE_RUNTIME}/tool/tool-executor.ts`);
      expect(core).toContain("defer: (release) => this.task.defer(release),");
      orderedIndexes(core, ["returned = await tool.execute(toolContext);", "} finally {\n        this.settleExecution();"], "the task seals after execute");
      orderedIndexes(section(core, "  seal(): void {", "  settleExecution(): void {"), ["this.task.seal();"], "sealing the execution seals its task");
      const control = read(`${CORE_RUNTIME}/task/control.ts`);
      orderedIndexes(section(control, "  seal(): boolean {", "  private armGrace(): void {"), ["this.settledFlag = true;", "this.releaseResources();"], "a sealed task releases what was deferred");
    } else if (isStock210) {
      orderedIndexes(executor, [
        "ticket.concurrencySafe = isConcurrencySafe(context.prepared.execution);", "this.drainBatch(ticket.batch);",
        "const release = await ticket.leased;", "this.leases.set(context.taskId, release);",
        "context.prepared.onExecuted = () => {", "this.leases.get(context.taskId)?.();",
      ], "ordered tool lease");
    }
    if (isStock210) {
      orderedIndexes(executor, [
        "const ticket = batch.tickets[0]!", "if (!ticket.done && !ticket.ready) return;",
        "batch.tickets.shift();", "batch.scheduler.lease(ticket.concurrencySafe, ticket.signal)", "ticket.leased.resolve(release)",
      ], "FIFO tickets");
      const contract = read(`${CORE}/tool/toolContract.ts`);
      expect(contract).toContain("return [{ kind: 'all' }];");
      expect(contract).toContain("return (execution.accesses ?? ToolAccesses.all()).every(");
      expect(contract).toContain("access.kind === 'file' && (access.operation === 'read' || access.operation === 'search')");
      expect(read(`${CORE}/features/swarm/tools/agent-swarm/agentSwarmTool.ts`)).not.toContain("concurrencySafe");
    } else {
      expect(executor).toContain("const release = await batch.scheduler.lease(");
    }
    if (!isStock211) expect(executor).toContain("context.prepared.onExecuted = () => {");
    const scheduler = read(`${CORE}/agent/toolExecutor/toolScheduler.ts`);
    expect(scheduler).toContain("return { result: new Promise<void>((resolve) => { release = resolve; }) };");
    expect(scheduler).toContain(isStock210
      ? "if (!task.concurrencySafe) return this.activeTasks.length > 0 || queuedBefore.length > 0;"
      : "ToolAccesses.conflict(task.accesses, candidate.accesses)");
  });

  test("fresh children have per-agent inactive swarm state and cannot enter it as a tool", () => {
    const feature = read(`${CORE}/features/swarm/swarmFeature.ts`);
    expect(feature).toContain("this.contributeAgentService(IAgentSwarmService, AgentSwarmService, {");
    expect(feature).toContain("activation: ScopeActivation.OnScopeCreated");
    const state = read(`${CORE}/features/swarm/swarmOps.ts`);
    expect(state).toContain("defineState('swarm', (): SwarmModeTrigger | null => null)");
    expect(state).toContain("if (e.trigger === 'tool') return s;");
    const mode = read(`${CORE}/features/swarm/agent/swarmService.ts`);
    expect(mode).toMatch(/if \(trigger === 'tool'\) \{\s*throw new Error2\(ErrorCodes\.VALIDATION_FAILED, 'Only the user can turn on swarm mode\.'/);
    const tool = read(`${CORE}/features/swarm/tools/agent-swarm/agentSwarmTool.ts`);
    if (isStock211) {
      expect(tool.match(/if \(!this\.swarmMode\.isActive\)/g)).toHaveLength(2);
      expect(tool).toContain("return syntheticToolFailure(SWARM_MODE_OFF_MESSAGE, { approvalRule: this.name });");
      expect(tool).toContain("if (!this.swarmMode.isActive) return failedToolReturn(SWARM_MODE_OFF_MESSAGE);");
    } else {
      expect(tool.match(/if \(!this\.swarmMode\.isActive\) return SWARM_MODE_OFF_RESULT;/g)).toHaveLength(2);
    }
    const profiles = read(`${CORE}/session/agentLifecycle/profile/profiles.ts`);
    expect(section(profiles, "const CODER_TOOLS = [", "const EXPLORE_TOOLS = [")).not.toContain("'AgentSwarm'");
    expect(filesContaining([CORE, CLI, KAP, SDK], "new SwarmModeEnter(")).toEqual([
      `${CORE}/features/swarm/agent/swarmService.ts`,
    ]);
  });

  test("resume uses only idle children owned by the caller in the current session", () => {
    const service = read(`${CORE}/features/swarm/session/sessionSwarmService.ts`);
    const resume = section(service, "private async resumeAttempt(", "private async observe(");
    expect(resume).toContain("await this.requireOwnedSubagent(callerAgentId, agentId)");
    expect(resume).toContain("this.requireIdleSubagent(agentId, child);");
    const ownership = section(service, "private async requireOwnedSubagent(", "export type _AgentRunUsage");
    expect(ownership).toContain("meta === undefined || !isSubagentMeta(meta)");
    expect(ownership).toContain("subagentParentAgentId(meta) !== callerAgentId");
    expect(ownership).toContain("const meta = await this.metadata.read();");
    expect(ownership).toContain("return meta.agents?.[agentId];");
    expect(service).toContain("child.accessor.get(IAgentLoopService).snapshot().state === 'running'");
    const metadata = read(`${CORE}/session/agentLifecycle/subagentMetadata.ts`);
    expect(metadata).toContain("return meta.type === 'sub';");
    expect(metadata).toContain("firstNonEmpty(meta.labels?.['parentAgentId'], meta.parentAgentId ?? undefined)");
  });

  test("fork is removed from subagent creation; only /btw calls agentLifecycle.fork", () => {
    expect(read(`${CORE}/features/swarm/tools/agent-swarm/agent-swarm.ts`)).not.toMatch(/\bfork\b/i);
    expect(read(`${CORE}/features/swarm/tools/agent-swarm/agentSwarmTool.ts`)).not.toMatch(/\bfork\b/i);
    expect(existsSync(abs(`${CORE}/session/subagent/flag.ts`))).toBe(false);
    expect(read(`${subagentDir}/spawn.ts`)).not.toMatch(/fork/i);
    const subagents = read(`${subagentDir}/subagentService.ts`);
    expect(subagents.split("this.agentLifecycle.create(").length - 1).toBe(1);
    expect(subagents).not.toMatch(/fork/i);
    expect(filesContaining([CORE, CLI, KAP, SDK], "agentLifecycle.fork(")).toEqual([
      `${CORE}/features/btw/btwService.ts`,
    ]);
  });

  test("native timeout accepts the positive maximum timer and has no model-input override", () => {
    const config = read(`${CORE}/features/swarm/configSection.ts`);
    expect(config).toContain("export const SWARM_TIMEOUT_ENV = 'KIMI_CODE_SWARM_TIMEOUT_MS';");
    expect(config).toContain("return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined;");
    expect(config).toContain("timeoutMs: { env: SWARM_TIMEOUT_ENV, parse: parseTimeoutMsEnv }");
    const timer = read(`${CORE}/_base/utils/timer.ts`);
    expect(timer).toContain("export const MAX_TIMER_DELAY_MS = 0x7fffffff;");
    expect(timer).toContain("setTimeout(callback, Math.min(timeoutMs, MAX_TIMER_DELAY_MS))");
    const tool = read(`${CORE}/features/swarm/tools/agent-swarm/agentSwarmTool.ts`);
    expect(tool).toContain("const timeoutMs = resolveSwarmTimeoutMs(this.config);");
    expect(tool).toContain("timeout: timeoutMs,");
    const batch = read(`${CORE}/features/swarm/session/agentRunBatch.ts`);
    expect(batch).toContain("task.timeout === undefined || task.timeout <= 0");
    expect(batch).toContain("attempt.controller.abort(new Error('Subagent timed out.'))");
    const defaults = read(`${taskDir}/printDefaults.ts`);
    expect(defaults).toContain("if (!isUnset(inspected, key)) return;");
    expect(defaults).toContain("PRINT_SWARM_TIMEOUT_MS_DEFAULT = 0");
  });

  test("native cancellation still needs the plugin deadline and quiescence closure", () => {
    const batch = read(`${CORE}/features/swarm/session/agentRunBatch.ts`);
    expect(batch).toContain("this.controller.abort(this.batchSignal?.reason);");
    const abort = read(`${CORE}/_base/utils/abort.ts`);
    expect(section(abort, "export function abortable<T>(", "export function linkAbortSignal(")).toContain("reject(abortReason(signal));");
    const runner = read(`${subagentDir}/runAgentTurn.ts`);
    if (isStock210) {
      const completion = section(runner, "function watchRunCompletion(", "async function rejectedRun(");
      orderedIndexes(completion, [
        "loop.cancel(undefined, reason, { continue: false });", "abortCleanup ??= stopChildTasks(tasks, loop, reason);",
        "await abortCleanup;", "await stopChildTasks(tasks, loop, reason);", "await loop.settled().catch(() => undefined);",
        "await stopChildTasks(tasks, loop, reason);", "resolve(rejectedRun(reason));",
      ], "abort drains child tasks around loop settlement");
    } else {
      const completion = section(runner, "async function awaitRunCompletion(", "async function awaitQuiescent(");
      expect(completion).toContain("loop.cancel(undefined, reason);");
      const owner = isStock29 ? "tasks" : "target";
      expect(completion).toContain(`abortCleanup ??= stopChildTasks(${owner}, loop, reason);`);
      expect(completion).toContain(`lastResult = await awaitQuiescent(${owner}, loop);`);
    }
    const stop = section(runner, "async function stopChildTasks(", "function classifyTurnResult(");
    expect(stop).toContain("loop.suppressTaskNotifications(active.map((task) => task.taskId));");
    expect(stop).toContain("await Promise.all(active.map((task) => tasks.stop(task.taskId, message)));");
    const mirror = read(`${subagentDir}/mirrorAgentRun.ts`);
    const hooks = read(`${CORE}/features/externalHooks/session/sessionExternalHooksService.ts`);
    if (isStock211) {
      orderedIndexes(mirror, ["await subagents?.runWillStartAgentTask({", "const result = await run.completion;"], "start hook before the child's run");
      expect(hooks).toContain("subagents.onWillStartAgentTask((ctx) => this.runSubagentStart(ctx)),");
      // The hook's own decision is discarded: the listener rejects only when the run's signal has aborted.
      expect(read(`${subagentDir}/subagentService.ts`)).toContain(
        "await Promise.all([...this.startTaskListeners].map(async (listener) => listener(context)));",
      );
      orderedIndexes(section(hooks, "  private async runSubagentStart(", "  private notifySubagentStop("), [
        "ctx.signal.throwIfAborted();", "await this.runner.trigger('SubagentStart', {", "ctx.signal.throwIfAborted();",
      ], "subagent start listener");
    } else {
      expect(mirror.indexOf("await subagents?.hooks.onWillStartAgentTask.run(")).toBeLessThan(mirror.indexOf("const result = await run.completion;"));
      expect(hooks).toContain("subagents.hooks.onWillStartAgentTask.register('externalHooks'");
    }
    expect(hooks).toContain("ctx.signal.throwIfAborted();");
    const external = read(`${CORE}/features/externalHooks/app/externalHooksRunnerService.ts`);
    expect(external).toContain("return this.triggerInner(event, args).catch((error: unknown): HookResult[] => {");
    expect(external).toContain("return Promise.resolve([]);");
  });

  test("detached completion can wake a finished child and must be prevented", () => {
    const loop = read(`${CORE_RUNTIME}/loop/loop-actor.ts`);
    const finish = section(loop, "private finishTurn(", "private closeRuntime(");
    expect(finish).toContain("if (slot.turnId !== turn.machine.id || slot.detached) continue;");
    expect(finish).toContain("ctrl.setState({ status: 'idle' });");
    const complete = section(loop, "private completeTool(", "private completeDetached(");
    expect(complete).toContain("if (slot.detached) {");
    expect(complete).toContain("slot.completionPending = true;");
    expect(complete).toContain("this.completeDetached(slot, settledOutcome, message);");
    const completion = section(loop, "private drainDetachedCompletions(): void {", "private notifyCompletionWaiters(");
    expect(completion).toContain("type: 'tool.async_ended'");
    expect(completion).toContain("const shouldQueue = this.shouldQueueTaskNotification?.(slot.handler.taskId) ?? true;");
    expect(completion).toContain("this.mailbox.queue([message]);");
    expect(completion).toContain(`if (drained && !this.resetting${isStock210 ? " && !this.quiescingForClose" : ""}) this.held = false;`);
    if (hasComposedServices) {
      expect(loop).toContain("this.outbox.push(...messages.map((message) => ({ message, steer: false })));");
      expect(loop).toContain("return this.normal.length > 0 || this.outbox.length > 0;");
      expect(loop).toContain("return this.promptTurn(id, 'notify', head!.message");
      const close = section(loop, "private async runQuiesceAndClose(", "private isCurrent(");
      orderedIndexes(close, [
        "this.quiescingForClose = true;", "this.requestAbort(turn, reason, false);",
        "this.mailbox.cancelAll();", "this.actor.waitForIdle()", "this.mailbox.cancelAll();", "await this.close();",
      ], "stop scheduling before abort and discard late notifications before close");
      const shutdown = section(loop, "private closeRuntime(", "private closeTurn(");
      orderedIndexes(shutdown, [
        "this.mailbox.clearTriggers();", "this.closeDetached();", "await Promise.all([",
        "turn?.machine.done", "this.detachedCloseWaiters.add(resolve);",
      ], "wait for the turn and detached slots during shutdown");
    } else {
      expect(loop).toContain("return this.normal.length > 0 || this.notifyEntries.length > 0;");
    }
    const onSchedule = section(loop, "onSchedule: (ctrl) => {", "onClose: (ctrl) =>");
    expect(onSchedule).toContain(`if (ctrl.state.status !== 'idle' || this.hasPendingCompletions${isStock210 ? " || !this.schedulingAllowed()" : ""}) return;`);
    if (isStock210) expect(loop).toContain("return this.activeHold?.kind !== 'quiescence' && this.gates.size === 0 && !this.quiescingForClose;");
    expect(onSchedule).toContain("this.schedule(ctrl);");
    const schedule = section(loop, "private canSchedule(state: LoopActorState): boolean {", "private schedule(ctrl: LoopControl): boolean {");
    expect(schedule).toContain("state.status === 'idle' &&");
    expect(schedule).toContain("!this.held &&");
    expect(schedule).toContain("!this.hasPendingCompletions &&");
    expect(schedule).toContain("(this.mailbox.hasTrigger || this.mailbox.hasReminders)");
    const scheduled = section(loop, "private schedule(ctrl: LoopControl): boolean {", "private activate(");
    expect(scheduled).toContain(`const next = this.mailbox.hasTrigger ? this.mailbox.take(this.durable.nextTurnId${isStock210 ? ", isolateNormal" : ""}) : undefined;`);
    expect(scheduled).toContain("this.activate(ctrl, next);");
    const actor = read(`${CORE_RUNTIME}/actor/actor.ts`);
    expect(section(actor, "const runSchedule = (): void => {", "const drainCheckpoint = (): void => {")).toContain("options.onSchedule?.(ctrl);");
    expect(section(actor, "const drainCheckpoint = (): void => {", "flushingCheckpoint = false;")).toContain("runSchedule();");
    expect(read(`${CORE}/agent/loop/loopService.ts`)).toContain(
      "shouldQueueTaskNotification: (taskId) => !this.suppressedTaskNotifications.has(taskId),",
    );
    expect(filesContaining([CORE, CORE_RUNTIME, CLI, KAP, SDK], ".suppressTaskNotifications(")).toEqual([
      ...(isStock211 ? [`${CLI}/cli/v2/run-v2-print.ts`] : []),
      `${subagentDir}/runAgentTurn.ts`,
    ]);
    expect(read(`${taskDir}/taskOutput.ts`)).toContain("source: 'async-tool'");
  });

  test("a blocking Stop hook can reschedule a child outside its wave", () => {
    const hooks = read(`${CORE}/features/externalHooks/agent/agentExternalHooksService.ts`);
    const stop = sliceBetween(hooks, "private async runStop(", "this.loop.notify({");
    expect(stop).toContain("this.runner.triggerBlock('Stop'");
    expect(stop).not.toContain("matcherValue:");
    const matcher = read(`${CORE}/features/externalHooks/internal/matchHooks.ts`);
    expect(matcher).toContain("if (value === undefined) return '';");
    expect(matcher).toContain("return new RegExp(pattern).test(value);");
  });

  if (!isStock211) test("native TaskStop disablement prevents explicit and timeout-triggered Bash detachment", () => {
    const bash = read(`${CORE}/agent/tools/os/bash/bashTool.ts`);
    const allowed = section(bash, "private allowBackground():", "private autoBackgroundOnTimeout():");
    expect(allowed).toContain("this.toolPolicy.isToolActive('TaskList') &&");
    expect(allowed).toContain("this.toolPolicy.isToolActive('TaskOutput') &&");
    expect(allowed).toContain("this.toolPolicy.isToolActive('TaskStop')");
    expect(bash).toContain("bashAutoBackgroundOnTimeout ?? true");
    expect(bash).toContain("if (this.allowBackground() && this.autoBackgroundOnTimeout() && !detached)");
    expect(bash).toContain("timedOut = true;\n        stopReason = 'Timed out';\n        void proc.kill('SIGTERM')");
    const validate = section(bash, "private validateRunRequest(", "private backgroundStartedResult(");
    expect(validate).toContain("if (args.run_in_background !== true) return undefined;");
    expect(validate).toContain("if (!this.allowBackground())");
    expect(read(`${CORE}/agent/tools/os/bash/bash.ts`)).toContain("export const MAX_TIMEOUT_S = 5 * 60;");
    const config = read(`${taskDir}/configSection.ts`);
    expect(section(config, "export const taskEnvBindings:", "export const stripTaskEnv")).not.toContain("bashAutoBackgroundOnTimeout");
  });

  if (isStock212) test("Bash keep-alive controls both command abandonment and leftover cleanup at exit", () => {
    const config = read(`${taskDir}/configSection.ts`);
    expect(config).toContain("return { ...legacy, ...current };");
    orderedIndexes(config, [
      "KEEP_ALIVE_ON_EXIT_ENV = 'KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT';",
      "keepAliveOnExit: { env: KEEP_ALIVE_ON_EXIT_ENV, parse: parseBooleanEnv },",
      "registerConfigSection(TASK_SECTION, AgentTaskConfigSchema, {", "env: taskEnvBindings,",
      "registerConfigSection(LEGACY_BACKGROUND_SECTION, AgentTaskConfigSchema, {", "env: taskEnvBindings,",
    ], "both current and legacy task sections honor the environment");
    const service = read(`${CORE}/app/config/configService.ts`);
    expect(service).toContain("this.applySectionEnvBindings(effective, false);");
    expect(service).toContain("return this.registry.merge<T>(domain, base as T, managed[domain]) as T;");
    orderedIndexes(read(`${CORE}/agent/tools/os/bash/bashTool.ts`), [
      "detached && proc.outputFile !== undefined && resolveAgentTaskConfig(this.config)?.keepAliveOnExit === true;",
      "(reason === CLOSED || reason instanceof SessionClosedError) && keepsRunning();",
      "endLeftovers: resolveAgentTaskConfig(this.config)?.keepAliveOnExit !== true,", "keepOnExit: keepsRunning,",
      "if (proc.exitCode === null && leavesRunning(reason)) {", "proc.unref?.();", "abandon();", "return;",
      "trackCommandStop(ended);", "void proc.kill('SIGTERM')", "void forceStop().finally(",
    ], "detached command exit disposition");
    orderedIndexes(read(`${CORE}/environment/environmentRegistry.ts`), [
      "options?.endLeftovers === true ? resource.signalLeftovers?.bind(resource) : undefined;",
      "if (signalLeftovers !== undefined) this.adoptLeftovers(", "leftovers.signal('SIGTERM');",
      "leftovers.signal('SIGKILL');", "await Promise.all([...this.leftovers].map((leftovers) => this.endLeftovers(leftovers)));",
    ], "leftover group disposal");
    expect(read(`${CORE}/os/backends/node-local/hostProcessService.ts`)).toContain("return signalLeftoverGroup(this.pid, signal);");
    expect(read(`${CORE}/agent/tools/os/bash/commandStops.ts`)).toContain("while (pendingCommandStops.size > 0) {\n    await Promise.all(pendingCommandStops);");
    expect(read(`${CORE}/app/composition/shutdown.ts`)).toContain("await drainCommandStops();");
  });

  if (isStock212) test("warmup and rate-limit launches respect concurrency; the last rate-limited member fails rather than requeuing", () => {
    orderedIndexes(read(`${CORE}/features/swarm/session/agentRunBatch.ts`), [
      "private scheduleNormalLaunch(): void {", "!this.isAtConcurrencyLimit() &&",
      "(this.normalLaunchCount === 0 || (this.warmupGateOpen && this.normalLaunchCount === 1))",
      "this.startAttempt(this.pending.shift()!);", "if (!this.warmupGateOpen) {", "this.openWarmupGate();",
      "}, WARMUP_SIGNAL_TIMEOUT_MS);", "this.pending.length === 0 || this.isAtConcurrencyLimit()) return;",
      "this.startAttempt(this.pending.shift()!);", "private scheduleRateLimitLaunch(): void {",
      "if (this.isAtConcurrencyLimit() || this.active.size >= this.rateLimitCapacity) {", "this.startAttempt(state!);",
      "void handle.firstToken.then(() => this.openWarmupGate());", "if (!this.releaseAttempt(attempt)) return;",
      "} else if (this.isOnlyUnfinishedTask(attempt.state)) {", "status: 'failed',", "this.requeueRateLimited(attempt, outcome.agentId);",
      "return this.results.every((result, index) => index === state.index || result !== undefined);",
    ], "swarm scheduler");
  });

  if (isStock211) test("a timed-out Bash is promoted whatever the tool policy says, and the member's slot waits for it", () => {
    const bash = read(`${CORE}/agent/tools/os/bash/bashTool.ts`);
    // No tool-policy read is left in the tool: disabling TaskStop no longer stops promotion.
    expect(bash).not.toMatch(/allowBackground|IAgentToolPolicyService|toolPolicy/);
    if (isStock212) {
      expect(bash).not.toContain("autoBackgroundOnTimeout");
      orderedIndexes(bash, [
        "const armTimeout =", "timeoutHandle = setTimeout(() => {", "if (!detached) {", "markDetached();",
        "ctx.detach(started.output,", "armTimeout(this.detachTimeoutMs());", "return;", "timedOut = true;",
        "stopReason = 'Timed out';", "trackCommandStop(ended);", "void proc.kill('SIGTERM')",
      ], "2.12 unconditionally promotes foreground commands before stopping detached ones");
    } else {
      expect(section(bash, "private autoBackgroundOnTimeout(): boolean {", "private detachTimeoutMs(): number {"))
        .toContain("bashAutoBackgroundOnTimeout ?? true");
      orderedIndexes(bash, [
        "if (this.autoBackgroundOnTimeout() && !detached) {", "ctx.detach(started.output,", "armTimeout(this.detachTimeoutMs());",
        "timedOut = true;\n        stopReason = 'Timed out';\n        void proc.kill('SIGTERM')",
      ], "promotion precedes the kill branch");
    }
    const validate = section(bash, "private validateRunRequest(", "private backgroundStartedResult(");
    expect(validate).toContain("if (args.run_in_background !== true) return undefined;");
    expect(validate).toContain("return failedToolReturn('description is required when run_in_background is true.');");
    const config = read(`${taskDir}/configSection.ts`);
    const bindings = section(config, "export const taskEnvBindings:", "export const stripTaskEnv");
    expect(bindings).not.toContain("bashAutoBackgroundOnTimeout");
    expect(bindings).toContain("bashTaskTimeoutS: { env: BASH_TASK_TIMEOUT_S_ENV, parse: parseNonNegativeInt },");
    expect(read(`${taskDir}/printDefaults.ts`)).toContain("PRINT_BASH_TASK_TIMEOUT_S_DEFAULT = 0");

    // The promoted command is a live task of the member, so its run, and with it its swarm slot, stays open.
    const runner = read(`${subagentDir}/runAgentTurn.ts`);
    expect(runner).toContain("return loop.snapshot().hasPendingRequests || tasks.list(true).length > 0;");
    orderedIndexes(section(runner, "const evaluate = async (): Promise<void> => {", "options.retry().then((result)"), [
      "if (!retryFinished || hasPendingWork(loop, tasks)) return;", "const last = await loop.settled();",
      "if (hasPendingWork(loop, tasks)) return;", "resolve(completion);",
    ], "member run completion");
    const batch = read(`${CORE}/features/swarm/session/agentRunBatch.ts`);
    orderedIndexes(batch, [
      "this.active.add(attempt);", "const completion = await handle.completion;",
      "if (!this.releaseAttempt(attempt)) return;", "if (!this.active.delete(attempt)) return false;",
    ], "a slot is held until the member's run completes");
    expect(batch).toContain("return this.maxConcurrency !== undefined && this.active.size >= this.maxConcurrency;");
    const loop = read(`${CORE_RUNTIME}/loop/loop-actor.ts`);
    expect(loop).toContain("isIdle: (state) => state.status === 'idle' && !this.hasPendingCompletions && !this.canSchedule(state),");
    orderedIndexes(section(loop, "  private hasPendingWork(state: LoopActorState): boolean {", "  private canSchedule(state: LoopActorState): boolean {"), [
      "if (state.status !== 'idle' || state.pendingContinue !== undefined) return true;",
      "if (this.durable.unfinished !== undefined || this.hasPendingCompletions || this.completionHandoff) return true;",
      "if (this.mailbox.hasTrigger) return true;",
    ], "a queued completion notice is pending work");
  });

  test("cold-loaded session policy is shared by every agent and overrides profile tool allowance", () => {
    const policy = read(`${CORE}/session/sessionToolPolicy/sessionToolPolicyService.ts`);
    expect(policy).toContain("const STATE_KEY = 'state.json';");
    expect(policy).toContain("this.scope = sessionContext.scope('tool-policy');");
    expect(policy).toContain("this.ready = this.load();");
    expect(policy).toContain("const stored = await this.store.get<SessionToolPolicyState>(this.scope, STATE_KEY);");
    expect(policy).toContain("this.state = { disabledTools: [...new Set(stored.disabledTools)] };");
    if (hasComposedServices) {
      const composition = read(`${CORE}/app/composition/defaultComposition.ts`);
      expect(read(`${CORE}/app/composition/bootstrap.ts`)).toContain("servicesByScope: createDefaultScopedServices(options)");
      expect(composition).toContain("return collectModules(defaultComposition(options).modules);");
      expect(composition).toContain("permissionModule(),");
      expect(composition).toContain("storageModule({ homeDir: options.homeDir })");
      expect(read(`${CORE}/app/composition/module.ts`)).toContain("[LifecycleScope.Session]: forScope((module) => module.session)");
      const permissions = read(`${CORE}/app/composition/modules/permission.ts`);
      expect(section(permissions, "session: (add) => {", "agent: (add) => {")).toContain(
        "add(ISessionToolPolicy, SessionToolPolicyService, ScopeActivation.OnScopeCreated, 'sessionToolPolicy');",
      );
      expect(permissions).toContain("add(IAgentToolPolicyService, AgentToolPolicyService, ScopeActivation.OnScopeCreated, 'toolPolicy');");
    } else {
      expect(policy).toContain("LifecycleScope.Session,\n  ISessionToolPolicy,");
    }
    const lifecycle = read(lifecyclePath(upstreamVersion()));
    expect(lifecycle).toContain("await handle.accessor.get(ISessionToolPolicy).ready;");
    const agentPolicy = read(`${CORE}/agent/toolPolicy/toolPolicyService.ts`);
    expect(section(agentPolicy, "isToolActiveForProfile(", "async setSessionDisabledTools(")).toContain("sessionDisabledTools: this.sessionToolPolicy.disabledTools()");
    expect(read(`${CORE}/agent/toolPolicy/evaluate.ts`)).toContain("isToolActive({ disallowedTools: layers.sessionDisabledTools }, name, source)");
    expect(read(`${CORE}/session/sessionContext/sessionContext.ts`)).toContain("`${sessionScope}/${subKey}`");
    expect(read(`${CORE}/${isStock29 ? "project" : "workspace"}/sessionLifecycle/internal/addressing.ts`)).toContain("return join(homeDir, sessionScopeOf(handlerScope, sessionId));");
    const store = read(`${CORE}/persistence/backends/node-fs/atomicDocumentStore.ts`);
    expect(store).toContain("JSON.parse(textDecoder.decode(bytes))");
    expect(store).toContain("await this.storage.write(scope, key, this.codec.encode(value), { atomic: true });");
    const files = read(`${CORE}/persistence/backends/node-fs/fileStorageService.ts`);
    expect(files).toContain("import { FileStorageService as CoreFileStorageService } from '@moonshot-ai/core/store/backend/node';");
    expect(files).toContain("export class FileStorageService extends CoreFileStorageService implements IFileSystemStorageService {");
    expect(files).toContain("super(baseDir, dirMode, fileMode, toStorageIoError);");
    expect(files).not.toMatch(/\b(?:pathFor|read|write)\s*\(/);
    expect(JSON.parse(read(`${CORE_RUNTIME}/../package.json`)).exports["./*"]).toEqual({ types: "./src/*.ts", default: "./src/*.ts" });
    const backend = read(`${CORE_RUNTIME}/store/backend/node.ts`);
    expect(backend).toContain("pathFor(scope: string, key: string): string {\n    return join(this.baseDir, scope, key);");
    const coreRead = section(backend, "async read(scope: string, key: string): Promise<Uint8Array | undefined> {", "async *readStream(");
    expect(coreRead).toContain("const filePath = this.pathFor(scope, key);");
    expect(coreRead).toContain("bytes = await readFile(filePath);");
    expect(coreRead).toContain("if (isEnoent(error)) return undefined;");
    const coreWrite = section(backend, "async write(", "async writeStream(");
    expect(coreWrite).toContain("const filePath = this.pathFor(scope, key);");
    expect(coreWrite).toContain("await atomicWrite(filePath, data, undefined, this.fileMode, options.signal);");
    const bootstrap = read(hasComposedServices ? `${CORE}/app/composition/modules/storage.ts` : `${CORE}/app/bootstrap/bootstrap.ts`);
    expect(bootstrap).toContain("import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';");
    expect(bootstrap).toContain("new SyncDescriptor(FileStorageService, [options.homeDir, 0o700, 0o600])");
  });

  test("retry code preserves per-attempt settlement and cancellation", () => {
    const policy = read(`${CORE_RUNTIME}/llm/policy/policy.ts`);
    const settled = policy.indexOf(isStock211
      ? "const settled = await runAttempt(resolvedRequest, { signal, onEvent });"
      : "const result = await runAttempt(resolvedRequest, { signal, onEvent });");
    const retryIndex = policy.indexOf(isStock211
      ? "if (rejection === undefined && shouldRetry(policy.retry, attempt, result.error, listOf(policy.retryables)))"
      : "if (shouldRetry(policy.retry, attempt, result.error, listOf(policy.retryables)))");
    if (isStock211) {
      // A response validator can fail a finished response; only compaction's own request supplies one.
      expect(policy).toContain("const rejection = rejectionOf(resolvedRequest, settled, policy.validate);");
      expect(filesContaining([CORE, CORE_RUNTIME, CLI, KAP, SDK, KLIENT, ACP], "LlmResponseValidator")).toEqual([
        `${CORE}/features/compaction/fullCompactionService.ts`, `${CORE_RUNTIME}/llm/policy/policy.ts`,
      ]);
    }
    const delayed = policy.indexOf("if (!(await delay(delayMs, signal)))");
    expect(settled).toBeGreaterThan(-1);
    expect(retryIndex).toBeGreaterThan(settled);
    expect(delayed).toBeGreaterThan(retryIndex);
    expect(policy).toContain("return abortedOf(result, signal.reason);");
    expect(policy.indexOf("attempt += 1;")).toBeGreaterThan(delayed);
    const retrySource = read(`${CORE_RUNTIME}/llm/policy/retry.ts`);
    expect(retrySource).toContain("return isRetryableError(error, extras) && attempt < resolveMaxAttempts(options);");
    expect(retrySource).toContain("error.kind === 'syntax' || error.kind === 'abort' || error.kind === 'context_overflow';");
    const settle = read(`${CORE_RUNTIME}/llm/policy/settle.ts`);
    expect(settle).toContain("if (isAbortError(error) || signal.aborted)");
    expect(settle).toContain("return aborted();");
    expect(settle).toContain("export async function runAttempt(");
    const retryBranch = policy.slice(retryIndex, policy.indexOf("attempt += 1;", retryIndex));
    if (INVALID_ARGUMENT_RETRY.has(upstreamVersion())) {
      expect(retryBranch).toContain("const invalidToolArguments = result.error.kind === 'invalid_tool_arguments';");
      expect(retryBranch).toContain("const delayMs = invalidToolArguments && policy.retry?.infiniteRetry !== true\n        ? 0");
    } else {
      expect(policy).not.toContain("invalid_tool_arguments");
      expect(retryBranch).toContain("const delayMs = readRetryAfterMs(result.error) ?? retryBackoffDelay(attempt - 1);");
    }
    expect(retryBranch).toContain("if (!(await delay(delayMs, signal)))");
    expect(policy.slice(settled, retryIndex)).not.toContain("attempt += 1;");
    expect(read(`${CORE_RUNTIME}/llm/policy/credentials.ts`)).toContain(
      "appliedRecoveries.some((record) => record.strategy === 'credentials')",
    );
    const batch = read(`${CORE}/features/swarm/session/agentRunBatch.ts`);
    expect(batch).toContain("this.maxConcurrency !== undefined && this.active.size >= this.maxConcurrency");
    expect(batch).toContain(isStock211
      ? "this.rateLimitCapacity = this.clampRateLimitCapacity(this.rateLimitCapacity + 1);"
      : "this.rateLimitCapacity += 1;");
    if (isStock211) expect(batch).toContain("return this.maxConcurrency === undefined ? capacity : Math.min(this.maxConcurrency, capacity);");
  });

  test("structured errors retain swarm rate-limit classification", () => {
    const errors = read(`${CORE}/${providerErrors}/errors.ts`);
    expect(errors).toContain("if (error instanceof APIProviderQuotaExhaustedError) return false;");
    expect(errors).toContain("if (error instanceof APIProviderRateLimitError) return true;");
    expect(errors).toContain("if (statusCode !== undefined) return statusCode === 429;");
    const turn = read(`${subagentDir}/runAgentTurn.ts`);
    const direct = turn.indexOf(isStock211 ? "if (isProviderRateLimitError(error)) throw toRunError(error);" : "if (isProviderRateLimitError(error)) throw error;");
    if (isStock211) expect(section(turn, "function toRunError(error: unknown): Error {", "function providerRateLimitErrorFromPayload(")).toContain("if (error instanceof Error) return error;");
    const converted = turn.indexOf("if (payload.code === ErrorCodes.PROVIDER_RATE_LIMIT)");
    expect(direct).toBeGreaterThan(-1);
    expect(converted).toBeGreaterThan(direct);
    const response = read(`${CORE_RUNTIME}/llm/response.ts`);
    expect(response).toContain("| 'rate_limit'");
    expect(response).toContain("case 'rate_limit':");
    expect(response).toContain("return 'APIProviderRateLimitError';");
    const batch = read(`${CORE}/features/swarm/session/agentRunBatch.ts`);
    expect(batch).toContain(`import { isProviderRateLimitError } from '#/${providerErrors}/errors';`);
    expect(batch).toContain("if (isProviderRateLimitError(error)) {");
  });

  test("host task.background remains outside the model-tool detachment census", () => {
    const requests = read(`${KAP}/transport/ws/v1/taskRequests.ts`);
    expect(requests).toContain("const background = taskBackgroundMessageSchema.safeParse(frame);");
    expect(requests).toContain("handler?.detach();");
    expect(read(`${KAP}/transport/ws/v1/registerWsV1.ts`)).toContain("const taskSource = createTaskSource(core);");
  });

  test("other builtin model detachment callers remain the separately denied delegation and question tools", () => {
    expect(filesContaining([`${CORE}/agent/tools`, `${CORE}/features`], isStock211 ? /\bctx\.detach\(/ : /\bdetach\?\.\(/)).toEqual([
      agentToolPath,
      `${CORE}/${isStock210 ? "features/interaction" : "agent"}/tools/ask-user-question/askUserQuestionTool.ts`,
      `${CORE}/agent/tools/os/bash/bashTool.ts`,
      `${CORE}/features/tower/${isStock210 ? "sandbox/ops/spawn" : "tools/spawn/spawnTool"}.ts`,
    ].sort());
    expect(read(`${CORE}/features/swarm/tools/agent-swarm/agentSwarmTool.ts`)).toContain("runInBackground: false,");
  });
});

function sourceIsGitClone(): boolean {
  if (SOURCE === undefined || !existsSync(SOURCE)) return false;
  try {
    const top = execFileSync("git", ["-C", SOURCE, "rev-parse", "--show-toplevel"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return realpathSync(top) === realpathSync(SOURCE);
  } catch {
    return false;
  }
}

const releaseTag = (version: string): string => `@moonshot-ai/kimi-code@${version}`;

function gitShow(version: string, rel: string): string {
  return execFileSync("git", ["-C", SOURCE!, "show", `${releaseTag(version)}:${rel}`], {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Production .ts files at the tag that contain `needle` literally. */
function gitFilesContaining(version: string, needle: string): string[] {
  const tag = releaseTag(version);
  let out: string;
  try {
    out = execFileSync("git", ["-C", SOURCE!, "grep", "-l", "-F", "-e", needle, tag, "--", "*.ts"], {
      encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
  return out.split("\n").filter(Boolean)
    .map((line) => line.slice(`${tag}:`.length))
    .filter((rel) => isProductionTs(rel) && !rel.includes("/tests/") && !rel.includes("/__tests__/"))
    .sort();
}

function orderedIndexes(source: string, needles: readonly string[], label: string): void {
  let previous = -1;
  for (const needle of needles) {
    const index = source.indexOf(needle, previous + 1);
    expect(index, `${label}: missing "${needle}" after the previous step`).toBeGreaterThan(previous);
    previous = index;
  }
}

function sliceBetween(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  expect(from, `missing ${JSON.stringify(start)}`).toBeGreaterThanOrEqual(0);
  const to = source.indexOf(end, from + start.length);
  expect(to, `missing ${JSON.stringify(end)} after ${JSON.stringify(start)}`).toBeGreaterThan(from);
  return source.slice(from, to);
}

// SHA-256 of each audited `taskWaitTool.ts` for certified rows (>= 2.8.0 floor).
const WAIT_FOR_TOOL_SOURCES: Readonly<Record<string, readonly string[]>> = {
  "c7e1fb050b9a399a4e621b830538e668c818e727ae4293a0856b107e446aca1e": ["2.11.0", "2.11.1", "2.12.0"],
  "135a515a2ca081083cf070478d401e16f8e92c6a6c66d6564a7ca95d1a3634f8": ["2.10.1", "2.10.2"],
  "fe8f52c55eb080e9e9b4cef218c527c4199da58d099148b9daba1832db0e3cca": ["2.9.0", "2.9.1", "2.10.0"],
  "2b6c62a2fc611c6bf27f998d76d3de98f072dde83e91e1fb4ea09fd9aa42dc35": ["2.8.0", "2.8.1"],
};

// SHA-256 of each audited `taskStopTool.ts` and `task-stop.ts` for certified rows (>= 2.8.0 floor).
const TASK_STOP_TOOL_SOURCES: Readonly<Record<string, readonly string[]>> = {
  "42e8d629a71a81139c6d6f447e16554ea549e14c6a452456c8aed4a36b3fd38a": ["2.11.0", "2.11.1", "2.12.0"],
  "6dee37c59c38c84554cbc673907402ca32fefe21b6ea477e7d7a09c5fff921b4": ["2.10.1", "2.10.2"],
  "2b0ea33daa6c7ebb28ecf756332ab2852351a69a7f9d862c37bd571e5f56b039": ["2.8.0", "2.8.1", "2.9.0", "2.9.1", "2.10.0"],
};
const TASK_STOP_SCHEMA_SOURCES: Readonly<Record<string, readonly string[]>> = {
  "621f5f83db86d1b0d5e564fae25bd3f8cd1941cc4dc46f8d221938d4dd4b4f0f": ["2.11.0", "2.11.1", "2.12.0"],
  "55eaf18ab5a01c08dff1a1bb0bdb1890471601939e40adb0f4e4935e0979d672": ["2.8.0", "2.8.1", "2.9.0", "2.9.1", "2.10.0", "2.10.1", "2.10.2"],
};

const releaseRowSuite = sourceIsGitClone() ? describe : describe.skip;

releaseRowSuite("per-release premises of the scope, flag and print relaxations (git tags, >= 2.8.0)", () => {
  for (const row of KIMI_V2_RELEASES) {
    const v = row.version;

    test(`${v}: the release tag is the row's audited commit and meets the 2.8.0 floor`, () => {
      expect(versionAtLeast(v, 2, 8), `${v} is below the 2.8.0 floor`).toBe(true);
      const commit = execFileSync("git", ["-C", SOURCE!, "rev-parse", `${releaseTag(v)}^{commit}`], {
        encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      }).trim();
      expect(commit.startsWith(row.commit), `${releaseTag(v)} is ${commit}, the table says ${row.commit}`).toBe(true);
    });

    test(`${v}: a per-flag env override beats config and the master flag, and "0" parses false`, () => {
      const service = gitShow(v, `${CORE}/app/flag/flagService.ts`);
      const config = versionAtLeast(v, 2, 10) ? gitShow(v, `${CORE}/app/flag/experimentalConfig.ts`) : service;
      if (versionAtLeast(v, 2, 10)) expect(service).toContain("MASTER_ENV } from './experimentalConfig'");
      expect(config).toContain("export const MASTER_ENV = 'KIMI_CODE_EXPERIMENTAL_FLAG';");
      const explain = service.slice(service.indexOf("explain(id: FlagId)"));
      orderedIndexes(explain, stock29Layout(v) ? [
        "const envOverride = parseBooleanEnv(this.bootstrap.getEnv(def.env));", "if (envOverride !== undefined)", "enabled: envOverride", "if (stage === 'ga')", "enabled: configValue",
      ] : [
        "const override = parseBooleanEnv(this.bootstrap.getEnv(def.env));",
        "if (override !== undefined) return this.state(def, override, 'env', configValue);",
        "if (configValue !== undefined) return this.state(def, configValue, 'config', configValue);",
        "if (parseBooleanEnv(this.bootstrap.getEnv(MASTER_ENV)) === true) {",
      ], `${v} flagService.explain`);
      if (versionAtLeast(v, 2, 12)) {
        expect(service).toContain("return this.evaluate(def, this.resolveEffectiveStage(def)).enabled;");
        expect(service).toContain("const surfaceStage = def.stages[this.surface];");
      } else {
        expect(service).toContain(stock29Layout(v) ? "return this.evaluate(def, def.stages[this.surface] ?? 'experimental').enabled;" : "return this.explain(id)?.enabled ?? false;");
      }

      const env = gitShow(v, `${CORE}/_base/utils/env.ts`);
      const falseSet = /const FALSE_BOOLEAN_ENV_VALUES = new Set\(\[([^\]]*)\]\);/.exec(env)?.[1];
      const trueSet = /const TRUE_BOOLEAN_ENV_VALUES = new Set\(\[([^\]]*)\]\);/.exec(env)?.[1];
      expect(falseSet, `${v}: FALSE_BOOLEAN_ENV_VALUES not found`).toBeDefined();
      expect(falseSet!.split(",").map((item) => item.trim())).toContain("'0'");
      expect(trueSet!.split(",").map((item) => item.trim())).not.toContain("'0'");
      const parser = env.slice(env.indexOf("export function parseBooleanEnv("));
      orderedIndexes(parser, [
        "const normalized = value?.trim().toLowerCase();",
        "if (TRUE_BOOLEAN_ENV_VALUES.has(normalized)) return true;",
        "if (FALSE_BOOLEAN_ENV_VALUES.has(normalized)) return false;",
      ], `${v} parseBooleanEnv`);

      const tower = gitShow(v, `${CORE}/features/tower/flag.ts`);
      expect(stock29Layout(v) ? gitShow(v, `${CORE}/features/tower/tower.ts`) : tower).toContain("export const TOWER_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_TOWER';");
      expect(tower).toContain("env: TOWER_FLAG_ENV,");

      const listed = execFileSync("git", ["-C", SOURCE!, "ls-tree", "--name-only", releaseTag(v), "--", `${CORE}/session/subagent/flag.ts`], {
        encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      });
      expect(listed.trim(), `${v}: session/subagent/flag.ts is back`).toBe("");
      expect(gitFilesContaining(v, "subagent_fork")).toEqual([]);
      expect(gitFilesContaining(v, "SUBAGENT_FORK")).toEqual([]);
    });

    test(`${v}: TaskStop stops one task of the calling agent, and only a Bash call's task is named bash- plus eight characters`, () => {
      // The write labels allow TaskStop on that id shape alone (runtime/rescue-approval.ts).
      const unique = (pattern: RegExp, source: string): string[] => [...new Set([...source.matchAll(pattern)].map((match) => match[1]!))].sort();
      const tool = gitShow(v, `${taskToolsDir(v)}/task-stop/taskStopTool.ts`);
      expect(TASK_STOP_TOOL_SOURCES[createHash("sha256").update(tool).digest("hex")] ?? [], `${v}: unread TaskStop source`).toContain(v);
      expect(unique(/@(I[A-Za-z]+) /g, tool), `${v}: injected services`).toEqual(["IAgentTaskHistoryService", "IAgentToolExecutorService"]);
      expect(unique(/this\.([a-zA-Z]+\.[a-zA-Z0-9]+)\(/g, tool), `${v}: service calls`).toEqual(["history.getTask", "toolExecutor.handler"]);
      expect(tool, `${v}: the agent's own executor`).toContain("@IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,");
      orderedIndexes(tool, ["const handler = this.toolExecutor.handler(args.task_id);", "await handler.stop(reason);"], `${v} TaskStop`);
      expect(unique(/\btoolExecutor\.(\w+)\(/g, tool), `${v}: executor calls`).toEqual(["handler"]);
      expect(unique(/\bhandler\??\.(\w+)\b/g, tool), `${v}: task handler members`).toEqual(["snapshot", "stop"]);
      const schema = gitShow(v, `${taskToolsDir(v)}/task-stop/task-stop.ts`);
      expect(TASK_STOP_SCHEMA_SOURCES[createHash("sha256").update(schema).digest("hex")] ?? [], `${v}: unread TaskStop schema`).toContain(v);
      expect(unique(/^ {2}(\w+): z\b/gm, schema), `${v}: TaskStop arguments`).toEqual(["reason", "task_id"]);
      // That executor holds only the tasks its own agent created, and there is one per agent.
      const service = gitShow(v, `${CORE}/agent/toolExecutor/toolExecutorService.ts`);
      expect(service).toContain("private readonly liveHandlers = new Map<string, AgentToolExecutionHandler>();");
      orderedIndexes(service, ["handler(taskId: string): AgentToolExecutionHandler | undefined {", "return this.liveHandlers.get(taskId);"], `${v} executor lookup`);
      expect(unique(/\bliveHandlers\.set\(([^)]*)\)/g, service), `${v}: what enters the executor's map`).toEqual(["handler.taskId, handler"]);
      if (versionAtLeast(v, 2, 10) && v !== "2.10.0") {
        const composed = gitShow(v, `${CORE}/app/composition/modules/tools.ts`);
        const agentScope = composed.slice(composed.indexOf("    agent: (add) => {"));
        expect(agentScope.slice(0, agentScope.indexOf("\n    },")), `${v}: registered in the agent scope`)
          .toContain("add(IAgentToolExecutorService, AgentToolExecutorService, ScopeActivation.OnScopeCreated, 'toolExecutor');");
        expect(gitFilesContaining(v, "add(IAgentToolExecutorService,"), `${v}: registered once`).toEqual([`${CORE}/app/composition/modules/tools.ts`]);
      } else {
        expect(service, `${v}: registered in the agent scope`)
          .toMatch(/registerScopedService\(\s*LifecycleScope\.Agent,\s*IAgentToolExecutorService,\s*AgentToolExecutorService,/);
      }

      const executor = gitShow(v, `${CORE_RUNTIME}/tool/tool-executor.ts`);
      expect(executor, `${v}: a task is named after its tool call`).toContain("this.taskId = generateTaskId(call.name);");
      const generator = stock211Layout(v) ? gitShow(v, `${CORE_RUNTIME}/task/control.ts`) : executor;
      expect(generator).toContain("const TASK_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';");
      const body = generator.slice(generator.indexOf("function generateTaskId(name: string): string {"));
      orderedIndexes(body.slice(0, body.indexOf("\n}\n")), [
        ".toLowerCase()", ".replace(/[^a-z0-9]+/g, '-')", ".replace(/^-+|-+$/g, '');", "const bytes = randomBytes(8);",
        "suffix += TASK_ID_ALPHABET[bytes[index]! % TASK_ID_ALPHABET.length];", "return `${prefix === '' ? 'task' : prefix}-${suffix}`;",
      ], `${v} generateTaskId`);
      expect(gitShow(v, `${CORE}/agent/tools/os/bash/bashTool.ts`), `${v}: the Bash tool's name`).toContain("readonly name = 'Bash' as const;");
    });

    test(`${v}: WaitFor's whole service surface is waiting on, and reading, tasks that already exist`, () => {
      const tool = gitShow(v, `${taskToolsDir(v)}/task-wait/taskWaitTool.ts`);
      expect(WAIT_FOR_TOOL_SOURCES[createHash("sha256").update(tool).digest("hex")] ?? [], `${v}: unread WaitFor source`).toContain(v);
      const unique = (pattern: RegExp, source = tool): string[] => [...new Set([...source.matchAll(pattern)].map((match) => match[1]!))].sort();
      const schema = gitShow(v, `${taskToolsDir(v)}/task-wait/task-wait.ts`);
      expect(schema, `${v}: timeout cap applies`).toContain(".max(WAIT_FOR_MAX_TIMEOUT_S)");
      expect(schema, `${v}: cap`).toContain("export const WAIT_FOR_MAX_TIMEOUT_S = 90;");
      if (stock211Layout(v)) {
        // The waiting itself moved into helpers shared with TaskOutput.
        expect(unique(/@(I[A-Za-z]+) /g), `${v}: injected services`).toEqual([
          "IAgentGoalService", "IAgentScopeContext", "IAgentTaskHistoryService", "IAgentToolExecutorService", "ITelemetryService",
        ]);
        expect(unique(/this\.([a-zA-Z]+\.[a-zA-Z0-9]+)\(/g), `${v}: service calls`).toEqual([
          "goals.getGoal", "history.getTask", "telemetry.track2", "toolExecutor.handler",
        ]);
        expect(unique(/\bhandler\??\.(\w+)\b/g), `${v}: task handler members`).toEqual(["snapshot"]);
        const support = gitShow(v, `${taskToolsDir(v)}/taskWaitSupport.ts`);
        expect(unique(/\bhandler\??\.(\w+)\b/g, support), `${v}: helper task handler members`).toEqual(["snapshot", "taskId", "wait"]);
        expect(unique(/\btoolExecutor\.(\w+)\(/g, support), `${v}: helper executor calls`).toEqual(["handler", "handlers"]);
        expect(unique(/(?<![.\w])tasks\.(\w+)\(/g, support), `${v}: helper task calls`).toEqual(["list"]);
        return;
      }
      expect(unique(/@(I[A-Za-z]+) /g), `${v}: injected services`).toEqual([
        "IAgentGoalService",
        "IAgentScopeContext",
        "IAgentTaskHistoryService",
        "IAgentToolExecutorService",
        "IFlagService",
        "ITelemetryService",
      ]);
      expect(unique(/this\.([a-zA-Z]+\.[a-zA-Z0-9]+)\(/g), `${v}: service calls`).toEqual([
        "flags.enabled",
        "goals.getGoal",
        "history.getTask",
        "telemetry.track2",
        "toolExecutor.handler",
        "toolExecutor.handlers",
      ]);
      expect(unique(/\bhandler\??\.(\w+)\b/g), `${v}: task handler members`).toEqual(["snapshot", "taskId", "wait"]);
      expect(unique(/(?<![.\w])tasks\.(\w+)\(/g), `${v}: calls through the progress helper's parameter`).toEqual(["list"]);
      expect(tool.split("startWaitProgress(").length - 1, `${v}: progress helper uses`).toBe(2);
      expect(tool, `${v}: what the progress helper is given`).toContain(
        "startWaitProgress(args, { list: () => this.listTasks() }, ctx.onUpdate, startedAt)",
      );
    });

    test(`${v}: repeat breaker stops without the pre-2.6 handoff phase`, () => {
      const dedupe = gitShow(v, `${CORE}/agent/toolDedupe/toolDedupeService.ts`);
      expect(dedupe).toContain("wrapSystemReminder(");
      expect(dedupe.includes("if (this.handoffPhase === 'active') {"), `${v}: handoff phase`).toBe(false);
      expect(dedupe.includes("event.veto(HANDOFF_VETO_RESULT);"), `${v}: handoff veto`).toBe(false);
      expect(dedupe.includes("this.repeatBreakerStop = true;"), `${v}: stop without a handoff step`).toBe(true);
      expect(gitFilesContaining(v, "This turn was ended by the repeat breaker after the same tool call was issued ")).toEqual([]);
      expect(gitFilesContaining(v, "Tool skipped because a previous tool call stopped the turn.")).toEqual([]);
    });

    test(`${v}: the scoped read and web tools are default-approved, so the hook is their only gate`, () => {
      const policy = gitShow(v, `${CORE}/agent/permissionPolicy/policies/default-tool-approve.ts`);
      const list = /const DEFAULT_APPROVE_TOOLS(?:: ReadonlySet<string>)? = new Set\(\[([^\]]*)\]\);/.exec(policy)?.[1];
      expect(list, `${v}: DEFAULT_APPROVE_TOOLS not found`).toBeDefined();
      const tools = list!.split(",").map((item) => item.trim().replace(/^'|'$/g, "")).filter(Boolean);
      for (const tool of ["Read", "Grep", "Glob", "ReadMediaFile", "WebSearch", "FetchURL"]) {
        expect(tools, `${v}: ${tool} must be default-approved`).toContain(tool);
      }
    });

    test(`${v}: Bash runs each call as cd <cwd> && <command> in a fresh shell`, () => {
      const bash = gitShow(v, `${CORE}/agent/tools/os/bash/bashTool.ts`);
      expect(bash).toContain("const shellCommand = `cd ${shellQuote(shellCwd)} && ${command}`;");
      const spawn = /return processService\.spawn\(env\.shellPath, \['-c', shellCommand\], (\{[^}]*\})\);/.exec(bash);
      expect(spawn, `${v}: Bash no longer spawns ['-c', shellCommand] per call`).not.toBeNull();
      console.log(`[tag-scan] ${v} Bash spawn options: ${spawn![1]}`);
    });
  }

  for (const v of kimiVersionsWith("print-cancels-plan")) {
    test(`${v}: print cancels the create-time plan enter, the setting's only consumer`, () => {
      const print = gitShow(v, `${CLI}/cli/v2/run-v2-print.ts`);
      orderedIndexes(print, [
        "const session = await sessions.create({",
        "const plan = agent.accessor.get(IAgentPlanService);",
        "if ((await plan.status()) !== null) {",
        "plan.cancel();",
      ], `${v} run-v2-print`);

      const section = `${CORE}/features/plan/configSection.ts`;
      const lifecycle = lifecyclePath(v);
      expect(gitFilesContaining(v, "DEFAULT_PLAN_MODE_SECTION")).toEqual([section, lifecycle]);
      const registration = gitShow(v, section);
      expect(registration.split("DEFAULT_PLAN_MODE_SECTION").length - 1).toBe(2);
      expect(registration).toContain("export const DEFAULT_PLAN_MODE_SECTION = 'defaultPlanMode';");
      expect(registration).toContain("registerConfigSection(DEFAULT_PLAN_MODE_SECTION,");

      const source = gitShow(v, lifecycle);
      const uses: number[] = [];
      for (let at = source.indexOf("DEFAULT_PLAN_MODE_SECTION"); at !== -1; at = source.indexOf("DEFAULT_PLAN_MODE_SECTION", at + 1)) {
        uses.push(at);
      }
      expect(uses, `${v}: expected the import and one read`).toHaveLength(2);
      expect(source.slice(source.lastIndexOf("\n", uses[0]!) + 1, uses[0]!)).toBe("import { ");
      const create = source.indexOf("  async create(opts: CreateSessionOptions)");
      const createEnd = source.indexOf("\n  }\n", create);
      expect(create).toBeGreaterThan(-1);
      expect(uses[1]!, `${v}: the read must sit inside sessionLifecycleService.create()`).toBeGreaterThan(create);
      expect(uses[1]!).toBeLessThan(createEnd);
    });
  }

  for (const v of kimiVersionsWith("local-environment")) {
    test(`${v}: session creation prefers the explicit environment id over the configured default`, () => {
      const manager = gitShow(v, `${CORE}/app/sessionManager/sessionManagerService.ts`);
      const creation = manager.slice(manager.indexOf("private async openCreation("));
      orderedIndexes(creation, [
        "const declarations = options.environmentId === LOCAL_ENVIRONMENT_ID",
        "const environmentId = options.environmentId ?? declarations?.defaultId;",
      ], `${v} sessionManagerService.openCreation`);
    });
  }
});
