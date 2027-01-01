'use strict'
const fs = require('node:fs')
const path = require('node:path')
const {createHash} = require('node:crypto')
function check(ok,msg) { if (!ok) throw Error(msg) }
function stat(file, root = '.') {
  check(!path.isAbsolute(file) && !file.split(/[\\/]/).includes('..'),'Unsafe relative path')
  let p = root
  for (const part of file.split(/[\\/]/)) {
    p = path.join(p,part)
    const s = fs.lstatSync(p,{throwIfNoEntry:false})
    if (!s) return undefined
    check(!s.isSymbolicLink(),'Unexpected symbolic link')
  }
  return fs.statSync(p)
}
function present(file, root) {
  const s = stat(file,root)
  return s?.isFile() && s.size > 0
}
function digest(file) { return digestFrom(file,'.') }
function digestFrom(file,root) {
  check(stat(file,root)?.isFile(),'Missing regular file')
  const h = createHash('sha256')
  const chunk = Buffer.alloc(256*1024)
  const fd = fs.openSync(path.join(root,file),'r')
  try {
    let n
    while ((n = fs.readSync(fd,chunk,0,chunk.length,null))) h.update(chunk.subarray(0,n))
    return h.digest('hex')
  } finally { fs.closeSync(fd) }
}
function copyVerified(src,dst) {
  const info = stat(src)
  check(info && !stat(dst),'Missing source or occupied destination')
  if (info.isDirectory()) {
    fs.mkdirSync(dst,{mode:0o700})
    for (const item of fs.readdirSync(src)) copyVerified(src+'/'+item,dst+'/'+item)
  } else {
    check(info.isFile(),'Unsupported file type')
    fs.copyFileSync(src,dst,fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
    check(digest(src)===digest(dst),'Copy verification failed')
  }
}
function manifest(dir,files,root = '.') {
  return files.map(name=>{
    check(present(dir+'/'+name,root),'Incomplete archive')
    return digestFrom(dir+'/'+name,root)+'  '+name+'\n'
  }).join('')
}
function validateNames(session,save) {
  check(typeof session==='string' && /^[a-zA-Z0-9_][a-zA-Z0-9_ .-]{0,63}$/.test(session) && !/[ .]$/.test(session),'Invalid session')
  check(typeof save==='string' && /^[a-zA-Z0-9_][a-zA-Z0-9_ .-]{0,100}\.sav$/.test(save),'Invalid save')
}
// Name of the world made by a restore: R-<origin world>_<archive>, so the origin stays readable in every list.
// A world that was itself restored keeps its first origin (R-Base_<date> gives R-Base_<new archive>); a former restored world named
// only by a date (R-<date>) gives R-<archive>. Always a valid world name (64 characters at most).
function restoredName(source, id) {
  let base = String(source || '').replace(/^R-/, '')
  if (base.endsWith('_' + id)) base = base.slice(0, -id.length - 1)
  base = base.replace(/_?\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d(?:_\d{1,2})?$/, '')
  base = base.slice(0, Math.max(0, 61 - String(id).length)).replace(/[ .-]+$/, '')
  return base ? 'R-' + base + '_' + id : 'R-' + id
}
// Marker left in an archive chosen for a restore until it is copied: snapshots.cjs never prunes a folder holding an unknown file.
const restoreMark = '.sr-restore-pending'
module.exports = {check,stat,present,digest,copyVerified,manifest,validateNames,restoredName,restoreMark}
