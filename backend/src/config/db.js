const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');
const { runSqlFile } = require('../utils/sqlRunner');

// Load backend/.env first, then repository root .env (without overriding existing env vars)
for (const envPath of [
  path.resolve(__dirname, '../../.env'),
  path.resolve(__dirname, '../../../.env'),
]) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
  }
}

function shouldUseSsl(host, explicitFlag) {
  if (explicitFlag !== undefined && explicitFlag !== null && explicitFlag !== '') {
    const lower = String(explicitFlag).toLowerCase();
    return lower !== 'false' && lower !== '0' && lower !== 'disable';
  }
  return Boolean(host && host !== '127.0.0.1' && host !== 'localhost' && host !== '::1');
}

function buildSslConfig(host, explicitFlag) {
  if (!shouldUseSsl(host, explicitFlag)) return undefined;
  return {
    minVersion: 'TLSv1.2',
    rejectUnauthorized: false,
    servername: host,
  };
}

function resolveDbSettings() {
  const connUri = process.env.DATABASE_URL || process.env.MYSQL_URL || process.env.MYSQL_PUBLIC_URL || '';
  if (connUri) {
    try {
      const u = new URL(connUri);
      const pathDb = u.pathname.replace(/^\/+/, '');
      const isSystemSchema = /^(sys|mysql|information_schema|performance_schema)$/i.test(pathDb);
      const rawName = (!pathDb || isSystemSchema) ? (process.env.DB_NAME || 'hydrawash_db') : pathDb;
      const dbName = /^[a-zA-Z0-9_]+$/.test(rawName) ? rawName : 'hydrawash_db';
      const sslParam = u.searchParams.get('ssl') || u.searchParams.get('sslmode') || process.env.DB_SSL || process.env.MYSQL_SSL;
      return {
        configured: true,
        host: u.hostname,
        port: Number(u.port) || 3306,
        user: decodeURIComponent(u.username || 'root'),
        password: decodeURIComponent(u.password || ''),
        database: dbName,
        ssl: buildSslConfig(u.hostname, sslParam),
      };
    } catch {
      // fall through to individual env vars
    }
  }

  const host = process.env.DB_HOST || '127.0.0.1';
  const rawDbName = process.env.DB_NAME || 'hydrawash_db';
  const dbName = /^[a-zA-Z0-9_]+$/.test(rawDbName) ? rawDbName : 'hydrawash_db';
  const explicitSsl = process.env.DB_SSL || process.env.MYSQL_SSL;
  return {
    configured: Boolean(process.env.DB_HOST || !process.env.VERCEL),
    host,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: dbName,
    ssl: buildSslConfig(host, explicitSsl),
  };
}

const DB_CFG = resolveDbSettings();
const DB_NAME = DB_CFG.database;

const pool = mysql.createPool({
  host: DB_CFG.host,
  port: DB_CFG.port,
  user: DB_CFG.user,
  password: DB_CFG.password,
  database: DB_NAME,
  ssl: DB_CFG.ssl,
  charset: 'utf8mb4',
  waitForConnections: true,
  connectionLimit: 10,
  multipleStatements: false,   // blocks stacked-query SQL injection
  dateStrings: true,           // DATE/DATETIME come back as plain strings
  decimalNumbers: true         // DECIMAL comes back as numbers, not strings
});

function isDbConfigured() {
  return DB_CFG.configured;
}

const HINTS = {
  ECONNREFUSED: 'MySQL is not running or host/port in .env is wrong. Start the MySQL service and check DB_HOST / DB_PORT.',
  ER_ACCESS_DENIED_ERROR: 'Wrong DB_USER / DB_PASSWORD. Test the same login in MySQL Workbench. Did you run 00_create_user.sql?',
  ER_BAD_DB_ERROR: 'Database could not be selected. Check DB_NAME and MySQL permissions.',
  ENOTFOUND: 'DB_HOST could not be resolved. Use 127.0.0.1 for a local MySQL.'
};

let syncPromise = null;
let synced = false;

async function hasColumn(conn, schemaName, tableName, columnName) {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [schemaName, tableName, columnName]
  );
  return Boolean(rows[0]?.cnt);
}

