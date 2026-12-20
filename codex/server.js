'use strict'

const fs=require('node:fs')
const http=require('node:http')
const path=require('node:path')
const os=require('node:os')
const {spawn}=require('node:child_process')
const {adapter}=require('./adapter')

function server(home) {
  const data=adapter(home)
  const assets=new Map()
  for (const file of ['index.html','viewer.js','workflow.js','demo.js','style.css','examples/workflows.json']) {
    let body=fs.readFileSync(path.join(__dirname,'..',file),'utf8')
    if (file==='index.html') body=body.replace("connect-src 'none'","connect-src 'self'").replace('<body>','<body data-codex>')
    const mime={html:'text/html',js:'text/javascript',css:'text/css',json:'application/json'}[file.split('.').at(-1)]
    assets.set('/'+file,{body,mime})
  }
  assets.set('/',assets.get('/index.html'))
  const app=http.createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:5000},(req,res)=>{
    const host='127.0.0.1:'+app.address().port
    const h=req.headers
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    function send(status,body='',mime='text/plain') {
      res.writeHead(status,{'Content-Type':mime+'; charset=utf-8'})
      res.end(body)
    }
    if (req.method!=='GET' || h.host!==host || (h.origin && h.origin!=='http://'+host) ||
      (h['sec-fetch-site'] && !['none','same-origin'].includes(h['sec-fetch-site']) &&
        !(req.url==='/' && h['sec-fetch-mode']==='navigate' && h['sec-fetch-dest']==='document'))) return send(403)
    const asset=assets.get(req.url)
    if (asset) return send(200,asset.body,asset.mime)
    const match=/^\/api\/session\/([a-f0-9]{16})$/.exec(req.url)
    if (!match && req.url!=='/api/catalog') return send(404)
    if (h['x-viewer']!=='codex' || (h['sec-fetch-site'] && h['sec-fetch-site']!=='same-origin')) return send(403)
    try {
      const result=match?data.session(match[1]):data.list()
      if (!result) return send(404)
      send(200,JSON.stringify(result),'application/json')
    } catch { send(503,'暂时无法读取本机记录') }
  })
  app.maxConnections=24
  return app
}

if (require.main===module) {
  if (typeof require('node:sqlite').DatabaseSync.prototype.deserialize!=='function') {
    console.error('需要带有内存数据库支持的 Node.js 24.18.0 或兼容版本。');process.exit(1)
  }
  const args=process.argv.slice(2)
  const port=args.includes('--port') ? Number(args[args.indexOf('--port')+1]) : 17833
  if (!Number.isInteger(port) || port<1 || port>65535) {
    console.error('请指定有效端口');process.exit(1)
  }
  const app=server(process.env.CODEX_HOME || path.join(os.homedir(),'.codex'))
  app.on('error',()=>{console.error('无法监听本机端口，请用 --port 指定空闲端口。');process.exitCode=1})
  app.listen(port,'127.0.0.1',()=>{
    const url='http://127.0.0.1:'+port+'/'
    console.log('Codex 只读工作流  '+url+'  ·  Ctrl+C 停止')
    if (args.includes('--no-open')) return
    const [cmd,...params]=process.platform==='darwin'?['open',url]:
      process.platform==='win32'?['cmd.exe','/d','/c','start','',url]:['xdg-open',url]
    const child=spawn(cmd,params,{stdio:'ignore',detached:true})
    child.on('error',()=>console.log('请手动打开上述地址。'))
    child.unref()
  })
}
module.exports={server}
