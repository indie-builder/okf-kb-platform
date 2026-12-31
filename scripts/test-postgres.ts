import { SQL } from "bun";
import { postgresUrl } from "../apps/server/src/config.js";

export async function createTestDatabase() {
  const parsed = postgresUrl.safeParse(process.env.TEST_DATABASE_URL);
  if (!parsed.success)
    throw new Error(
      "Set TEST_DATABASE_URL to a PostgreSQL URL with CREATEDB permission.",
    );
  const admin = new SQL({ url: parsed.data, max: 1 });
  const name = `okf_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const url = new URL(parsed.data);
  url.pathname = `/${name}`;
  await admin.unsafe(`CREATE DATABASE "${name}"`);
  return {
    url: url.href,
    async drop() {
      try {
        await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
      } finally {
        await admin.close();
      }
    },
  };
}
