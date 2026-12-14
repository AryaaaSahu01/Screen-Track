import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as theme from '../scripts/build-auth-theme.mjs'

test('canonical theme text removes Windows CRLF before preview JSON embedding',()=>{
 const input='<form>\r\n<div>preview</div>\r</form>\n'
 const normalized=theme.canonicalLF(input)
 assert.equal(normalized,'<form>\n<div>preview</div>\n</form>\n')
 assert.equal(normalized.includes('\r'),false)
 assert.equal(JSON.stringify(normalized).includes('\\r'),false)
 assert.equal(theme.canonicalLF(normalized),normalized)
})
