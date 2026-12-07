import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';

const directory = import.meta.dirname;
const { values } = parseArgs({
  options: {
    counts: { type: 'string', default: '1000,10000,100000,1000000,5000000' },
    directory: { type: 'string', default: resolve(directory, 'fixture') },
    check: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(
    'node fetch-fixtures.mjs [--counts 1000,10000,...] [--directory PATH] [--check]',
  );
  console.log(
    'Default: fetch and verify all five original datasets, CSS, and accounts (about 230 MB).',
  );
} else {
  await fetchFixtures();
}

function destinationPath(root, path) {
  const target = resolve(root, path);
  const child = relative(root, target);
  if (
    !child ||
    child === '..' ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new Error(`Fixture path must stay within the destination: ${path}`);
  }
  return target;
}

async function matchesFile(path, input) {
  let size;
  try {
    size = (await stat(path)).size;
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  const digest = hash.digest('hex');
  if (size !== input.bytes || digest !== input.sha256) {
    throw new Error(
      `Existing fixture differs from the pinned input: ${path}. Keep it as separate evidence or remove it explicitly before fetching.`,
    );
  }
  return true;
}

function checkingStream(input, hash) {
  let bytes = 0;
  return new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      if (bytes > input.bytes) {
        return callback(new Error(`Oversized fixture: ${input.url}`));
      }
      hash.update(chunk);
      callback(null, chunk);
    },
    flush(callback) {
      if (bytes !== input.bytes) {
        return callback(new Error(`Incomplete fixture: ${input.url}`));
      }
      callback();
    },
  });
}

async function download(input, target) {
  const response = await fetch(input.url, {
    signal: AbortSignal.timeout(600_000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status}: ${input.url}`);
  }
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.part`;
  const hash = createHash('sha256');
  try {
    await pipeline(
      Readable.fromWeb(response.body),
      checkingStream(input, hash),
      createWriteStream(temporary, { flags: 'wx' }),
    );
    if (hash.digest('hex') !== input.sha256) {
      throw new Error(
        `SHA-256 mismatch: ${input.url}. The upstream asset changed; do not silently update the benchmark input.`,
      );
    }
    // Install only verified bytes, without overwriting an existing destination.
    await link(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

function selectInputs(manifest) {
  const counts = values.counts.split(',').map(Number);
  const available = new Set(
    manifest.files.map((file) => file.rows).filter(Boolean),
  );
  if (!counts.length || counts.some((count) => !available.has(count))) {
    throw new Error(`Supported counts: ${[...available].join(',')}`);
  }
  return manifest.files.filter(
    (file) => !file.rows || counts.includes(file.rows),
  );
}

async function fetchFixtures() {
  const manifest = JSON.parse(
    await readFile(resolve(directory, 'fixture-inputs.json'), 'utf8'),
  );
  const root = resolve(values.directory);
  for (const input of selectInputs(manifest)) {
    const target = destinationPath(root, input.path);
    const present = await matchesFile(target, input);
    if (!present && values.check) {
      throw new Error(`Missing fixture: ${target}`);
    }
    if (!present) {
      await download(input, target);
    }
    console.log(
      `${present ? 'Verified' : 'Fetched and verified'} ${input.path} (${input.bytes} bytes)`,
    );
  }
}
