import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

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
  console.error(
    `Missing required database environment variables: ${missingVariables.join(', ')}`
  );
  throw new Error('Database configuration error.');
}

const host = process.env.DB_HOST.trim();
const port = Number(process.env.DB_PORT || 3306);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Invalid Configuration.');
}

const isLocalDatabase = [
  'localhost',
  '127.0.0.1',
  '::1'
].includes(host.toLowerCase());

let ssl;

if (!isLocalDatabase) {
  const encodedCA = process.env.DB_SSL_CA_BASE64;

  if (!encodedCA) {
    console.error('Missing required SSL environment variable');
    throw new Error('Database configuration error.');
  }

  const caCertificate = Buffer.from(encodedCA, 'base64').toString('utf8');

  if (!caCertificate.includes('-----BEGIN CERTIFICATE-----')) {
    console.error('Invalid SSL certificate format.');
    throw new Error('Database configuration error.');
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

export const connectDB = async () => {
  let connection;

  try {
    connection = await pool.getConnection();

    await connection.query('SELECT 1');

  if (!isLocalDatabase) {
    const encodedCA = process.env.DB_SSL_CA_BASE64;

    if (!encodedCA) {
      console.error('Missing required SSL configuration.');
      throw new Error('Database configuration error.');
    }

    const caCertificate = Buffer.from(encodedCA, 'base64').toString('utf8');

    if (!caCertificate.includes('-----BEGIN CERTIFICATE-----')) {
      console.error('Invalid SSL certificate format.');
      throw new Error('Database configuration error.');
    }

    ssl = {
      ca: caCertificate,
      rejectUnauthorized: true
    };
  }

    return true;
  } catch (error) {
    console.error('Connection failed:', error.message);
    throw new Error('Database connection error.');
  }finally {
    if (connection) {
      connection.release();
    }
  }
};
