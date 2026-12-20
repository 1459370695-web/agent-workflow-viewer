'use strict'

const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {DatabaseSync}=require('node:sqlite')
const {key}=require('../codex/catalog')

const time=ms=>new Date(Date.UTC(2025,1,3,4)+ms).toISOString()
const event=(ms,type,turn_id,fields={})=>({timestamp:time(ms),type:'event_msg',payload:{type,turn_id,...fields}})
const start=(ms,id,parent)=>event(ms,'task_started',id,{turn_attribution:{turn_id:id,parent_turn_id:parent}})
const end=(ms,id)=>event(ms,'task_complete',id,{last_agent_message:'DO_NOT_RETURN'})
const item=(ms,id,type,fields)=>event(ms,'item_completed',id,{item:{type,...fields}})
const line=e=>JSON.stringify(e)+'\n'
function fixture() {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-test-'))
  const dir=path.join(home,'sessions','2025','02','03')
  fs.mkdirSync(dir,{recursive:true})
  const db=new DatabaseSync(path.join(home,'state_5.sqlite'))
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE threads(id TEXT, rollout_path TEXT, cwd TEXT, source TEXT, updated_at INTEGER, title TEXT, agent_path TEXT); CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT)')
  const file=id=>path.join(dir,'rollout-sample-'+id+'.jsonl')
  const append=(id,...events)=>fs.appendFileSync(file(id),events.map(line).join(''))
  function add(id,cwd,parent,name,meta={}) {
    const source=parent?{subagent:{thread_spawn:{parent_thread_id:parent}}}:'local'
    db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?)').run(id,file(id),path.join(home,cwd),JSON.stringify(source),Date.parse(time(90))/1000,'DO_NOT_RETURN',name?'/root/'+name:null)
    append(id,{type:'session_meta',payload:{id,cwd,source,timestamp:time(0),...meta}})
  }
  add('lead','云图')
  add('a','跨目录',null,'印刷')
  db.exec("INSERT INTO thread_spawn_edges VALUES('lead','a')")
  add('b','跨目录','a','调色')
  add('branch','另一项目',null,null,{forked_from_id:'lead'})
  append('branch',start(-100,'copy'),start(1,'independent'))
  append('lead',start(0,'t'),item(1,'t','UserMessage',{content:[{text:'DO_NOT_RETURN 设计'}]}),
    item(5,'t','CommandExecution',{command:['test','DO_NOT_RETURN'],aggregated_output:'DO_NOT_RETURN',exit_code:0}),
    item(6,'t','CollabAgentToolCall',{sender_thread_id:'lead',tool:'wait',receiver_thread_ids:[]}),
    item(8,'t','CollabAgentToolCall',{sender_thread_id:'lead',tool:'wait',receiver_thread_ids:['a'],status:'completed',agents_states:{a:{status:'completed'}}}),
    {type:'response_item',timestamp:time(10),payload:{type:'function_call',namespace:'collaboration',call_id:'call',name:'send_message',arguments:'DO_NOT_RETURN'}},
    item(11,'t','SubAgentActivity',{agent_thread_id:'a',id:'call',kind:'interacted'}),
    item(15,'t','SubAgentActivity',{agent_thread_id:'a',kind:'completed'}))
  append('a',start(2,'a1','t'),end(14,'a1'),start(18,'a2','t'))
  append('b',start(3,'b1','a1'),event(13,'turn_aborted','b1'),start(17,'wrong','t'),end(18,'wrong'))
  return {home,db,dir,file,append,add,root:key('thread:lead'),close(){db.close();fs.rmSync(home,{recursive:true,force:true})}}
}
module.exports={fixture,start,end,event,item,line}
