# Moving from kimi-plugin-cc to native Kimi Code

**This plugin is retired.** [v3.1.13](https://github.com/linxule/kimi-plugin-cc/releases/tag/v3.1.13) is the final release. Kimi Code **2.12.0** is the last version we certified. Existing installations are unchanged. There will be no further compatibility or security updates.

[Official skill](https://code.kimi.ai/kimi-code/skills/use-kimi-code.md) · [Moonshot's guide](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/customization/other-agents.md) · [Migration recipes](docs/native-kimi.md) · [Uninstall](docs/native-kimi.md#remove-the-plugin) · [Original plugin manual](https://github.com/linxule/kimi-plugin-cc/blob/v3.1.13/README.md)

Kimi Code can now work directly with your other coding agents. For a second opinion, run the CLI. To hand work from Codex or Claude Code to Kimi Desktop and pick it up tomorrow, use Moonshot's **`use-kimi-code`** skill. You don't need this plugin for either.

## Start with the official skill

1. [Install Kimi Code](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/guides/getting-started.md), run `kimi` in your project and sign in or configure a provider. If you previously used `kimi_setup`, check that **your host** can run `kimi --version`; the plugin may have used its own copy.
2. Install the skill in the agent you want to **ask Kimi**. Use [Moonshot's command](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/customization/other-agents.md) and choose your host:

   ```sh
   npx skills add https://code.kimi.ai/kimi-code/skills/use-kimi-code.md -g
   ```

   Or tell your host: “Read https://code.kimi.ai/kimi-code/skills/use-kimi-code.md and save it as a local `use-kimi-code` skill.” [Inspect the source on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/skills/use-kimi-code/SKILL.md).
3. Open a new host session in the project. If you want to follow along in Kimi Desktop, open it first. Try this:

   > Use `use-kimi-code` to open a new Kimi session for this project called “Design review”. Give Kimi my plan below and ask which assumption is most likely to fail. Discuss only; don't change files. Return its strongest objection and the exact session ID.
   >
   > Plan: cache search results for ten minutes, using the search text as the key.

Then paste the returned ID into a follow-up, even from another host on the same machine:

> Use `use-kimi-code` to read session `<session_id>`. First tell me what changed in Desktop. Then ask that same Kimi whether adding the tenant ID to the cache key resolves the objection. Keep any remaining disagreement visible.

The skill teaches your host how to call the CLI and discover the local **Kimi Agent Protocol (KAP)** server and its version-matched documentation. It doesn't install four new MCP tools. Your host needs a way to run commands or talk to the local server. A request to “discuss only” is an instruction, not a tool restriction.

## Choose the right route

| I want to… | Start here |
| --- | --- |
| Run a one-off question, benchmark or batch | [Print mode](docs/native-kimi.md#one-off-questions-and-batches) · `kimi -p` runs unattended and can edit files or run commands. |
| Review a diff without giving Kimi shell or edit tools | [Restricted reader](docs/native-kimi.md#review-a-diff-without-shell-or-edit-tools) · download [reader.md](examples/reader.md). |
| Hand off work, resume it, steer it or check a background task | [KAP and Desktop](docs/native-kimi.md#hand-off-and-return) · save the session ID and any task IDs. |
| Give the same question to multiple workers | [Swarm](docs/native-kimi.md#parallel-work) · split independent inputs, collect results and revisit individual workers. |
| Coordinate branches, reviews and merges | [Tower](docs/native-kimi.md#parallel-work) · experimental; different from an unapplied patch. |
| Connect an editor such as Zed or JetBrains | [ACP](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/reference/kimi-acp.md) · configure the editor to launch `kimi acp`. |

## Already using the plugin?

**You can try the official skill before uninstalling.** Name `use-kimi-code` explicitly rather than the old `kimi` skill. Native sessions do not inherit the plugin's managed job policy.

If you depend on the four stdio MCP tools, scoped file reads, shared job records, managed cancellation or unapplied patch recovery, [check the differences first](docs/native-kimi.md#what-changes-for-existing-integrations). Keep a certified pair for those jobs until you've migrated them. Updating Kimi Code alone can cause writes and swarms to be refused.

**Don't delete the plugin directory first.** [Finish outstanding jobs and remove the shared hook](docs/native-kimi.md#remove-the-plugin) only after the last host has stopped using it.

[Certification evidence](docs/upstream-2.12.0-certification.md) · [Legacy safety policy](docs/safety.md) · [Swarm recovery](docs/swarm-recovery.md) · [Apache-2.0](LICENSE)

---

**简体中文** · 本插件已停止维护。最后版本为 v3.1.13，最后认证的 Kimi Code 版本为 2.12.0。新项目请使用[官方技能](https://code.kimi.ai/kimi-code/skills/use-kimi-code.md)。一次性任务可用 `kimi -p`（可自动执行命令及修改文件），多轮协作请用 KAP。所有共用该钩子的客户端停用插件后，再[移除钩子](docs/native-kimi.md#remove-the-plugin)。[旧版中文指南](https://github.com/linxule/kimi-plugin-cc/blob/v3.1.13/README.md)

**Français** · La maintenance s'arrête à la version 3.1.13, certifiée avec Kimi Code 2.12.0. Pour les nouveaux projets, utilisez [la compétence officielle](https://code.kimi.ai/kimi-code/skills/use-kimi-code.md). La commande `kimi -p` peut modifier des fichiers et exécuter des commandes sans confirmation. Pour reprendre une conversation, utilisez KAP. [Retirez le hook partagé](docs/native-kimi.md#remove-the-plugin) une fois que plus aucun hôte n'utilise le plugin. [Ancien guide en français](https://github.com/linxule/kimi-plugin-cc/blob/v3.1.13/README.md)

**日本語** · 本プラグインの保守は終了しました。最終版は v3.1.13、最後に動作を確認した Kimi Code は 2.12.0 です。新規利用には[公式スキル](https://code.kimi.ai/kimi-code/skills/use-kimi-code.md)をお使いください。`kimi -p` は確認なしでファイルの編集やコマンドの実行ができます。会話の再開には KAP を使います。すべてのホストで利用を終えてから[共有フックを削除](docs/native-kimi.md#remove-the-plugin)してください。[旧版の日本語ガイド](https://github.com/linxule/kimi-plugin-cc/blob/v3.1.13/README.md)

Thank you to everyone who used, tested and contributed to this plugin. Moonshot AI supported this project through my role as a [Kimi Ambassador](https://www.kimi.ai/lp/kimi-ambassador) (academia).
