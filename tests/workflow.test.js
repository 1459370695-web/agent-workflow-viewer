'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const {parse, MAX_BYTES} = require('../workflow.js')

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8')
const sample = read('examples/workflows.json')
const agents = [{id:'r', name:'编排', role:'根'}, {id:'a', name:'校对', role:'编辑', parent:'r'},
  {id:'b', name:'译文', role:'翻译', parent:'a'}]
const start = (agent, at, run=agent) => ({type:'start', at, agent, run, task:'开始处理'})
const finish = (run, at) => ({type:'finish', at, run, result:'已返回'})
const build = (events, people=agents) => parse(JSON.stringify({version:1,
  workflows:[{id:'task', title:'测试任务', agents:people, events}]}))[0]

test('the offline copy matches the downloadable sample', () => {
  const inline = vm.runInNewContext(read('demo.js')+'\nJSON.stringify(demoWorkflows)')
  assert.deepEqual(JSON.parse(inline), JSON.parse(sample))
  const [first,second] = parse(inline)
  assert.equal(first.parallel.peak, 4)
  assert.equal(first.parallel.total, 331000)
  assert.equal(second.parallel.peak, 1)
  assert.equal(second.parallel.total, 0)
})

test('root excluded, nested owner used for dispatch and return', () => {
  const w=build([start('r',0),start('b',10),finish('b',20),finish('r',30)])
  assert.deepEqual(w.links.map(e=>[e.from,e.to]),[['a','b'],['b','a']])
  assert.equal(w.parallel.peak,1)
  assert.equal(w.parallel.total,0)
  assert.equal(w.agents.get('b').depth,2)
})

test('separate repeat runs, millisecond gap and abort', () => {
  const w=build([start('b',0),start('a',5),finish('a',9),start('a',10,'again'),
    {type:'abort',run:'again',reason:'中止',at:11},finish('b',15)])
  assert.equal(w.parallel.total,5)
  assert.equal(w.agents.get('a').runs.length,2)
  assert.equal(w.links.filter(e=>e.type==='finish').length,2)
})

test('adjacent intervals and zero-length runs do not overlap', () => {
  const w=build([start('a',0),start('b',4),finish('a',4),finish('b',6),start('a',7,'z'),finish('z',7)])
  assert.equal(w.parallel.total,0)
  assert.equal(w.parallel.peak,1)
})

test('unclosed runs do not inflate the confirmed peak', () => {
  const w=build([start('a',0),start('b',1),{type:'action',run:'a',at:3,text:'检索'},finish('b',5)])
  assert.equal(w.runs.get('a').seen,3)
  assert.equal(w.parallel.peak,1)
  assert.equal(w.parallel.total,0)
})

test('directed messages and dependencies stay distinct', () => {
  const w=build([{type:'message',at:0,from:'b',to:'a',text:'样稿',receivedAt:20},
    {type:'depends',at:5,from:'a',to:'b',text:'等待定稿'}])
  assert.deepEqual(w.links.map(e=>e.type),['message','depends'])
  assert.equal(w.extent,20)
  assert.equal(w.links[1].resolvedAt,undefined)
  assert.throws(()=>build([{type:'message',from:'a',to:'b',text:'样稿',at:3,receivedAt:1}]))
  assert.throws(()=>build([{type:'depends',from:'r',to:'r',text:'文本',at:2}]))
})

test('handles duplicate names and reserved-looking IDs as data', () => {
  const w=build([start('__proto__',0)],[
    {id:'constructor',name:'同名',role:'甲'},
    {id:'__proto__',name:'同名',role:'乙',parent:'constructor'}
  ])
  assert.equal(w.agents.size,2)
  assert.equal(w.names.get('同名'),2)
  assert.equal(w.links[0].from,'constructor')
})

test('rejects malformed hierarchies and repeated IDs', () => {
  const a=start('r',0)
  assert.throws(()=>build([a],[...agents,agents[2]]))
  assert.throws(()=>build([a],[agents[0],{...agents[1],parent:'b'},agents[2]]))
  assert.throws(()=>build([a],[agents[0],agents[2]]))
  assert.throws(()=>build([a],[agents[0],{id:'x',name:'附加',role:'根'}]))
})

test('rejects inconsistent run references, timing and schema', () => {
  assert.throws(()=>build([finish('b',0)]))
  assert.throws(()=>build([start('a',0),start('a',1,'other')]))
  assert.throws(()=>build([start('a',2),finish('a',1)]))
  assert.throws(()=>build([start('a',1),finish('a',2),finish('a',3)]))
  assert.throws(()=>build([start('x',0)]))
  assert.throws(()=>build([start('b',-1)]))
  assert.throws(()=>build([start('a',0.1)]))
  assert.throws(()=>build([start('a',2592000001)]))
  assert.throws(()=>build([{...start('a',0),extra:true}]))
  assert.throws(()=>build([{type:'__proto__',at:0}]))
})

test('file and collection boundaries fail safely', () => {
  assert.throws(()=>parse('['))
  assert.throws(()=>parse('a'.repeat(MAX_BYTES+1)))
  assert.throws(()=>parse('{"version":2,"workflows":[]}'))
  assert.throws(()=>build(Array(2001).fill(start('r',0))))
  assert.throws(()=>build([start('r',0)],Array(49).fill(agents[0])))
  const data=JSON.parse(sample)
  data.workflows[1].id=data.workflows[0].id
  assert.throws(()=>parse(JSON.stringify(data)))
})
