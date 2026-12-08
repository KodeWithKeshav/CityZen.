/**
 * Shared helpers for the field-validation export scripts (V1-V7, see this
 * folder's README.md). Deliberately tiny and dependency-free (no CSV
 * library) so these scripts have nothing else to go wrong.
 *
 * Every script in this folder reads real, possibly privacy-sensitive data
 * (citizen-submitted descriptions, GPS coordinates, photos) from the live
 * Supabase project -- see the README for why their output belongs in
 * backend/scripts/validation/out/ (gitignored) and must never be committed
 * or shared outside the research team without review.
 */

const fs = require('fs');
const path = require('path');

/**
 * Lazily creates a Supabase client from env vars, or returns null (never
 * throws) so a script can still run in "no DB configured" mode and produce
 * an empty, header-only CSV plus a clear console warning -- the same
 * never-crash discipline every live service in this app already follows.
 */
function getSupabaseClient() {
  try {
    // Load backend/.env the same way scripts/check_coimbatore.js does, in
    // case this script is run directly with `node` outside `npm`/dotenv
    // preload.
    require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });
  } catch {
    // dotenv is a dependency of this backend already; if it's somehow
    // missing, env vars set directly in the shell still work below.
  }

  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const supabaseKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)?.trim();
  if (!supabaseUrl || !supabaseKey) {
    console.warn(
      '⚠️  SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY) not set -- running with no database client. ' +
      'This script will still write a header-only CSV so the pipeline never crashes, but it will contain no rows.'
    );
    return null;
  }

  const { createClient } = require('@supabase/supabase-js');
  return createClient(supabaseUrl, supabaseKey);
}

/** RFC 4180-ish CSV field escaping -- quotes a field iff it needs it. */
function escapeCsvField(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * @param {string[]} headers
 * @param {Array<object>} rows - each row's values are read by `headers` order
 * @returns {string} a CSV document (header row + one row per entry, CRLF)
 */
function toCsv(headers, rows) {
  const lines = [headers.map(escapeCsvField).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvField(row[h])).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

/** Writes a CSV document to backend/scripts/validation/out/<name>, creating the directory if needed. */
function writeCsvFile(fileName, headers, rows) {
  const outDir = path.join(__dirname, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, fileName);
  fs.writeFileSync(outPath, toCsv(headers, rows));
  return outPath;
}

/** Deterministic-order-independent array shuffle (Fisher-Yates) using a seedable PRNG for reproducibility. */
function mulberry32(seed) {
  let a = seed;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(array, seed = 42) {
  const rand = mulberry32(seed);
  const copy = array.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function todayStamp() {
  return new Date().toISOString().slice(0, 10);
}

module.exports = { getSupabaseClient, escapeCsvField, toCsv, writeCsvFile, seededShuffle, mulberry32, todayStamp };
