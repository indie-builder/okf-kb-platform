import type { Logger } from "../../lib/logger.js";
import { feishuConnectorPlugin, larkConnectorPlugin } from "./feishu.js";
import { githubConnectorPlugin } from "./github.js";
import { gitlabConnectorPlugin } from "./gitlab.js";
import { ConnectorPluginRegistry } from "./plugin.js";

export * from "./plugin.js";
export { githubConnectorPlugin } from "./github.js";
export { gitlabConnectorPlugin } from "./gitlab.js";
export {
  convertFeishuBlocksToMarkdown,
  feishuConnectorPlugin,
  larkConnectorPlugin,
} from "./feishu.js";

export async function createConnectorPluginRegistry(
  extraModules: readonly string[] = [],
  logger?: Logger,
): Promise<ConnectorPluginRegistry> {
  const registry = new ConnectorPluginRegistry();
  registry.register(githubConnectorPlugin);
  registry.register(gitlabConnectorPlugin);
  registry.register(feishuConnectorPlugin);
  registry.register(larkConnectorPlugin);

  if (extraModules.length > 0) {
    await registry.loadExternalPluginModules(extraModules, logger);
  }

  return registry;
}
