'use strict'

// All timestamps are integer milliseconds relative to the start of a workflow.
const Workflow = (() => {
  const MAX_BYTES = 2 * 1024 * 1024
  const kinds = {
    start: ['agent', 'run', 'task'],
    action: ['run', 'text'],
    finish: ['run', 'result', 'returned'],
    abort: ['run', 'reason'],
    message: ['from', 'to', 'text', 'receivedAt'],
    depends: ['from', 'to', 'text', 'resolvedAt']
  }
  function check(ok, reason) {
    if (!ok) throw new Error(reason)
  }
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
  function fields(value, allowed, where) {
    check(value && typeof value === 'object' && !Array.isArray(value), where + ' 应为对象')
    check(Object.keys(value).every(k => allowed.includes(k)), where + ' 含未定义字段')
  }
  function label(s, key, max = 300) {
    check(typeof s === 'string' && s.trim() && s.length <= max &&
      !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/u.test(s),
      key + ' 需要有效文本，最长 ' + max + ' 个字符')
  }
  function identifier(id, where) {
    check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(id), where + ' 的 ID 格式不正确')
  }
  function timestamp(ms, where) {
    check(Number.isSafeInteger(ms) && ms >= 0 && ms <= 2592000000, where + ' 需要 0 到 2592000000 的整数毫秒')
  }

  // Sweep half-open intervals. The parent at the root is excluded from concurrency.
  function overlap(runs, root) {
    const changes = new Map()
    for (const r of runs) {
      if (r.agent === root || r.end == null || r.end === r.at) continue
      for (const [t, delta] of [[r.at, 1], [r.end, -1]]) {
        changes.set(t, (changes.get(t) || 0) + delta)
      }
    }
    let count = 0, prev = 0, peak = 0, total = 0
    const windows = []
    for (const at of [...changes.keys()].sort((a, b) => a - b)) {
      if (count >= 2 && at > prev) {
        windows.push({ start: prev, end: at, count })
        total += at - prev
      }
      count += changes.get(at)
      peak = Math.max(count, peak)
      prev = at
    }
    return { peak, total, windows }
  }

  function build(w, number) {
    const where = '工作流 ' + number
    fields(w, ['id', 'title', 'summary', 'agents', 'events'], where)
    identifier(w.id, where)
    label(w.title, where + ' title', 80)
    if (own(w, 'summary')) label(w.summary, where + ' summary')
    check(Array.isArray(w.agents) && w.agents.length >= 1 && w.agents.length <= 48,
      where + ' 需要 1 至 48 个 Agent')
    const agents = new Map()
    for (const a of w.agents) {
      fields(a, ['id', 'name', 'role', 'parent'], where + ' Agent')
      identifier(a.id, where)
      label(a.name, 'name', 40)
      label(a.role, 'role', 60)
      if (own(a, 'parent')) identifier(a.parent, where + ' parent')
      check(!agents.has(a.id), where + ' 的 Agent ID 重复')
      agents.set(a.id, { ...a, children: [], runs: [] })
    }
    const names = new Map()
    for (const a of agents.values()) names.set(a.name, (names.get(a.name) || 0) + 1)
    const roots = []
    for (const a of agents.values()) {
      if (!a.parent) roots.push(a.id)
      else {
        check(agents.has(a.parent), where + ' 找不到对应父级')
        agents.get(a.parent).children.push(a.id)
      }
    }
    check(roots.length === 1, where + ' 必须有且仅有一个根 Agent')
    const root = roots[0], order = []
    function walk(id, depth) {
      const a = agents.get(id)
      a.depth = depth
      order.push(id)
      for (const child of a.children) walk(child, depth + 1)
    }
    walk(root, 0)
    check(order.length === agents.size, where + ' 存在循环引用')
    check(Array.isArray(w.events) && w.events.length > 0 && w.events.length <= 2000,
      where + ' 需要 1 至 2000 条事件')
    const runs = new Map(), links = [], events = []
    let last = 0, extent = 0
    for (const [index, entry] of w.events.entries()) {
      const pos = where + ' 的第 ' + (index + 1) + ' 条事件'
      check(entry && typeof entry.type === 'string' && own(kinds, entry.type), pos + ' 类型不支持')
      const type = entry.type
      fields(entry, ['type', 'at', ...kinds[type]], pos)
      const e = { ...entry }
      timestamp(e.at, pos)
      check(e.at >= last, pos + ' 时间早于上一条，请按 at 排序')
      last = e.at
      extent = Math.max(extent, last)
      if (type === 'message' || type === 'depends') {
        check(agents.has(e.from) && agents.has(e.to) && e.from !== e.to, pos + ' 需要两个不同的现有 Agent')
        label(e.text, pos + ' text')
        const key = type === 'message' ? 'receivedAt' : 'resolvedAt'
        if (own(e, key)) {
          timestamp(e[key], pos)
          check(e[key] >= e.at, pos + ' 的收到或解除时间不能早于发起时间')
          extent = Math.max(extent, e[key])
        }
        links.push(e)
      } else {
        identifier(e.run, pos + ' run')
        if (type === 'start') {
          const a = agents.get(e.agent)
          check(a && !runs.has(e.run), pos + ' 未知 Agent 或 run 重复')
          check(!a.runs.length || a.runs.at(-1).end != null, pos + ' 同一个 Agent 的前一段尚未结束')
          label(e.task, pos + ' task')
          const r = { ...e, seq: a.runs.length + 1, events: [], seen: e.at }
          a.runs.push(r)
          runs.set(e.run, r)
          if (a.parent) links.push({ ...e, from: a.parent, to: a.id, text: e.task })
        }
        const r = runs.get(e.run)
        check(r && r.end == null, pos + ' 需要已启动且尚未结束的 run')
        const a = agents.get(r.agent)
        e.agent = a.id
        r.seen = e.at
        if (type === 'action') label(e.text, pos + ' text')
        if (type === 'finish' || type === 'abort') {
          label(type === 'finish' ? e.result : e.reason, pos + ' 结束说明')
          r.end = e.at
          r.outcome = type
          if (own(e, 'returned')) check(typeof e.returned === 'boolean', pos + ' returned 需要布尔值')
          r.returned = e.returned
          if (a.parent && type === 'finish' && e.returned !== false) {
            links.push({ ...e, from: a.id, to: a.parent, text: e.result })
          }
        }
        r.events.push(e)
      }
      events.push(e)
    }
    return { id: w.id, title: w.title, summary: w.summary, root, agents, names, order, runs,
      links, events, extent: Math.max(1, extent), parallel: overlap(runs.values(), root) }
  }

  function parse(source) {
    check(typeof source === 'string' && new TextEncoder().encode(source).length <= MAX_BYTES, '文件上限为 2 MiB')
    let data
    try { data = JSON.parse(source.replace(/^\uFEFF/, '')) }
    catch { throw new Error('无法解析 JSON，请检查文件格式') }
    fields(data, ['version', 'workflows'], '文件')
    check(data.version === 1, '仅支持 version 为 1 的文件')
    check(Array.isArray(data.workflows) && data.workflows.length >= 1 && data.workflows.length <= 30,
      'workflows 需要包含 1 至 30 个工作流')
    const ids = new Set()
    return data.workflows.map((w, i) => {
      const result = build(w, i + 1)
      check(!ids.has(result.id), '工作流 ID 重复')
      ids.add(result.id)
      return result
    })
  }
  return { parse, MAX_BYTES }
})()
if (typeof module !== 'undefined') module.exports = Workflow
