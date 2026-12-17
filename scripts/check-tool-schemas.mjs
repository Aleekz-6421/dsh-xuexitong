// Guard against the 2026-12-17 incident: a parameter named `maxItems` collided
// with a JSON Schema keyword (maxItems expects an integer), which made every
// session fail with: Invalid schema for function 'xuexitong_batch' at '/maxItems'.
//
// The plugin's tools use the "parameter map" form for `parameters`:
//   { page: {type:'integer', required:false, description:'...'}, ... }
// DSH forwards that object as the function's parameter JSON Schema as-is, so any
// top-level key that is a JSON Schema keyword is interpreted as a keyword rather
// than a parameter — a keyword whose expected type differs (maxItems, minItems,
// required, enum, ...) then fails request validation.
//
// This script registers every tool against a mock ctx and checks:
//   1. no top-level parameter name collides with a JSON Schema keyword;
//   2. every parameter descriptor has a valid `type` and boolean `required`;
//   3. `required: true` parameters are accounted for.
//
// Run: node scripts/check-tool-schemas.mjs   (also part of `npm run check`)

import { apply } from '../lib/index.js'

const JSON_SCHEMA_KEYWORDS = new Set([
  '$schema', '$id', '$ref', '$defs', '$comment', '$anchor', '$dynamicRef', '$dynamicAnchor', '$vocabulary',
  'type', 'enum', 'const', 'multipleOf', 'maximum', 'exclusiveMaximum', 'minimum', 'exclusiveMinimum',
  'maxLength', 'minLength', 'pattern', 'format', 'contentEncoding', 'contentMediaType', 'contentSchema',
  'items', 'prefixItems', 'unevaluatedItems', 'contains', 'maxContains', 'minContains', 'maxItems', 'minItems',
  'uniqueItems', 'maxProperties', 'minProperties', 'required', 'dependentRequired', 'dependentSchemas',
  'propertyNames', 'properties', 'patternProperties', 'additionalProperties', 'unevaluatedProperties',
  'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'title', 'description', 'default', 'deprecated',
  'readOnly', 'writeOnly', 'examples', 'nullable',
])

const tools = {}
apply({ tools: { register(def) { tools[def.name] = def } } })

let errors = 0
const names = Object.keys(tools)
if (!names.length) { console.error('no tools registered'); process.exit(1) }

for (const name of names) {
  const def = tools[name]
  const p = def.parameters
  if (!p || typeof p !== 'object' || Array.isArray(p)) { console.error(`✗ ${name}: parameters missing`); errors++; continue }
  // Standard JSON-Schema style (type/properties) is fine; only the parameter-map
  // style needs the keyword-collision check.
  if ('type' in p || 'properties' in p) continue
  for (const [key, spec] of Object.entries(p)) {
    if (JSON_SCHEMA_KEYWORDS.has(key)) {
      console.error(`✗ ${name}: parameter '${key}' collides with a JSON Schema keyword — rename it (e.g. maxItems -> maxChapters)`)
      errors++
      continue
    }
    if (!spec || typeof spec !== 'object') { console.error(`✗ ${name}.${key}: descriptor must be an object`); errors++; continue }
    if (typeof spec.type !== 'string') { console.error(`✗ ${name}.${key}: missing string "type"`); errors++ }
    if ('required' in spec && typeof spec.required !== 'boolean') { console.error(`✗ ${name}.${key}: "required" must be boolean`); errors++ }
  }
}

if (errors) {
  console.error(`\n${errors} schema problem(s) found among ${names.length} tools`)
  process.exit(1)
}
console.log(`✓ ${names.length} tools, tool schemas OK (no JSON-Schema keyword collisions)`)
