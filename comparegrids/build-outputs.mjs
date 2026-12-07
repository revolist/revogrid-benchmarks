import { build } from 'esbuild';
import { resolve } from 'node:path';
import { copyFile, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const directory = import.meta.dirname;
const require = createRequire(import.meta.url);
const pdfkit = JSON.parse(
  await readFile(require.resolve('pdfkit/package.json'), 'utf8'),
);
if (pdfkit.version !== '0.18.0') {
  throw new Error(
    'Requalify font-layout/Fontkit-setup/text-command caches, text matrices, page resources, byte encoding and page-reference compression before changing PDFKit 0.18.0.',
  );
}
await build({
  entryPoints: [resolve(directory, 'file-output/browser.mjs')],
  outfile: resolve(directory, 'fixture/grids/comparegrids-outputs.js'),
  bundle: true,
  platform: 'browser',
  format: 'iife',
  globalName: 'CompareGridsOutputs',
  target: 'chrome120',
  minify: true,
  sourcemap: false,
  legalComments: 'linked',
  alias: {
    'pdfmake/build/vfs_fonts.js': require.resolve('pdfmake/build/vfs_fonts.js'),
    'pdfjs-dist/build/pdf.mjs': require.resolve('pdfjs-dist/build/pdf.mjs'),
  },
});
await copyFile(
  require.resolve('pdfjs-dist/build/pdf.worker.min.mjs'),
  resolve(directory, 'fixture/grids/comparegrids-pdf.worker.mjs'),
);
