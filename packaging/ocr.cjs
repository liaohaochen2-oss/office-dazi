const {createWorker}=require('tesseract.js');
const path=require('node:path');
(async()=>{
  const worker=await createWorker(['chi_sim','eng'],1,{langPath:path.join(__dirname,'lang'),cacheMethod:'none'});
  try{
    const {data}=await worker.recognize(process.argv[2]);
    process.stdout.write(data.text);
  }finally{await worker.terminate()}
})().catch(()=>{process.exitCode=1});
