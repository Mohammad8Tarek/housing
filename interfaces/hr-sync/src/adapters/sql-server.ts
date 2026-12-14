import * as sql from "mssql";
import { SqlServerConfig, HousingEmployee, mapFields } from "../config.js";
import { log } from "../logger.js";

function envBool(name: string): boolean | undefined {
  const v = process.env[name];
  if (v === undefined || v.trim() === "") return undefined;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

/**
 * TLS settings for the SQL Server connection. Secure by default (encrypted,
 * certificate verified). An on-prem server without TLS, or with a
 * self-signed certificate, can opt out explicitly in config.json
 * (`encrypt: false` / `trust_server_certificate: true`) or with the env vars
 * HR_SYNC_SQL_ENCRYPT=false / HR_SYNC_SQL_TRUST_SERVER_CERT=true.
 * config.json wins over the env vars.
 */
export function resolveSqlTlsOptions(cfg: Partial<SqlServerConfig>): {
  encrypt: boolean;
  trustServerCertificate: boolean;
} {
  return {
    encrypt: cfg.encrypt ?? envBool("HR_SYNC_SQL_ENCRYPT") ?? true,
    trustServerCertificate:
      cfg.trust_server_certificate ??
      envBool("HR_SYNC_SQL_TRUST_SERVER_CERT") ??
      false,
  };
}

export async function fetchFromSqlServer(
  cfg: SqlServerConfig,
): Promise<HousingEmployee[]> {
  log.info(`[SQL] Connecting to: ${cfg.server}\\${cfg.database}`);
  const tls = resolveSqlTlsOptions(cfg);
  if (!tls.encrypt || tls.trustServerCertificate) {
    log.warn(
      `[SQL] TLS protection reduced by configuration (encrypt=${tls.encrypt}, trustServerCertificate=${tls.trustServerCertificate}).`,
    );
  }

  const poolConfig: sql.config = {
    server: cfg.server,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    port: cfg.port || 1433,
    options: tls,
    connectionTimeout: 30000,
    requestTimeout: 60000,
  };

  let pool: sql.ConnectionPool | null = null;
  try {
    pool = await sql.connect(poolConfig);
    log.info(`[SQL] Connected successfully.`);

    const result = await pool.request().query(cfg.query);
    const rows = result.recordset;
    log.info(`[SQL] Query returned ${rows.length} rows.`);

    return rows.map((row: any) =>
      mapFields(row, cfg.field_map),
    ) as HousingEmployee[];
  } finally {
    if (pool) {
      await pool.close();
      log.debug(`[SQL] Connection closed.`);
    }
  }
}
