'use strict'

const {catalog,key} = require('./catalog')
const {reader} = require('./log')
const Workflow = require('../workflow')
const MAX_TIME=2592000000

function segments(log, warnings) {
  const byTurn=new Map()
  for (const e of log.events) {
    if (e.type==='start') {
      if (byTurn.has(e.t)) {warnings.add('重复轮次记录已忽略');continue}
      byTurn.set(e.t,{...e,items:[]})
      continue
    }
    const seg=byTurn.get(e.t)
    if (!seg || e.at<seg.at) {warnings.add('部分活动缺少可匹配的起点');continue}
    if (seg.end) continue
    if (e.type==='finish' || e.type==='abort') seg.end=e
    else if (e.type==='topic') seg.topic ||= e.text
    else seg.items.push(e)
  }
  const ordered=[...byTurn.values()].sort((a,b)=>a.at-b.at)
  return ordered.filter((seg,i)=>{
    if (ordered[i+1] && (!seg.end || seg.end.at>ordered[i+1].at)) {
      warnings.add('同一成员有结束不明或重叠的轮次，较早区间未计入')
      return false
    }
    return true
  })
}

function snapshot(index,root,read) {
  const warnings = new Set()
  const budget = {left:96*1024**2}
  const agents=[], rows=[root], seen=new Map(), turns=new Map(), groups=[]
  for (const row of rows) {
    seen.set(row.id,row.key)
    let log
    try {log=read(index.home,row,budget)}
    catch (error) {warnings.add(error.message==='budget'?'单次读取已限量，下次继续':'部分日志缺失、不可读或身份不符')}
    if (log?.partial) warnings.add('仅覆盖近期日志，截断或超限部分未计入')
    if (log?.pending) warnings.add('末行尚未写完')
    const agent={id:row.key,name:row===root?'主 Agent':row.name,role:row===root?(log?.fork?'独立分支':'主会话'):row.role}
    if (row.parent) agent.parent=seen.get(row.parent)
    if (!log) agent.role='日志不可用'
    agents.push(agent)
    for (const child of row.children.slice().sort((a,b)=>a.key.localeCompare(b.key))) {
      if (rows.length>=48) {warnings.add('仅显示前 48 名成员');break}
      rows.push(child)
    }
    const mine=new Map()
    turns.set(row.id,mine)
    if (!log) continue
    const all=segments(log,warnings)
    if (row===root && all.length>12) warnings.add('仅展示最近 12 个主轮次')
    for (const seg of (row===root?all.slice(-12):all)) {
      let group, parent
      if (row===root) {
        group={root:seg,parts:[]}
      } else {
        parent=turns.get(row.parent)?.get(seg.parent)
        if (!parent) {
          if (!seg.parent || (groups.length && seg.at>=groups.at(-1).root.at))
            warnings.add('部分子轮次缺少对应父轮次，已隔离')
          continue
        }
        group=parent.group
      }
      if (seg.at<group.root.at || seg.at-group.root.at>MAX_TIME || (seg.end && seg.end.at-group.root.at>MAX_TIME)) {
        warnings.add('时间范围异常的区间已跳过')
        continue
      }
      if (!parent) groups.unshift(group)
      const part={group,parent,seg,row}
      group.parts.push(part)
      mine.set(seg.t,part)
    }
  }
  if (rows.length===1) warnings.add('索引中未发现明确子会话')
  if (!groups.length) warnings.add('未读到可核验的主轮次起点')
  const workflows=[]
  for (const group of groups) {
    const {root:main,parts}=group
    const bounds=[],actions=[],links=[],paired=new Set()
    for (const {seg,row,parent} of parts) {
      const run=key(row.id+':'+seg.t)
      const at=seg.at-main.at
      const task=seg.topic?'主题推测 · '+seg.topic : (parent?'关联父轮次 · 任务内容隐藏':'主轮次开始 · 原文隐藏')
      const start={type:'start',run,at,agent:row.key,task}
      bounds.push(start)
      for (const e of seg.items) {
        const offset=e.at-main.at
        if (offset<at || offset>MAX_TIME) {warnings.add('个别活动时间越界');continue}
        if (e.type==='action') actions.push({at:offset,type:'action',run,text:e.text})
        if (e.type==='depends' || e.type==='message') {
          const to=seen.get(e.to)
          if (!to || to===row.key) {warnings.add('范围外或对象不明的交互已省略');continue}
          const link={at:offset,type:e.type,from:row.key,to,text:e.text}
          if (e.resolvedAt && e.resolvedAt-main.at<=MAX_TIME) link.resolvedAt=e.resolvedAt-main.at
          links.push(link)
        }
      }
      if (!seg.end) continue
      const end={type:seg.end.type,run,at:seg.end.at-main.at}
      if (end.type==='abort') end.reason='记录到轮次中断'
      else {
        // A local completion alone is not a receipt. Match a distinct parent notification.
        const receipts=parent?.seg.items.filter(e=>e.type==='receipt' && e.to===row.id &&
          e.at>=seg.end.at && e.at-seg.end.at<=5000 && !paired.has(e))
        if (parent && seg.end.answer && receipts.length===1) {
          paired.add(receipts[0])
          end.result='已生成答复，父级记录到完成通知 · 验收待核'
        } else {
          end.returned=false
          end.result=seg.end.answer?'轮次结束并生成答复':'轮次结束 · 未见答复'
          if (parent) end.result+=' · 交回待核'
        }
      }
      bounds.push(end)
    }
    if (bounds.length>1000) {warnings.add('区间数量超限的轮次已省略');continue}
    const extra=links.concat(actions).slice(0,1000-bounds.length)
    if (extra.length<links.length+actions.length) warnings.add('事件超限，优先保留区间与交互')
    // Keep original sequence within a run, including millisecond ties.
    const events=bounds.concat(extra).sort((a,b)=>a.at-b.at)
    for (const event of extra) {
      if (event.type!=='action') continue
      const i=events.indexOf(event)
      if (events[i-1]?.at!==event.at) continue
      const j=events.findIndex(e=>e.run===event.run && e.at===event.at && (e.type==='finish'||e.type==='abort'))
      if (j>=0 && j<i) events.splice(j,0,events.splice(i,1)[0])
    }
    const stamp=new Date(main.at).toLocaleString('sv-SE',{hour12:false})
    const id=key(root.id+':'+main.t)
    const state=!main.end?'未见结束':main.end.type==='abort'?'已中断':'已结束'
    const title=stamp+' · '+(main.topic||'主轮次')+' · '+state
    const summary='本机时间 · '+id.slice(0,6)+'　'+(parts.length-1)+' 个子工作段。派发按关联子轮次起点展示，交回需有父级完成通知。主题和命令类别为推测，结束不代表验收。'
    workflows.push({id,title,summary,agents,events})
  }
  const payload={version:1,workflows}
  while (Buffer.byteLength(JSON.stringify(payload))>Workflow.MAX_BYTES) {
    workflows.pop()
    warnings.add('快照达到大小上限，较早轮次已省略')
  }
  if (workflows.length) Workflow.parse(JSON.stringify(payload))
  return {payload,agents,warnings:[...warnings]}
}

function adapter(home) {
  let current,expires=0
  const read=reader()
  function index() {
    if (Date.now()>=expires) {
      current=catalog(home)
      expires=Date.now()+3500
    }
    return current
  }
  return {
    list:()=>index().public,
    session(id) {
      const idx=index(), row=idx.roots.get(id)
      return row?snapshot(idx,row,read):null
    }
  }
}
module.exports={adapter,snapshot}
