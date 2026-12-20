'use strict'

const fs = require('node:fs')
const {withLog, header, valid, spawn, key} = require('./catalog')
const MiB = 1024 ** 2

// Return only fixed vocabulary. Never retain prompts, command lines or tool results.
function topic(text) {
  if (typeof text !== 'string') return ''
  const sample = text.slice(0,2048)
  return [
    [/测试|验收|回归|\btests?\b/i,'测试验证'], [/修复|故障|排查|debug|fix\b/i,'问题排查'],
    [/界面|布局|样式|交互|\bui\b/i,'界面交互'], [/文档|说明|readme|docs\b/i,'文档'],
    [/设计|方案|架构|design/i,'方案设计'], [/审查|评审|review/i,'审查'],
    [/性能|耗时|优化|缓存|performance/i,'性能'], [/数据|统计|分析|analysis/i,'数据分析'],
    [/实现|开发|功能|implement/i,'功能开发'], [/构建|打包|编译|build/i,'构建']
  ].filter(([re])=>re.test(sample)).slice(0,2).map(([,name])=>name).join(' · ')
}
function command(item) {
  const cmd = (Array.isArray(item.command) ? item.command.filter(v=>typeof v==='string').join(' ') : String(item.command||'')).slice(0,512)
  const kind = [
    [/\b(test|pytest|vitest|jest|playwright|check|lint|tsc)\b/i,'测试或检查'],
    [/\b(build|compile|make|package)\b/i,'构建或打包'], [/\bgit\s+(diff|status|log|show)\b/,'核对版本变更'],
    [/\b(rg|grep|find|ls|cat|head|tail|sed|awk|wc)\b/,'检索或读取文件']
  ].find(([re])=>re.test(cmd))?.[1] || '执行命令'
  return kind + (Number.isInteger(item.exit_code) ? (item.exit_code===0?' · 退出码 0':' · 非零退出') : ' · 退出码未知')
}
function record(state, line, owner) {
  const prefix = line.toString('utf8',0,180)
  if (!prefix.includes('"event_msg"') && !prefix.includes('"function_call"')) return
  if (line.length>2*MiB) {state.partial=true; return}
  const o = JSON.parse(line)
  const p = o.payload, at = Date.parse(o.timestamp)
  if (state.fork && (!Number.isFinite(state.created) || at<state.created)) return
  if (!p || !Number.isFinite(at) || (p.thread_id && p.thread_id!==owner)) return
  if (o.type==='response_item' && p.type==='function_call' && p.namespace==='collaboration' && valid(p.call_id)) {
    if (['send_message','followup_task','spawn_agent'].includes(p.name)) {
      state.calls.set(p.call_id,p.name)
      if (state.calls.size>512) state.calls.delete(state.calls.keys().next().value)
    }
    return
  }
  if (o.type!=='event_msg') return
  const t = p.turn_id || p.turn_attribution?.turn_id
  if (!valid(t)) return
  const push = e => state.events.push({t,at,...e})
  if (p.type==='task_started') {
    const parent = p.turn_attribution?.parent_turn_id || p.parent_turn_id
    if (p.turn_attribution?.turn_id && p.turn_attribution.turn_id!==t) {state.partial=true;return}
    push({type:'start', parent:valid(parent)?parent:null})
  } else if (p.type==='task_complete') {
    push({type:'finish',answer:typeof p.last_agent_message==='string' && !!p.last_agent_message.trim()})
  } else if (p.type==='turn_aborted') push({type:'abort'})
  else if (p.type==='exec_command_end') push({type:'action',text:command(p)})
  else if (p.type==='item_completed') {
    const i=p.item
    if (!i) return
    const action = text => push({type:'action',text})
    if (i.type==='UserMessage') {
      const hint=topic(i.content?.[0]?.text)
      if (hint) push({type:'topic',text:hint})
    } else if (i.type==='CommandExecution') action(command(i))
    else if (i.type==='FileChange') action('文件变更'+(i.status==='completed'?' · 操作完成':' · 结果待核'))
    else if (i.type==='AgentMessage') action(i.phase==='final_answer'?'生成答复':'输出进展')
    else if (i.type==='WebSearch') action('执行搜索')
    else if (i.type==='ContextCompaction') action('整理上下文')
    else if (i.type==='SubAgentActivity' && valid(i.agent_thread_id)) {
      const call=state.calls.get(i.id)
      if (i.kind==='interacted' && call==='send_message')
        push({type:'message',to:i.agent_thread_id,text:'发送协作消息 · 内容隐藏，未确认接收'})
      else if (i.kind==='interacted' && call==='followup_task') action('追加派工请求')
      else if (i.kind==='completed') push({type:'receipt',to:i.agent_thread_id})
      else if (i.kind==='started') action('发起子任务')
      else if (i.kind==='interacted') action('协作交互 · 类型未确认')
    } else if (i.type==='CollabAgentToolCall' && i.sender_thread_id===owner) {
      const targets = Array.isArray(i.receiver_thread_ids)?[...new Set(i.receiver_thread_ids.filter(valid))].slice(0,48):[]
      const start = Number.isSafeInteger(p.started_at_ms) && p.started_at_ms<=at ? p.started_at_ms : at
      if (i.tool==='wait' && !targets.length) action('等待协作更新 · 无明确对象')
      for (const to of targets) {
        if (i.tool==='wait') {
          const done = i.agents_states?.[to]?.status==='completed' && i.status==='completed'
          push({type:'depends',at:start,to,text:'明确等待该成员的结果',...(done?{resolvedAt:at}:{})})
        } else if (['sendInput','send_input','send_message'].includes(i.tool) && i.status==='completed') {
          push({type:'message',to,text:'发送协作消息 · 内容隐藏，未确认接收'})
        }
      }
    }
  }
}

