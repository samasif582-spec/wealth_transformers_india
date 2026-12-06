import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '..', 'apps', 'frontend', 'dist', 'assets');

const BUDGETS = {
  mainJsRawKb: 300,
  mainJsGzipKb: 100,
  initialCssRawKb: 120,
  largestLazyJsRawKb: 500,
};

const FORBIDDEN_PQC_TOKENS = ['@noble/post-quantum', 'ml_kem768', 'ml_dsa65'];

function toKb(bytes) {
  return bytes / 1000;
}

function fmtKb(bytes) {
  return `${toKb(bytes).toFixed(2)} kB`;
}

function measureFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const gzipBytes = zlib.gzipSync(buf, { level: 9 }).length;
  return {
    name: path.basename(filePath),
    rawBytes: buf.length,
    gzipBytes,
    content: buf,
  };
}

function main() {
  if (!fs.existsSync(ASSETS_DIR)) {
    console.error(`[budget] ERROR: Assets directory not found: ${ASSETS_DIR}`);
    console.error('[budget] Run frontend build first before checking bundle budgets.');
    process.exit(1);
  }

  const entries = fs.readdirSync(ASSETS_DIR, { withFileTypes: true });
  const jsFiles = entries
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => measureFile(path.join(ASSETS_DIR, e.name)));
  const cssFiles = entries
    .filter((e) => e.isFile() && e.name.endsWith('.css'))
    .map((e) => measureFile(path.join(ASSETS_DIR, e.name)));

  if (jsFiles.length === 0) {
    console.error(`[budget] ERROR: No .js chunks found in ${ASSETS_DIR}`);
    process.exit(1);
  }

  const mainJsChunks = jsFiles.filter((f) => /^index-.*\.js$/.test(f.name));
  const initialCssChunks = cssFiles.filter((f) => /^index-.*\.css$/.test(f.name));
  const lazyJsChunks = jsFiles
    .filter((f) => !/^index-.*\.js$/.test(f.name))
    .sort((a, b) => b.rawBytes - a.rawBytes);

  const failures = [];

  if (mainJsChunks.length === 0) {
    failures.push('Missing main entry JS chunk matching index-*.js');
  }
  if (initialCssChunks.length === 0) {
    failures.push('Missing initial CSS chunk matching index-*.css');
  }

  const mainJsRawBytes = mainJsChunks.reduce((sum, f) => sum + f.rawBytes, 0);
  const mainJsGzipBytes = mainJsChunks.reduce((sum, f) => sum + f.gzipBytes, 0);
  const initialCssRawBytes = initialCssChunks.reduce((sum, f) => sum + f.rawBytes, 0);
  const initialCssGzipBytes = initialCssChunks.reduce((sum, f) => sum + f.gzipBytes, 0);
  const largestLazy = lazyJsChunks[0] ?? null;

  if (toKb(mainJsRawBytes) > BUDGETS.mainJsRawKb) {
    failures.push(
      `Main entry JS raw size ${fmtKb(mainJsRawBytes)} exceeds budget ${BUDGETS.mainJsRawKb} kB`,
    );
  }
  if (toKb(mainJsGzipBytes) > BUDGETS.mainJsGzipKb) {
    failures.push(
      `Main entry JS gzip size ${fmtKb(mainJsGzipBytes)} exceeds budget ${BUDGETS.mainJsGzipKb} kB`,
    );
  }
  if (toKb(initialCssRawBytes) > BUDGETS.initialCssRawKb) {
    failures.push(
      `Initial CSS raw size ${fmtKb(initialCssRawBytes)} exceeds budget ${BUDGETS.initialCssRawKb} kB`,
    );
  }
  if (largestLazy && toKb(largestLazy.rawBytes) > BUDGETS.largestLazyJsRawKb) {
    failures.push(
      `Largest lazy/vendor JS chunk (${largestLazy.name}) raw size ${fmtKb(largestLazy.rawBytes)} exceeds budget ${BUDGETS.largestLazyJsRawKb} kB`,
    );
  }

  const pqcLeaks = [];
  for (const file of jsFiles) {
    const text = file.content.toString('utf8');
    for (const token of FORBIDDEN_PQC_TOKENS) {
      if (text.includes(token)) {
        pqcLeaks.push({ file: file.name, token });
      }
    }
  }
  if (pqcLeaks.length > 0) {
    for (const leak of pqcLeaks) {
      failures.push(
        `Security/perf violation: "${leak.token}" bundled into frontend asset ${leak.file}`,
      );
    }
  }

  console.log('=== Frontend Bundle Budget Report ===');
  console.log(`Assets dir: ${ASSETS_DIR}`);
  console.log(
    `Main JS (${mainJsChunks.map((f) => f.name).join(', ') || 'none'}): ${fmtKb(mainJsRawBytes)} raw (<= ${BUDGETS.mainJsRawKb} kB) | ${fmtKb(mainJsGzipBytes)} gzip (<= ${BUDGETS.mainJsGzipKb} kB)`,
  );
  console.log(
    `Initial CSS (${initialCssChunks.map((f) => f.name).join(', ') || 'none'}): ${fmtKb(initialCssRawBytes)} raw (<= ${BUDGETS.initialCssRawKb} kB) | ${fmtKb(initialCssGzipBytes)} gzip`,
  );
  if (largestLazy) {
    console.log(
      `Largest lazy/vendor JS (${largestLazy.name}): ${fmtKb(largestLazy.rawBytes)} raw (<= ${BUDGETS.largestLazyJsRawKb} kB) | ${fmtKb(largestLazy.gzipBytes)} gzip`,
    );
  }
  console.log('Top 5 JS chunks by raw size:');
  for (const chunk of [...jsFiles].sort((a, b) => b.rawBytes - a.rawBytes).slice(0, 5)) {
    console.log(`  - ${chunk.name}: ${fmtKb(chunk.rawBytes)} raw | ${fmtKb(chunk.gzipBytes)} gzip`);
  }
  console.log(
    `PQC bundle scan (${FORBIDDEN_PQC_TOKENS.join(', ')} across ${jsFiles.length} JS files): ${pqcLeaks.length === 0 ? 'CLEAN (0 matches)' : `FAILED (${pqcLeaks.length} match(es))`}`,
  );

  if (failures.length > 0) {
    console.error('\n[budget] FAILED:');
    for (const msg of failures) {
      console.error(`  - ${msg}`);
    }
    process.exit(1);
  }

  console.log('\n[budget] PASS: All bundle size budgets and PQC isolation checks passed.');
}

main();
