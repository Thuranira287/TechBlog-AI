
import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

// Validate required database settings before creating the pool.
const requiredVariables = [
  'DB_HOST',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME'
];

const missingVariables = requiredVariables.filter(
  (name) => !process.env[name]
);

if (missingVariables.length > 0) {
  throw new Error(
    `Missing required database environment variables: ${missingVariables.join(', ')}`
  );
}

const host = process.env.DB_HOST.trim();
const port = Number(process.env.DB_PORT || 3306);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Invalid DB_PORT configuration.');
}

const isLocalDatabase = [
  'localhost',
  '127.0.0.1',
  '::1'
].includes(host.toLowerCase());

// TiDB and other remote databases must use verified TLS.
let ssl;

if (!isLocalDatabase) {
  const encodedCA = process.env.DB_SSL_CA_BASE64;

  if (!encodedCA) {
    throw new Error(
      'DB_SSL_CA_BASE64 is required for remote database connections.'
    );
  }

  const caCertificate = Buffer.from(encodedCA, 'base64').toString('utf8');

  if (!caCertificate.includes('-----BEGIN CERTIFICATE-----')) {
    throw new Error(
      'DB_SSL_CA_BASE64 does not contain a valid PEM certificate.'
    );
  }

  ssl = {
    ca: caCertificate,
    rejectUnauthorized: true
  };
}

const dbConfig = {
  host,
  port,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  ...(ssl ? { ssl } : {})
};

export const pool = mysql.createPool(dbConfig);

// Verify database connectivity before starting the HTTP server.
// No automatic database creation, schema migration or seed insertion.
export const connectDB = async () => {
  let connection;

  try {
    connection = await pool.getConnection();

    await connection.query('SELECT 1');

    console.log(
      `[Database] Connected successfully to ${process.env.DB_NAME}`
    );

    return true;
  } catch (error) {
    console.error('[Database] Connection failed:', error.message);
    throw error;
  } finally {
    if (connection) {
      connection.release();
    }
  }
};
