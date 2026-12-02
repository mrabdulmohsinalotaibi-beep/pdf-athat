import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const app=readFileSync(new URL('../app-v2.js',import.meta.url),'utf8');
const source=app.slice(app.indexOf('// Zadi: account-scoped'));
const expr=source.match(/const range=\(b\)=>([^;\n]+);/)[1];
const range=Function('b','return '+expr);
test('independent start pages and daily quotas',()=>{
 const books=[{id:'a',next:13,end:100,quota:2},{id:'b',next:9,end:80,quota:2},{id:'c',next:30,end:90,quota:2}];
 assert.deepEqual(books.map(range).map(({from,to})=>[from,to]),[[13,14],[9,10],[30,31]]);
 for(const b of books)b.next+=2;
 assert.deepEqual(books.map(range).map(({from,to})=>[from,to]),[[15,16],[11,12],[32,33]]);
});
test('last page never exceeds chosen end',()=>{
 assert.deepEqual(range({id:'a',next:30,end:30,quota:9}),{id:'a',from:30,to:30,read:0});
});
test('Zadi module parses and keeps original document storage separate',()=>{
 assert.doesNotThrow(()=>Function(source));
 assert.match(source,/pdf-athat-zadi-v1:"\+db\.name/);
 assert.match(source,/x\.read\+\+;b\.next=Math\.max\(b\.next,n\+1\)/);
 assert.match(source,/await out\.copyPages\(source/);
 assert.match(source,/localStorage\.setItem\(key,JSON\.stringify\(next\)\)/);
});
