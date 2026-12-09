import {readFile} from 'node:fs/promises'
import {checkVector} from './client.mjs'
const vector=JSON.parse(await readFile(new URL('./v1.json',import.meta.url),'utf8'))
console.log(JSON.stringify(await checkVector(vector)))