async function ensureNormalizedColumnsAndData(conn, activeDb) {
  const [[colMeta]] = await conn.query(
    `SELECT COUNT(*) AS cnt
       FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = ?
        AND (
          (TABLE_NAME = 'customer' AND COLUMN_NAME = 'room_number')
          OR (TABLE_NAME = 'laundry_order' AND COLUMN_NAME IN ('qr_code', 'delivery_option', 'payment_mode'))
          OR (TABLE_NAME = 'delivery' AND COLUMN_NAME = 'handover_point')
          OR (TABLE_NAME = 'payment' AND COLUMN_NAME = 'order_id')
          OR (TABLE_NAME = 'payment' AND COLUMN_NAME = 'subscription_id' AND IS_NULLABLE = 'YES')
        )`,
    [activeDb]
  );

  if (Number(colMeta?.cnt || 0) < 7) {
    // Customer room number
    if (!(await hasColumn(conn, activeDb, 'customer', 'room_number'))) {
      await conn.query('ALTER TABLE customer ADD COLUMN room_number VARCHAR(30) NULL AFTER roll_number');
    }

    // laundry_order structured columns (qr_code, delivery_option, payment_mode)
    if (!(await hasColumn(conn, activeDb, 'laundry_order', 'qr_code'))) {
      await conn.query('ALTER TABLE laundry_order ADD COLUMN qr_code VARCHAR(64) NULL AFTER order_code');
      await conn.query('CREATE INDEX idx_order_qr ON laundry_order (qr_code)').catch(() => {});
    }
    if (!(await hasColumn(conn, activeDb, 'laundry_order', 'delivery_option'))) {
      await conn.query('ALTER TABLE laundry_order ADD COLUMN delivery_option VARCHAR(60) NULL AFTER delivery_date');
    }
    if (!(await hasColumn(conn, activeDb, 'laundry_order', 'payment_mode'))) {
      await conn.query(
        "ALTER TABLE laundry_order ADD COLUMN payment_mode ENUM('subscription','direct') NOT NULL DEFAULT 'subscription' AFTER total_amount"
      );
    }

    // delivery.handover_point
    if (!(await hasColumn(conn, activeDb, 'delivery', 'handover_point'))) {
      await conn.query('ALTER TABLE delivery ADD COLUMN handover_point VARCHAR(60) NULL AFTER delivery_type');
    }

    // payment: support both subscription_id and order_id payments cleanly
    const [paySubNull] = await conn.query(
      `SELECT IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'payment' AND COLUMN_NAME = 'subscription_id'`,
      [activeDb]
    );
    if (paySubNull[0]?.IS_NULLABLE === 'NO') {
      await conn.query('ALTER TABLE payment MODIFY COLUMN subscription_id INT NULL').catch(async () => {
        await conn.query('ALTER TABLE payment DROP FOREIGN KEY fk_payment_sub').catch(() => {});
        await conn.query('ALTER TABLE payment MODIFY COLUMN subscription_id INT NULL');
        await conn.query(
          'ALTER TABLE payment ADD CONSTRAINT fk_payment_sub FOREIGN KEY (subscription_id) REFERENCES customer_subscription(subscription_id) ON DELETE CASCADE ON UPDATE CASCADE'
        ).catch(() => {});
      });
    }
    if (!(await hasColumn(conn, activeDb, 'payment', 'order_id'))) {
      await conn.query('ALTER TABLE payment ADD COLUMN order_id INT NULL AFTER subscription_id');
      await conn.query('CREATE INDEX idx_payment_order ON payment (order_id, status)').catch(() => {});
      await conn.query(
        'ALTER TABLE payment ADD CONSTRAINT fk_payment_order FOREIGN KEY (order_id) REFERENCES laundry_order(order_id) ON DELETE CASCADE ON UPDATE CASCADE'
      ).catch(() => {});
    }
  }

  // Fast single check before running backfill UPDATEs
  const [[needsBackfill]] = await conn.query(`
    SELECT
      (SELECT COUNT(*) FROM laundry_order
        WHERE qr_code IS NULL OR qr_code = ''
           OR (delivery_option IS NULL AND remarks LIKE '[%]%')
           OR (subscription_id IS NULL AND payment_mode <> 'direct')) +
      (SELECT COUNT(*) FROM delivery d
         JOIN laundry_order o ON o.order_id = d.order_id
        WHERE (d.handover_point IS NULL AND o.delivery_option IS NOT NULL)
           OR (o.status = 'Delivered' AND d.status = 'Scheduled')
           OR (d.status = 'Completed' AND d.staff_id IS NULL
               AND EXISTS (SELECT 1 FROM order_status_history h WHERE h.order_id = o.order_id AND h.new_status = 'Delivered' AND h.changed_by IS NOT NULL))) AS pending_rows
  `);

  if (!Number(needsBackfill?.pending_rows || 0)) {
    return;
  }

  // Arrange any legacy un-backfilled rows into the proper structured columns
  await conn.query(`
    UPDATE laundry_order o
      JOIN customer c ON c.customer_id = o.customer_id
       SET o.qr_code = CONCAT('HYDRAWASH|', o.order_code, '|', c.bag_id)
     WHERE o.qr_code IS NULL OR o.qr_code = ''
  `);

  // Move "[Hostel Counter Desk] note" prefixes out of remarks into delivery_option
  const [prefixedOrders] = await conn.query(
    "SELECT order_id, remarks FROM laundry_order WHERE delivery_option IS NULL AND remarks LIKE '[%]%'"
  );
  for (const row of prefixedOrders) {
    const m = /^\[([^\]]+)\]\s*(.*)$/.exec(String(row.remarks || '').trim());
    if (m) {
      const opt = m[1].trim().slice(0, 60);
      const cleanNote = m[2].trim() || null;
      await conn.query(
        'UPDATE laundry_order SET delivery_option = ?, remarks = ? WHERE order_id = ?',
        [opt, cleanNote, row.order_id]
      );
    }
  }

  await conn.query(
    "UPDATE laundry_order SET payment_mode = 'direct' WHERE subscription_id IS NULL AND payment_mode <> 'direct'"
  );

  await conn.query(`
    UPDATE delivery d
      JOIN laundry_order o ON o.order_id = d.order_id
       SET d.handover_point = o.delivery_option
     WHERE d.handover_point IS NULL AND o.delivery_option IS NOT NULL
  `);

  await conn.query(`
    UPDATE delivery d
      JOIN laundry_order o ON o.order_id = d.order_id
       SET d.status = 'Completed',
           d.actual_time = COALESCE(d.actual_time, o.updated_at, NOW())
     WHERE o.status = 'Delivered' AND d.status = 'Scheduled'
  `);

  await conn.query(`
    UPDATE delivery d
      JOIN laundry_order o ON o.order_id = d.order_id
      LEFT JOIN (
        SELECT order_id, MAX(changed_by) AS staff_id
          FROM order_status_history
         WHERE new_status = 'Delivered' AND changed_by IS NOT NULL
         GROUP BY order_id
      ) h ON h.order_id = o.order_id
       SET d.staff_id = h.staff_id
     WHERE d.status = 'Completed' AND d.staff_id IS NULL AND h.staff_id IS NOT NULL
  `);
}

