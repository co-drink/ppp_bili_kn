#!/usr/bin/env node
/**
 * 用 PPP 规范的 manifest schema（ajv draft 2020-12）校验 manifest.json，
 * 并核对清单条目与插件 meta 的 id / version 是否一致（PPP-M-07）。
 *
 *   node scripts/validate-manifest.mjs [schema.json]
 *   PPP_MANIFEST_SCHEMA=/path/to/ppp-manifest.schema.json node scripts/validate-manifest.mjs
 */
import { readFile } from 'node:fs/promises';
import Ajv2020 from 'ajv/dist/2020.js';

const here = new URL('./', import.meta.url);
const manifestPath = new URL('../manifest.json', import.meta.url);
const schemaPath = process.argv[2]
  || process.env.PPP_MANIFEST_SCHEMA
  || '/Users/kevin/bistro/ppp/docs/schemas/ppp-manifest.schema.json';

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const schema = JSON.parse(await readFile(schemaPath, 'utf8'));

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(schema);
const valid = validate(manifest);

if (!valid) {
  console.error('MANIFEST INVALID');
  for (const error of validate.errors ?? []) {
    console.error(`- ${error.instancePath || '/'} ${error.message}`);
  }
  process.exit(1);
}
console.log(`MANIFEST VALID  ${manifest.plugins.length} plugin(s) against ${schemaPath}`);

// 清单与模块 meta 必须一致（schema 之外的一致性检查）。
const { meta } = await import(new URL('../bilibili-source.js', import.meta.url));
for (const entry of manifest.plugins) {
  if (entry.id !== meta.id) {
    console.error(`ID MISMATCH  manifest=${entry.id} meta=${meta.id}`);
    process.exit(1);
  }
  if (entry.version !== meta.version) {
    console.error(`VERSION MISMATCH  manifest=${entry.version} meta=${meta.version}`);
    process.exit(1);
  }
}
console.log(`META MATCH  ${meta.id}@${meta.version}`);
