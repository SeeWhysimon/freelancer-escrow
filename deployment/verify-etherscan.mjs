import fs from 'node:fs';
import assert from 'node:assert/strict';
import solc from 'solc';
import { setTimeout as pause } from 'node:timers/promises';
import { demand, environment, recordPath, run, save } from './session.mjs';
import { compile } from '../scripts/compile.mjs';
import { keccak256 } from 'ethers';

await run(async()=>{
  const token=environment().ETHERSCAN_API_KEY;
  const rec=JSON.parse(fs.readFileSync(recordPath,'utf8'));
  const sourceCode=fs.readFileSync('artifacts/FreelancerEscrow.standard-input.json','utf8');
  const {contract,input}=compile();
  demand(JSON.stringify(input)===JSON.stringify(JSON.parse(sourceCode)) && keccak256('0x'+contract.evm.bytecode.object)===rec.creationCodeHash,'Build and deployment differ.');
  const compiler='v'+solc.version().split('.Emscripten')[0];
  const path='report_handoff/etherscan-verified-status.json';
  fs.mkdirSync('report_handoff',{recursive:true});
  const evidence=fs.existsSync(path)?JSON.parse(fs.readFileSync(path,'utf8')):{};
  async function api(action,params,post=false){
    const url=new URL('https://api.etherscan.io/v2/api');
    url.search=new URLSearchParams({chainid:'11155111',module:'contract',action,apikey:token,...(post?{}:params)});
    const response=await fetch(url,{method:post?'POST':'GET',body:post?new URLSearchParams(params):undefined,signal:AbortSignal.timeout(30000)});
    demand(response.ok,'Etherscan HTTP '+response.status);
    return response.json();
  }
  for(const name of ['Approval','Arbitration']){
    const address=rec.instances[name].address;
    let raw=await api('getsourcecode',{address});
    const exact=r=>r.status==='1' && r.result[0]?.ContractName==='FreelancerEscrow' && !r.result[0].SimilarMatch;
    if(!exact(raw)){
      const result=await api('verifysourcecode',{contractaddress:address,sourceCode,codeformat:'solidity-standard-json-input',contractname:'contracts/FreelancerEscrow.sol:FreelancerEscrow',compilerversion:compiler,constructorArguments:rec.constructorArguments,constructorArguements:rec.constructorArguments,optimizationUsed:'1',runs:'200',evmVersion:'shanghai',licenseType:'3'},true);
      const status={submit:result}; evidence[name]={address,status}; save(path,evidence);
      demand(result.status==='1'||/already verified/i.test(result.result),'Verification submission: '+result.result);
      if(result.status==='1'){
        for(let i=0;i<36;i++){
          await pause(5000);
          status.poll=await api('checkverifystatus',{guid:result.result});
          save(path,evidence);
          if(status.poll.status==='1') break;
          demand(/pending|queue|rate limit/i.test(status.poll.result),'Verification status: '+status.poll.result);
        }
        demand(status.poll.status==='1','Verification pending. Retry the verification command.');
      }
      for(let i=0;i<12;i++){
        raw=await api('getsourcecode',{address});
        if(exact(raw)) break;
        await pause(5000);
      }
    }
    evidence[name]={...evidence[name],address,getsourcecode:raw}; save(path,evidence);
    demand(exact(raw),'Etherscan has not confirmed an exact source match.');
    const item=raw.result[0];
    for(const [key,value] of Object.entries({CompilerVersion:compiler,OptimizationUsed:'1',Runs:'200',EVMVersion:'shanghai',ConstructorArguments:rec.constructorArguments})){
      demand(String(item[key]).toLowerCase()===value.toLowerCase(),'Mismatch in '+key);
    }
    const text=item.SourceCode;
    const verified=JSON.parse(text.startsWith('{{')?text.slice(1,-1):text);
    assert.deepEqual(verified.sources,input.sources);
    console.log(name,address,'Exact Match',item.CompilerVersion,'shanghai / 200');
  }
});