/**
 * Non-destructively ensures `hydrawash_db` schema, triggers, views, and
 * authentic reference catalogues exist and stay up to date without wiping real user data.
 */
async function ensureDatabaseSynced() {
  if (!isDbConfigured()) return false;
  if (synced) return true;
  if (syncPromise) return syncPromise;

  syncPromise = (async () => {
    const conn = await mysql.createConnection({
      host: DB_CFG.host,
      port: DB_CFG.port,
      user: DB_CFG.user,
      password: DB_CFG.password,
      ssl: DB_CFG.ssl,
      charset: 'utf8mb4',
      connectTimeout: 20000,
      multipleStatements: true,
    });

    try {
      try {
        await conn.query(
          `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
        );
      } catch (err) {
        if (
          err.code !== 'ER_DBACCESS_DENIED_ERROR' &&
          err.code !== 'ER_SPECIFIC_ACCESS_DENIED_ERROR' &&
          err.code !== 'ER_ACCESS_DENIED_ERROR' &&
          err.code !== 'ER_CANT_CREATE_DB'
        ) {
          throw err;
        }
      }
      await conn.query(`USE \`${DB_NAME}\``);
      const [[dbRow]] = await conn.query('SELECT DATABASE() AS db, VERSION() AS version');
      const activeDb = dbRow?.db || DB_NAME;
      const supportsRoutines = !/tidb|vitess/i.test(String(dbRow?.version || ''));

      // 1. Create missing tables & views safely (skip DROP DATABASE)
      const [tables] = await conn.query("SHOW TABLES LIKE 'customer'");
      if (tables.length === 0) {
        await runSqlFile(conn, path.resolve(__dirname, '../../sql/schema.sql'), {
          skipUseDatabase: true,
          skipDropDatabase: true,
        });
      }

      // 2. Ensure normalized columns & backfill structured row values
      await ensureNormalizedColumnsAndData(conn, activeDb);

      // 3 & 5. Single-query check for views and reference catalogue completeness
      const [[state]] = await conn.query(
        `SELECT
           (SELECT COUNT(*) FROM INFORMATION_SCHEMA.VIEWS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'v_order_item_details') AS item_view_cnt,
           (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'v_order_summary' AND COLUMN_NAME IN ('qr_code', 'delivery_option')) AS view_cols_cnt,
           (SELECT COUNT(*) FROM campus) AS campus_cnt,
           (SELECT COUNT(*) FROM item WHERE is_active = TRUE) AS item_cnt,
           (SELECT COUNT(*) FROM subscription_plan WHERE plan_name IN ('Student — 30 cycles per year', 'Staff — Free (Unlimited cycles)')) AS plan_cnt,
           (SELECT COUNT(*) FROM staff) AS staff_cnt,
           (SELECT COUNT(*) FROM staff WHERE email = 'abc@example.com') AS custom_admin_cnt`,
        [activeDb, activeDb]
      );

      if (Number(state?.view_cols_cnt || 0) < 2 || !Number(state?.item_view_cnt || 0)) {
        await runSqlFile(conn, path.resolve(__dirname, '../../sql/schema.sql'), {
          skipUseDatabase: true,
          skipDropDatabase: true,
          onlyViews: true,
        });
      }

      // 4. Install triggers & procedures on standard MySQL 8 for MySQL Workbench compatibility
      if (supportsRoutines) {
        const [trg] = await conn.query(
          `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.TRIGGERS
            WHERE TRIGGER_SCHEMA = ? AND TRIGGER_NAME = 'trg_oi_ai'`,
          [activeDb]
        );
        if (!trg[0]?.cnt) {
          await runSqlFile(conn, path.resolve(__dirname, '../../sql/02_triggers_views_procedures.sql'), {
            skipUseDatabase: true,
            ignoreUnsupportedRoutines: true,
          });
        }
      }

      // 5. Non-destructively ensure authentic reference catalogues & admin account exist (INSERT IGNORE only)
      if (
        !Number(state?.campus_cnt || 0) ||
        !Number(state?.item_cnt || 0) ||
        Number(state?.plan_cnt || 0) < 2 ||
        !Number(state?.staff_cnt || 0) ||
        !Number(state?.custom_admin_cnt || 0)
      ) {
        await runSqlFile(conn, path.resolve(__dirname, '../../sql/seed.sql'), {
          skipUseDatabase: true,
        });
      }

      synced = true;
      return true;
    } finally {
      await conn.end().catch(() => {});
      syncPromise = null;
    }
  })();

  return syncPromise;
}

async function verifyConnection() {
  try {
    await ensureDatabaseSynced();
    const conn = await pool.getConnection();
    const [[row]] = await conn.query('SELECT DATABASE() AS db, VERSION() AS version');
    conn.release();
    console.log(`MySQL connected -> database "${row.db}" (v${row.version})`);
  } catch (err) {
    console.error('MySQL connection failed:', err.code || '', err.message);
    console.error('Hint:', HINTS[err.code] || 'Check your .env values against MySQL Workbench.');
    process.exit(1);
  }
}

module.exports = pool;
module.exports.verifyConnection = verifyConnection;
module.exports.ensureDatabaseSynced = ensureDatabaseSynced;
module.exports.isDbConfigured = isDbConfigured;
module.exports.resolveDbSettings = resolveDbSettings;