function boundary(fd,size) {
  const n=Math.min(512,size)
  const buf=Buffer.allocUnsafe(n)
  if (fs.readSync(fd,buf,0,n,size-n)!==n) throw Error('short')
  return key(buf)
}
function scan(fd, st, row, old, budget) {
  const max = (row.parent?8:40)*MiB
  const same = old && old.ino===st.ino && old.dev===st.dev && old.path===row.rollout_path
  if (same && old.size===st.size && old.mtime===st.mtimeMs) return old
  const append = same && st.size>old.size && st.size-old.pos<=max && boundary(fd,old.size)===old.signature
  const from = append ? old.pos : Math.max(0,st.size-max)
  const n=st.size-from
  if (budget.left<n) throw Error('budget')
  budget.left-=n
  const meta=header(fd,row.id)
  const parent=spawn(meta.source)?.parent_thread_id
  if (row.parent && (meta.forked_from_id || (parent && parent!==row.parent))) throw Error('conflict')
  const state = append ? {...old, events:old.events.slice(), calls:new Map(old.calls)} :
    {events:[], calls:new Map(), partial:from>0, fork:!!meta.forked_from_id, created:Date.parse(meta.timestamp), skip:from>0}
  const buf=Buffer.allocUnsafe(n)
  let read=0
  while (read<n) {
    const got=fs.readSync(fd,buf,read,n-read,from+read)
    if (!got) throw Error('short')
    read+=got
  }
  let cursor=0
  while (cursor<n) {
    const end=buf.indexOf(10,cursor)
    if (end<0) break
    if (!state.skip) {
      try {record(state,buf.subarray(cursor,end),row.id)} catch {state.partial=true}
    }
    state.skip=false
    cursor=end+1
    if (state.events.length>12000) {state.events.splice(0,2000);state.partial=true}
  }
  if (n-cursor>2*MiB) {state.partial=true;state.skip=true;cursor=n}
  return Object.assign(state,{ino:st.ino,dev:st.dev,path:row.rollout_path,mtime:st.mtimeMs,
    size:st.size,signature:boundary(fd,st.size),pos:from+cursor,pending:cursor<n})
}

function reader() {
  const cache = new Map()
  return (home,row,budget) => {
    const id = home+'|'+row.id+'|'+(row.parent||'')
    const result = withLog(home,row,(fd,st)=>scan(fd,st,row,cache.get(id),budget))
    cache.delete(id)
    cache.set(id,result)
    if (cache.size>64) cache.delete(cache.keys().next().value)
    return result
  }
}
module.exports={reader}
