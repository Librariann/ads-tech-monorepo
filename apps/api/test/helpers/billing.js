const { config } = require('dotenv');
const { Pool } = require('pg');

config({ path: `.env.${process.env.NODE_ENV || 'dev'}` });
config();

const baseUrl = process.env.API_BASE_URL || 'http://localhost:8000';
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USERNAME || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  database: process.env.DB_DATABASE || 'ads_tech',
});

module.exports = { baseUrl, pool };
