'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const {openIndex} = require('./snapshot')

const key = s => createHash('sha256').update(s).digest('hex').slice(0, 16)
const valid = s => typeof s === 'string' && /^[\w-]{1,100}$/.test(s)
function label(s, fallback) {
  if (typeof s !== 'string' || !/^[\p{L}\p{N}_. -]{1,32}$/u.test(s) ||
      /(?:token|secret|password|api.?key|bearer|^sk[-_]|^gh[pousr]_|^github_|^akia|^eyJ|[a-z0-9]{24}|^\.)/i.test(s)) return fallback
  return s.trim() || fallback
}
function spawn(source) {
  if (typeof source === 'string') {
    try { source = JSON.parse(source) } catch { return null }
  }
  return source?.subagent?.thread_spawn
}
function regular(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return null
  if (!st.isFile() || st.nlink !== 1 || fs.realpathSync(file) !== file) throw Error('unsafe')
  return st
}
function withLog(home, row, cb) {
  if (!valid(row.id) || typeof row.rollout_path !== 'string') throw Error('path')
  const file = path.resolve(home, row.rollout_path)
  const rel = path.relative(home, file).split(path.sep).join('/')
  if (!/^(?:sessions\/(?:\d{4}\/\d\d\/\d\d\/)?|archived_sessions\/)rollout-[\w.:-]+\.jsonl$/.test(rel) ||
      !rel.endsWith('-' + row.id + '.jsonl')) throw Error('path')
  const st = regular(file)
  if (!st) throw Error('missing')
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const actual = fs.fstatSync(fd)
    if (actual.dev !== st.dev || actual.ino !== st.ino || !actual.isFile()) throw Error('replaced')
    return cb(fd, actual)
  } finally { fs.closeSync(fd) }
}
function header(fd, id) {
  const buf = Buffer.allocUnsafe(128 * 1024)
  const part = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0))
  const end = part.indexOf(10)
  if (end < 0 && part.length === buf.length) throw Error('header')
  const h = JSON.parse(part.toString('utf8', 0, end < 0 ? part.length : end))
  if (h.type !== 'session_meta' || h.payload?.id !== id) throw Error('identity')
  return h.payload
}

// Bound directory traversal even if a profile contains years of history.
function entries(dir, limit, warnings) {
  const d = fs.opendirSync(dir)
  const list = []
  try {
    for (let e; (e = d.readSync());) {
      if (list.length >= limit) { warnings.add('目录枚举已限量'); break }
      list.push(e)
    }
  } finally { d.closeSync() }
  return list.sort((a,b) => b.name.localeCompare(a.name))
}
function discover(home, warnings) {
  const rows = []
  let dirs = 0, count = 0
  function visit(dir, depth) {
    if (!fs.lstatSync(dir, {throwIfNoEntry:false})?.isDirectory() || fs.realpathSync(dir) !== dir) return
    dirs++
    for (const e of entries(dir, 512, warnings)) {
      if (count >= 160 || dirs >= 100) { warnings.add('仅枚举部分日志'); break }
      const file = path.join(dir, e.name)
      if (e.isDirectory() && depth < 3 && (depth ? /^\d\d$/ : /^\d{4}$/).test(e.name)) visit(file, depth + 1)
      const id = /^rollout-.+-([0-9a-f-]{36})\.jsonl$/i.exec(e.name)?.[1]
      if (!id || !e.isFile()) continue
      count++
      try {
        withLog(home, {id, rollout_path:file}, (fd, st) => {
          const m = header(fd, id)
          rows.push({id, rollout_path:file, cwd:m.cwd, source:m.source, agent_path:m.agent_path,
            agent_role:m.agent_role, thread_source:m.thread_source, updated_at:st.mtimeMs/1000,
            archived:dir === path.join(home, 'archived_sessions')})
        })
      } catch { warnings.add('部分日志头无法核验') }
    }
  }
  visit(path.join(home, 'sessions'), 0)
  visit(path.join(home, 'archived_sessions'), 3)
  return {rows, edges:[]}
}
function database(file, warnings) {
  const db = openIndex(file,regular)
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=50; BEGIN')
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' LIMIT 300").all().map(t=>t.name))
    if (!tables.has('threads')) throw Error('schema')
    const fields = new Set(db.prepare('PRAGMA table_info(threads)').all().map(t=>t.name))
    const columns = ['id','cwd','rollout_path','source','thread_source','agent_path','agent_role',
      'agent_nickname','updated_at','created_at','archived'].filter(k=>fields.has(k))
    if (!fields.has('id') || !fields.has('rollout_path')) throw Error('schema')
    const order = fields.has('updated_at') ? ' ORDER BY updated_at DESC' : ''
    const rows = db.prepare('SELECT '+columns.join(',')+' FROM threads'+order+' LIMIT 3001').all()
    const edges = tables.has('thread_spawn_edges') ?
      db.prepare('SELECT parent_thread_id,child_thread_id FROM thread_spawn_edges LIMIT 6001').all() : []
    if (rows.length > 3000 || edges.length > 6000) warnings.add('索引已限量，部分关系可能缺失')
    return {rows:rows.slice(0,3000), edges:edges.slice(0,6000)}
  } finally { db.close() }
}

