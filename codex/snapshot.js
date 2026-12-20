'use strict'

const fs=require('node:fs')
const {DatabaseSync}=require('node:sqlite')
const LIMIT=64*1024*1024

// A read-only SQLite connection can still update shared-memory reader marks.
// Open only ordinary files, validate WAL checksums and reconstruct in RAM.
// Format: https://sqlite.org/fileformat2.html#the_write_ahead_log
function merge(main,wal) {
  if (main.length<100 || main.toString('ascii',0,16)!=='SQLite format 3\0') throw Error('header')
  const size=main.readUInt16BE(16)===1?65536:main.readUInt16BE(16)
  if (size<512 || (size & (size-1)) || main.length%size) throw Error('page size')
  if (!wal.length) return main
  const magic=wal.readUInt32BE(0)
  if (![0x377f0682,0x377f0683].includes(magic) || wal.readUInt32BE(4)!==3007000 ||
      wal.readUInt32BE(8)!==size || wal.length<32) throw Error('wal header')
  const read=magic===0x377f0682 ? i=>wal.readUInt32LE(i) : i=>wal.readUInt32BE(i)
  let a=0,b=0
  function checksum(from,bytes) {
    for (let i=from; i<from+bytes; i+=8) {
      a=(a+read(i)+b)>>>0
      b=(b+read(i+4)+a)>>>0
    }
  }
  checksum(0,24)
  if (a!==wal.readUInt32BE(24) || b!==wal.readUInt32BE(28)) throw Error('wal checksum')
  const frame=size+24
  let last=0, length=main.length
  for (let i=32; i+frame<=wal.length; i+=frame) {
    if (!wal.subarray(16,24).equals(wal.subarray(i+8,i+16))) break // previous generation
    checksum(i,8)
    checksum(i+24,size)
    if (a!==wal.readUInt32BE(i+16) || b!==wal.readUInt32BE(i+20)) throw Error('frame checksum')
    if (!wal.readUInt32BE(i)) throw Error('page number')
    const commit=wal.readUInt32BE(i+4)
    if (commit) {
      last=i
      length=commit*size
      if (length>LIMIT) throw Error('size')
    }
  }
  const image=length===main.length?main:Buffer.alloc(length)
  if (image!==main) main.copy(image)
  for (let i=32; i<=last; i+=frame) {
    const offset=(wal.readUInt32BE(i)-1)*size
    if (offset<length) wal.copy(image,offset,i+24,i+frame)
  }
  return image
}

function same(a,b) {
  return a?.ino===b?.ino && a?.dev===b?.dev && a?.size===b?.size &&
    a?.mtimeMs===b?.mtimeMs && a?.ctimeMs===b?.ctimeMs
}
function bytes(file,stat) {
  if (!stat) return Buffer.alloc(0)
  if (stat.size>LIMIT) throw Error('size')
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0))
  try {
    if (!same(stat,fs.fstatSync(fd))) throw Error('changed')
    const buf=Buffer.allocUnsafe(stat.size)
    let pos=0
    while (pos<buf.length) {
      const n=fs.readSync(fd,buf,pos,buf.length-pos,pos)
      if (!n) throw Error('short')
      pos+=n
    }
    return buf
  } finally {fs.closeSync(fd)}
}
function openIndex(file,regular) {
  for (let attempt=0;attempt<2;attempt++) {
    const main=regular(file), wal=regular(file+'-wal')
    if (!main || regular(file+'-journal')?.size) throw Error('busy')
    const base=bytes(file,main), frames=bytes(file+'-wal',wal)
    if (!same(wal,regular(file+'-wal')) || !same(main,regular(file)) || regular(file+'-journal')?.size) continue
    const image=merge(base,frames)
    // The in-memory image is a complete snapshot and has no companion WAL.
    image[18]=image[19]=1
    const db=new DatabaseSync(':memory:')
    try {
      db.deserialize(image)
      return db
    } catch (err) {db.close();throw err}
  }
  throw Error('busy')
}
module.exports={openIndex,merge}
