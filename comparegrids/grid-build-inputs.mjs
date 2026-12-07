import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  access,
  cp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
} from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { transform } from 'esbuild';

function contains(directory, file) {
  const path = relative(directory, file);
  return (
    path === '' ||
    (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path))
  );
}

export async function loadPackage(name, directory, assetName) {
  const root = await realpath(directory);
  const manifest = JSON.parse(
    await readFile(resolve(root, 'package.json'), 'utf8'),
  );
  if (manifest.name !== name) {
    throw new Error(`Expected ${name} at ${root}; found ${manifest.name}.`);
  }
  return { name, root, manifest, assetName };
}

function importTarget(target) {
  if (typeof target === 'string') {
    return target;
  }
  if (!target || typeof target !== 'object') {
    return undefined;
  }
  for (const condition of ['browser', 'import', 'default']) {
    const selected = importTarget(target[condition]);
    if (selected) {
      return selected;
    }
  }
  return undefined;
}

function wildcardTarget(exports, key) {
  for (const [pattern, value] of Object.entries(exports ?? {})) {
    const [prefix, suffix] = pattern.split('*');
    if (
      suffix === undefined ||
      !key.startsWith(prefix) ||
      !key.endsWith(suffix)
    ) {
      continue;
    }
    const match = key.slice(prefix.length, key.length - suffix.length);
    const target = importTarget(value)?.replaceAll('*', match);
    if (target) {
      return target;
    }
  }
  return undefined;
}

function exportedFile(pkg, specifier) {
  if (pkg.name === '@revolist/revogrid' && specifier === pkg.name) {
    return resolve(pkg.root, 'standalone/index.js');
  }
  const key =
    specifier === pkg.name ? '.' : `.${specifier.slice(pkg.name.length)}`;
  const target =
    importTarget(pkg.manifest.exports?.[key]) ||
    wildcardTarget(pkg.manifest.exports, key);
  if (!target) {
    throw new Error(`No browser/import export for ${specifier}.`);
  }
  const path = resolve(pkg.root, target);
  if (!contains(pkg.root, path)) {
    throw new Error(`Export escapes ${pkg.name}: ${target}`);
  }
  return path;
}

async function resolveBuiltImport(dependencies, path) {
  const pkg = dependencies.find(
    ({ name }) => path === name || path.startsWith(`${name}/`),
  );
  if (!pkg) {
    throw new Error(`Unconfigured product import: ${path}`);
  }
  const file = exportedFile(pkg, path);
  await access(file);
  return { path: file };
}

async function preserveModuleUrls(packages, path) {
  const pkg = packages.find((entry) =>
    contains(resolve(entry.root, 'dist'), path),
  );
  if (!pkg) {
    return undefined;
  }
  const contents = await readFile(path, 'utf8');
  if (!contents.includes('import.meta')) {
    return undefined;
  }
  const modulePath = relative(resolve(pkg.root, 'dist'), path)
    .split(sep)
    .join('/');
  const publicPath = `products/${pkg.assetName}/${modulePath}`;
  const result = await transform(contents, {
    loader: 'js',
    target: 'es2022',
    define: { 'import.meta.url': '__compareGridsModuleUrl' },
    sourcemap: false,
  });
  // Keep worker URLs relative to their original built module after IIFE bundling.
  const moduleUrl = `new URL(${JSON.stringify(publicPath)}, __compareGridsScriptUrl).href`;
  return {
    contents: `const __compareGridsModuleUrl = ${moduleUrl};\n${result.code}`,
    loader: 'js',
    resolveDir: dirname(path),
    warnings: result.warnings,
  };
}

/** Use published exports and one explicitly selected Core package root. */
export function builtPackageResolver(packages, stencil) {
  const dependencies = [...packages, stencil];
  return {
    name: 'comparegrids-built-packages',
    setup(builder) {
      builder.onResolve(
        {
          filter:
            /^(?:@revolist\/(?:revogrid(?:-pro)?|pivot|charts)|@stencil\/core)(?:\/|$)/,
        },
        ({ path }) => resolveBuiltImport(dependencies, path),
      );
      builder.onLoad({ filter: /\.m?js$/ }, ({ path }) =>
        preserveModuleUrls(packages, path),
      );
    },
  };
}

async function findPackage(directory, cache) {
  if (cache.has(directory)) {
    return cache.get(directory);
  }
  try {
    const json = JSON.parse(
      await readFile(resolve(directory, 'package.json'), 'utf8'),
    );
    if (json.name) {
      const owner = { name: json.name, root: await realpath(directory) };
      cache.set(directory, owner);
      return owner;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  const parent = dirname(directory);
  const owner =
    parent === directory ? undefined : await findPackage(parent, cache);
  cache.set(directory, owner);
  return owner;
}

function isStencilPackage(owner, stencil) {
  return (
    owner?.name === stencil.name || owner?.name?.startsWith(`${stencil.name}/`)
  );
}

export async function verifyBuiltInputs(
  metafile,
  workspace,
  packages,
  stencil,
) {
  const cache = new Map();
  const core = packages.find(({ name }) => name === '@revolist/revogrid');
  let coreInputCount = 0;
  let stencilInputCount = 0;
  const inputs = [];
  for (const path of Object.keys(metafile.inputs)) {
    const file = await realpath(resolve(workspace, path));
    const owner = await findPackage(dirname(file), cache);
    if (owner?.name === core.name) {
      if (owner.root !== core.root) {
        throw new Error(`Multiple Core identities: ${file}`);
      }
      coreInputCount += 1;
    }
    if (isStencilPackage(owner, stencil)) {
      if (!contains(stencil.root, file)) {
        throw new Error(`Multiple Stencil identities: ${file}`);
      }
      stencilInputCount += 1;
    }
    const product = packages.find(
      (pkg) => pkg.name !== core.name && pkg.name === owner?.name,
    );
    if (product && !contains(resolve(product.root, 'dist'), file)) {
      throw new Error(
        `Expected compiled ${product.name} output, received source: ${file}`,
      );
    }
    inputs.push(await fingerprint(file, workspace));
  }
  if (!coreInputCount) {
    throw new Error('The bundle contains no selected Core inputs.');
  }
  if (!stencilInputCount) {
    throw new Error('The bundle contains no selected Stencil inputs.');
  }
  return { coreInputCount, stencilInputCount, inputs };
}

export async function fingerprint(file, base) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
  }
  return {
    path: relative(base, file).split(sep).join('/'),
    bytes: (await stat(file)).size,
    sha256: hash.digest('hex'),
  };
}

export async function copyProductAssets(packages, output) {
  const copied = [];
  for (const pkg of packages) {
    const source = resolve(pkg.root, 'dist/assets');
    const target = resolve(output, 'products', pkg.assetName, 'assets');
    await rm(target, { recursive: true, force: true });
    try {
      await access(source);
    } catch (error) {
      if (error.code === 'ENOENT') {
        continue;
      }
      throw error;
    }
    await mkdir(dirname(target), { recursive: true });
    await cp(source, target, { recursive: true });
    copied.push(...(await assetFingerprints(target, output)));
  }
  return copied;
}

async function assetFingerprints(directory, output) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await assetFingerprints(path, output)));
    } else if (entry.isFile()) {
      files.push(await fingerprint(path, output));
    }
  }
  return files;
}
