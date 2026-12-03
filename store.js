const fs = require('fs/promises');
const path = require('path');
const { Pool } = require('pg');

const DATA_DIR = path.join(__dirname, 'data');
const FILES = {
  shop: path.join(DATA_DIR, 'shop.json'),
  products: path.join(DATA_DIR, 'products.json'),
  orders: path.join(DATA_DIR, 'orders.json')
};
const SEED_FILES = {
  shop: FILES.shop,
  products: FILES.products
};

const connectionString = process.env.DATABASE_URL;
const pool = connectionString
  ? new Pool({
      connectionString,
      ssl: /localhost|127\.0\.0\.1/.test(connectionString) ? false : { rejectUnauthorized: false }
    })
  : null;

let initPromise = null;
let writeQueue = Promise.resolve();

function init() {
  if (!pool) return Promise.resolve();
  if (!initPromise) {
    initPromise = pool.query(`
      CREATE TABLE IF NOT EXISTS store_data (
        id text PRIMARY KEY,
        value jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `).catch((error) => {
      initPromise = null;
      throw error;
    });
  }
  return initPromise;
}

function fileFor(key) {
  const file = FILES[key];
  if (!file) throw new Error(`Clave de almacenamiento desconocida: ${key}`);
  return file;
}

async function readFile(file, fallback) {
  try {
    const raw = await fs.readFile(file, 'utf8');
    return JSON.parse(raw);
  } catch (error) {
    if (error.code === 'ENOENT') {
      await writeFile(file, fallback);
      return fallback;
    }
    throw error;
  }
}

async function writeFile(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(temp, file);
}

async function readJson(key, fallback) {
  await init();
  if (!pool) return readFile(fileFor(key), fallback);
  const result = await pool.query('SELECT value FROM store_data WHERE id = $1', [key]);
  if (result.rows.length) return result.rows[0].value;
  await saveJson(key, fallback);
  return fallback;
}

function saveJson(key, data) {
  const operation = writeQueue.then(async () => {
    await init();
    if (!pool) {
      await writeFile(fileFor(key), data);
      return;
    }
    await pool.query(
      `INSERT INTO store_data (id, value, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(data)]
    );
  });
  writeQueue = operation.catch(() => {});
  return operation;
}

function usingDatabase() {
  return Boolean(pool);
}

async function seedDatabase() {
  if (!pool) return;
  await init();
  for (const [key, file] of Object.entries(SEED_FILES)) {
    const existing = await pool.query('SELECT 1 FROM store_data WHERE id = $1', [key]);
    if (existing.rows.length) continue;
    let seed;
    try {
      seed = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    await pool.query(
      `INSERT INTO store_data (id, value, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (id) DO NOTHING`,
      [key, JSON.stringify(seed)]
    );
    console.log(`Datos iniciales cargados en Postgres: ${key}`);
  }
}

module.exports = { readJson, saveJson, seedDatabase, usingDatabase };
