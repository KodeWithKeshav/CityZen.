/**
 * Reads docs/PAPER_CONSTANTS.md and fails if any constant it documents no
 * longer matches the real, live value in the code -- so the paper and the
 * implementation cannot silently drift apart. See that file for the full
 * table and scope; this test parses it rather than duplicating its values,
 * so the markdown file really is the single source of truth (editing a
 * value there and nowhere else is enough to make this test start failing
 * against the unchanged code, exactly as intended).
 */

const fs = require('fs');
const path = require('path');

const DOC_PATH = path.join(__dirname, '..', '..', '..', 'docs', 'PAPER_CONSTANTS.md');
const BACKEND_ROOT = path.join(__dirname, '..', '..');

function readDoc() {
  return fs.readFileSync(DOC_PATH, 'utf8');
}

/** Splits a markdown table row "| a | b | c |" into trimmed cell strings. */
function splitRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

function isSeparatorRow(cells) {
  return cells.every((c) => /^:?-+:?$/.test(c));
}

/** Resolves a dot/bracket path like `FOO.bar[0].baz` against a required module's export object. */
function resolvePath(moduleExports, dottedPath) {
  const tokens = dottedPath.match(/[^.[\]]+/g) || [];
  let current = moduleExports;
  for (const token of tokens) {
    if (current === undefined || current === null) return undefined;
    current = current[/^\d+$/.test(token) ? Number(token) : token];
  }
  return current;
}

/**
 * The doc's Value column may carry a trailing unit/annotation for human
 * readability (e.g. "5000 m", "168 h (24*7)", "0.05 days") -- this extracts
 * just the leading signed decimal number (or the literal "Infinity") so the
 * live constant can be compared against it.
 */
function toExpectedNumber(value) {
  if (/^Infinity/.test(value)) return Infinity;
  const match = value.match(/^-?\d+(\.\d+)?/);
  return match ? Number(match[0]) : NaN;
}

describe('docs/PAPER_CONSTANTS.md matches the live constants it documents', () => {
  const doc = readDoc();
  const lines = doc.split('\n');

  // --- 5-column tables: | Constant | Value | File | Export path | Line | ---
  const fiveColRows = [];
  for (const line of lines) {
    if (!line.trim().startsWith('|')) continue;
    const cells = splitRow(line);
    if (cells.length !== 5 || isSeparatorRow(cells) || cells[0] === 'Constant') continue;
    fiveColRows.push({ name: cells[0], value: cells[1], file: cells[2], exportPath: cells[3], docLine: cells[4] });
  }

  test('the doc actually contains rows to check (parser sanity check)', () => {
    expect(fiveColRows.length).toBeGreaterThan(50);
  });

  describe.each(fiveColRows)('$name', (row) => {
    test(`${row.file} :: ${row.exportPath} = ${row.value} (doc line ${row.docLine})`, () => {
      if (row.exportPath === 'inline') {
        // Not a named export -- read the literal straight off the documented
        // source line and confirm the documented value actually appears in it.
        const srcPath = path.join(BACKEND_ROOT, row.file);
        const srcLines = fs.readFileSync(srcPath, 'utf8').split('\n');
        const lineNumbers = row.docLine.split('/').map((s) => Number(s.trim()));
        const expectedValues = row.value.split('/').map((s) => s.trim());
        lineNumbers.forEach((lineNo, i) => {
          const sourceLine = srcLines[lineNo - 1];
          expect(sourceLine).toBeDefined();
          expect(sourceLine).toContain(expectedValues[i % expectedValues.length]);
        });
        return;
      }

      const mod = require(path.join(BACKEND_ROOT, row.file));
      const paths = row.exportPath.split('/').map((s) => s.trim());
      const values = row.value.split('/').map((s) => s.trim());

      paths.forEach((p, i) => {
        const actual = resolvePath(mod, p);
        // 1 value shared by every path (e.g. two exports both documented as
        // the same saturation distance), or 1 value per path in order.
        const expectedRaw = values.length === paths.length ? values[i] : values[0];
        const expected = toExpectedNumber(expectedRaw);
        expect(Number.isFinite(expected) || expected === Infinity).toBe(true);
        expect(Number(actual)).toBe(expected);
      });
    });
  });

  // --- 3-column "derived" weights table: | Constant | File | Export path | ---
  const derivedRows = [];
  let inDerivedSection = false;
  for (const line of lines) {
    if (line.startsWith('## AHP-derived weights')) { inDerivedSection = true; continue; }
    if (inDerivedSection && line.startsWith('## ')) { inDerivedSection = false; continue; }
    if (!inDerivedSection || !line.trim().startsWith('|')) continue;
    const cells = splitRow(line);
    if (cells.length !== 3 || isSeparatorRow(cells) || cells[0] === 'Constant') continue;
    derivedRows.push({ name: cells[0], file: cells[1], exportPath: cells[2] });
  }

  test('the doc actually contains derived-weight rows to check (parser sanity check)', () => {
    expect(derivedRows.length).toBeGreaterThanOrEqual(4);
  });

  describe.each(derivedRows)('$name (derived AHP weights)', (row) => {
    test(`${row.file} :: ${row.exportPath} is a non-empty object summing to 1`, () => {
      const mod = require(path.join(BACKEND_ROOT, row.file));
      const weights = resolvePath(mod, row.exportPath);
      expect(weights).toBeDefined();
      const values = Object.values(weights);
      expect(values.length).toBeGreaterThan(0);
      const sum = values.reduce((a, b) => a + b, 0);
      expect(sum).toBeCloseTo(1, 6);
    });
  });

  test('HASH_BIT_COUNT (perceptualHash.js) is a positive integer', () => {
    const { HASH_BIT_COUNT } = require(path.join(BACKEND_ROOT, 'services', 'perceptualHash.js'));
    expect(Number.isInteger(HASH_BIT_COUNT)).toBe(true);
    expect(HASH_BIT_COUNT).toBeGreaterThan(0);
  });
});
