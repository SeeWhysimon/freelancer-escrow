import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, test } from 'node:test';
import ganache from 'ganache';
import { BrowserProvider, ContractFactory, Interface, keccak256 } from 'ethers';
import { compile, sourcePath } from '../scripts/compile.mjs';

const { output, contract } = compile(undefined, true);
export const ast = output.sources[sourcePath].ast;
export const iface = new Interface(contract.abi);
export const digest = keccak256(fs.readFileSync('tests/fixtures/synthetic-poster-deliverable.svg'));
const records = [];
const json = data => JSON.stringify(data, (_,v) => typeof v === 'bigint' ? v.toString() : v, 2);
export function scenario(id, purpose, preconditions, steps, expected, body) {
  test(id + ' ' + purpose, async () => {
    const raw = ganache.provider({ logging:{quiet:true}, chain:{hardfork:'shanghai',time:new Date('2026-01-01T00:00:00Z')},
      miner:{timestampIncrement:0}, wallet:{totalAccounts:4,defaultBalance:100} });
    const rpc = (method, params = []) => raw.request({method,params});
    const p = new BrowserProvider(raw, undefined, {cacheTimeout:-1,pollingInterval:10});
    const [c,w,a,o] = await p.listAccounts();
    const actual = [];
    const rec = {id,purpose,preconditions:'Fresh Shanghai chain, four distinct 100 ETH accounts. ' + preconditions,steps,expected,actual,status:'Fail'};
    records.push(rec);
    const note = item => actual.push(item);
    const factory = (artifact,signer=c) => new ContractFactory(artifact.abi,artifact.evm.bytecode.object,signer);
    const deploy = async (value=100n,worker=w.address,arbiter=a.address) => {
      const e = await factory(contract).deploy(worker,arbiter,{value});
      await e.waitForDeployment();
      note({deploy:e.target,worker,arbiter,depositWei:value});
      return e;
    };
    const receiver = async name => {
      const r = await factory(output.contracts['tests/helpers/TestReceivers.sol'][name]).deploy();
      await r.waitForDeployment();
      return r;
    };
    const balance = async addr => BigInt(await rpc('eth_getBalance',[addr,'latest']));
    const observe = async e => ({
      state:await e.state(),clientCredit:await e.credit(await e.client()),workerCredit:await e.credit(await e.worker()),balanceWei:await balance(e.target)
    });
    const decoded = (receipt,name) => {
      const logs = receipt.logs.map(l => iface.parseLog(l)).filter(v => v?.name===name);
      assert.equal(logs.length,1);
      const args = Array.from(logs[0].args);
      note({event:name,args});
      return args;
    };
    const tx = async promise => {
      const r = await (await promise).wait();
      assert.equal(r.status,1);
      return r;
    };
    const submit = async e => {
      const r = await tx(e.connect(w).submit(digest));
      assert.deepEqual(decoded(r,'Submitted'),[w.address,digest,await e.phaseDeadline()]);
      assert.equal(await e.state(),1n);
    };
    const dispute = async e => {
      await submit(e);
      const r = await tx(e.dispute());
      assert.deepEqual(decoded(r,'Disputed'),[c.address,await e.phaseDeadline()]);
      assert.equal(await e.state(),2n);
    };
    const settlement = async (e,promise,path,signer,workerWei) => {
      const r = await tx(promise);
      const clientWei = (await e.deposit()) - workerWei;
      assert.deepEqual(decoded(r,'Settled'),[BigInt(path),signer.address,clientWei,workerWei]);
      const snapshot = await observe(e);
      note(snapshot);
      assert.deepEqual([snapshot.state,snapshot.clientCredit,snapshot.workerCredit],[3n,clientWei,workerWei]);
    };
    const payout = async (e,signer,amount) => {
      const before = await balance(signer.address);
      const r = await tx(e.connect(signer).withdraw());
      assert.deepEqual(decoded(r,'Withdrawn'),[signer.address,amount]);
      const adjustedDelta = (await balance(signer.address))-before+r.fee;
      note({adjustedDelta,fee:r.fee});
      assert.equal(adjustedDelta,amount);
      assert.equal(await e.credit(signer.address),0n);
    };
    const rejects = async (operation,name,args) => {
      let err;
      try { await operation; } catch (ex) { err=ex; }
      assert.ok(err,'expected revert ' + name);
      const data = err.data ?? err.info?.error?.data?.result ?? err.info?.error?.data;
      if (name === 'plain transfer') {
        assert.equal(err.code,'CALL_EXCEPTION'); note({revert:err.code,data}); return;
      }
      const parsed = iface.parseError(data);
      note({revert:parsed.name,selector:parsed.selector,args:Array.from(parsed.args)});
      assert.equal(parsed.name,name);
      if (args) assert.deepEqual(Array.from(parsed.args),args);
    };
    const time = async timestamp => {
      await rpc('evm_setTime',[Number(timestamp)*1000]);
      await rpc('evm_mine');
      const observed = BigInt((await rpc('eth_getBlockByNumber',['latest',false])).timestamp);
      note({blockTime:observed});
      assert.equal(observed,timestamp);
    };
    const started = performance.now();
    try {
      await body({p,c,w,a,o,rpc,note,deploy,receiver,tx,decoded,submit,dispute,settlement,payout,rejects,time,observe,balance,factory:factory(contract)});
      rec.status='Pass';
    } catch (error) { note({error:error.message}); throw error; }
    finally {
      rec.durationMs=Math.round(performance.now()-started);
      await p.destroy();
      await raw.disconnect();
    }
  });
}
after(() => {
  fs.mkdirSync('report_handoff',{recursive:true});
  fs.writeFileSync('report_handoff/test-results.json',json(records)+'\n');
  const cell = x => String(x).replaceAll('|','&#124;').replaceAll('\n',' ');
  const rows=records.map(r => [r.id,r.purpose,r.preconditions,r.steps,r.expected,json(r.actual),r.status].map(cell).join(' | '));
  fs.writeFileSync('report_handoff/test-catalog.md','# Test catalog\n\nID | Purpose | Preconditions | Input or steps | Expected result | Actual result | Status\n---|---|---|---|---|---|---\n' + rows.join('\n')+'\n');
});