function catalog(base) {
  const home = fs.realpathSync(base), warnings = new Set()
  const file = entries(home, 1024, warnings).map(e=>e.name).filter(s=>/^state_\d{1,5}\.sqlite$/.test(s))
    .sort((a,b)=>parseInt(b.slice(6))-parseInt(a.slice(6)))[0]
  let data
  if (file) {
    try { data = database(path.join(home,file), warnings) }
    catch { warnings.add('索引暂不可用，自动重试中') }
  }
  if (!data) {
    warnings.add('仅据日志头发现会话，派生信息可能不全')
    data = discover(home, warnings)
  }
  const byId = new Map(), parents = new Map()
  function edge(child,parent) {
    if (!valid(child) || !valid(parent)) return
    if (parents.has(child) && parents.get(child)!==parent) {
      warnings.add('父级冲突的会话已跳过')
      parents.set(child,null)
    } else parents.set(child,parent)
  }
  for (const e of data.edges) edge(e.child_thread_id,e.parent_thread_id)
  for (const row of data.rows) {
    if (!valid(row.id)) continue
    // Resolve an alias of CODEX_HOME itself, never a link below it.
    if (typeof row.rollout_path==='string' && path.isAbsolute(row.rollout_path) &&
        row.rollout_path.startsWith(path.resolve(base)+path.sep)) {
      row.rollout_path=path.join(home,path.relative(base,row.rollout_path))
    }
    const sub = spawn(row.source)
    if (sub) edge(row.id,sub.parent_thread_id)
    const agentPath = row.agent_path || sub?.agent_path
    row.key = key('thread:'+row.id)
    row.name = label(typeof agentPath==='string' ? agentPath.split('/').pop() : null,
      label(row.agent_nickname || sub?.agent_nickname, label(row.agent_role || sub?.agent_role,'成员 '+row.key.slice(0,5))))
    row.role = label(row.agent_role || sub?.agent_role,'子 Agent')
    row.children = []
    row.sub = !!sub || row.thread_source==='subagent' || row.source==='subagent'
    byId.set(row.id,row)
  }
  const roots = new Map()
  for (const [child,parent] of parents) {
    if (!byId.has(child) && byId.has(parent)) {
      const id=key('thread:'+child)
      byId.set(child,{id:child,key:id,name:'成员 '+id.slice(0,5),role:'缺少索引',children:[]})
    }
  }
  for (const row of byId.values()) {
    if (parents.has(row.id)) {
      row.parent = parents.get(row.id)
      byId.get(row.parent)?.children.push(row)
    } else if (!row.sub) roots.set(row.key,row)
  }
  const projects = new Map()
  for (const row of [...roots.values()].sort((a,b)=>b.updated_at-a.updated_at)) {
    const cwd = typeof row.cwd==='string' ? row.cwd : ''
    const id = key('project:'+cwd)
    const name = cwd===os.homedir() ? '主目录' : label(cwd.split(/[\\/]/).filter(Boolean).pop(),'未命名项目')
    if (!projects.has(id)) projects.set(id,{id,name,sessions:[]})
    const modified = Math.round((row.updated_at || row.created_at || 0)*1000)
    projects.get(id).sessions.push({id:row.key,modified:Number.isSafeInteger(modified)?modified:0,
      children:row.children.length, archived:!!row.archived})
  }
  return {home,roots,public:{projects:[...projects.values()],warnings:[...warnings]}}
}
module.exports = {catalog, key, header, withLog, spawn, valid}
