import type { Logger } from "../../lib/logger.js";
import { feishuConnectorPlugin, larkConnectorPlugin } from "./feishu.js";
import { githubConnectorPlugin } from "./github.js";
import { gitlabConnectorPlugin } from "./gitlab.js";
import { ConnectorPluginRegistry } from "./plugin.js";
import { webCrawlConnectorPlugin } from "./web-crawl.js";

export * from "./plugin.js";
export { githubConnectorPlugin } from "./github.js";
export { gitlabConnectorPlugin } from "./gitlab.js";
export {
  convertFeishuBlocksToMarkdown,
  feishuConnectorPlugin,
  larkConnectorPlugin,
} from "./feishu.js";
export { webCrawlConnectorPlugin } from "./web-crawl.js";

export async function createConnectorPluginRegistry(
  extraModules: readonly string[] = [],
  logger?: Logger,
) {
  const r = new ConnectorPluginRegistry();
  r.register(githubConnectorPlugin);
  r.register(gitlabConnectorPlugin);
  r.register(feishuConnectorPlugin);
  r.register(larkConnectorPlugin);
  r.register(webCrawlConnectorPlugin);
  if (extraModules.length)
    await r.loadExternalPluginModules(extraModules, logger);
  return r;
}
