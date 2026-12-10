/**
 * Locate the read-only 431 reference package without machine-specific paths.
 *
 * Supported layouts, in priority order:
 *   1. PORSCHE_REF_ROOT (also accepts E0_ROOT)
 *   2. 01-repo/ref
 *   3. 02-431-original beside 01-repo in the handoff package
 *   4. porsche-mapper/ref beside 01-repo in the historical layout
 *
 * Only a root with both decoded/ and analysis/ is accepted, so the incomplete
 * repository-local ref/ cannot mask the full handoff evidence tree.
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Deterministic candidate list. */
export function referenceRootCandidates() {
  const configured = [process.env.PORSCHE_REF_ROOT, process.env.E0_ROOT]
    .filter(Boolean)
    .map((value) => value.replace(/^~/, process.env.HOME || '~'));
  const values = [
    ...configured,
    join(REPO_ROOT, 'ref'),
    join(REPO_ROOT, '..', '02-431-original'),
    join(REPO_ROOT, '..', 'porsche-mapper', 'ref'),
  ];
  return [...new Set(values)];
}

/** Return the first complete reference root, or null when optional. */
export function resolveReferenceRoot({ required = false } = {}) {
  const candidates = referenceRootCandidates();
  const found = candidates.find((candidate) => {
    try {
      return statSync(join(candidate, 'decoded')).isDirectory()
        && statSync(join(candidate, 'analysis')).isDirectory();
    } catch {
      return false;
    }
  });
  if (!found && required) {
    throw new Error(
      `找不到 431 证据根目录（需同时含 decoded/ 与 analysis/）。`
      + `已尝试: ${candidates.join(', ')}。请设置 PORSCHE_REF_ROOT 指向 02-431-original。`,
    );
  }
  return found || null;
}

export const REFERENCE_ROOT = resolveReferenceRoot();
export const DECODED_DIR = REFERENCE_ROOT && join(REFERENCE_ROOT, 'decoded');
export const ANALYSIS_DIR = REFERENCE_ROOT && join(REFERENCE_ROOT, 'analysis');

/** Resolve a path below the detected reference root. */
export function referencePath(...parts) {
  const root = resolveReferenceRoot({ required: true });
  return join(root, ...parts);
}

/** Resolve one required reference file. */
export function referenceFile(...parts) {
  const file = referencePath(...parts);
  if (!existsSync(file)) {
    throw new Error(`找不到参考文件: ${file}。请检查 PORSCHE_REF_ROOT。`);
  }
  return file;
}

/** Resolve a native library, accepting the optional vendor ``lib`` prefix. */
export function nativeFile(name, { required = false } = {}) {
  const root = resolveReferenceRoot({ required });
  if (!root) return null;
  const names = /^lib/.test(name) ? [name] : [name, `lib${name}`];
  const directories = [
    join(root, 'porche-v24.58', 'V24.58'),
    join(root, 'x431-porsche-v24.58', 'V24.58'),
  ];
  for (const directory of directories) {
    for (const candidate of names) {
      const file = join(directory, candidate);
      if (existsSync(file)) return file;
    }
  }
  if (required) {
    throw new Error(`找不到原生证据文件 ${name}。请检查 PORSCHE_REF_ROOT。`);
  }
  return null;
}
