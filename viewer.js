'use strict'

;(() => {
  const byId = id => document.getElementById(id)
  const listNames = { start: '派发', action: '动作', finish: '交回', abort: '中断', message: '消息', depends: '依赖' }
  const one = (a, id) => a.find(x => x.id === id)
  const pad = n => String(n).padStart(2, '0')
  function clock(ms, precise = false) {
    const hh = Math.floor(ms / 3600000)
    const mm = Math.floor(ms / 60000) % 60, ss = Math.floor(ms / 1000) % 60
    return (hh ? pad(hh) + ':' : '') + pad(mm) + ':' + pad(ss) +
      (precise && ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0') : '')
  }
  const colors = ['brick', 'pine', 'blue', 'ochre', 'plum', 'jade']
  function short(s, max = 8) {
    let used = 0, out = ''
    for (const char of s) {
      used += /[ -~]/.test(char) ? 0.6 : 1
      if (used > max - 0.5) return out + '…'
      out += char
    }
    return out
  }
  // Only static templates can create markup. Imported strings are escaped in every slot.
  class Fragment { constructor(value) { this.value = value } }
  const escape = value => {
    if (value instanceof Fragment) return value.value
    if (Array.isArray(value)) return value.map(escape).join('')
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
    })[ch])
  }
  function html(strings, ...values) {
    return new Fragment(strings.reduce((out, s, i) => out + s + (i < values.length ? escape(values[i]) : ''), ''))
  }
  function mount(el, fragment) { el.innerHTML = fragment.value }

  let workflows, flow, ui, saved, generation = 0
  const agent = id => flow.agents.get(id)
  const name = id => agent(id).name
  const distinct = id => flow.names.get(name(id)) > 1 ? name(id) + ' (' + id + ')' : name(id)
  const tone = id => colors[flow.order.indexOf(id) % colors.length]
  const title = id => name(id) + ' · ' + agent(id).role
  const run = () => flow.runs.get(ui.run)
  const time = ms => html`<time>${clock(ms, true)}</time>`
  const eventText = e => e.text || e.task || e.result || e.reason
  const roleName = e => (e.agent === flow.root && e.type === 'start') ? '启动'
    : ((e.agent === flow.root || e.returned === false) && e.type === 'finish') ? '结束' : listNames[e.type]
  const status = r => r.end == null ? '未见结束' : r.outcome === 'abort' ? '已中断' :
    r.agent === flow.root ? '已结束' : r.returned === false ? '结束 · 交回待核' : '已交回'

  function load(data, isDemo) {
    mode(false)
    byId('history').signature=null
    workflows = data
    saved = new Map()
    byId('source').textContent = isDemo ? '合成示例' : '本地文件'
    byId('reset').disabled = isDemo
    mount(byId('history'), html`${data.map((w, i) => html`<option value="${w.id}">${pad(i+1)}　${w.title}</option>`)}`)
    switchFlow(data[0].id)
  }
  function switchFlow(id,keep=false) {
    flow = one(workflows, id)
    const first = [...flow.runs.values()].find(r => r.agent !== flow.root) || [...flow.runs.values()][0]
    if (!saved.has(id)) saved.set(id, {
      view: 'time', run: first?.run, focus: first?.agent || flow.root, page: 0, pair: null, kind: 'all', position: -1
    })
    ui = saved.get(id)
    if (!keep) byId('stage').replaceChildren()
    byId('history').value = live ? pinned : id
    byId('title').textContent = flow.title
    byId('index').textContent = (live?'主轮次 ':'工作流 ') + pad(workflows.indexOf(flow)+1) + ' / ' + pad(workflows.length)
    byId('summary').textContent = flow.summary || ''
    const completed = [...flow.runs.values()].filter(r => r.outcome === 'finish').length
    const metrics = [
      ['团队成员', flow.order.length, '人'],
      ['完成区间', completed + ' / ' + flow.runs.size, '段'],
      ['子级并行峰值', flow.parallel.peak, '路'],
      ['子级重叠时长', clock(flow.parallel.total, true), ''],
      ['消息与依赖', flow.links.filter(e => e.type === 'message' || e.type === 'depends').length, '条']
    ]
    mount(byId('stats'), html`${metrics.map(([k, v, u]) => html`<div><span>${k}</span><b>${v}</b> ${u}</div>`)}`)
    render()
  }

  function timeline() {
    const width = 720, x = at => width * at / flow.extent
    const narrow = matchMedia('(max-width: 620px)').matches
    const windows = flow.parallel.windows.map(w => html`<rect class="overlap" y="0" x="${x(w.start)}" width="${x(w.end)-x(w.start)}" height="62"/>`)
    const ticks = Array.from({ length: narrow ? 3 : 5 }, (_, i) => {
      const at = Math.round(flow.extent * i / (narrow ? 2 : 4))
      return time(flow.extent < 10000 ? at : Math.floor(at / 1000) * 1000)
    })
    function bar(r) {
      const left = x(r.at), length = x(r.end ?? r.seen) - left
      const marks = new Map()
      r.events.forEach((e, index) => {
        if (e.type === 'action') marks.set(Math.floor(x(e.at) / (narrow ? 34 : 16)), { e, index })
      })
      const desc = name(r.agent) + ' 第 ' + r.seq + ' 段 · ' + clock(r.at,true) + ' — ' +
        (r.end == null ? '未见结束' : clock(r.end,true)) + ' · ' + r.task
      return html`<g tabindex="0" role="button" aria-label="${desc}" aria-pressed="${r.run===ui.run}" data-run="${r.run}" class="bar ${tone(r.agent)} ${r.outcome||'unknown'}">
        <title>${desc}</title>
        <rect class="target" x="${left-1}" y="6" width="${Math.max(length+2,5)}" height="50"/>
        <rect class="fill" x="${left}" y="18" rx="${Math.min(length/2,7)}" width="${Math.max(length,1)}" height="26"/>
        ${[...marks.values()].map(({e,index}) => html`<circle cx="${x(e.at)}" cy="31" r="5" data-action="${index}"><title>${clock(e.at,true)}　${e.text}</title></circle>`)}
        ${r.outcome==='abort' ? html`<path stroke="#962d17" stroke-width="4" d="M${left+length} 15v32"/>` : ''}
      </g>`
    }
    return html`<div class="timeview">
      <div class="sectionHead"><b>工作区间</b><span>相对时间 · ${clock(flow.extent,true)}</span></div>
      <div class="ticks">${ticks}</div>
      ${flow.order.map(id => {
        const a = agent(id)
        return html`<div class="lane ${tone(id)} ${run()?.agent===id?'chosen':''}">
          <button class="identity" data-agent="${id}" title="${title(id)}">
            ${a.parent ? html`<span class="branch">${a.depth>1?'└':'↳'}</span>` : ''}
            <span class="mini">${Array.from(a.name)[0]}</span>
            <span class="who"><b>${a.name}</b><small>${a.role}</small></span>
          </button>
          <div class="plot">
            <svg viewBox="0 0 720 62" preserveAspectRatio="none" aria-label="${title(id)}">
              ${windows}<path class="grid" d="M180 0v62M360 0v62M540 0v62"/>
              ${a.runs.map(bar)}
            </svg>
            ${a.runs.length ? '' : html`<span class="idle">无工作段</span>`}
          </div>
        </div>`
      })}
      <div class="legend"><span><i class="shade"></i>子级重叠</span><span><i class="dot"></i>动作</span><span><i class="dash"></i>未见结束</span><span><i class="stop"></i>中断</span></div>
      <div class="switchRun"><label>查看区间<select id="runs" ${flow.runs.size?'':'disabled'}>
        ${[...flow.runs.values()].map(r => html`<option value="${r.run}" ${ui.run===r.run?'selected':''}>${name(r.agent)} · 第 ${r.seq} 段 · ${clock(r.at,true)} · ${status(r)}</option>`)}
      </select></label></div>
      <details><summary>重叠明细与统计口径</summary>
        <p>仅计算有明确起止的子级工作段，包含等待。至少两个子级成员同时处于工作段内的时间按并集累计。密集动作合并显示，详情保留逐条记录。</p>
        ${flow.parallel.windows.map(w => html`<p>${time(w.start)} — ${time(w.end)}　${w.count} 路</p>`)}
      </details>
    </div>`
  }
  function eventCard(e, index, active) {
    return html`<li class="event ${e.type} ${active?'highlight':''}" data-index="${index}">
      <div class="row"><b>${roleName(e)}</b>${time(e.at)}</div>
      <p>${eventText(e)}</p>
    </li>`
  }
  function runPanel() {
    const r = run()
    if (!r) return html`<p>当前工作流没有工作段，可在协作关系图中查看消息。</p>`
    const a = agent(r.agent)
    return html`<div class="row"><h2>区间详情</h2><span class="tag ${r.outcome||'unknown'}">${status(r)}</span></div>
      <div class="selected ${tone(a.id)}"><span class="mini">${Array.from(a.name)[0]}</span><div><h3>${distinct(a.id)} · 第 ${r.seq} 段</h3><small>${a.role}${a.parent?' · 上级 '+ name(a.parent):' · 根节点'}</small></div></div>
      <div class="timing"><div>开始<b>${clock(r.at,true)}</b></div><div>结束<b>${r.end==null?'—':clock(r.end,true)}</b></div><div>时长<b>${r.end==null?'待核实':clock(r.end-r.at,true)}</b></div></div>
      <ol class="eventList">${r.events.map((e,i) => eventCard(e,i,i===ui.position))}</ol>
      <button class="jump" data-focus="${a.id}">查看该成员的协作关系 ↗</button>`
  }
  function memberPicker() {
    return html`<label>聚焦成员<select id="member">${flow.order.map(id =>
      html`<option value="${id}" ${ui.focus===id?'selected':''}>${title(id)} · ${id}</option>`)}</select></label>`
  }
  const isHere = e => e.from===ui.focus || e.to===ui.focus
  const inPair = e => !ui.pair || (e.from===ui.pair[0] && e.to===ui.pair[1])
  const relevant = () => flow.links.filter(e => isHere(e) && (ui.kind==='all' || ui.kind===e.type))
  function diagram() {
    const narrow = matchMedia('(max-width: 620px)').matches
    const w = narrow ? 320 : 680, h = narrow ? 370 : 388
    const rx = narrow ? 43 : 66, ry = 23
    const links = relevant()
    const neighbours = [...new Set(links.map(e => e.to===ui.focus?e.from:e.to))]
    const pages = Math.max(1, Math.ceil(neighbours.length/6))
    ui.page=Math.min(ui.page,pages-1)
    const page = neighbours.slice(ui.page*6, ui.page*6+6)
    const points = new Map([[ui.focus,[w/2,h/2]]])
    const slots = [0, 3, 1, 4, 5, 2]
    page.forEach((id,i) => {
      const angle = -Math.PI/2 + slots[i]*Math.PI/3
      points.set(id,[w/2+(w/2-rx-6)*Math.cos(angle)/Math.sin(Math.PI/3),
        h/2+(h/2-ry-6)*Math.sin(angle)])
    })
    const groups = new Map()
    for (const e of links) {
      if (!points.has(e.from)||!points.has(e.to)) continue
      const key=e.from+'>'+e.to
      if (!groups.has(key)) groups.set(key,[])
      groups.get(key).push(e)
    }
    const pairLabel = e => distinct(e.from)+' → '+distinct(e.to)
    const arrow = events => {
      const e=events[0], outgoing=e.from===ui.focus
      const [x,y]=points.get(e.from), [u,v]=points.get(e.to)
      const dx=u-x, dy=v-y, dist=Math.hypot(dx,dy)
      const bend=groups.has(e.to+'>'+e.from)?(narrow?12:18):0
      const at=t=>[x+dx*t-4*t*(1-t)*bend*dy/dist,y+dy*t+4*t*(1-t)*bend*dx/dist]
      function trim(cx,cy,reverse) {
        let lo=0, hi=.5
        for(let i=0;i<13;i++) {
          const f=(lo+hi)/2,[a,b]=at(reverse?1-f:f)
          if(Math.abs(a-cx)<rx+3&&Math.abs(b-cy)<ry+3)lo=f
          else hi=f
        }
        return reverse?1-hi:hi
      }
      const start=trim(x,y,false),end=trim(u,v,true)
      const path='M'+Array.from({length:21},(_,i)=>at(start+(end-start)*i/20).map(n=>n.toFixed(2)).join(',')).join(' L')
      const dir=outgoing?'out':'in'
      const kind=events.some(e=>e.type==='depends')?'needs':events.every(e=>e.type==='message')?'communication':''
      const caption=pairLabel(e)+' · '+events.length+' 条'
      return html`<g class="wire ${dir} ${kind} ${inPair(e)?'':'muted'}" role="button" tabindex="0" aria-label="${caption}" data-from="${e.from}" data-to="${e.to}">
        <title>${caption}</title><path class="touch" d="${path}"/><path class="arrow" d="${path}" marker-end="url(#${dir})"/></g>`
    }
    const nodes=[...points].map(([id,[x,y]])=>html`
      <g data-focus="${id}" tabindex="0" role="button" aria-label="${title(id)}" transform="translate(${x} ${y})" class="node ${id===ui.focus?'center':''}">
        <title>${title(id)}</title><rect x="${-rx}" y="${-ry}" width="${2*rx}" height="${2*ry}" rx="10"/>
        <text y="-2">${short(name(id),narrow?5:8)}</text><text class="sub" y="14">${short(agent(id).role,narrow?6:10)}</text>
      </g>`)
    return html`<div class="graph">
      <div class="sectionHead">${memberPicker()}${pages>1 ? html`<div class="paging"><button data-page="-1" ${ui.page===0?'disabled':''}>上一页</button> ${ui.page+1}/${pages} <button data-page="1" ${ui.page===pages-1?'disabled':''}>下一页</button></div>` : ''}</div>
      <div class="filters">${['all','start','message','depends','finish'].map(k=>html`<button aria-pressed="${ui.kind===k}" data-kind="${k}">${listNames[k]||'全部'} ${flow.links.filter(e=>isHere(e)&&(k==='all'||e.type===k)).length}</button>`)}</div>
      <svg class="net" viewBox="0 0 ${w} ${h}" aria-label="以 ${name(ui.focus)} 为中心的有向图">
        <defs>${['in','out'].map(d=>html`<marker id="${d}" markerWidth="10" markerHeight="10" refX="9" refY="5" markerUnits="userSpaceOnUse" orient="auto"><path class="${d}" d="M0 0L10 5L0 10L2 5Z"/></marker>`)}</defs>
        ${[...groups.values()].map(arrow)}${nodes}
      </svg>
      <div class="legend"><b class="out">→ 发出</b><b class="in">→ 收到</b><span>实线 派发或交回</span><span>虚线 消息</span><span>点线 含依赖</span></div>
      <div class="pairs">${[...groups.values()].map(g=>html`<button data-from="${g[0].from}" data-to="${g[0].to}" aria-pressed="${!!ui.pair&&inPair(g[0])}">${pairLabel(g[0])} · ${g.length}</button>`)}</div>
      <p class="hint">点选节点切换中心，点选箭头或方向查看往来。依赖由等待方指向提供方。</p>
    </div>`
  }
  function relationPanel() {
    const links=relevant().filter(inPair)
    const a=agent(ui.focus)
    const relatives=[...(a.parent?[a.parent]:[]), ...a.children]
    return html`<div class="row"><h2>传递记录 · ${links.length}</h2>${ui.pair?html`<button data-clear>全部方向</button>`:''}</div>
      <p class="context">${ui.pair?distinct(ui.pair[0])+' → '+distinct(ui.pair[1]):title(ui.focus)}</p>
      ${!ui.pair&&relatives.length?html`<details class="family"><summary>查看层级 · 上级 ${a.parent?1:0}，直属成员 ${a.children.length}</summary>
        ${relatives.map(id=>html`<button data-focus="${id}">${a.parent===id?'上级':'直属'} · ${distinct(id)} · ${agent(id).role}</button>`)}
      </details>`:''}
      <ol class="eventList">${links.map(e=>{
        const r=flow.runs.get(e.run)
        return html`<li class="event ${e.type}"><div class="row"><b>${listNames[e.type]}</b>${time(e.at)}</div>
          <h4>${distinct(e.from)} → ${distinct(e.to)}</h4><p>${e.text}</p>
          ${e.type==='message'?html`<small>${e.receivedAt==null?'未记录收到时间':'收到于 '+clock(e.receivedAt,true)}</small>`:''}
          ${e.type==='depends'?html`<small>${e.resolvedAt==null?'未记录解除时间':'解除于 '+clock(e.resolvedAt,true)}</small>`:''}
          ${r?html`<button class="jump" data-run="${r.run}">第 ${r.seq} 段 · ${status(r)} ${r.end==null?'':clock(r.end,true)} ↗</button>`:''}
        </li>`
      })}</ol>
      ${links.length?'':html`<p>当前筛选下没有关联事件。</p>`}
      ${a.runs.length?html`<button class="jump" data-agent="${ui.focus}">定位到时间轴 ↗</button>`:html`<small>该成员暂无工作段。</small>`}`
  }
  function historyView() {
    return html`<div class="log"><div class="sectionHead"><b>按时间排列</b><span>${flow.events.length} 条事件</span></div>
      ${flow.events.map((e,i)=>html`<button data-log="${i}" class="logRow ${e.type}">
        ${time(e.at)}<b>${roleName(e)}</b><span>${e.agent?name(e.agent):name(e.from)+' → '+name(e.to)}</span><span>${eventText(e)}</span></button>`)}
    </div>`
  }
  function render(move=false) {
    const stage=byId('stage'), detail=byId('detail')
    const scroller=stage.querySelector('.timeview,.log')
    const scroll=scroller?.scrollTop||0
    document.querySelectorAll('[data-view]').forEach(el=>el.setAttribute('aria-pressed',el.dataset.view===ui.view))
    mount(stage,ui.view==='graph'?diagram():ui.view==='log'?historyView():timeline())
    mount(detail,ui.view==='graph'?relationPanel():runPanel())
    const fresh=stage.querySelector('.timeview,.log')
    if(fresh && scroller && fresh.className===scroller.className)fresh.scrollTop=scroll
    const spot=detail.querySelector('.highlight')
    if(spot) spot.parentElement.scrollTop=spot.offsetTop-16
    if(move && matchMedia('(max-width: 860px)').matches) {
      const node=move==='stage'?stage:detail
      node.scrollIntoView({block:'start'})
    }
  }
  function showRun(id,position=-1) {
    ui.run=id
    ui.position=position
    ui.view='time'
  }
  function focusMember(id) {
    ui.focus=id
    ui.page=0
    ui.pair=null
    ui.kind='all'
    ui.view='graph'
  }
  function activate(el,origin,keyboard) {
    const d=el.dataset
    const fromDetail=byId('detail').contains(el)
    let move=false
    if('view' in d) {
      ui.view=d.view
    } else if('run' in d) {
      showRun(d.run,Number(origin.dataset.action??-1))
      move=fromDetail?'stage':'detail'
    } else if('agent' in d) {
      const a=agent(d.agent)
      if(a.runs.length) showRun(a.runs[0].run)
      else focusMember(d.agent)
      move=fromDetail?'stage':'detail'
    } else if('focus' in d) {
      focusMember(d.focus)
      move=fromDetail?'stage':false
    } else if('page' in d) {
      ui.page+=Number(d.page)
      ui.pair=null
    } else if('kind' in d) {
      ui.kind=d.kind
      ui.page=0
      ui.pair=null
    } else if('from' in d) {
      ui.pair=[d.from,d.to]
      move='detail'
    } else if('clear' in d) {
      ui.pair=null
    } else if('log' in d) {
      const e=flow.events[Number(d.log)]
      if(e.run)showRun(e.run,flow.runs.get(e.run).events.indexOf(e))
      else {
        focusMember(e.from)
        ui.pair=[e.from,e.to]
        ui.page=Math.floor([...new Set(relevant().map(x=>x.from===ui.focus?x.to:x.from))].indexOf(e.to)/6)
      }
      move='detail'
    } else return
    render(move)
    if(keyboard && !el.isConnected) {
      const replacement=[...document.querySelectorAll('.workspace button,.workspace g[role=button]')].find(x=>
        x.tagName===el.tagName && JSON.stringify(x.dataset)===JSON.stringify(d))
      const next = replacement || byId('detail')
      next.focus({preventScroll:true})
    }
  }
  const workspace=document.querySelector('.workspace')
  workspace.addEventListener('click',e=>{
    const target=e.target.closest('button,g[role=button]')
    if(target)activate(target,e.target,e.detail===0)
  })
  workspace.addEventListener('keydown',e=>{
    if(e.target.matches('g[role=button]')&&[' ','Enter'].includes(e.key)){
      e.preventDefault()
      activate(e.target,e.target,true)
    }
  })
  workspace.addEventListener('change',e=>{
    if(e.target.id==='runs') {
      showRun(e.target.value)
      render('detail')
    } else if(e.target.id==='member') {
      focusMember(e.target.value)
      render()
      byId('member').focus({preventScroll:true})
    }
  })
  byId('history').onchange=e=>{
    if (live) {pinned=e.target.value;bookmark()}
    switchFlow(e.target.value||workflows[0].id)
  }
  byId('help').onclick=()=>byId('instructions').showModal()
  byId('close').onclick=()=>byId('instructions').close()
  byId('open').onclick=()=>byId('file').click()
  function notice(message) {
    byId('notice').textContent=message
    byId('notice').hidden=!message
  }
  byId('file').onchange=async e=>{
    const file=e.target.files[0]
    if(!file)return
    e.target.value=''
    const attempt=++generation
    if(file.size>Workflow.MAX_BYTES)return notice('文件超过 2 MiB，已保留当前工作流。')
    let text
    try {
      text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
    } catch {
      if(attempt===generation)notice('无法读取文件，请选择 UTF-8 编码的 JSON。')
      return
    }
    if(attempt!==generation)return
    let validated
    try { validated=Workflow.parse(text) }
    catch(error){ notice('导入失败。'+error.message+'。当前工作流已保留。');return }
    load(validated,false)
    notice('')
  }
  function reset() {
    generation++
    load(Workflow.parse(JSON.stringify(demoWorkflows)),true)
    notice('')
  }
  byId('reset').onclick=reset
  matchMedia('(max-width: 620px)').addEventListener('change',()=>{if(ui)render()})
  const local=document.body.hasAttribute('data-codex')
  let live=false, project='', session='', pinned='', current='', revision='', pending, epoch=0
  const projectEl=byId('project'), sessionEl=byId('session'), historyEl=byId('history')
  function mode(on) {
    live=on
    epoch++
    pending?.abort()
    pending=null
    byId('live').hidden=!local || on
    byId('codex').hidden=!on
    byId('historyName').textContent=on?'主轮次':'切换工作流'
    byId('content').hidden=on
    byId('empty').hidden=true
    if (on) {
      revision=''
      generation++
      byId('reset').disabled=false
      notice('')
      refresh()
    }
  }
  function options(el, pairs, value) {
    const signature=JSON.stringify(pairs)
    if (signature!==el.signature) {
      el.replaceChildren(...pairs.map(([id,text])=>new Option(text,id)))
      el.signature=signature
    }
    el.value=value
  }
  function describe(s) {
    const date=s.modified ? new Date(s.modified).toLocaleString('sv-SE') : '时间未知'
    return date+' · '+s.id.slice(0,6)+' · '+s.children+' 直属'+(s.archived?' · 已归档':'')
  }
  function vacant(text) {
    byId('content').hidden=true
    byId('empty').hidden=false
    byId('empty').textContent=text
    revision=''
  }
  function bookmark() {
    const hash='#codex-'+session+(pinned?'/'+pinned:'')
    if (location.hash!==hash) history.replaceState(null,'',hash)
  }
  function display(data) {
    const next=JSON.stringify(data.payload)
    if (!data.payload.workflows.length) {
      vacant('未发现可展示的主轮次。已识别成员　'+data.agents.map(a=>a.name+'（'+a.role+'）').join('、'))
      return
    }
    if (revision===next && current===session) return
    const updated=Workflow.parse(next)
    const old=current===session && revision ? flow : null
    if (current!==session) saved=new Map()
    workflows=updated
    current=session
    byId('empty').hidden=true
    byId('content').hidden=false
    byId('source').textContent='Codex · 本机记录'
    if (pinned && !one(updated,pinned)) {
      vacant('固定轮次不在本次读取范围内。')
      const follow=document.createElement('button')
      follow.textContent='转到最新轮次 ↗'
      follow.onclick=()=>{pinned='';refresh(true)}
      byId('empty').append('　',follow)
      return
    }
    const target=pinned || updated[0].id
    const previous=saved.get(target)
    const active=one(updated,target)
    if (previous && (!active.agents.has(previous.focus) || !active.runs.has(previous.run) ||
      previous.pair?.some(id=>!active.agents.has(id)))) saved.delete(target)
    if (!saved.has(target)) saved.set(target,{view:old?ui.view:'time',run:active.runs.keys().next().value,
      focus:active.root,page:0,pair:null,kind:'all',position:-1})
    for (const id of saved.keys()) if (!one(updated,id)) saved.delete(id)
    options(historyEl,[['','跟随最新 · '+updated[0].title],...updated.map(w=>[w.id,w.title+' · '+w.id.slice(0,6)])],pinned)
    const scroll=byId('detail').querySelector('.eventList')?.scrollTop
    const family=byId('detail').querySelector('.family')?.open
    switchFlow(target,old?.id===target)
    if (old?.id===target) {
      const list=byId('detail').querySelector('.eventList')
      if (list && scroll!=null) list.scrollTop=scroll
      const relatives=byId('detail').querySelector('.family')
      if (relatives && family) relatives.open=true
    }
    revision=next
  }
  async function refresh(force=false) {
    if (!live || (pending && !force)) return
    pending?.abort()
    const request=pending=new AbortController()
    const serial=++epoch
    const expired=()=>serial!==epoch || !live
    const timeout=setTimeout(()=>request.abort(),10000)
    const read=async path=>{
      const res=await fetch('/api/'+path,{headers:{'X-Viewer':'codex'},mode:'same-origin',cache:'no-store',signal:request.signal})
      if (!res.ok) throw Error('read')
      return res.json()
    }
    const sync=byId('sync')
    try {
      const index=await read('catalog')
      if (expired()) return
      const projects=index.projects
      let owner=projects.find(p=>p.sessions.some(s=>s.id===session)) || one(projects,project)
      if (!owner && (project || session)) {
        options(projectEl,[['','重新选择项目'],...projects.map(p=>[p.id,p.name+' · '+p.id.slice(0,5)])],'')
        options(sessionEl,[],'')
        vacant('所选会话不在当前索引中，正在重试。')
        throw Error('gone')
      }
      if (!owner) owner=projects.find(p=>p.sessions.some(s=>s.children && !s.archived)) || projects[0]
      project=owner?.id || ''
      options(projectEl,projects.map(p=>[p.id,p.name+' · '+p.id.slice(0,5)+'（'+p.sessions.length+'）']),project)
      if (session && !one(owner?.sessions||[],session)) {
        options(sessionEl,[['','重新选择会话'],...owner.sessions.map(s=>[s.id,describe(s)])],'')
        vacant('所选会话暂时不在索引中，正在重试。')
        throw Error('gone')
      }
      session=(one(owner?.sessions||[],session)||owner?.sessions.find(s=>s.children&&!s.archived)||owner?.sessions[0])?.id || ''
      options(sessionEl,(owner?.sessions||[]).map(s=>[s.id,describe(s)]),session)
      let warnings=index.warnings
      if (!session) vacant('没有发现本机主会话。请检查 CODEX_HOME 和本地记录，页面将自动重试。')
      else {
        const data=await read('session/'+session)
        if (expired()) return
        display(data)
        bookmark()
        warnings=warnings.concat(data.warnings)
      }
      byId('coverage').textContent=warnings.join(' · ')
      sync.textContent=new Date().toLocaleTimeString('zh-CN',{hour12:false})+' 更新 · 5 秒刷新'
      sync.parentElement.classList.remove('offline')
    } catch (err) {
      if (expired()) return
      sync.textContent='读取失败 · 正在重试'
      sync.parentElement.classList.add('offline')
      if (!revision && err.message!=='gone') vacant('读取失败，正在重试。请检查本机服务、CODEX_HOME 目录及读取权限。')
      byId('coverage').textContent=revision?'当前显示上次快照，记录可能已过期。':'未取得可用快照。'
    } finally {
      clearTimeout(timeout)
      if (!expired()) pending=null
    }
  }
  function choose(id) {
    session=id
    pinned=''
    current=''
    revision=''
    byId('coverage').textContent=''
    vacant('正在读取本机会话…')
    refresh(true)
  }
  if (local) {
    const ref=/^#codex-([0-9a-f]{16})(?:[/]([0-9a-f]{16}))?$/.exec(location.hash)
    session=ref?.[1]||''
    pinned=ref?.[2]||''
    projectEl.onchange=()=>{project=projectEl.value;choose('')}
    sessionEl.onchange=()=>choose(sessionEl.value)
    byId('refresh').onclick=()=>refresh(true)
    byId('live').onclick=()=>mode(true)
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()})
    setInterval(()=>{if(!document.hidden)refresh()},5000)
    mode(true)
  } else reset()
})()
