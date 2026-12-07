import { execFileSync } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build, version as esbuildVersion } from 'esbuild';
import {
  builtPackageResolver,
  copyProductAssets,
  fingerprint,
  loadPackage,
  verifyBuiltInputs,
} from './grid-build-inputs.mjs';

const directory = import.meta.dirname;
const { values } = parseArgs({
  options: {
    'pro-dir': { type: 'string' },
    'core-dir': { type: 'string' },
    'out-dir': { type: 'string', default: resolve(directory, 'fixture/grids') },
    help: { type: 'boolean', default: false },
  },
});

const workspace =
  values['pro-dir'] && (await realpath(resolve(values['pro-dir'])));

if (values.help) {
  console.log(
    'node build-grid.mjs --pro-dir PATH [--core-dir PATH] [--out-dir PATH]',
  );
  console.log(
    'Requires normal Core, Pro, Charts and Pivot build outputs. See SETUP.md.',
  );
} else {
  if (!workspace) {
    throw new Error(
      'Pass --pro-dir with the path to the RevoGrid Pro checkout.',
    );
  }
  await buildGrid();
}

function gitHead(path, workspacePackage) {
  try {
    const repository = execFileSync(
      'git',
      ['-C', path, 'rev-parse', '--show-toplevel'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim();
    if (
      repository !== path &&
      !(workspacePackage && repository === workspace)
    ) {
      return null;
    }
    return execFileSync('git', ['-C', path, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

async function packageInputs() {
  const coreDirectory = values['core-dir']
    ? resolve(values['core-dir'])
    : resolve(workspace, 'revogrid');
  const packages = await Promise.all([
    loadPackage('@revolist/revogrid', coreDirectory, 'core'),
    loadPackage(
      '@revolist/revogrid-pro',
      resolve(workspace, 'packages/pro'),
      'pro',
    ),
    loadPackage(
      '@revolist/pivot',
      resolve(workspace, 'packages/pivot'),
      'pivot',
    ),
    loadPackage(
      '@revolist/charts',
      resolve(workspace, 'packages/charts'),
      'charts',
    ),
  ]);
  const core = packages[0];
  const stencil = await loadPackage(
    '@stencil/core',
    resolve(core.root, 'node_modules/@stencil/core'),
    'stencil',
  );
  const expected = core.manifest.devDependencies?.['@stencil/core'];
  if (stencil.manifest.version !== expected) {
    throw new Error(
      `Core pins Stencil ${expected}; its dependency path resolves ${stencil.manifest.version}.`,
    );
  }
  return { packages, stencil };
}

function buildOptions(packages, stencil, output, info) {
  return {
    absWorkingDir: workspace,
    entryPoints: [resolve(directory, 'grid-entry.mjs')],
    outfile: resolve(output, 'revogrid.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    metafile: true,
    write: false,
    legalComments: 'linked',
    assetNames: 'assets/[name]-[hash]',
    loader: {
      '.woff': 'file',
      '.woff2': 'file',
      '.ttf': 'file',
      '.svg': 'file',
    },
    plugins: [builtPackageResolver(packages, stencil)],
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
      'import.meta.url': '__compareGridsScriptUrl',
      __COMPARE_GRIDS_BUILD__: '__compareGridsBuildInfo',
      __COMPARE_GRIDS_SCRIPT_URL__: '__compareGridsScriptUrl',
    },
    banner: {
      js: `(() => { const __compareGridsScriptUrl = document.currentScript.src; const __compareGridsBuildInfo = ${JSON.stringify(info)};`,
    },
    footer: { js: '})();' },
  };
}

async function writeOutputs(result) {
  for (const file of result.outputFiles) {
    await mkdir(dirname(file.path), { recursive: true });
    await writeFile(file.path, file.contents);
  }
}

function describeBuild(packages, stencil) {
  return {
    mode: 'Maintained CompareGrids adapter using normal package build outputs',
    builtAt: new Date().toISOString(),
    toolchain: {
      node: process.version,
      esbuild: esbuildVersion,
      target: 'es2022',
    },
    stencil: {
      root: stencil.root,
      version: stencil.manifest.version,
      matchesCoreManifest: true,
    },
    packages: packages.map(({ name, root, manifest }) => ({
      name,
      root,
      version: manifest.version,
      gitHead: gitHead(root, name !== '@revolist/revogrid'),
    })),
    sourceState:
      'Git revisions identify checkouts; consumed build-input hashes below identify artifacts. Source cleanliness is not inferred.',
    licensing:
      'Normal licensed build outputs. No trial or license flags are changed by this bundler.',
  };
}

function warningMetadata({ id, text, location }) {
  return {
    id,
    text,
    location: location && {
      file: location.file,
      line: location.line,
      column: location.column,
    },
  };
}

async function buildGrid() {
  const { packages, stencil } = await packageInputs();
  const output = resolve(values['out-dir']);
  const info = describeBuild(packages, stencil);
  const result = await build(buildOptions(packages, stencil, output, info));
  if (
    !result.outputFiles.some(
      (file) => file.path === resolve(output, 'revogrid.css'),
    )
  ) {
    throw new Error(
      'The normal Pro/Pivot CSS output is missing from this build.',
    );
  }
  const verification = await verifyBuiltInputs(
    result.metafile,
    workspace,
    packages,
    stencil,
  );
  await writeOutputs(result);
  const outputs = await copyProductAssets(packages, output);
  for (const file of result.outputFiles) {
    outputs.push(await fingerprint(file.path, output));
  }
  const receipt = {
    ...info,
    ...verification,
    warnings: result.warnings.map(warningMetadata),
    outputs,
  };
  await writeFile(
    resolve(output, 'revogrid.build-info.json'),
    JSON.stringify(receipt, null, 2) + '\n',
  );
  await writeFile(
    resolve(output, 'revogrid.metafile.json'),
    JSON.stringify(result.metafile, null, 2) + '\n',
  );
  console.log(
    JSON.stringify(
      { output, coreInputCount: verification.coreInputCount, outputs },
      null,
      2,
    ),
  );
}
