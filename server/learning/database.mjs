import { DatabaseSync } from 'node:sqlite';
import { mkdir, chmod } from 'node:fs/promises';
import { resolve } from 'node:path';
import { checkPath } from '../course-files.mjs';

export async function openLearning(context, name) {
  const folder=resolve(context.courseDir,'study');
  await checkPath(context.courseDir,folder,true);
  await mkdir(folder,{recursive:true,mode:0o700});
  const file=resolve(folder,name+'.sqlite');
  for(const suffix of ['','-journal','-wal','-shm']) await checkPath(context.courseDir,file+suffix,true);
  const db=new DatabaseSync(file,{allowExtension:false});
  try {
    await chmod(file,0o600);
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
    return db;
  } catch(error) {
    db.close();
    throw error;
  }
}

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value=work();
    db.exec('COMMIT');
    return value;
  } catch(error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
