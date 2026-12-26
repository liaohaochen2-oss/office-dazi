import {officeIO} from './local-office.mjs';
import fs from 'node:fs/promises';
export async function slides(brief,file){
  const data=await officeIO('slides',brief);
  await fs.writeFile(file,data,{flag:'wx',mode:0o600});
}
