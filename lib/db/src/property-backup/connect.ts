import pg from "pg";

/**
 * Opens one dedicated connection for a backup or restore. SSL follows the
 * app's pool (lib/db/src/index.ts): off for localhost, on otherwise.
 */
export async function connect(url: string): Promise<pg.Client> {
  const isLocal = /@(localhost|127\.0\.0\.1)(:|\/)/.test(url) || !/@/.test(url);
  const client = new pg.Client({
    connectionString: url,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    application_name: "property-backup",
  });
  await client.connect();
  await client.query("SET search_path TO public");
  return client;
}
