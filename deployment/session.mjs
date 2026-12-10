import fs from 'node:fs';
import { parseEnv } from 'node:util';
import { AbiCoder, Contract, ContractFactory, Interface, JsonRpcProvider, Wallet, getCreateAddress, keccak256, parseEther, Transaction } from 'ethers';
import { compile } from '../scripts/compile.mjs';

export const recordPath = 'deployment/sepolia-record.json';
export const stringify = data => JSON.stringify(data,(_,v)=>typeof v==='bigint'?v.toString():v,2);
export function save(path,data) { fs.writeFileSync(path+'.tmp',stringify(data)+'\n'); fs.renameSync(path+'.tmp',path); }
export function environment() {
  const local=fs.existsSync('.env.local')?parseEnv(fs.readFileSync('.env.local','utf8')):{};
  return {...local,...Object.fromEntries(Object.entries({...parseEnv(fs.readFileSync('.env','utf8')),...process.env}).filter(([,v])=>v))};
}
export function demand(ok,message) { if(!ok) throw new Error(message); }
export async function run(operation) {
  let lock;
  try {
    lock=fs.openSync('deployment/session.lock','wx');
    await operation();
  } catch(err) {
    // Provider exceptions may include authenticated URLs or signed payloads.
    const description = err.constructor===Error && !err.code ? err.message : (err.code ?? err.name);
    console.error('Operation stopped.',String(description).replace(/https?:\/\/\S+|0x[0-9a-f]{64,}/gi,'[redacted]').slice(0,220));
    process.exitCode=1;
  } finally { if(lock!==undefined){fs.closeSync(lock);fs.unlinkSync('deployment/session.lock');} }
}
export async function session(mode) {
  const env=environment();
  demand(new URL(env.SEPOLIA_RPC_URL).protocol==='https:','An HTTPS Sepolia endpoint is required.');
  const provider=new JsonRpcProvider(env.SEPOLIA_RPC_URL,undefined,{cacheTimeout:-1,batchMaxCount:1});
  demand((await provider.getNetwork()).chainId===11155111n,'Unexpected chain ID.');
  const previous=fs.existsSync(recordPath)?JSON.parse(fs.readFileSync(recordPath,'utf8')):null;
  const groups={client:env.SEPOLIA_PRIVATE_KEY||env.CLIENT_PRIVATE_KEY,worker:env.WORKER_PRIVATE_KEY,arbiter:env.ARBITER_PRIVATE_KEY};
  const wallets={};
  for(const [role,input] of Object.entries(groups)){
    let key=input;
    if(!key){
      demand(mode==='deploy' && !previous && role!=='client','Missing role credentials for this session.');
      key=Wallet.createRandom().privateKey;
      fs.appendFileSync('.env.local',role.toUpperCase()+'_PRIVATE_KEY='+key+'\n',{mode:0o600});
    }
    wallets[role]=new Wallet(key.startsWith('0x')?key:'0x'+key,provider);
  }
  const roles=Object.fromEntries(Object.entries(wallets).map(([k,w])=>[k,w.address]));
  demand(new Set(Object.values(roles)).size===3,'Roles must be distinct.');
  const {contract,input}=compile();
  const frozen=JSON.parse(fs.readFileSync('artifacts/FreelancerEscrow.standard-input.json','utf8'));
  demand(JSON.stringify(frozen)===JSON.stringify(input),'Compiled source differs from artifacts. Run npm run compile.');
  const bytecodeHash=keccak256('0x'+contract.evm.bytecode.object);
  const rec=previous??{chainId:11155111,roles,creationCodeHash:bytecodeHash,constructorArguments:AbiCoder.defaultAbiCoder().encode(['address','address'],[roles.worker,roles.arbiter]).slice(2),instances:{},transactions:{}};
  demand(rec.creationCodeHash===bytecodeHash && Object.keys(roles).every(k=>roles[k]===rec.roles[k]),'Session source or role addresses changed.');
  const iface=new Interface(contract.abi);
  const factory=new ContractFactory(contract.abi,contract.evm.bytecode.object,wallets.client);
  const contractAt=addr=>new Contract(addr,contract.abi,provider);
  const deposit=parseEther('0.001');
  async function send(label,role,request) {
    const wallet=wallets[role]; let entry=rec.transactions[label];
    if(!entry){
      const prepared=await wallet.populateTransaction(request);
      demand(prepared.chainId===11155111n,'Unexpected transaction network.');
      const signed=await wallet.signTransaction(prepared);
      const parsed=Transaction.from(signed);
      entry={hash:parsed.hash,role,unsigned:parsed.unsignedSerialized};
      rec.transactions[label]=entry;
      save(recordPath,rec);
    }
    let receipt=await provider.getTransactionReceipt(entry.hash);
    if(!receipt){
      if(!await provider.getTransaction(entry.hash)){
        const tx=Transaction.from(entry.unsigned);
        const signed=await wallet.signTransaction(tx);
        demand(keccak256(signed)===entry.hash,'Pending transaction identity mismatch.');
        await provider.broadcastTransaction(signed);
      }
      receipt=await provider.waitForTransaction(entry.hash,1,180000);
    }
    demand(receipt?.status===1,'Transaction failed or still pending: '+label);
    return receipt;
  }
  async function capture(instance,label,role,func,args,receipt){
    const block=await provider.getBlock(receipt.blockNumber);
    const utc=new Date(block.timestamp*1000).toISOString();
    const hkt=new Date((block.timestamp+8*3600)*1000).toISOString().replace('Z','+08:00');
    const e=contractAt(instance.address),tag={blockTag:receipt.blockNumber};
    const events=receipt.logs.filter(l=>l.address.toLowerCase()===instance.address.toLowerCase()).map(l=>{
      const parsed=iface.parseLog(l);
      return {name:parsed.name,args:Object.fromEntries(parsed.fragment.inputs.map((p,i)=>[p.name,parsed.args[i]]))};
    });
    demand(events.length===1,'Unexpected number of escrow events.');
    const step={label,role,caller:receipt.from,function:func,inputs:args,hash:receipt.hash,block:receipt.blockNumber,blockHash:receipt.blockHash,utc,hkt,gasUsed:receipt.gasUsed,feeWei:receipt.fee,events,state:await e.state(tag),clientCredit:await e.credit(roles.client,tag),workerCredit:await e.credit(roles.worker,tag),balanceWei:await provider.getBalance(instance.address,receipt.blockNumber),url:'https://sepolia.etherscan.io/tx/'+receipt.hash};
    instance.steps.push(step);save(recordPath,rec);console.log(label,receipt.hash,'block',receipt.blockNumber);
    return step;
  }
  return {provider,roles,wallets,rec,contractAt,factory,deposit,send,capture};
}
export async function deployBoth(){
  const s=await session('deploy');
  const allowance=parseEther('0.0015');
  for(const role of ['worker','arbiter']){
    const key='gas-'+role;
    const available=await s.provider.getBalance(s.roles[role]);
    if(s.rec.transactions[key] || available<allowance){
      await s.send(key,'client',{to:s.roles[role],value:allowance-available});
    }
  }
  for(const name of ['Approval','Arbitration']){
    if(s.rec.instances[name]?.steps.length) continue;
    const r=await s.send(name+'-deploy','client',await s.factory.getDeployTransaction(s.roles.worker,s.roles.arbiter,{value:s.deposit}));
    const address=r.contractAddress;
    demand(address===getCreateAddress({from:s.roles.client,nonce:Transaction.from(s.rec.transactions[name+'-deploy'].unsigned).nonce}),'Deployment address mismatch.');
    const instance={address,depositWei:s.deposit,codeUrl:'https://sepolia.etherscan.io/address/'+address+'#code',steps:[]};
    s.rec.instances[name]=instance;
    await s.capture(instance,name+'-deploy','client','constructor',[s.roles.worker,s.roles.arbiter],r);
  }
  s.provider.destroy();
}
export async function demoBoth(){
  const s=await session('demo');
  const hash=keccak256(fs.readFileSync('tests/fixtures/synthetic-poster-deliverable.svg'));
  for(const [name,actions] of Object.entries({
    Approval:[['worker','submit',[hash]],['client','approve',[]],['worker','withdraw',[]]],
    Arbitration:[['worker','submit',[hash]],['client','dispute',[]],['arbiter','resolve',[s.deposit*3n/5n]],['worker','withdraw',[]],['client','withdraw',[]]]
  })){
    const instance=s.rec.instances[name]; demand(instance?.steps.length,'Deploy both contracts first.');
    const e=s.contractAt(instance.address);
    for(const [role,fn,args] of actions){
      const label=[name,role,fn].join('-');
      if(instance.steps.some(step=>step.label===label)) continue;
      const request=await e[fn].populateTransaction(...args);
      const r=await s.send(label,role,request);
      await s.capture(instance,label,role,fn,args,r);
    }
    demand(await e.state()===3n && await e.credit(s.roles.client)===0n && await e.credit(s.roles.worker)===0n,'Outstanding credit or incomplete settlement.');
  }
  s.provider.destroy();
}
